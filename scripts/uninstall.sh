#!/bin/zsh
# Remove MacTaskbarRS, its login helpers, logs and app support data.
set -euo pipefail

UID_NUM="$(id -u)"
AGENT_PLIST="$HOME/Library/LaunchAgents/com.mariano.mactaskbar-rs.plist"
BOOT_PLIST="/Library/LaunchDaemons/com.mariano.mactaskbar-rs-boot.plist"

echo "==> Stopping login helpers"
launchctl bootout "gui/$UID_NUM/com.mariano.mactaskbar-rs" 2>/dev/null || true
rm -f "$AGENT_PLIST"
rm -rf "$HOME/Library/Application Support/MacTaskbarRS"
rm -rf "$HOME/Library/Application Support/com.mariano.mactaskbar"

sudo launchctl bootout system/com.mariano.mactaskbar-rs-boot 2>/dev/null || true
sudo rm -f "$BOOT_PLIST"
sudo rm -rf "/Library/Application Support/MacTaskbarRS"
sudo rm -f /Library/Logs/MacTaskbarRS-boot*.log

echo "==> Stopping app and removing bundle"
/usr/bin/killall mac-taskbar-rs 2>/dev/null || true
rm -f "$HOME/Library/Logs/MacTaskbarRS"*.log
sudo rm -rf "/Applications/MacTaskbarRS.app"

echo "Uninstalled MacTaskbarRS (pinned apps, settings and Explorer session removed)."
echo "WebView localStorage (favourites, app gains, zoom) is kept under ~/Library/WebKit/com.mariano.mactaskbar."
echo "To remove it too: rm -rf \"$HOME/Library/WebKit/com.mariano.mactaskbar\""
