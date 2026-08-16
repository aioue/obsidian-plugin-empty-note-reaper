#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="/Users/tom/notes/notes/.obsidian/plugins/reaper"

bash "$SCRIPT_DIR/bundle.sh"
mkdir -p "$DEST"
cp "$SCRIPT_DIR/release/main.js" "$SCRIPT_DIR/release/manifest.json" "$DEST/"
# BRAT/Obsidian ship a single main.js — remove leftover split module if present
rm -f "$DEST/safety.js"
touch "$DEST/.hotreload"
echo "✓ Deployed to $DEST"
