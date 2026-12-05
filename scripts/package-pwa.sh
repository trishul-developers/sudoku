#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
node scripts/generate-icons.mjs
VERSION="$(node -p 'require("./package.json").version')"
mkdir -p dist
ARCHIVE="dist/sudoku-pwa-v${VERSION}.zip"
rm -f "$ARCHIVE"
(
  cd www
  find . -type f | LC_ALL=C sort | zip -q -X "../${ARCHIVE}" -@
)
unzip -tqq "$ARCHIVE"
printf 'Created %s\n' "$ARCHIVE"
