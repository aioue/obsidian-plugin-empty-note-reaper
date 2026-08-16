import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  DEFAULT_SETTINGS,
  todayPrefix,
  isUnderExcludedPrefix,
  stripFrontmatter,
  isBodyEmpty,
  isDeletionCandidate,
  isFolderExcluded,
  parentFolderPath,
  isFolderCompletelyEmptyDecision,
  isFsDirectoryEmpty,
} = require("../safety.js");

function todayFile(overrides = {}) {
  const name = overrides.name || `${todayPrefix()}_Untitled.md`;
  return {
    extension: "md",
    name,
    path: overrides.path || name,
    stat: { ctime: overrides.ctime || Date.now() },
    ...overrides,
  };
}

function settings(overrides = {}) {
  return {
    ...DEFAULT_SETTINGS,
    excludedFolderPrefixes: [...DEFAULT_SETTINGS.excludedFolderPrefixes],
    excludedRootFiles: [...DEFAULT_SETTINGS.excludedRootFiles],
    templateHeadingLines: [...DEFAULT_SETTINGS.templateHeadingLines],
    excludedEmptyFolders: [...DEFAULT_SETTINGS.excludedEmptyFolders],
    ...overrides,
  };
}

describe("note deletion safety", () => {
  it("reaps today's empty note with only template headings", () => {
    const file = todayFile();
    const content = "---\ndate created: x\n---\n\n## Notes\n\n## Links\n";
    assert.equal(isDeletionCandidate(file, content, settings()), true);
  });

  it("keeps notes with real body content", () => {
    const file = todayFile();
    assert.equal(
      isDeletionCandidate(file, "---\n---\n\n## Notes\nhello\n", settings()),
      false
    );
  });

  it("keeps non-markdown files", () => {
    const file = todayFile({ extension: "png", name: "x.png", path: "x.png" });
    assert.equal(isDeletionCandidate(file, "", settings()), false);
  });

  it("keeps underscore-prefixed files", () => {
    const file = todayFile({ name: "_scratch.md", path: "_scratch.md" });
    assert.equal(isDeletionCandidate(file, "", settings()), false);
  });

  it("keeps excluded root files", () => {
    const file = todayFile({ name: "AGENTS.md", path: "AGENTS.md" });
    assert.equal(isDeletionCandidate(file, "", settings()), false);
  });

  it("does not treat nested AGENTS.md as an excluded root file", () => {
    const file = todayFile({
      name: `${todayPrefix()}_AGENTS.md`,
      path: `EI/${todayPrefix()}_AGENTS.md`,
    });
    // Same basename protection must not apply off-root; empty body → candidate.
    assert.equal(isDeletionCandidate(file, "", settings()), true);
  });

  it("keeps agents.md at vault root case-insensitively", () => {
    const file = todayFile({ name: "agents.md", path: "agents.md" });
    assert.equal(isDeletionCandidate(file, "", settings()), false);
  });

  it("keeps files under excluded folder prefixes", () => {
    const file = todayFile({ path: "templates/2026-01-01_x.md", name: "2026-01-01_x.md" });
    assert.equal(isDeletionCandidate(file, "", settings()), false);
  });

  it("keeps files under excluded prefixes case-insensitively", () => {
    const file = todayFile({ name: `${todayPrefix()}_x.md` });
    file.path = `Templates/${file.name}`;
    assert.equal(isDeletionCandidate(file, "", settings()), false);
    assert.equal(isFolderExcluded("TEMPLATES/foo", settings()), true);
  });

  it("keeps notes created on a previous day", () => {
    const yesterday = Date.now() - 48 * 60 * 60 * 1000;
    const file = todayFile({ ctime: yesterday });
    assert.equal(isDeletionCandidate(file, "", settings()), false);
  });

  it("keeps oversized content (read-failure guard)", () => {
    const file = todayFile();
    assert.equal(isDeletionCandidate(file, "x".repeat(2001), settings()), false);
  });

  it("keeps unclosed frontmatter (strip returns null)", () => {
    assert.equal(stripFrontmatter("---\nno close"), null);
    const file = todayFile();
    assert.equal(isDeletionCandidate(file, "---\nno close", settings()), false);
  });

  it("keeps notes without today's date prefix in filename", () => {
    const file = todayFile({ name: "2020-01-01_old-note.md", path: "2020-01-01_old-note.md" });
    const content = "---\n---\n\n## Notes\n\n## Links\n";
    assert.equal(isDeletionCandidate(file, content, settings()), false);
  });

  it("keeps notes touched today but dated yesterday in filename", () => {
    const file = todayFile({
      name: "2020-01-01_old-note.md",
      path: "ei/2020-01-01_old-note.md",
      ctime: Date.now(),
    });
    assert.equal(isDeletionCandidate(file, "", settings()), false);
  });

  it("does not treat prefix match as substring (personal-finance)", () => {
    const file = todayFile({ path: "personal-finance/note.md", name: `${todayPrefix()}_x.md` });
    file.path = `personal-finance/${file.name}`;
    const s = settings({ excludedFolderPrefixes: ["personal/"] });
    assert.equal(isDeletionCandidate(file, "", s), true);
    assert.equal(isFolderExcluded("personal-finance", s), false);
  });

  it("keeps notes under prefix without requiring trailing slash in settings", () => {
    const file = todayFile({ name: `${todayPrefix()}_x.md` });
    file.path = `templates/${file.name}`;
    const s = settings({ excludedFolderPrefixes: ["templates"] });
    assert.equal(isDeletionCandidate(file, "", s), false);
  });

  it("keeps non-string content", () => {
    const file = todayFile();
    assert.equal(isDeletionCandidate(file, null, settings()), false);
    assert.equal(isDeletionCandidate(file, undefined, settings()), false);
  });

  it("keeps notes with template-adjacent markdown noise", () => {
    const file = todayFile();
    assert.equal(isDeletionCandidate(file, "---\n---\n\n## Notes\n<!-- keep -->\n", settings()), false);
    assert.equal(isDeletionCandidate(file, "---\n---\n\n## Notes\n- [ ] task\n", settings()), false);
    assert.equal(isDeletionCandidate(file, "---\n---\n\n## Notes\n\u200B\n", settings()), false);
  });
});

