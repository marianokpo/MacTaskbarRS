#!/bin/zsh
# LaunchDaemon helper: wait for a graphical login and start MacTaskbarRS as
# that user. This bypasses the ~60 s delay macOS applies to login items.
# The daemon exits after a successful launch and runs again on next boot.

LOG="/Library/Logs/MacTaskbarRS-boot.log"
APP="/Applications/MacTaskbarRS.app"

echo "$(/bin/date '+%Y-%m-%d %H:%M:%S') waiting for login" >> "$LOG"

while true; do
  user=$(/usr/bin/stat -f%Su /dev/console 2>/dev/null)
  if [[ -n "$user" && "$user" != "loginwindow" && "$user" != "root" ]]; then
    uid=$(/usr/bin/id -u "$user")
    echo "$(/bin/date '+%Y-%m-%d %H:%M:%S') launching for $user ($uid)" >> "$LOG"
    /bin/sleep 1

    for attempt in 1 2 3 4 5; do
      /bin/launchctl asuser "$uid" /usr/bin/open -a "$APP" >> "$LOG" 2>&1
      /bin/sleep 2
      if /usr/bin/pgrep -x mac-taskbar-rs >/dev/null 2>&1; then
        echo "$(/bin/date '+%Y-%m-%d %H:%M:%S') app running (attempt $attempt)" >> "$LOG"
        exit 0
      fi
    done

    echo "$(/bin/date '+%Y-%m-%d %H:%M:%S') app did not start after retries" >> "$LOG"
    exit 1
  fi
  /bin/sleep 0.5
done
