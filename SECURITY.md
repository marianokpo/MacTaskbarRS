# Security policy

## Reporting a vulnerability

Please **do not** open a public issue for security-sensitive reports. Contact the maintainer privately (email or a private GitHub security advisory) with:

- macOS version and Mac model.
- Steps to reproduce.
- Impact (files, audio, permissions, etc.).
- Any relevant logs, without personal data.

You should receive an acknowledgement within a few days. Please allow time for a fix before public disclosure.

## Scope and threat model

Mac Taskbar RS is a local, non-sandboxed accessory app. It:

- has no network server, telemetry or remote code loading;
- executes file operations as the logged-in user;
- runs a real `zsh` in the Explorer terminal (`portable-pty`);
- uses Accessibility/System Events to lift windows and open the native Wi-Fi menu;
- uses Core Audio Process Taps and a private TCC preflight/request for per-app audio;
- optionally installs a root LaunchDaemon that only waits for the console user and launches the app.

Security-relevant areas:

- `src-tauri/src/explorer.rs` — path handling, recursive copy/move, Trash deletion, PTY.
- `scripts/audio-mixer.swift` — private TCC calls and Process Taps.
- `scripts/start-at-login.sh` and the LaunchDaemon plist.
- `src-tauri/tauri.conf.json` — asset protocol scope and CSP.

## Hardening recommendations

- Sign releases with a Developer ID and notarize them.
- Restrict `assetProtocol.scope` if you don’t need arbitrary local thumbnails.
- Review the optional root helper before installing it; uninstall it with `scripts/uninstall.sh`.
- Grant only the permissions you use (see `docs/PERMISSIONS.md`).


## Security/QA review (2026-12-18, v0.6.4)

Reviewed backend commands, children processes, Tauri configuration/capabilities, WebView DOM sinks and packaging/signing scripts.

- **Fixed — `fs_copy_path` input validation.** It accepted any UTF-8 string and piped it to `pbcopy`; it now calls `require_absolute` (absolute, non-empty, NUL-free path), matching the other path commands. Regression test added.
- **Fixed — `fs_compress` special files.** Top-level FIFOs/sockets/devices could be passed to `zip`; only regular files, directories and symlinks are accepted now.
- **Fixed — `fs_extract` entry cap.** Archives with more than 50,000 entries are rejected before `ditto` runs (basic zip-bomb guard). Names are still validated against traversal/absolute paths and symlink entries are rejected via `zipinfo -l`.
- **Hardened — `item_icon` cache.** Cache bounded to 4,096 entries; input must be an absolute, NUL-free path; served read-only from the persistent bridge.
- **Verified**:
  - `fs_copy`/`fs_move` self-nesting and broken-symlink handling (existing tests); `fs_delete` uses `NSFileManager.trashItemAtURL`; symlinks are copied as links, never followed.
  - `fs_open_with` requires absolute existing targets and an absolute existing `.app` directory; `open` is spawned with argument vectors, never a shell. `fs_pick_app` cancellation and `.app` output validation reviewed.
  - `fs_thumbnail` kills `qlmanage` after 1.8 s and cleans its temp cache; `fs_preview_text` reads at most 500 KB of regular files and reports binary content; `qlmanage`/`screencapture`/`ditto`/`zip`/`zipinfo`/`osascript`/`open`/`pbcopy` are all spawned with argument arrays.
  - CSP is strict (`script-src 'self'`, no frames/objects, explicit IPC/asset origins); no inline event handlers, `eval`, remote URLs or dynamic HTML from filenames; innerHTML only emits fixed SVG/icon markup, dynamic strings use `textContent`.
  - Power scripts and Wi-Fi actions use fixed AppleScripts/argument arrays; SSID/password validated; `open_path` restricts to absolute paths or `x-apple.systempreferences:`.
  - Native menu events emit only fixed `explorer:*` action identifiers to the `explorer` window; `on_menu_event` ignores unknown IDs.
  - Build/install scripts sign with the stable `MacTaskbarRS Dev` certificate when present; `install.sh` verifies the signature and never re-signs the copied bundle, preserving TCC grants.