describe("isBodyEmpty / stripFrontmatter", () => {
  it("treats blank lines and configured headings as empty", () => {
    assert.equal(isBodyEmpty("\n## Notes\n\n## Links\n", ["## Notes", "## Links"]), true);
  });

  it("treats headings case-insensitively", () => {
    assert.equal(isBodyEmpty("\n## notes\n\n## LINKS\n", ["## Notes", "## Links"]), true);
  });

  it("treats unknown headings as content", () => {
    assert.equal(isBodyEmpty("## Other\n", ["## Notes"]), false);
  });

  it("null body is not empty", () => {
    assert.equal(isBodyEmpty(null, []), false);
  });
});

describe("folder exclusion safety", () => {
  it("never reaps vault root", () => {
    assert.equal(isFolderExcluded("", settings()), true);
    assert.equal(isFolderExcluded("/", settings()), true);
  });

  it("excludes configured prefixes and their children", () => {
    assert.equal(isFolderExcluded("templates", settings()), true);
    assert.equal(isFolderExcluded("templates/foo", settings()), true);
    assert.equal(isFolderExcluded("Personal", settings()), false);
  });

  it("excludes extra empty-folder denylist paths", () => {
    const s = settings({ excludedEmptyFolders: ["scratch", "Personal/homelab"] });
    assert.equal(isFolderExcluded("scratch", s), true);
    assert.equal(isFolderExcluded("Personal/homelab/nested", s), true);
    assert.equal(isFolderExcluded("Personal", s), false);
  });

  it("excludes configured prefixes case-insensitively", () => {
    assert.equal(isFolderExcluded("Templates", settings()), true);
    assert.equal(isFolderExcluded("EXCALIDRAW/foo", settings()), true);
    assert.equal(isUnderExcludedPrefix("Personal/Homelab", "personal/homelab"), true);
  });

  it("isUnderExcludedPrefix uses segment boundaries", () => {
    assert.equal(isUnderExcludedPrefix("personal/foo", "personal/"), true);
    assert.equal(isUnderExcludedPrefix("personal-finance/foo", "personal/"), false);
    assert.equal(isUnderExcludedPrefix("templates", "templates/"), true);
    assert.equal(isUnderExcludedPrefix("templates-backup", "templates/"), false);
  });

  it("parentFolderPath handles nested and root files", () => {
    assert.equal(parentFolderPath("a/b/c.md"), "a/b");
    assert.equal(parentFolderPath("c.md"), "");
    assert.equal(parentFolderPath("/a/b/"), "a");
  });
});

