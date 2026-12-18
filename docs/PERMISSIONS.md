# macOS permissions

Mac Taskbar RS is not sandboxed and runs locally. macOS still protects several capabilities through **Privacy & Security**. Grant only what you use.

## Quick reference

| Service | System Settings pane | Used by | Required for |
| --- | --- | --- | --- |
| `kTCCServiceAccessibility` | Privacy & Security → Accessibility | Rust (`AXIsProcessTrusted`, `lift_windows`, System Events) | Window lift; native Wi-Fi menu |
| `kTCCServiceAppleEvents` | Privacy & Security → Automation | `osascript` / System Events | Power actions; native Wi-Fi menu |
| `kTCCServiceScreenCapture` | Privacy & Security → Screen & System Audio Recording | `screencapture` thumbnails, `CGWindowList` titles | Window previews in the taskbar |
| `kTCCServiceAudioCapture` | Privacy & Security → Screen & System Audio Recording | `audio-mixer` | Per-app volume, mute and >100 % boost |
| Files and Folders | Privacy & Security → Files and Folders | Explorer | Reading Desktop, Documents, Downloads, removable/network volumes (one prompt per folder) |
| Full Disk Access | Privacy & Security → Full Disk Access | Explorer | Optional: browse everywhere without per-folder prompts |

> The taskbar and Explorer remain usable without Screen Recording or Full Disk Access. Without Accessibility, the Explorer still fits above the taskbar (Tauri), but other apps will not be lifted: the primary bar shows an amber **warning triangle** in the tray (click it to jump to this pane) and the native Wi-Fi menu falls back to the custom panel.

## Accessibility

Needed for:

- `lift_windows`: resizing/moving other apps on every display so their bottom edge stops above that display's taskbar.
- Clicking the native Wi-Fi menu bar item through System Events / CGEvent.
- Reading window titles in some configurations.

Enable:

1. **System Settings → Privacy & Security → Accessibility**.
2. Add or enable **MacTaskbarRS.app**.
3. Authenticate with Touch ID or password.
4. Restart the app.

If the switch is blue but the tray still shows the amber warning, the entry belongs to an older ad-hoc signature. Turn **MacTaskbarRS** off and on again (or remove it with **−** and re-add `/Applications/MacTaskbarRS.app` with **+**) and authenticate. To stop this from happening after every rebuild, run `./scripts/setup-signing-cert.sh` once; `build.sh` then signs with the stable `MacTaskbarRS Dev` identity automatically (see [BUILDING.md](BUILDING.md)).

## Automation (System Events)

The first time you use **Cerrar sesión**, **Reiniciar**, **Apagar** or the native Wi-Fi menu, macOS asks whether MacTaskbarRS may control **System Events**. Allow it. The usage string is declared in `Info.plist` (`NSAppleEventsUsageDescription`).

## Screen Recording

Used for the Dock-style window thumbnails shown when hovering an app on the taskbar. Thumbnails are captured by `/usr/sbin/screencapture` spawned from MacTaskbarRS, so macOS attributes the capture to this app; no separate helper asks for permission. Window titles come from Accessibility, so without Screen Recording the previews still show titles, icons and window actions, but with placeholder cards and an **Abrir Ajustes** shortcut instead of thumbnails.

Enable **MacTaskbarRS** in **Privacy & Security → Screen & System Audio Recording** and restart the app. If the switch is already blue but previews show the permission note, the entry belongs to an older ad-hoc signature: remove it with **−** and add `/Applications/MacTaskbarRS.app` again with **+** (with the stable `MacTaskbarRS Dev` identity the grant then survives rebuilds).

## System Audio Recording

Used by the Process Taps audio mixer in the volume panel.

- The first time you move a per-app slider or cross 100 % with boost, macOS asks **“MacTaskbarRS.app would like to record system audio”**.
- Allow it. The mixer preflights the permission with the private `TCCAccessPreflight`/`TCCAccessRequest` API and refuses to create a muting tap without permission.
- While taps are active, macOS shows its audio-recording indicator. Taps are destroyed when the app volume returns to 100 % and boost is 1.0, or when the app exits.
- If you deny the permission, the master output (0–100 %) and microphone still work; per-app volume and boost do not.

## Files and Folders

The Explorer runs as your user, without a sandbox, and uses normal POSIX file APIs. macOS still protects these locations with TCC and asks for them the first time the Explorer reads each one:

- **Desktop** (`~/Desktop`)
- **Documents** (`~/Documents`)
- **Downloads** (`~/Downloads`)
- **Removable volumes** (USB drives, SD cards…)
- **Network volumes** (SMB/AFP shares…)