- **Residual risks / distribution notes**:
  - `assetProtocol.scope` remains `["**"]` because the Explorer previews user-selected images anywhere on disk; XSS is mitigated by CSP and textContent-only rendering. Restricting scope would limit image previews outside approved roots.
  - ZIP extraction has an entry-count guard but no total uncompressed-size guard; very large archives can still exhaust disk when intentionally extracted by the user.
  - The optional root LaunchDaemon and login watchdog are separate scripts and are not part of the DMG; reviewer should inspect before running `install-login-items.sh`.
  - Self-signed `MacTaskbarRS Dev` builds only pass Gatekeeper locally; public DMGs require Developer ID signing with hardened runtime + entitlements (`scripts/entitlements.plist`) and notarization (`docs/DMG.md`).
  - TCC grants are tied to the certificate requirement; switching from `MacTaskbarRS Dev` to Developer ID requires granting permissions once more.

## Preview pane and native menu (2026-12-18, v0.6.0)

- **Text preview** (`fs_preview_text`) requires an absolute path to a regular file, reads at most 500 KB (160 KB by default) and reports binary files instead of exposing control characters; output is inserted with `textContent` (no HTML injection).
- **Quick Look thumbnails** (`fs_thumbnail`) validate the same absolute path and cache PNGs under the system temp directory keyed by path, size and mtime; `qlmanage -t` runs on a blocking worker. Paths are passed as separate arguments, never through a shell.
- **Native menu events** only emit fixed `explorer:*` action identifiers to the `explorer` window; no user-controlled strings are executed. `Menu` uses predefined About/Hide/Quit/Fullscreen by the toolkit.
- **Activation policy / menu bar**: `objc2-app-kit` is used only for `NSApplication::sharedApplication` + `activateIgnoringOtherApps(true)` via a direct dependency; no new TCC permissions are requested by the menu or preview features.

## File access and permissions (2026-12-18, v0.5.0)

- **“Abrir con…” validation**: `fs_open_with` requires non-empty, absolute, existing target paths (no NUL bytes) and an absolute existing `.app` directory bundle; it calls `/usr/bin/open -a <app>` with an argument vector (never a shell). `fs_pick_app` runs `osascript` `choose application` off the UI thread and only accepts an absolute `.app` path from stdout; cancellation returns `None`. The frontend also accepts a typed absolute `.app` path only after the same backend validation.
- **TCC prompts**: `Info.plist` declares usage descriptions for Desktop, Documents, Downloads, removable volumes and network volumes. The app relies on macOS TCC for protected folders instead of disabling protections; granting **Full Disk Access** remains an explicit user decision in System Settings.
- **No prompt amplification**: recursive search started above the home folder does not descend into `~/Desktop`, `~/Documents`, `~/Downloads`, `~/Library`, `~/Movies`, `~/Music` or `~/Pictures` (the latter media folders can trigger Photos or Apple Music library prompts while merely scanning filenames); denied-folder errors show a button to System Settings → Privacy & Security → Files and Folders and a retry action rather than retrying in a loop.
- **Stable identity**: TCC grants are tied to the code requirement. `build.sh`/`install.sh` preserve the `MacTaskbarRS Dev` certificate root (`identifier "com.mariano.mactaskbar" and certificate root = H"…"`) and never re-sign the installed bundle, so grants survive rebuilds; the designated requirement is documented in `docs/PERMISSIONS.md`.

## Explorer copy/cut/paste follow-up (2026-12-17, v0.3.4)

- **Dangling-symlink overwrite risk.** `unique_target`/`fs_rename` used `Path::exists()`, which follows symlinks and returns false for broken links, so a pasted or renamed file could reuse that name and write through the link. Fixed with `symlink_metadata`-based `path_taken()`; tests cover copying a file into a folder containing a broken symlink.
- **Copy/move into itself.** Copying or moving a directory into itself or a descendant is now rejected by comparing canonicalized paths (`dest_canon.starts_with(src_canon)`), preventing unbounded recursion or data loss in the copy+delete fallback. The destination must be an existing directory.
- **Cut + paste in the same folder.** Was renaming the item to "nombre 2" because `unique_target` ran before the same-parent check; now it is a clean no-op.
- **Special files and symlinks.** `copy_recursive` accepts only regular files, directories and symlinks (recreated as symlinks, never followed) and errors on FIFOs/sockets/devices. Cross-volume moves remove a symlink source as a link (`symlink_metadata`), never via its target.
- **Clipboard path.** `fs_copy_path` passes the path to `/usr/bin/pbcopy` through stdin (no shell, no argv injection) and now checks the exit status. File clipboard cut/copy is in-memory state; paste calls `fs_copy`/`fs_move`, which validates everything above. Drag & drop only accepts internal drag paths (`state.dragPaths`); external dropped text/files are ignored by the UI.
- **Known limitation:** file names that are not valid UTF-8 are shown lossily in the WebView (Tauri IPC uses UTF-8 strings), so operations on such names may fail; no privilege boundary is crossed.