describe("isFolderCompletelyEmptyDecision fail-safes", () => {
  it("keeps when Obsidian children are present", () => {
    assert.equal(
      isFolderCompletelyEmptyDecision({
        childrenLength: 1,
        fsAvailable: true,
        fullPath: "/tmp/x",
        readdirSync: () => [],
      }),
      false
    );
  });

  it("on mobile (no fs) keeps folder — cannot verify hidden entries", () => {
    assert.equal(
      isFolderCompletelyEmptyDecision({
        childrenLength: 0,
        fsAvailable: false,
        fullPath: null,
        readdirSync: undefined,
      }),
      false
    );
  });

  it("keeps when fs available but fullPath missing", () => {
    assert.equal(
      isFolderCompletelyEmptyDecision({
        childrenLength: 0,
        fsAvailable: true,
        fullPath: null,
        readdirSync: () => [],
      }),
      false
    );
  });

  it("keeps when readdirSync missing despite fsAvailable", () => {
    assert.equal(
      isFolderCompletelyEmptyDecision({
        childrenLength: 0,
        fsAvailable: true,
        fullPath: "/tmp/x",
        readdirSync: undefined,
      }),
      false
    );
  });

  it("keeps when readdirSync throws (permissions / IO)", () => {
    assert.equal(
      isFolderCompletelyEmptyDecision({
        childrenLength: 0,
        fsAvailable: true,
        fullPath: "/tmp/x",
        readdirSync: () => {
          throw Object.assign(new Error("EACCES"), { code: "EACCES" });
        },
      }),
      false
    );
  });

  it("keeps when readdirSync returns non-array", () => {
    assert.equal(
      isFolderCompletelyEmptyDecision({
        childrenLength: 0,
        fsAvailable: true,
        fullPath: "/tmp/x",
        readdirSync: () => "nope",
      }),
      false
    );
  });

  it("keeps when childrenLength is invalid", () => {
    assert.equal(
      isFolderCompletelyEmptyDecision({
        childrenLength: -1,
        fsAvailable: false,
      }),
      false
    );
  });

  it("reaps only when children empty and readdir empty", () => {
    assert.equal(
      isFolderCompletelyEmptyDecision({
        childrenLength: 0,
        fsAvailable: true,
        fullPath: "/tmp/x",
        readdirSync: () => [],
      }),
      true
    );
  });

  it("keeps when readdir reports AppleDouble or .git entries", () => {
    for (const entry of ["._note.md", ".git", "._.DS_Store"]) {
      assert.equal(
        isFolderCompletelyEmptyDecision({
          childrenLength: 0,
          fsAvailable: true,
          fullPath: "/tmp/x",
          readdirSync: () => [entry],
        }),
        false,
        `expected keep for ${entry}`
      );
    }
  });

  it("keeps when readdir lists a broken symlink name", () => {
    assert.equal(
      isFolderCompletelyEmptyDecision({
        childrenLength: 0,
        fsAvailable: true,
        fullPath: "/tmp/x",
        readdirSync: () => ["broken-link"],
      }),
      false
    );
  });
});

