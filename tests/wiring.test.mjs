import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  DEFAULT_SETTINGS,
  parentFolderPath,
  resolveSecureFolderFullPath,
  isFolderCompletelyEmptyDecision,
  folderReapDecision,
  isDeletionCandidate,
  todayPrefix,
} = require("../safety.js");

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

/**
 * Minimal stand-in for ReaperPlugin folder-reap wiring without loading Obsidian.
 */
function createWiringHarness({ vaultRoot, settings: s }) {
  const trashed = [];
  const pending = new Set();

  const adapter = {
    getBasePath: () => vaultRoot,
    getFullPath: (rel) => (rel ? path.join(vaultRoot, rel) : vaultRoot),
  };

  function resolve(folderPath) {
    return resolveSecureFolderFullPath({
      folderPath,
      adapter,
      pathModule: path,
      fsApi: fs,
    });
  }

  function isEmpty(folderAbstract) {
    return isFolderCompletelyEmptyDecision({
      childrenLength: folderAbstract.childrenLength,
      fsAvailable: true,
      fullPath: resolve(folderAbstract.path),
      readdirSync: fs.readdirSync.bind(fs),
    });
  }

  function queueParent(filePath) {
    if (!s.reapEmptyFolders) return;
    const parent = parentFolderPath(filePath);
    if (parent) pending.add(parent);
  }

  function maybeReap(folderPath) {
    const abs = path.join(vaultRoot, folderPath);
    let childrenLength = 0;
    let exists = false;
    try {
      const entries = fs.readdirSync(abs);
      exists = true;
      // Simulate Obsidian index: ignore .DS_Store (Obsidian typically doesn't list it)
      childrenLength = entries.filter((e) => e !== ".DS_Store").length;
    } catch {
      exists = false;
    }

    const folderAbstract = exists
      ? { __isFolder: true, path: folderPath, childrenLength }
      : null;

    const decision = folderReapDecision({
      folderPath,
      settings: s,
      folderAbstract,
      isEmpty,
    });

    if (decision === "reap") {
      trashed.push(folderPath);
      // Simulate trash by removing the directory
      fs.rmSync(abs, { recursive: true, force: true });
      const parent = parentFolderPath(folderPath);
      if (parent) pending.add(parent);
    }
    return decision;
  }

  function flush() {
    while (pending.size > 0) {
      const paths = [...pending];
      pending.clear();
      paths.sort((a, b) => b.split("/").length - a.split("/").length || b.length - a.length);
      for (const p of paths) maybeReap(p);
    }
  }

  return { adapter, resolve, queueParent, maybeReap, flush, trashed, pending };
}

