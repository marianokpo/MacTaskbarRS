# Building, signing and releasing

## Requirements

- macOS 14.2+ (Apple Silicon or Intel)
- Xcode Command Line Tools:
  ```sh
  xcode-select --install
  ```
- Rust stable:
  ```sh
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
  source "$HOME/.cargo/env"
  ```
- The xterm.js assets are vendored in `ui/vendor/`; no Node.js is required.

## Scripts

| Script | Purpose |
| --- | --- |
| `scripts/build.sh` | Compile Swift helpers, build Rust release, stamp the version and folder usage descriptions, assemble and sign `dist/MacTaskbarRS.app` with `MacTaskbarRS Dev` when available (ad-hoc fallback) |
| `scripts/install.sh` | Build, copy the signed bundle to `/Applications`, verify its signature and restart the app |
| `scripts/package.sh` | Build and create `dist/MacTaskbarRS-<version>.zip` |
| `scripts/dmg.sh` | Build and create `dist/MacTaskbarRS-<version>.dmg` (staging with Applications symlink + `LEEME - Permisos.txt`, verification mount, optional DMG sign/notarize; see [DMG.md](DMG.md)) |
| `scripts/setup-signing-cert.sh` | One-time: create the local `MacTaskbarRS Dev` code-signing certificate so TCC grants survive rebuilds |
| `scripts/install-login-items.sh` | Install the optional root LaunchDaemon (fast start) and user watchdog; needs admin |
| `scripts/uninstall.sh` | Remove the app, caches, Application Support data and login helpers |

```sh
./scripts/build.sh       # build the app bundle
./scripts/install.sh     # install into /Applications and restart
./scripts/package.sh     # create a distributable zip
./scripts/dmg.sh         # create a distributable DMG (see DMG.md)
```

## Manual build

1. Compile the Swift helpers:

   ```sh
   xcrun swiftc -O -o scripts/audio-apps scripts/audio-apps.swift
   xcrun swiftc -O -o scripts/audio-mixer scripts/audio-mixer.swift
   ```

2. Build the Rust/Tauri binary:

   ```sh
   cd src-tauri
   cargo build --release
   ```

3. Assemble the app bundle from the template in `dist/MacTaskbarRS.app`:

   ```sh
   cd ..
   APP=dist/MacTaskbarRS.app
   cp src-tauri/target/release/mac-taskbar-rs "$APP/Contents/MacOS/mac-taskbar-rs"
   mkdir -p "$APP/Contents/Resources"
   cp scripts/audio-apps scripts/audio-mixer "$APP/Contents/Resources/"
   chmod 755 "$APP/Contents/Resources/audio-apps" "$APP/Contents/Resources/audio-mixer"
   codesign --force --deep --sign - "$APP"
   ```

4. Install:

   ```sh
   rm -rf /Applications/MacTaskbarRS.app
   cp -R dist/MacTaskbarRS.app /Applications/
   open -a /Applications/MacTaskbarRS.app
   ```

## Key files

| File | Why it matters |
| --- | --- |
| `src-tauri/tauri.conf.json` | Window sizes/positions, `titleBarStyle: "Overlay"` for Explorer, `assetProtocol` for thumbnails |
| `src-tauri/capabilities/default.json` | ACL for `core:event:listen`/`unlisten` used by the terminal |
| `scripts/entitlements.plist` | Hardened Runtime entitlements for Developer ID builds (audio input + Apple Events; no sandbox) |
| `dist/MacTaskbarRS.app/Contents/Info.plist` | Usage descriptions for Accessibility, Automation, System Audio Recording and protected folders/volumes (Desktop, Documents, Downloads, removable/network); bundle version; `CFBundleName = Explorador` (native Explorer menu-bar title) with `CFBundleDisplayName = Mac Taskbar RS`. `build.sh` keeps the folder descriptions, bundle name and version in sync |
| `ui/vendor/` | xterm.js, FitAddon and CSS |
| `scripts/audio-*.swift` | Native CoreAudio helpers embedded in `Contents/Resources` |

## Info.plist usage descriptions