The prompt includes the reason declared in `Info.plist` (`NSDesktopFolderUsageDescription`, `NSDocumentsFolderUsageDescription`, `NSDownloadsFolderUsageDescription`, `NSRemovableVolumesUsageDescription`, `NSNetworkVolumesUsageDescription`). Click **Permitir / Allow** once per folder. With the stable `MacTaskbarRS Dev` signing identity the grant is stored against the certificate requirement and survives app restarts, rebuilds with `./scripts/build.sh` and reinstalls with `./scripts/install.sh`.

The `~/Music`, `~/Movies` and `~/Pictures` folders are included because reading their contents can trigger the **Apple Music / media library** or **Photos** prompts when scanning a home directory, even if the user only asked to search by filename.

What the app does to avoid permission fatigue:

- **Recursive search from Home skips protected content folders.** `fs_search` does not descend into `~/Desktop`, `~/Documents`, `~/Downloads`, `~/Library`, `~/Movies`, `~/Music` or `~/Pictures` when they are children of the search root, so one search from Home cannot trigger a stack of folder, Photos or Apple Music TCC dialogs. Searching inside one of those folders directly still traverses it (and only needs that folder's grant).
- **Denied folders do not loop.** If a folder was denied, the Explorer pane shows *Sin permiso para acceder a “…”* with **Abrir Ajustes de Archivos** (opens Privacy & Security → Files and Folders) and **Reintentar**. The breadcrumb, tab title and sidebar keep the folder you tried to open so the message is not shown under the previous folder.
- **No silent retries.** A denied read is reported once; there is no background polling of protected folders. Quick Look and the preview pane/thumbnails only read the file you explicitly select, using the folder access already granted for the current view.
- **Optional Full Disk Access.** If you prefer no per-folder prompts at all, enable **MacTaskbarRS** in *System Settings → Privacy & Security → Full Disk Access*. This is broader than what the Explorer needs; per-folder grants are enough for normal use.

### If the prompt appears again

1. Check which certificate signed the running app:

   ```sh
   codesign -d -r- /Applications/MacTaskbarRS.app
   # designated => identifier "com.mariano.mactaskbar" and certificate root = H"…"
   ```

   If it is ad-hoc (`cdhash` only), run `./scripts/setup-signing-cert.sh` once and rebuild/install with `./scripts/install.sh`.
2. In **System Settings → Privacy & Security → Files and Folders**, find **MacTaskbarRS** and check that the folder switch is on. If it is on but still prompts, the entry may belong to an old ad-hoc signature: remove it with **−** and add `/Applications/MacTaskbarRS.app` again with **+**, or reset it:

   ```sh
   tccutil reset SystemPolicyDesktopFolder com.mariano.mactaskbar
   tccutil reset SystemPolicyDocumentsFolder com.mariano.mactaskbar
   tccutil reset SystemPolicyDownloadsFolder com.mariano.mactaskbar
   ```

   The next access asks once; allow it and the grant persists with the stable identity.
3. Make sure the app is launched from `/Applications/MacTaskbarRS.app` (or `dist/MacTaskbarRS.app` consistently), not from a copy with a different signature.

## Why permissions can reset after rebuilding

TCC identifies apps by their **code signature requirement**. An ad-hoc signature (`codesign --sign -`) changes on every build, so macOS treats each build as a different app and may re-prompt. This project avoids that by signing with the local **`MacTaskbarRS Dev`** certificate stored in `~/Library/Keychains/mactaskbar-signing.keychain-db`; `build.sh` selects it automatically when present, and `install.sh` never re-signs the bundle. Options on another machine or for distribution:

1. Run `./scripts/setup-signing-cert.sh` once to create the stable local identity (recommended for development and personal use).
2. Sign with a **Developer ID Application** certificate so TCC grants survive version updates signed with the same identity.
3. For distribution, notarize the Developer ID build (see [BUILDING.md](BUILDING.md)).

## Removing permissions

To reset the app’s TCC state during development:

```sh
tccutil reset Accessibility com.mariano.mactaskbar
tccutil reset ScreenCapture com.mariano.mactaskbar
tccutil reset AudioCapture com.mariano.mactaskbar
tccutil reset SystemPolicyDesktopFolder com.mariano.mactaskbar
tccutil reset SystemPolicyDocumentsFolder com.mariano.mactaskbar
tccutil reset SystemPolicyDownloadsFolder com.mariano.mactaskbar
```

For a full reset, remove the app from each Privacy & Security list, or use `tccutil reset All com.mariano.mactaskbar` (careful: this removes all TCC grants for the bundle).

## Root helper

`scripts/install-login-items.sh` optionally installs:

- `/Library/LaunchDaemons/com.mariano.mactaskbar-rs-boot.plist` — waits for the console user and launches the app at login, bypassing macOS’s ~60 s login-item delay.
- `~/Library/LaunchAgents/com.mariano.mactaskbar-rs.plist` — a user watchdog every 10 s.

The daemon runs a small shell script as root; review [scripts/start-at-login.sh](../scripts/start-at-login.sh) before installing. Uninstall instructions are in the main README and `scripts/uninstall.sh`.
