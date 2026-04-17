# Empty Note Reaper

Silently deletes empty notes when you close them.

The intended use case is: you open a new note from a template, don't end up writing anything, and close it. The reaper cleans it up automatically without any confirmation prompts.

## How it works

Obsidian does not emit a `file-close` event. Instead the plugin hooks `layout-change` and diffs the set of currently open markdown leaves against the previously tracked set. Any path that disappears from the open set is treated as a candidate for deletion.

For each closed path, the plugin reads the file content and runs it through a series of checks. Every check must pass — if any check fails the file is kept untouched.

## Deletion criteria (all must be true)

| Check | Detail |
|---|---|
| Markdown file | `.md` extension only |
| Not in excluded folder | Configurable in settings (default: `templates/`, `Excalidraw/`, `attachments/`, `.obsidian/`) |
| Not `_`-prefixed | Files starting with `_` are kept |
| Not a known permanent root file | Configurable list of root filenames to never delete |
| Created today | `ctime` must be today's date — old notes you happen to close are never deleted |
| Content under 2 KB | Guards against a read failure returning an empty string |
| Empty body | After stripping YAML frontmatter, the remainder must contain only blank lines or template scaffold headings |
| File still exists at deletion time | Re-checked immediately before `vault.trash()` |
| File not re-opened | Re-checked after the async read |

Deletion uses `vault.trash(file, true)` — system trash, not permanent delete — so there is always a safety net.

## What "empty body" means

Template headings (configurable in settings, default: `## Notes`, `## Links`) are treated as empty content. A note containing only frontmatter and those headings with nothing written under them is considered empty.

Anything else in the body — a single word, a list item, a link — causes the file to be kept.

## Settings

Open **Settings → Empty Note Reaper** to configure:

- **Excluded folder prefixes** — folders whose notes are never deleted
- **Excluded root files** — specific filenames in the vault root that are never deleted
- **Template heading lines** — headings injected by your note template that should be treated as "empty" content

## Installation

This plugin is not on the community registry. Install manually:

1. Clone this repository:

   ```bash
   git clone https://github.com/aioue/obsidian-plugin-empty-note-reaper.git
   cd obsidian-plugin-empty-note-reaper
   ```

2. Copy the files into your vault's plugin folder:

   ```bash
   mkdir -p /path/to/your-vault/.obsidian/plugins/empty-note-reaper
   cp main.js manifest.json /path/to/your-vault/.obsidian/plugins/empty-note-reaper/
   ```

3. In Obsidian: **Settings → Community plugins → Enable → Empty Note Reaper**

There is no build step — `main.js` is plain CommonJS.

## Files

| File | Purpose |
|---|---|
| `main.js` | Plugin source (no build step — plain CommonJS) |
| `manifest.json` | Obsidian plugin manifest |
| `README.md` | This file |
