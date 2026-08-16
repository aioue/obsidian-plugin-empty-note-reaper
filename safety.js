/*
 * Pure deletion-safety helpers for Reaper.
 * Kept free of Obsidian APIs so Node can unit-test keep-vs-reap decisions.
 *
 * Fail-safe rule: if uncertain, keep (do not reap).
 */

"use strict";

const DEFAULT_SETTINGS = {
  excludedFolderPrefixes: ["templates/", "Excalidraw/", "attachments/", ".obsidian/"],
  excludedRootFiles: ["AGENTS.md", "Intro.md", "shortcuts.md", "sortspec.md.md", "obsidian-mods.md", "_scratch.md"],
  templateHeadingLines: ["## Notes", "## Links"],
  reapEmptyFolders: true,
  excludedEmptyFolders: [],
};

/** Filesystem entries that do not count as "content" for empty-folder checks. */
const IGNORABLE_FS_ENTRIES = new Set([".DS_Store"]);

function todayPrefix(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function normalizeVaultPath(rawPath) {
  return (rawPath || "").replace(/^\/+|\/+$/g, "");
}

/** Case-folded vault-relative path for comparisons only (never for FS I/O). */
function normalizeForCompare(rawPath) {
  return normalizeVaultPath(rawPath).toLowerCase();
}

function excludedPrefixPattern(prefix) {
  const trimmed = normalizeForCompare(prefix);
  if (!trimmed) return null;
  return trimmed;
}

/**
 * Path-segment boundary match (case-insensitive):
 * prefix "personal" must not match "personal-finance/…".
 */
function isUnderExcludedPrefix(itemPath, prefix) {
  const base = excludedPrefixPattern(prefix);
  if (!base) return false;
  const normalized = normalizeForCompare(itemPath);
  return normalized === base || normalized.startsWith(base + "/");
}

/** True only for files in the vault root (no directory component). */
function isVaultRootFile(file) {
  if (!file || typeof file.path !== "string" || typeof file.name !== "string") return false;
  const normalized = normalizeVaultPath(file.path);
  return normalized === file.name || !normalized.includes("/");
}

function isExcludedRootFile(file, settings) {
  if (!isVaultRootFile(file)) return false;
  const name = file.name.toLowerCase();
  return (settings.excludedRootFiles || []).some((f) => String(f).toLowerCase() === name);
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

  const headingSet = new Set((templateHeadings || []).map((h) => h.trim().toLowerCase()));
  const lines = body.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (headingSet.has(trimmed.toLowerCase())) continue;
    return false;
  }
  return true;
}

function isDeletionCandidate(file, content, settings, now = new Date()) {
  if (!file || file.extension !== "md") return false;

  for (const prefix of settings.excludedFolderPrefixes) {
    if (isUnderExcludedPrefix(file.path, prefix)) return false;
  }

  const today = todayPrefix(now);
  if (!file.name.startsWith(today + "_")) return false;

  if (file.name.startsWith("_")) return false;

  if (isExcludedRootFile(file, settings)) return false;

  const fileDate = new Date(file.stat.ctime);
  const fileDatePrefix = [
    fileDate.getFullYear(),
    String(fileDate.getMonth() + 1).padStart(2, "0"),
    String(fileDate.getDate()).padStart(2, "0"),
  ].join("-");
  if (fileDatePrefix !== todayPrefix(now)) return false;

  if (typeof content !== "string") return false;
  if (content.length > 2000) return false;

  const body = stripFrontmatter(content);
  if (!isBodyEmpty(body, settings.templateHeadingLines)) return false;

  return true;
}

function isFolderExcluded(folderPath, settings) {
  const normalized = normalizeVaultPath(folderPath);
  if (!normalized) return true;
  for (const prefix of settings.excludedFolderPrefixes) {
    if (isUnderExcludedPrefix(normalized, prefix)) return true;
  }
  for (const raw of settings.excludedEmptyFolders || []) {
    if (isUnderExcludedPrefix(normalized, raw)) return true;
  }
  return false;
}

function parentFolderPath(filePath) {
  const normalized = normalizeVaultPath(filePath);
  const idx = normalized.lastIndexOf("/");
  if (idx === -1) return "";
  return normalized.slice(0, idx);
}

