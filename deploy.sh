#!/usr/bin/env bash
set -e

DEST="/Users/tom/notes/notes/.obsidian/plugins/empty-note-reaper"
mkdir -p "$DEST"
cp main.js manifest.json "$DEST/"
touch "$DEST/.hotreload"
echo "✓ Deployed to $DEST"