The template already includes:

- `NSAppleEventsUsageDescription` — System Events for power actions and the Wi-Fi menu.
- `NSAccessibilityUsageDescription` — moving or resizing other apps' windows so they stay above the taskbar on every display.
- `NSAudioCaptureUsageDescription` — Process Taps for per-app volume and boost.

If you change the copy, update `dist/MacTaskbarRS.app/Contents/Info.plist` and re-sign.

## Versioning

Update the same version in:

- `src-tauri/Cargo.toml` (`version`)
- `src-tauri/tauri.conf.json` (`version`)
- `dist/MacTaskbarRS.app/Contents/Info.plist` (`CFBundleShortVersionString` is stamped automatically by `scripts/build.sh` from `src-tauri/Cargo.toml`)
- `CHANGELOG.md`

## Stable local signing (keep TCC grants between rebuilds)

> **Free local build — no paid Apple account needed.** `scripts/build.sh`, `install.sh`, `package.sh` and `dmg.sh` work entirely with the free local `MacTaskbarRS Dev` certificate (or ad-hoc fallback). The current `v0.6.5` DMG is signed this way and is **not** Developer ID/notarized; other Macs may show the Gatekeeper warning (right-click → Open). Developer ID signing + notarization is optional and only needed to distribute a warning-free public DMG; see [DMG.md](DMG.md).


Ad-hoc signatures identify the app by its `cdhash`, so every rebuild looks like a new app to macOS TCC while System Settings still shows the old entry enabled. To keep Accessibility, Screen Recording and audio permissions across local rebuilds, sign with a stable certificate stored in a **dedicated keychain** whose password is known to the build scripts:

```sh
# One-time: creates ~/Library/Keychains/mactaskbar-signing.keychain-db with a
# self-signed "MacTaskbarRS Dev" code-signing certificate, trusts it for code
# signing and imports it with unrestricted ACLs.
./scripts/setup-signing-cert.sh

# Afterwards every ./scripts/build.sh, ./scripts/install.sh and ./scripts/package.sh
# unlocks that keychain itself and signs without any macOS password dialog.
./scripts/install.sh
```

Resolution order in `scripts/build.sh`: `MACTASKBAR_SIGN_IDENTITY` env var → `MacTaskbarRS Dev` in the dedicated keychain → login keychain → ad-hoc. The keychain password defaults to `mactaskbar-signing` and can be overridden with `MACTASKBAR_KEYCHAIN_PASSWORD`. With a certificate, the designated requirement is `identifier "com.mariano.mactaskbar" and certificate root = H"…"`, independent of the binary hash, so TCC grants survive rebuilds. `scripts/install.sh` does not re-sign the copied bundle.

If you create a **new** certificate (first run of `setup-signing-cert.sh` on another Mac), macOS treats the app as new: enable it once in **Accessibility** and **Screen & System Audio Recording** (remove the old entry with **−** and re-add `/Applications/MacTaskbarRS.app` with **+** if an older entry stays toggled on), then restart the app. Reusing the same certificate keeps existing grants.

Note: a self-signed certificate is fine for local development, but Gatekeeper (`spctl`) rejects it for apps distributed outside your machine. Use a Developer ID for releases.

## Signing with a Developer ID (recommended for distribution)

Ad-hoc signing resets TCC permissions on every rebuild. For releases, sign with a Developer ID Application certificate and notarize:

```sh
APP=dist/MacTaskbarRS.app

# 1. Sign nested code first, then the app, with hardened runtime
codesign --force --options runtime --timestamp \
  --sign "Developer ID Application: Your Name (TEAMID)" \
  "$APP/Contents/Resources/audio-apps"
codesign --force --options runtime --timestamp \
  --sign "Developer ID Application: Your Name (TEAMID)" \
  "$APP/Contents/Resources/audio-mixer"
codesign --force --options runtime --timestamp \
  --sign "Developer ID Application: Your Name (TEAMID)" \
  "$APP"

# 2. Verify
codesign --verify --deep --strict --verbose=2 "$APP"
spctl --assess --type execute -vv "$APP"

# 3. Notarize
ditto -c -k --keepParent "$APP" dist/MacTaskbarRS.zip
xcrun notarytool submit dist/MacTaskbarRS.zip \
  --keychain-profile "AC_PASSWORD" --wait
xcrun stapler staple "$APP"
```

