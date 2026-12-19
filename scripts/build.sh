#!/bin/zsh
# Build MacTaskbarRS.app into dist/.
# FREE LOCAL BUILD: no paid Apple Developer account is required. This script uses
# the local self-signed "MacTaskbarRS Dev" certificate when available (run
# ./scripts/setup-signing-cert.sh once) and falls back to ad-hoc signing.
# See scripts/install.sh, package.sh and dmg.sh for the complete free flow.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

echo "==> Compiling Swift helpers"
xcrun swiftc -O -o scripts/audio-apps scripts/audio-apps.swift
xcrun swiftc -O -o scripts/audio-mixer scripts/audio-mixer.swift
xcrun swiftc -O -o scripts/window-bridge scripts/window-bridge.swift

echo "==> Building Rust/Tauri release"
cargo build --release --manifest-path src-tauri/Cargo.toml

APP="$ROOT/dist/MacTaskbarRS.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$ROOT/src-tauri/target/release/mac-taskbar-rs" "$APP/Contents/MacOS/mac-taskbar-rs"
cp "$ROOT/scripts/audio-apps" "$ROOT/scripts/audio-mixer" "$ROOT/scripts/window-bridge" "$APP/Contents/Resources/"
cp "$ROOT/ui/icons/explorer-dock.png" "$APP/Contents/Resources/explorer-dock.png"
chmod 755 "$APP/Contents/MacOS/mac-taskbar-rs" "$APP/Contents/Resources/audio-apps" "$APP/Contents/Resources/audio-mixer" "$APP/Contents/Resources/window-bridge"

# Build the .icns from the iconset if the template does not include one yet.
if [[ ! -f "$APP/Contents/Resources/icon.icns" && -d "$ROOT/dist/icon.iconset" ]]; then
  echo "==> Building app icon"
  /usr/bin/iconutil -c icns "$ROOT/dist/icon.iconset" -o "$APP/Contents/Resources/icon.icns"
fi

# Keep the bundle version in sync with Cargo.toml so Info.plist never drifts.
VERSION=$(awk -F'"' '/^version = /{print $2; exit}' "$ROOT/src-tauri/Cargo.toml")
if [[ -n "$VERSION" && -f "$APP/Contents/Info.plist" ]]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$APP/Contents/Info.plist"
  # CFBundleName is what macOS renders as the live application-menu title when
  # the Explorer opens as a Regular app; keep it distinct from Mac Taskbar RS.
  /usr/libexec/PlistBuddy -c "Set :CFBundleName Explorador" "$APP/Contents/Info.plist"
fi

# File-access usage descriptions shown by macOS in the one-time TCC prompts
# for protected folders. Keep them in the bundle on every build so the dialog
# explains why the Explorer needs the folder and the grant matches this app.
plist_set_string() {
  local key="$1" value="$2" plist="$APP/Contents/Info.plist"
  if /usr/libexec/PlistBuddy -c "Print :$key" "$plist" >/dev/null 2>&1; then
    /usr/libexec/PlistBuddy -c "Set :$key $value" "$plist"
  else
    /usr/libexec/PlistBuddy -c "Add :$key string $value" "$plist"
  fi
}
plist_set_string NSDesktopFolderUsageDescription "Mac Taskbar RS accede al Escritorio para listar, buscar, previsualizar y gestionar tus archivos desde el Explorador."
plist_set_string NSDocumentsFolderUsageDescription "Mac Taskbar RS accede a Documentos para listar, buscar, previsualizar y gestionar tus archivos desde el Explorador."
plist_set_string NSDownloadsFolderUsageDescription "Mac Taskbar RS accede a Descargas para listar, buscar, previsualizar y gestionar tus archivos desde el Explorador."
plist_set_string NSRemovableVolumesUsageDescription "Mac Taskbar RS accede a volúmenes extraíbles para mostrar tus archivos en el Explorador."
plist_set_string NSNetworkVolumesUsageDescription "Mac Taskbar RS accede a volúmenes de red para mostrar tus archivos en el Explorador."

# Use a stable signing identity so TCC grants survive rebuilds. Resolution order:
# MACTASKBAR_SIGN_IDENTITY env var, the local "MacTaskbarRS Dev" certificate
# stored in the dedicated signing keychain (unlocked here with its own known
# password, so codesign never shows a keychain dialog), or ad-hoc.
DEDICATED_KEYCHAIN="$HOME/Library/Keychains/mactaskbar-signing.keychain-db"
DEDICATED_PASSWORD="${MACTASKBAR_KEYCHAIN_PASSWORD:-mactaskbar-signing}"
if [[ -z "${MACTASKBAR_SIGN_IDENTITY:-}" ]]; then
  if [[ -f "$DEDICATED_KEYCHAIN" ]] && /usr/bin/security find-identity -p codesigning "$DEDICATED_KEYCHAIN" 2>/dev/null | grep -q '"MacTaskbarRS Dev"'; then
    SIGN_IDENTITY="MacTaskbarRS Dev"
  elif /usr/bin/security find-identity -p codesigning 2>/dev/null | grep -q '"MacTaskbarRS Dev"'; then
    SIGN_IDENTITY="MacTaskbarRS Dev"
  else
    SIGN_IDENTITY="-"
  fi
else
  SIGN_IDENTITY="$MACTASKBAR_SIGN_IDENTITY"
fi

ORIGINAL_KEYCHAINS=()
RESTORE_KEYCHAINS=0
if [[ "$SIGN_IDENTITY" != "-" && -f "$DEDICATED_KEYCHAIN" ]]; then
  /usr/bin/security unlock-keychain -p "$DEDICATED_PASSWORD" "$DEDICATED_KEYCHAIN" >/dev/null 2>&1 || true
  while IFS= read -r line; do
    if [[ -n "$line" ]]; then
      ORIGINAL_KEYCHAINS+=("$line")
    fi
  done < <(/usr/bin/security list-keychains -d user | /usr/bin/sed -e 's/^[[:space:]]*//' -e 's/"//g')
  if [[ ${#ORIGINAL_KEYCHAINS[@]} -gt 0 ]]; then
    /usr/bin/security list-keychains -d user -s "$DEDICATED_KEYCHAIN" "${ORIGINAL_KEYCHAINS[@]}"
    RESTORE_KEYCHAINS=1
  fi
fi

if [[ "$SIGN_IDENTITY" == "-" ]]; then
  echo "==> Signing (ad-hoc; TCC grants reset on every rebuild)"
else
  echo "==> Signing with identity: $SIGN_IDENTITY"
fi
set +e
/usr/bin/codesign --force --deep --sign "$SIGN_IDENTITY" "$APP"
SIGN_STATUS=$?
set -e

# Always restore the user's keychain search list, even if signing failed.
if [[ "$RESTORE_KEYCHAINS" == "1" ]]; then
  /usr/bin/security list-keychains -d user -s "${ORIGINAL_KEYCHAINS[@]}"
fi
if [[ $SIGN_STATUS -ne 0 ]]; then
  echo "codesign failed ($SIGN_STATUS)" >&2
  exit $SIGN_STATUS
fi
/usr/bin/codesign --verify --deep --strict "$APP"

echo "Built: $APP"
