#!/bin/zsh
# Build and package MacTaskbarRS.app as a zip for distribution.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$ROOT/scripts/build.sh"

VERSION=$(awk -F'"' '/^version = /{print $2; exit}' "$ROOT/src-tauri/Cargo.toml")
OUT="$ROOT/dist/MacTaskbarRS-$VERSION.zip"
rm -f "$OUT"
/usr/bin/ditto -c -k --keepParent "$ROOT/dist/MacTaskbarRS.app" "$OUT"

echo "Package: $OUT"
/usr/bin/du -h "$OUT"
