#!/usr/bin/env bash
# Rebuild the deploy folder public/ from the game folder.
# After this, deploy with the Freebuff Sites tool using the-cell-dopamine-download/manifest.json.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
G="$ROOT/the-cell/game"
D="$ROOT/the-cell-dopamine-download"
P="$D/public"

[ -f "$G/dist/bundle.js" ] || { echo "missing $G/dist/bundle.js - run 'npm run build' in the-cell/game first"; exit 1; }
mkdir -p "$P"
for f in index.html package.json package-lock.json server.mjs README.md; do cp "$G/$f" "$P/$f"; done
if command -v rsync >/dev/null 2>&1; then
  for d in src vendor dist assets; do rsync -a --delete "$G/$d/" "$P/$d/"; done
else
  for d in src vendor dist assets; do rm -rf "$P/$d"; cp -R "$G/$d" "$P/$d"; done
fi
echo "public/ synced from the-cell/game ($(find "$P" -type f | wc -l) files, $(du -sh "$P" | cut -f1))."
echo "manifest: $D/manifest.json"