Notes:

- The app is not sandboxed; no App Sandbox entitlement is required for local distribution.
- With a stable Developer ID, TCC grants (Accessibility, Audio Capture, Files & Folders) persist across updates signed by the same team.
- If you plan to publish on the Mac App Store, additional sandboxing and entitlement work is required; this project targets direct distribution.

## Release checklist

- [ ] `cargo build --release` succeeds without new warnings.
- [ ] `./scripts/build.sh` updates helpers and bundle.
- [ ] Explorer fits above the taskbar when maximised (manual check).
- [ ] Start menu, volume mixer and Explorer smoke-tested.
- [ ] `CHANGELOG.md` updated and versions bumped.
- [ ] `./scripts/package.sh` creates the zip.
- [ ] Screenshots in `docs/screenshots/` are current.
- [ ] README/README.es build instructions match the release.
- [ ] (Distribution) Developer ID signature, notarization and stapling verified.

## TCC troubleshooting after a rebuild

If Accessibility, System Audio Recording or Files & Folders stop working after rebuilding:

1. Open **System Settings → Privacy & Security**.
2. Remove **MacTaskbarRS** from the relevant list with **−**.
3. Add `/Applications/MacTaskbarRS.app` again with **+** (or re-toggle).
4. Authenticate with Touch ID / password and restart the app.

See [PERMISSIONS.md](PERMISSIONS.md) for the full list.

## Publishing a GitHub release

The repository uses a two-branch Git flow: `main` holds tagged release commits, `development` integrates changes, and feature/fix PRs target `development` (see [CONTRIBUTING.md](../CONTRIBUTING.md) for the full flow).

1. Update the version in `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, update `CHANGELOG.md`, and optionally add `docs/releases/vX.Y.Z.md` for the release body.
2. Open `release/vX.Y.Z` from `development`, merge it into `main`, and push `main` plus an annotated tag:
   ```sh
   git switch main
   git merge --no-ff release/v0.6.5
   git tag -a v0.6.5 -m "Mac Taskbar RS 0.6.5"
   git push origin main
   git push origin v0.6.5
   ```
3. Pushing a `v*` tag triggers `.github/workflows/release.yml`:
   - runs `cargo test --release`;
   - builds `dist/MacTaskbarRS-<version>.zip` and `.dmg` (+ `.sha256`);
   - generates release notes from `docs/releases/v<tag>.md` or extracts the matching `CHANGELOG.md` section via `scripts/release-notes.sh`;
   - creates the GitHub Release with `gh release create`, attaching the DMG, DMG checksum and ZIP.
   GitHub automatically attaches the source archives (`Source code (zip)` / `tar.gz`) for the tag.
4. Merge `main` back into `development` and push it.

CI (`.github/workflows/build.yml`) runs tests + builds ZIP/DMG on pushes and PRs for `main` and `development`.

### Signing notes for releases

- GitHub-hosted runners have no local `MacTaskbarRS Dev` certificate, so the workflow builds an ad-hoc signed DMG suitable for testing/internal releases. Gatekeeper on other Macs will require right-click → Open.
- For a public release, build/sign with a **Developer ID Application** certificate + `scripts/entitlements.plist`, notarize and staple the DMG (`MACTASKBAR_DMG_SIGN_IDENTITY`, `MACTASKBAR_NOTARY_PROFILE`; see [DMG.md](DMG.md)), then attach that notarized DMG to the release. Maintainers can also configure signing/notarization secrets on a private runner.
- Never commit certificates, keychains, notarization credentials, `dist/*.zip`, `dist/*.dmg` or generated binaries; `.gitignore` covers build outputs.
- Release checklist screenshots live in `docs/screenshots/` and are referenced by `README.md`/`README.es.md`.
