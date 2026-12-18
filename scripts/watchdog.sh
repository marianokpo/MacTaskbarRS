#!/bin/zsh
# LaunchAgent watchdog: relaunch MacTaskbarRS if it is not running.
# It never creates a second instance because it checks for the process first.

if ! /usr/bin/pgrep -x mac-taskbar-rs >/dev/null 2>&1; then
  /usr/bin/open -a /Applications/MacTaskbarRS.app
fi