function isIgnorableFsEntry(name) {
  return IGNORABLE_FS_ENTRIES.has(name);
}

function meaningfulFsEntries(entries) {
  if (!Array.isArray(entries)) return null;
  return entries.filter((name) => !isIgnorableFsEntry(name));
}

/**
 * Resolve a vault-relative folder to an absolute path that is verified to
 * lie under the vault base (realpath). Returns null on any uncertainty.
 */
function resolveSecureFolderFullPath({ folderPath, adapter, pathModule, fsApi }) {
  if (!adapter || !pathModule) return null;

  let candidate = null;
  if (typeof adapter.getFullPath === "function") {
    try {
      candidate = adapter.getFullPath(folderPath || "");
    } catch (_) {
      candidate = null;
    }
  }

  if (!candidate && typeof adapter.getBasePath === "function") {
    try {
      const basePath = adapter.getBasePath();
      if (!basePath) return null;
      candidate = folderPath ? pathModule.join(basePath, folderPath) : basePath;
    } catch (_) {
      return null;
    }
  }

  if (!candidate || typeof candidate !== "string") return null;

  // Without realpath we cannot prove the path is inside the vault.
  if (!fsApi || typeof fsApi.realpathSync !== "function") return null;
  if (typeof adapter.getBasePath !== "function") return null;

  try {
    const baseReal = fsApi.realpathSync(adapter.getBasePath());
    const fullReal = fsApi.realpathSync(candidate);
    // "" when candidate === base (vault root) is fine; ".." means escape.
    const rel = pathModule.relative(baseReal, fullReal);
    if (rel.startsWith("..") || pathModule.isAbsolute(rel)) return null;
    return fullReal;
  } catch (_) {
    return null;
  }
}

/**
 * Decide whether a folder is safe to reap based on Obsidian children + filesystem.
 *
 * Fail-safe: any uncertainty returns false (keep).
 * `.DS_Store` alone is treated as empty (Finder metadata).
 */
function isFolderCompletelyEmptyDecision({
  childrenLength,
  fsAvailable,
  fullPath,
  readdirSync,
}) {
  if (typeof childrenLength !== "number" || childrenLength < 0) return false;
  if (childrenLength !== 0) return false;

  // Mobile / no Node fs: cannot verify hidden entries — keep the folder.
  if (!fsAvailable) return false;

  if (!fullPath || typeof fullPath !== "string") return false;
  if (typeof readdirSync !== "function") return false;

  try {
    const entries = readdirSync(fullPath);
    const meaningful = meaningfulFsEntries(entries);
    if (meaningful === null) return false;
    return meaningful.length === 0;
  } catch (_) {
    return false;
  }
}

function isFsDirectoryEmpty(fullPath, fsApi) {
  return isFolderCompletelyEmptyDecision({
    childrenLength: 0,
    fsAvailable: Boolean(fsApi && typeof fsApi.readdirSync === "function"),
    fullPath,
    readdirSync: fsApi ? fsApi.readdirSync.bind(fsApi) : undefined,
  });
}

/**
 * Pure decision used by maybeReapFolder wiring (testable without Obsidian).
 * @returns {"skip"|"keep"|"reap"}
 */
function folderReapDecision({ folderPath, settings, folderAbstract, isEmpty }) {
  if (!settings?.reapEmptyFolders) return "skip";
  const normalized = normalizeVaultPath(folderPath);
  if (!normalized) return "skip";
  if (isFolderExcluded(normalized, settings)) return "skip";
  if (!folderAbstract || folderAbstract.__isFolder !== true) return "keep";
  if (!isEmpty(folderAbstract)) return "keep";
  return "reap";
}

module.exports = {
  DEFAULT_SETTINGS,
  IGNORABLE_FS_ENTRIES,
  todayPrefix,
  normalizeVaultPath,
  normalizeForCompare,
  isUnderExcludedPrefix,
  isVaultRootFile,
  isExcludedRootFile,
  stripFrontmatter,
  isBodyEmpty,
  isDeletionCandidate,
  isFolderExcluded,
  parentFolderPath,
  isIgnorableFsEntry,
  meaningfulFsEntries,
  resolveSecureFolderFullPath,
  isFolderCompletelyEmptyDecision,
  isFsDirectoryEmpty,
  folderReapDecision,
};
