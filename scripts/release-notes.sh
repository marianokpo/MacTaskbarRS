#!/bin/zsh
# Print GitHub Release notes for a version/tag.
# Usage: scripts/release-notes.sh <version> [tag]
# Prefers docs/releases/<tag>.md; otherwise extracts the matching section from
# CHANGELOG.md. GitHub automatically provides the "Source code" archives.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${1:?usage: release-notes.sh <version> [tag]}"
TAG="${2:-v$VERSION}"

if [[ -f "$ROOT/docs/releases/$TAG.md" ]]; then
  cat "$ROOT/docs/releases/$TAG.md"
  exit 0
fi

python3 - "$ROOT" "$VERSION" <<'PY'
import re
import sys

root, version = sys.argv[1], sys.argv[2]
with open(f"{root}/CHANGELOG.md", encoding="utf-8") as handle:
    changelog = handle.read()

match = re.search(
    rf"^## \[{re.escape(version)}\][^\n]*\n.*?(?=^## \[|\Z)",
    changelog,
    flags=re.MULTILINE | re.DOTALL,
)
if not match:
    sys.exit(f"CHANGELOG.md has no section for version {version}")

print(f"# Mac Taskbar RS {version}\n")
print(match.group(0).strip())
print("\n---")
print("**Install:** download the DMG, drag `MacTaskbarRS.app` to Applications and grant the requested permissions (Accessibility, Screen & System Audio Recording, Automation, Files and Folders).")
print("Details: [docs/DMG.md](docs/DMG.md) · [docs/PERMISSIONS.md](docs/PERMISSIONS.md) · [CHANGELOG.md](CHANGELOG.md)")
print("Source code archives are attached automatically by GitHub for this tag.")
PY
