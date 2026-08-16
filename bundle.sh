#!/usr/bin/env bash
# Bundle safety.js into a single main.js for Obsidian/BRAT (assets: main.js + manifest.json only).
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"
mkdir -p release
npx --yes esbuild main.js \
  --bundle \
  --external:obsidian \
  --platform=node \
  --format=cjs \
  --outfile=release/main.js
cp manifest.json release/manifest.json
echo "✓ Bundled release/main.js + release/manifest.json"