describe("filesystem emptiness (real temp dirs)", () => {
  /** @type {string} */
  let root;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "reaper-safety-"));
  });

  afterEach(() => {
    try {
      fs.chmodSync(root, 0o700);
    } catch (_) {
      /* ignore */
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("reaps a truly empty directory", () => {
    const dir = path.join(root, "empty");
    fs.mkdirSync(dir);
    assert.equal(isFsDirectoryEmpty(dir, fs), true);
  });

  it("keeps a directory with a visible file", () => {
    const dir = path.join(root, "visible");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "note.md"), "x");
    assert.equal(isFsDirectoryEmpty(dir, fs), false);
  });

  it("keeps a directory with only a hidden file", () => {
    const dir = path.join(root, "hidden");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, ".secret"), "x");
    assert.equal(isFsDirectoryEmpty(dir, fs), false);
  });

  it("reaps a directory with only .DS_Store", () => {
    const dir = path.join(root, "dsstore");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, ".DS_Store"), "");
    assert.equal(isFsDirectoryEmpty(dir, fs), true);
  });

  it("reaps when readdir reports only .DS_Store", () => {
    assert.equal(
      isFolderCompletelyEmptyDecision({
        childrenLength: 0,
        fsAvailable: true,
        fullPath: "/tmp/x",
        readdirSync: () => [".DS_Store"],
      }),
      true
    );
  });

  it("keeps a directory with a nested empty subdirectory", () => {
    const dir = path.join(root, "nested");
    fs.mkdirSync(path.join(dir, "child"), { recursive: true });
    assert.equal(isFsDirectoryEmpty(dir, fs), false);
  });

  it("keeps a directory with an unusual filename (spaces / unicode)", () => {
    const dir = path.join(root, "weird");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "café note (1).bin"), "x");
    assert.equal(isFsDirectoryEmpty(dir, fs), false);
  });

  it("keeps a directory containing a mode-000 file (still listed by readdir)", () => {
    const dir = path.join(root, "perm-file");
    fs.mkdirSync(dir);
    const file = path.join(dir, "locked.bin");
    fs.writeFileSync(file, "x");
    fs.chmodSync(file, 0o000);
    assert.equal(isFsDirectoryEmpty(dir, fs), false);
    fs.chmodSync(file, 0o600);
  });

  it("keeps when directory itself is unreadable (chmod 000)", () => {
    const dir = path.join(root, "unreadable");
    fs.mkdirSync(dir);
    fs.chmodSync(dir, 0o000);
    assert.equal(isFsDirectoryEmpty(dir, fs), false);
    fs.chmodSync(dir, 0o700);
  });

  it("keeps when path does not exist", () => {
    assert.equal(isFsDirectoryEmpty(path.join(root, "missing"), fs), false);
  });

  it("keeps when path is a file, not a directory", () => {
    const file = path.join(root, "not-a-dir");
    fs.writeFileSync(file, "x");
    assert.equal(isFsDirectoryEmpty(file, fs), false);
  });

  it("keeps when path is a symlink to a non-empty directory", () => {
    const target = path.join(root, "target");
    const link = path.join(root, "link");
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "a.txt"), "x");
    fs.symlinkSync(target, link);
    assert.equal(isFsDirectoryEmpty(link, fs), false);
  });

  it("reaps when path is a symlink to an empty directory", () => {
    const target = path.join(root, "empty-target");
    const link = path.join(root, "empty-link");
    fs.mkdirSync(target);
    fs.symlinkSync(target, link);
    assert.equal(isFsDirectoryEmpty(link, fs), true);
  });

  it("keeps a directory with only AppleDouble sidecar file", () => {
    const dir = path.join(root, "appledouble");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "._note.md"), "x");
    assert.equal(isFsDirectoryEmpty(dir, fs), false);
  });

  it("keeps a directory with only a .git folder entry", () => {
    const dir = path.join(root, "gitdir");
    fs.mkdirSync(dir);
    fs.mkdirSync(path.join(dir, ".git"));
    assert.equal(isFsDirectoryEmpty(dir, fs), false);
  });

  it("keeps a directory listing a broken symlink", () => {
    const dir = path.join(root, "broken-link");
    fs.mkdirSync(dir);
    fs.symlinkSync(path.join(dir, "missing-target"), path.join(dir, "broken-link"));
    assert.equal(isFsDirectoryEmpty(dir, fs), false);
  });

  it("combined decision: mobile fallback keeps despite Obsidian-empty", () => {
    const dir = path.join(root, "mobile-blind");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, ".hidden-only"), "x");
    assert.equal(
      isFolderCompletelyEmptyDecision({
        childrenLength: 0,
        fsAvailable: false,
        fullPath: dir,
        readdirSync: fs.readdirSync.bind(fs),
      }),
      false
    );
  });

  it("combined decision: Obsidian empty but FS hidden file present → keep", () => {
    const dir = path.join(root, "obsidian-blind");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, ".hidden-only"), "x");
    assert.equal(
      isFolderCompletelyEmptyDecision({
        childrenLength: 0,
        fsAvailable: true,
        fullPath: dir,
        readdirSync: fs.readdirSync.bind(fs),
      }),
      false
    );
  });

  it("combined decision: Obsidian empty and FS empty → reap", () => {
    const dir = path.join(root, "both-empty");
    fs.mkdirSync(dir);
    assert.equal(
      isFolderCompletelyEmptyDecision({
        childrenLength: 0,
        fsAvailable: true,
        fullPath: dir,
        readdirSync: fs.readdirSync.bind(fs),
      }),
      true
    );
  });
});