describe("resolveSecureFolderFullPath wiring", () => {
  let vaultRoot;
  let outside;

  beforeEach(() => {
    vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), "reaper-vault-"));
    outside = fs.mkdtempSync(path.join(os.tmpdir(), "reaper-outside-"));
  });

  afterEach(() => {
    fs.rmSync(vaultRoot, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it("resolves a folder inside the vault via getFullPath", () => {
    const rel = "Personal/tmp";
    fs.mkdirSync(path.join(vaultRoot, rel), { recursive: true });
    const adapter = {
      getBasePath: () => vaultRoot,
      getFullPath: (p) => path.join(vaultRoot, p),
    };
    const resolved = resolveSecureFolderFullPath({
      folderPath: rel,
      adapter,
      pathModule: path,
      fsApi: fs,
    });
    assert.equal(resolved, fs.realpathSync(path.join(vaultRoot, rel)));
  });

  it("rejects paths that escape the vault via ..", () => {
    const adapter = {
      getBasePath: () => vaultRoot,
      getFullPath: () => path.join(vaultRoot, "..", path.basename(outside)),
    };
    // Point escape at sibling temp dir if join works; otherwise invent outside path
    const escapeTarget = outside;
    const badAdapter = {
      getBasePath: () => vaultRoot,
      getFullPath: () => escapeTarget,
    };
    const resolved = resolveSecureFolderFullPath({
      folderPath: "evil",
      adapter: badAdapter,
      pathModule: path,
      fsApi: fs,
    });
    assert.equal(resolved, null);
  });

  it("rejects when realpath fails (missing folder)", () => {
    const adapter = {
      getBasePath: () => vaultRoot,
      getFullPath: (p) => path.join(vaultRoot, p),
    };
    const resolved = resolveSecureFolderFullPath({
      folderPath: "does-not-exist",
      adapter,
      pathModule: path,
      fsApi: fs,
    });
    assert.equal(resolved, null);
  });

  it("rejects when fsApi/realpath unavailable", () => {
    const adapter = {
      getBasePath: () => vaultRoot,
      getFullPath: (p) => path.join(vaultRoot, p),
    };
    assert.equal(
      resolveSecureFolderFullPath({
        folderPath: "",
        adapter,
        pathModule: path,
        fsApi: null,
      }),
      null
    );
  });

  it("follows symlink only if target stays inside vault", () => {
    const inside = path.join(vaultRoot, "inside");
    fs.mkdirSync(inside);
    const link = path.join(vaultRoot, "link");
    fs.symlinkSync(inside, link);

    const adapter = {
      getBasePath: () => vaultRoot,
      getFullPath: (p) => path.join(vaultRoot, p),
    };
    assert.equal(
      resolveSecureFolderFullPath({
        folderPath: "link",
        adapter,
        pathModule: path,
        fsApi: fs,
      }),
      fs.realpathSync(inside)
    );

    const outsideLink = path.join(vaultRoot, "escape");
    fs.symlinkSync(outside, outsideLink);
    assert.equal(
      resolveSecureFolderFullPath({
        folderPath: "escape",
        adapter,
        pathModule: path,
        fsApi: fs,
      }),
      null
    );
  });
});

describe("folder reap wiring harness", () => {
  let vaultRoot;
  let harness;

  beforeEach(() => {
    vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), "reaper-wire-"));
    harness = createWiringHarness({ vaultRoot, settings: settings() });
  });

  afterEach(() => {
    fs.rmSync(vaultRoot, { recursive: true, force: true });
  });

  it("reaps parent after last visible file removed when only .DS_Store remains", () => {
    const folder = "job";
    fs.mkdirSync(path.join(vaultRoot, folder), { recursive: true });
    const note = path.join(vaultRoot, folder, "note.md");
    fs.writeFileSync(note, "x");
    fs.writeFileSync(path.join(vaultRoot, folder, ".DS_Store"), "");

    fs.rmSync(note);
    harness.queueParent(`${folder}/note.md`);
    harness.flush();

    assert.deepEqual(harness.trashed, [folder]);
    assert.equal(fs.existsSync(path.join(vaultRoot, folder)), false);
  });

  it("keeps parent when a hidden non-DS_Store file remains", () => {
    const folder = "keep-me";
    fs.mkdirSync(path.join(vaultRoot, folder));
    fs.writeFileSync(path.join(vaultRoot, folder, ".secret"), "x");
    harness.queueParent(`${folder}/gone.md`);
    harness.flush();
    assert.deepEqual(harness.trashed, []);
    assert.equal(fs.existsSync(path.join(vaultRoot, folder)), true);
  });

  it("skips excluded prefixes even if empty", () => {
    const folder = "templates/emptyish";
    fs.mkdirSync(path.join(vaultRoot, folder), { recursive: true });
    harness.queueParent(`${folder}/x.md`);
    harness.flush();
    assert.deepEqual(harness.trashed, []);
  });

  it("walks up nested empty ancestors", () => {
    const leaf = "a/b/c";
    fs.mkdirSync(path.join(vaultRoot, leaf), { recursive: true });
    harness.queueParent(`${leaf}/gone.md`);
    harness.flush();
    assert.ok(harness.trashed.includes("a/b/c"));
    assert.ok(harness.trashed.includes("a/b"));
    assert.ok(harness.trashed.includes("a"));
  });
});

describe("note candidate vs root exclusion wiring", () => {
  it("nested AGENTS-named dated note can still be a candidate", () => {
    const name = `${todayPrefix()}_x.md`;
    const file = {
      extension: "md",
      name,
      path: `EI/${name}`,
      stat: { ctime: Date.now() },
    };
    // Ensure AGENTS exclusion is not applied off-root by using AGENTS basename in settings only
    assert.equal(isDeletionCandidate(file, "", settings()), true);
  });
});
