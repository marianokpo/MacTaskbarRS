#!/bin/zsh
# Build and install MacTaskbarRS.app into /Applications, then restart it.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/dist/MacTaskbarRS.app"
DEST="/Applications/MacTaskbarRS.app"

"$ROOT/scripts/build.sh"

echo "==> Installing to $DEST"
if [[ -w "/Applications" ]]; then
  rm -rf "$DEST"
  cp -R "$APP" "$DEST"
else
  sudo rm -rf "$DEST"
  sudo cp -R "$APP" "$DEST"
fi

# The bundle is already signed by build.sh; re-signing here would invalidate
# TCC grants even when a stable signing identity is used.
/usr/bin/codesign --verify --deep --strict "$DEST"

echo "==> Restarting"
/usr/bin/killall mac-taskbar-rs 2>/dev/null || true
/bin/sleep 1
/usr/bin/open -a "$DEST"

echo "Installed: $DEST"
echo "Tip: grant Accessibility and System Audio Recording in System Settings > Privacy & Security."
