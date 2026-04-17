/*
 * Empty Note Reaper — Obsidian Plugin
 *
 * Deletes empty dated notes silently when closed.
 * Every check must pass for a file to be deleted — if in doubt, keep it.
 */

const { Plugin, PluginSettingTab, Setting } = require("obsidian");

const DEFAULT_SETTINGS = {
  excludedFolderPrefixes: ["templates/", "Excalidraw/", "attachments/", ".obsidian/"],
  excludedRootFiles: ["AGENTS.md", "Intro.md", "shortcuts.md", "sortspec.md.md", "obsidian-mods.md", "_scratch.md"],
  templateHeadingLines: ["## Notes", "## Links"],
};

function todayPrefix() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function stripFrontmatter(content) {
  const trimmed = content.trimStart();
  if (!trimmed.startsWith("---")) return content;
  const rest = trimmed.slice(3);
  const closeIdx = rest.indexOf("\n---");
  if (closeIdx === -1) return null;
  return rest.slice(closeIdx + 4);
}

function isBodyEmpty(body, templateHeadings) {
  if (body === null) return false;

  const headingSet = new Set(templateHeadings);
  const lines = body.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (headingSet.has(trimmed)) continue;
    return false;
  }
  return true;
}

function isDeletionCandidate(file, content, settings) {
  if (file.extension !== "md") return false;

  const filePath = file.path;
  for (const prefix of settings.excludedFolderPrefixes) {
    if (filePath.startsWith(prefix)) return false;
  }

  if (file.name.startsWith("_")) return false;

  const excludedSet = new Set(settings.excludedRootFiles);
  if (excludedSet.has(file.name)) return false;

  const fileDate = new Date(file.stat.ctime);
  const fileDatePrefix = [
    fileDate.getFullYear(),
    String(fileDate.getMonth() + 1).padStart(2, "0"),
    String(fileDate.getDate()).padStart(2, "0"),
  ].join("-");
  if (fileDatePrefix !== todayPrefix()) return false;

  if (typeof content !== "string") return false;
  if (content.length > 2000) return false;

  const body = stripFrontmatter(content);
  if (!isBodyEmpty(body, settings.templateHeadingLines)) return false;

  return true;
}

class EmptyNoteReaperSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Empty Note Reaper" });

    new Setting(containerEl)
      .setName("Excluded folder prefixes")
      .setDesc("Comma-separated list of folder prefixes. Notes inside these folders are never deleted.")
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
  }
}

class EmptyNoteReaperPlugin extends Plugin {
  async onload() {
    console.log("[EmptyNoteReaper] Plugin loaded");

    await this.loadSettings();
    this.addSettingTab(new EmptyNoteReaperSettingTab(this.app, this));

    this.openPaths = this.getOpenPaths();

    this.registerEvent(
      this.app.workspace.on("layout-change", async () => {
        try {
          await this.onLayoutChange();
        } catch (err) {
          console.error("[EmptyNoteReaper] Unexpected error:", err);
        }
      })
    );
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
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
        console.error("[EmptyNoteReaper] Error processing closed file, keeping:", closedPath, err);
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
      console.warn("[EmptyNoteReaper] Could not read file, keeping:", filePath, err);
      return;
    }

    if (!isDeletionCandidate(file, content, this.settings)) return;

    const fileToDelete = this.app.vault.getAbstractFileByPath(filePath);
    if (!fileToDelete) return;
    if (this.openPaths.has(filePath)) return;

    console.log("[EmptyNoteReaper] Deleting empty note:", filePath);
    await this.app.vault.trash(fileToDelete, true);
  }

  onunload() {
    console.log("[EmptyNoteReaper] Plugin unloaded");
  }
}

module.exports = EmptyNoteReaperPlugin;