## Security review (2026-12-17, v0.3.3)

Scope: `src-tauri/src/main.rs`, `src-tauri/src/explorer.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, all `ui/*.js`/`ui/*.html`, `scripts/*.swift` and the login/install/uninstall shell scripts.

Findings and resolutions:

- **No Content Security Policy** (`csp: null`). Fixed: a restrictive CSP is now set in `tauri.conf.json`; only local scripts run, frames/objects are blocked, and Tauri IPC plus the asset protocol are explicitly whitelisted. Inline styles remain allowed because the UI sets CSS custom properties and `xterm.js` uses inline styles.
- **DOM injection surface.** Every `innerHTML` use in the UI was reviewed: it only injects static SVG/icon markup; all dynamic values (file names, window titles, app names, SSIDs, error text, properties) are written with `textContent`/`value`/`title`. SVG thumbnails are loaded through `<img>`, where scripts cannot execute. No `eval`, `new Function`, `document.write` or third-party remote content exists.
- **Unmaintained Trash crate.** Replaced with native `NSFileManager.trashItemAtURL` (`objc2`), which moves items to the user's Trash without invoking external helpers.
- **External commands and path handling.** All `Command::new` call sites pass argument vectors (never a shell). Inputs are now validated: Explorer file commands require absolute, NUL-free paths and refuse `/`; `open_path` accepts only absolute paths or `x-apple.systempreferences:` links; `fs_open`/`fs_reveal`/`fs_quicklook` reject relative or option-like paths; `wifi_connect` rejects option-like SSIDs; `activate_app` rejects NUL/option-like arguments; `force_quit_app` never signals PID ≤ 1. `copy_recursive` copies symlinks as symlinks (`symlink_metadata`) instead of following them.
- **IPC surface.** `withGlobalTauri` exposes only the commands registered in `main.rs`/`explorer.rs`; no Tauri fs/shell/http plugins are enabled. The most powerful commands are the embedded terminal (`pty_start`) and file operations, which intentionally run with the logged-in user's privileges; the CSP and `textContent`-only rendering are the primary defenses against a compromised WebView reaching them.
- **Asset protocol scope** remains `["**"]` because the Explorer previews images anywhere the user can browse; files are only requested as images after an image-extension check. Restricting it further would limit Explorer thumbnails outside the chosen roots.
- **Temporary preview files** live in the per-user temporary directory under `mactaskbar-rs-previews/` and are deleted after capture.
- **Privileged helpers.** `start-at-login.sh` is copied to `/Library/Application Support/MacTaskbarRS/` as `root:wheel 755` inside a `root:wheel 755` directory and receives its user id from `stat /dev/console`; it only runs `launchctl asuser <uid> open -a /Applications/MacTaskbarRS.app`. The user LaunchAgent runs a user-owned watchdog script as the same user. `scripts/uninstall.sh` removes the app, login helpers, settings and pinned-app data (WebView localStorage is kept unless removed manually).
- **Local signing keychain.** The dedicated `mactaskbar-signing.keychain-db` password (`mactaskbar-signing`) is a convenience default for a local self-signed development certificate; the keychain file itself is protected by the user's login keychain directory permissions. Do not reuse this setup for distributed builds — use a Developer ID certificate stored in the login keychain/CI secrets instead.
- **Wi-Fi password handling.** `wifi_connect` passes the password directly as an argument to `/usr/sbin/networksetup` (no shell). As with any CLI call, the secret is briefly visible in the process argument list to the same user; the native macOS Wi-Fi menu remains the recommended path for joining networks.

