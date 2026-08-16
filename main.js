/*
 * Reaper — Obsidian Plugin
 *
 * Deletes empty dated notes silently when closed, and completely empty
 * folders after their last item is moved or deleted.
 * Every check must pass for a note/folder to be deleted — if in doubt, keep it.
 */

const { Plugin, PluginSettingTab, Setting, Notice, TFolder } = require("obsidian");
const {
  DEFAULT_SETTINGS,
  isDeletionCandidate,
  isFolderExcluded,
  parentFolderPath,
  isFolderCompletelyEmptyDecision,
  resolveSecureFolderFullPath,
} = require("./safety.js");

let fs = null;
let pathModule = null;
try {
  fs = require("fs");
  pathModule = require("path");
} catch (_) {
  fs = null;
  pathModule = null;
}

const FOLDER_REAP_DEBOUNCE_MS = 200;

class ReaperSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Reaper" });

    new Setting(containerEl)
      .setName("Excluded folder prefixes")
      .setDesc("Comma-separated list of folder prefixes. Notes and empty folders under these paths are never deleted.")
      .addTextArea((text) =>
        text
          .setPlaceholder("templates/, Excalidraw/, attachments/, .obsidian/")
          .setValue(this.plugin.settings.excludedFolderPrefixes.join(", "))
          .onChange(async (value) => {
            this.plugin.settings.excludedFolderPrefixes = value
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Excluded root files")
      .setDesc("Comma-separated list of filenames in the vault root that should never be deleted.")
      .addTextArea((text) =>
        text
          .setPlaceholder("AGENTS.md, _scratch.md")
          .setValue(this.plugin.settings.excludedRootFiles.join(", "))
          .onChange(async (value) => {
            this.plugin.settings.excludedRootFiles = value
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Template heading lines")
      .setDesc("Comma-separated list of headings injected by your note template. Notes containing only these headings (and frontmatter) are treated as empty.")
      .addTextArea((text) =>
        text
          .setPlaceholder("## Notes, ## Links")
          .setValue(this.plugin.settings.templateHeadingLines.join(", "))
          .onChange(async (value) => {
            this.plugin.settings.templateHeadingLines = value
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Reap empty folders")
      .setDesc("When the last item is moved or deleted from a folder, trash the folder if it is completely empty. Finder .DS_Store alone still counts as empty; other hidden files do not.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.reapEmptyFolders)
          .onChange(async (value) => {
            this.plugin.settings.reapEmptyFolders = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Excluded empty folders")
      .setDesc("Comma-separated extra folder paths that should never be reaped even if empty (in addition to excluded folder prefixes).")
      .addTextArea((text) =>
        text
          .setPlaceholder("scratch/, personal/homelab/")
          .setValue((this.plugin.settings.excludedEmptyFolders || []).join(", "))
          .onChange(async (value) => {
            this.plugin.settings.excludedEmptyFolders = value
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean);
            await this.plugin.saveSettings();
          })
      );
  }
}

class ReaperPlugin extends Plugin {
  async onload() {
    console.log("[Reaper] Plugin loaded");

    await this.loadSettings();
    this.addSettingTab(new ReaperSettingTab(this.app, this));

    this.openPaths = this.getOpenPaths();
    this.pendingFolderPaths = new Set();
    this.folderReapTimer = null;
    this.folderReapRunning = false;

    this.registerEvent(
      this.app.workspace.on("layout-change", async () => {
        try {
          await this.onLayoutChange();
        } catch (err) {
          console.error("[Reaper] Unexpected error:", err);
        }
      })
    );

    this.registerEvent(
      this.app.vault.on("delete", (file) => {
        try {
          this.queueParentFolderForReap(file?.path);
        } catch (err) {
          console.error("[Reaper] Error queueing folder after delete:", err);
        }
      })
    );

    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        try {
          this.queueParentFolderForReap(oldPath);
        } catch (err) {
          console.error("[Reaper] Error queueing folder after rename:", err);
        }
      })
    );

    this.addCommand({
      id: "reap-empty-folders-now",
      name: "Reap empty folders now",
      callback: async () => {
        try {
          await this.scanAndReapEmptyFolders();
        } catch (err) {
          console.error("[Reaper] Error during ad-hoc empty folder scan:", err);
        }
      },
    });
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    if (!Array.isArray(this.settings.excludedEmptyFolders)) {
      this.settings.excludedEmptyFolders = [];
    }
    if (typeof this.settings.reapEmptyFolders !== "boolean") {
      this.settings.reapEmptyFolders = true;
    }
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  getOpenPaths() {
    return new Set(
      this.app.workspace.getLeavesOfType("markdown")
        .map((leaf) => leaf.view?.file?.path)
        .filter(Boolean)
    );
  }

  async onLayoutChange() {
    const nowOpen = this.getOpenPaths();
    const closed = [...this.openPaths].filter((p) => !nowOpen.has(p));
    this.openPaths = nowOpen;

    for (const closedPath of closed) {
      try {
        await this.maybeDeletePath(closedPath);
      } catch (err) {
        console.error("[Reaper] Error processing closed file, keeping:", closedPath, err);
      }
    }
  }

  async maybeDeletePath(filePath) {
    const file = this.app.vault.getAbstractFileByPath(filePath);
    if (!file) return;
    if (this.openPaths.has(filePath)) return;

    let content;
    try {
      content = await this.app.vault.read(file);
    } catch (err) {
      console.warn("[Reaper] Could not read file, keeping:", filePath, err);
      return;
    }

    if (!isDeletionCandidate(file, content, this.settings)) return;

    const fileToDelete = this.app.vault.getAbstractFileByPath(filePath);
    if (!fileToDelete) return;
    if (this.openPaths.has(filePath)) return;

    let contentAgain;
    try {
      contentAgain = await this.app.vault.read(fileToDelete);
    } catch (err) {
      console.warn("[Reaper] Could not re-read file before delete, keeping:", filePath, err);
      return;
    }
    if (!isDeletionCandidate(fileToDelete, contentAgain, this.settings)) return;

    console.log("[Reaper] Deleting empty note:", filePath);
    await this.app.vault.trash(fileToDelete, true);
    new Notice(`Reaped empty note: ${fileToDelete.name}`, 3000);
    this.queueParentFolderForReap(filePath);
  }

  queueParentFolderForReap(filePath) {
    if (!this.settings.reapEmptyFolders) return;
    if (!filePath) return;
    const parent = parentFolderPath(filePath);
    if (!parent) return;
    this.pendingFolderPaths.add(parent);
    this.scheduleFolderReap();
  }

  scheduleFolderReap() {
    if (this.folderReapTimer != null) {
      window.clearTimeout(this.folderReapTimer);
    }
    this.folderReapTimer = window.setTimeout(() => {
      this.folderReapTimer = null;
      this.flushPendingFolderReaps().catch((err) => {
        console.error("[Reaper] Error flushing pending folder reaps:", err);
      });
    }, FOLDER_REAP_DEBOUNCE_MS);
  }

  async flushPendingFolderReaps() {
    if (this.folderReapRunning) {
      this.scheduleFolderReap();
      return;
    }
    this.folderReapRunning = true;
    try {
      while (this.pendingFolderPaths.size > 0) {
        const paths = [...this.pendingFolderPaths];
        this.pendingFolderPaths.clear();
        paths.sort((a, b) => b.split("/").length - a.split("/").length || b.length - a.length);
        for (const folderPath of paths) {
          await this.maybeReapFolder(folderPath);
        }
      }
    } finally {
      this.folderReapRunning = false;
    }
  }

  collectAllFolders(root) {
    const folders = [];
    const walk = (folder) => {
      for (const child of folder.children || []) {
        if (child instanceof TFolder) {
          folders.push(child);
          walk(child);
        }
      }
    };
    walk(root);
    return folders;
  }

  async scanAndReapEmptyFolders() {
    if (!this.settings.reapEmptyFolders) return;
    const root = this.app.vault.getRoot();
    const folders = this.collectAllFolders(root);
    folders.sort((a, b) => b.path.split("/").length - a.path.split("/").length || b.path.length - a.path.length);
    for (const folder of folders) {
      await this.maybeReapFolder(folder.path);
    }
  }

  resolveFolderFullPath(folder) {
    return resolveSecureFolderFullPath({
      folderPath: folder?.path || "",
      adapter: this.app.vault.adapter,
      pathModule,
      fsApi: fs,
    });
  }

  isFolderCompletelyEmpty(folder) {
    if (!(folder instanceof TFolder)) return false;

    return isFolderCompletelyEmptyDecision({
      childrenLength: folder.children.length,
      fsAvailable: Boolean(fs && pathModule),
      fullPath: this.resolveFolderFullPath(folder),
      readdirSync: fs ? fs.readdirSync.bind(fs) : undefined,
    });
  }

  async maybeReapFolder(folderPath) {
    if (!this.settings.reapEmptyFolders) return;
    const normalized = (folderPath || "").replace(/^\/+|\/+$/g, "");
    if (!normalized) return;
    if (isFolderExcluded(normalized, this.settings)) return;

    const abstract = this.app.vault.getAbstractFileByPath(normalized);
    if (!(abstract instanceof TFolder)) return;
    if (!this.isFolderCompletelyEmpty(abstract)) return;

    const folderAgain = this.app.vault.getAbstractFileByPath(normalized);
    if (!(folderAgain instanceof TFolder)) return;
    if (!this.isFolderCompletelyEmpty(folderAgain)) return;

    console.log("[Reaper] Deleting empty folder:", normalized);
    await this.app.vault.trash(folderAgain, true);
    new Notice(`Reaped empty folder: ${folderAgain.name}`, 3000);

    const parent = parentFolderPath(normalized);
    if (parent) {
      this.pendingFolderPaths.add(parent);
      this.scheduleFolderReap();
    }
  }

  onunload() {
    if (this.folderReapTimer != null) {
      window.clearTimeout(this.folderReapTimer);
      this.folderReapTimer = null;
    }
    console.log("[Reaper] Plugin unloaded");
  }
}

module.exports = ReaperPlugin;
