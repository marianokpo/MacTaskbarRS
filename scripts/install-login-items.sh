#!/bin/zsh
# Optional: install the early-start LaunchDaemon and the user watchdog.
# Requires administrator privileges (sudo will prompt).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="/Applications/MacTaskbarRS.app"
BOOT_PLIST="/Library/LaunchDaemons/com.mariano.mactaskbar-rs-boot.plist"
DAEMON_DIR="/Library/Application Support/MacTaskbarRS"
AGENT_PLIST="$HOME/Library/LaunchAgents/com.mariano.mactaskbar-rs.plist"
AGENT_DIR="$HOME/Library/Application Support/MacTaskbarRS"
UID_NUM="$(id -u)"

if [[ ! -d "$APP" ]]; then
  echo "Install the app first: ./scripts/install.sh"
  exit 1
fi

echo "==> Installing boot helper (root)"
sudo mkdir -p "$DAEMON_DIR"
sudo chown root:wheel "$DAEMON_DIR"
sudo chmod 755 "$DAEMON_DIR"
sudo cp "$ROOT/scripts/start-at-login.sh" "$DAEMON_DIR/start-at-login.sh"
sudo chown root:wheel "$DAEMON_DIR/start-at-login.sh"
sudo chmod 755 "$DAEMON_DIR/start-at-login.sh"
sudo cp "$ROOT/scripts/com.mariano.mactaskbar-rs-boot.plist" "$BOOT_PLIST"
sudo chown root:wheel "$BOOT_PLIST"
sudo chmod 644 "$BOOT_PLIST"

sudo launchctl bootout system/com.mariano.mactaskbar-rs-boot 2>/dev/null || true
sudo launchctl bootstrap system "$BOOT_PLIST"
sudo launchctl enable system/com.mariano.mactaskbar-rs-boot

echo "==> Installing watchdog (user)"
mkdir -p "$AGENT_DIR" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cp "$ROOT/scripts/watchdog.sh" "$AGENT_DIR/watchdog.sh"
chmod 755 "$AGENT_DIR/watchdog.sh"
sed "s|__HOME__|$HOME|g" "$ROOT/scripts/com.mariano.mactaskbar-rs.plist" > "$AGENT_PLIST"
chmod 644 "$AGENT_PLIST"

launchctl bootout "gui/$UID_NUM/com.mariano.mactaskbar-rs" 2>/dev/null || true
launchctl bootstrap "gui/$UID_NUM" "$AGENT_PLIST"
launchctl enable "gui/$UID_NUM/com.mariano.mactaskbar-rs"

echo "Installed fast-start helper and watchdog."
echo "Boot log: /Library/Logs/MacTaskbarRS-boot.log"
echo "Watchdog logs: $HOME/Library/Logs/MacTaskbarRS.watchdog.*.log"
