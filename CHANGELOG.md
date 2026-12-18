# Changelog

All notable changes to Mac Taskbar RS.

## [0.6.5] — 2026-12-18

### Fixed

- **Quick Look preview icons after re-render**: when a folder with PDFs/Office documents was re-rendered (view switch, zoom, split) before a Quick Look thumbnail finished, the cached preview was applied before the new tile was attached and the tile stayed with the generic line icon (and could block the native icon fallback). Cached previews now apply in the tile task queue after the tile is connected; native icons still appear immediately and Quick Look previews upgrade them.

## [0.6.4] — 2026-12-18

### Security / QA review and installer

- **Hardening fixes from the security review**:
  - `fs_copy_path` now requires an absolute, NUL-free path like the other Explorer path commands.
  - `fs_compress` rejects special top-level files (FIFOs, sockets, devices); only regular files, folders and symlinks are accepted.
  - `fs_extract` rejects ZIPs with more than 50 000 entries before extraction (zip-bomb guard).
  - `item_icon` cache is bounded (clears at 4096 entries) to avoid unbounded memory on very large folders.
  - Added a regression test for `fs_copy_path` (**14 tests pass**).
- **DMG installer script** (`scripts/dmg.sh`): compresses `UDZO` image with `MacTaskbarRS.app`, `Applications` symlink and `LEEME - Permisos.txt`; verifies `hdiutil` checksum, mounted app signature and layout; writes `.sha256`. Supports Developer ID signing/notarization/stapling via `MACTASKBAR_DMG_SIGN_IDENTITY` / `MACTASKBAR_NOTARY_PROFILE`.
- Added `scripts/entitlements.plist` (Hardened Runtime: Apple Events automation + audio input; no App Sandbox) and `docs/DMG.md` with the installer plan, permission matrix and release verification steps.
- `README.md`/`README.es.md`/`docs/BUILDING.md` updated with DMG instructions; security review notes in `SECURITY.md`.

## [0.6.3] — 2026-12-18

### Added

- **Rich file and folder icons in the Explorer**:
  - Icon view now uses real NSWorkspace icons (`item_icon`, served by the persistent `window-bridge icon` helper at 128–256 px and cached by path/size) for folders, DMGs, ZIPs, 3MF/STL models, packages, apps, audio/video and other documents, replacing the generic line-art glyphs.
  - PDFs and Office documents (PDF, DOC/DOCX, XLS/XLSX, PPT/PPTX, RTF, Pages, Numbers, Keynote, ODF) upgrade to rendered Quick Look page previews via `fs_thumbnail` in a bounded serial queue; images keep their direct thumbnail previews.
  - Details, list and columns views show the same native file-type icons at 19 px (lazy 64 px data URLs) on all rows, including deep-search results.
  - Preview pane falls back to the native file icon for unsupported types instead of a generic glyph; for DMG/ZIP/3MF/STL/pkg/… it skips Quick Look thumbnail generation entirely.

### Fixed

- **Quick Look thumbnail hangs**: `qlmanage -t` never returns for some generators (DMG, ZIP, 3MF, STL, PKG were observed hanging indefinitely), leaking blocking worker threads. `fs_thumbnail` now spawns the helper, polls with a 1.8 s deadline, terminates it on timeout and returns `None` so callers fall back to native icons or Quick Look.

## [0.6.2] — 2026-12-18

### Fixed

- **Clicking empty space in the Explorer now clears the selection**: left-clicking blank pane area, the tiles grid background, the list/columns background or the pane header deselects files/folders, resets `lastIndex`, updates toolbar buttons, status count/size and the preview pane. Clicking column headers (sort), rows/tiles, preview pane or content inside the preview keeps the selection.

## [0.6.1] — 2026-12-18

### Changed

- **Explorer has its own macOS identity while open**: the visual menu bar now reads **Explorador** (`CFBundleName` is `Explorador`, while `CFBundleDisplayName` stays `Mac Taskbar RS` for the bundle/Finder/TCC), `NSProcessInfo.processName` + `CPSSetProcessName` switch the live process name to `Explorador` (Dock/Cmd+Tab/LaunchServices), and the Dock icon becomes the blue folder icon (`explorer-dock.png`, generated from `ui/icons/explorer.svg` and copied into `Contents/Resources` by `build.sh`, with the system folder icon as fallback). Closing the Explorer restores the runtime name, bundle icon and the Dock-less accessory mode. The `Archivo/Editar/Ver/Ir/Ventana/Ayuda` menus and Explorer window keep working as before.

## [0.6.0] — 2026-12-18

### Added

- **Explorer — preview side pane**: a persistent right-hand preview panel (on by default, toggle with the **Vista previa** toolbar button or *Ver → Vista previa*) shows the selected file:
  - images render directly through the asset protocol;
  - text, code, Markdown, JSON, config and logs render as scrollable text via `fs_preview_text` (bounded to 160 KB with a truncation note and binary detection);
  - PDFs, videos, audio, Office documents and other formats get a Quick Look thumbnail via `fs_thumbnail` (`qlmanage -t`, cached in `~/…/T/…/mactaskbar-rs-explorer-previews`, generated off the UI thread), with a fallback **Abrir vista rápida** button;
  - folders show their type/date/path, multiple selections show a summary; **Vista rápida** button opens native Quick Look for the preview file.
- **Native macOS menu bar for the Explorer**: while the Explorer is open the app switches from `Accessory` to `Regular` activation policy, so it gets a Dock icon, `⌘Tab` entry, normal window activation and its own top menu bar with **MacTaskbarRS, Archivo, Editar, Ver, Ir, Ventana, Ayuda**. Menu items drive Explorer actions through `explorer-menu` events (new tab, new folder/file, close tab, reveal, copy path, **Propiedades** `⌘I`, cut/copy/paste, rename, delete, select all, view modes, preview toggle, hidden files, split view, terminal, reload, fullscreen, back/forward/up/home, go to Desktop/Documents/Downloads, edit path `⌘L`, search `⌘F`, minimise/zoom/bring all to front, shortcuts help). Closing the Explorer returns the app to `Accessory` so the taskbar stays Dock-less.
- **`⌘I`** shortcut for Propiedades and **Seleccionar todo** from the Archivo/Editar menus.

### Fixed

- **Explorer window dragging**: added `core:window:allow-start-dragging` and `core:window:allow-start-resize-dragging` to `capabilities/default.json`; the custom titlebar drag regions now move the window and native edges resize it.
- **Preview/Quick Look**: Quick Look remains available via Space and `Vista rápida`; the new preview pane makes file previews visible automatically when selecting a file, including text, images and documents that previously only showed a generic icon.
- **Explorer menu bar / app behaviour**: switching activation policy on open/close means the macOS menu bar no longer stays on the previously active app (e.g. OpenCode) while the Explorer is in front, and the window behaves like a regular app window (move, resize, zoom, minimise, Cmd+Tab).
- **Taskbar hover previews / pinned Explorer preview**: fixed the `loadWindows` early-return optimization skipping `set_hover_zones` updates (hovering any app showed nothing until the window state changed, and stale zones could persist). Zone refresh now runs when the listed DOM changes, when the pinned signature changes, or while expected zones are still empty. The pinned **Explorador** icon now maps to this app's own `Explorador` window (filtering out auxiliary preview/menu/popover windows) so hovering it shows the Explorer window preview without adding a duplicate taskbar button.
- Added Rust unit tests for text preview truncation/binary detection (**13 tests pass**).

## [0.5.0] — 2026-12-18

### Added

- **Explorer — “Abrir con…”**: files and folders can be opened with any installed `.app`. The dialog lists apps (suggested editors/IDEs for folders such as Visual Studio Code, recent choices remembered in `localStorage`, and the full installed list) with icons loaded lazily, a search box and keyboard navigation (`↑`/`↓`/`Enter`/`Esc`). Opening a folder with an editor opens that folder itself as a workspace/project instead of just navigating to it.
  - `fs_open_with(paths, app)` validates absolute existing paths and requires a real `.app` bundle before calling `/usr/bin/open -a`.
  - **Elegir otra aplicación…** uses the native macOS application chooser (`fs_pick_app`, run off the UI thread) and supports files and folders anywhere, including custom/third-party app bundles; typed absolute `.app` paths are also accepted in the search box.
  - Background context menu includes **Abrir esta carpeta con…**; with several selected items they open together with the same app.
- **Explorer — clearer file permissions**:
  - `Info.plist` now declares `NSDesktopFolderUsageDescription`, `NSDocumentsFolderUsageDescription`, `NSDownloadsFolderUsageDescription`, `NSRemovableVolumesUsageDescription` and `NSNetworkVolumesUsageDescription` so macOS TCC prompts explain why the Explorer needs each protected folder; `build.sh` keeps these keys in the bundle.
  - Permission errors display a friendly message with **Abrir Ajustes de Archivos** (Privacy & Security → Files and Folders) and **Reintentar** instead of a raw `Operation not permitted`; navigation to an inaccessible folder now keeps its path/breadcrumb/tab title instead of showing the error under the previous folder.
  - Recursive search (`fs_search`) no longer descends into top-level home folders protected by TCC or backed by media libraries (`~/Desktop`, `~/Documents`, `~/Downloads`, `~/Library`, `~/Movies`, `~/Music`, `~/Pictures`) when the search starts above them (for example from Home), avoiding stacks of folder/Photos/Apple Music permission prompts during a search; searching *inside* those folders still works once allowed. Top-level system directories (`/Applications`, `/Library`, `/System`, `/Volumes`, `/private`, etc.) are pruned too when searching from `/`, avoiding huge scans and removable-volume prompts. The deep-search button tooltip documents which folders are skipped.
  - Documented one-time folder grants and stable signing in `docs/PERMISSIONS.md`, `README.md` and `README.es.md`. Grants made with the `MacTaskbarRS Dev` identity survive rebuilds and app restarts.
- Added Rust unit tests for `.app`/path validation of “Abrir con…” and protected-home pruning (**12 tests pass**).

### Changed

- Opening a folder whose permission was denied now shows the effective path in breadcrumbs, tab title and sidebar; `fs_read_dir` errors are mapped to Spanish messages.

## [0.4.0] — 2026-12-18

### Added

- **Explorer — recursive search**: toggle the magnifier button in the search box (tooltip "Buscar también en subcarpetas") and type at least two characters. `fs_search` walks subfolders breadth-first with `symlink_metadata` (never following folder symlinks), skips hidden entries unless "Ocultos" is active, prunes heavy directories (`.git`, `node_modules`, `Library`, `.app` bundles), limits depth to 6, scans at most 60 000 entries and returns up to 200 results (500 max, with a `+` indicator when truncated). Results render as a flat list with the relative folder shown next to each name, share the type/date/size/hidden filters and sort order with normal folders, and support selection, open, context-menu, clipboard and ZIP actions.
- **Explorer — ZIP compress/extract**: "Comprimir (ZIP)" on any selection (all items from the same folder; archive named `<item>.zip` or `Archivos.zip`, unique name) and "Extraer aquí" on `.zip` files (extracts into a new folder named after the archive). `fs_extract` validates every entry name with `zipinfo` (rejects absolute paths, drive letters, NUL bytes and `..` traversal), rejects archives containing symlink entries, then extracts with `ditto` into a fresh directory. `fs_compress` refuses to create the archive inside a folder being compressed and stores symlinks as links (`zip -y`).
- **Explorer — more navigation actions**: "Abrir en nueva pestaña", "Nueva pestaña" and "Abrir terminal aquí" in the context menu; the per-pane sort column/direction is saved and restored with the session.

### Performance

- **Lazy secondary windows**: only the taskbar window is defined in `tauri.conf.json` at startup. Start menu, volume, Wi‑Fi, Explorer, preview, context menu and settings windows are built on first use by `ensure_window()`. At idle the app now runs **2 WebContent processes (the two taskbars) instead of 10**, cutting WebKit memory by roughly 70 %. Menu and preview pages fetch their latest payload (`get_menu_state` / `get_preview_state`) so events emitted while a lazily created page is still loading are never lost.
- **Persistent `window-bridge serve` helper**: the Swift helper stays alive and answers JSON-lines requests (`list`, `icon`) instead of spawning a new process every poll (previous: 1–3 helper launches per second). A 350 ms `list_windows` cache is shared by both bars and `lift_windows`.
- **No hidden polling**: the volume mixer only polls `audio-apps` while its popover is open (starts/restarts on `popover-shown`/focus, stops on blur); Explorer and Start initialize when first shown; the clock DOM is only rewritten when its text actually changes.
- **Hover monitor**: reads an `Arc` snapshot of the hover zones instead of cloning every zone (including icon data URLs) 16 times per second; only the hovered zone is cloned when a preview is shown.
- **Explorer autosave**: skips identical session writes (`lastSessionText`) and saves the sort state with the session.
- Added Rust unit tests for ZIP entry validation, compress/extract round-trip, symlink-archive rejection, folder-inside-itself destination refusal and nested/hidden recursive search (**10 tests pass**).

## [0.3.4] — 2026-12-17

### Security

- **Explorer copy/cut/paste/rename review** (follow-up of the 0.3.3 audit):
  - `unique_target` and `fs_rename` now use `symlink_metadata` instead of `exists()`, so broken/dangling symlinks are treated as occupied names; copying or renaming can no longer follow a dangling link and overwrite its target outside the destination folder.
  - `fs_copy` and `fs_move` reject copying or moving a directory into itself or one of its own subfolders (previously this could recurse indefinitely or delete data), and require the destination to be an existing directory.
  - Cut + paste in the same folder is now a no-op (before it renamed the item to "nombre 2").
  - `copy_recursive` only handles regular files, directories and symlinks (copied as symlinks) and rejects special files (FIFOs, sockets, devices).
  - Cross-volume moves detect directories with `symlink_metadata`, so a symlink is removed as a link rather than through its target.
  - `fs_copy_path` ("Copiar ruta") now reports `pbcopy` failures instead of ignoring the exit status.
- Added three more Rust unit tests (same-folder move no-op, dangling-symlink copy, self-nested copy/move rejection); **5 tests pass**.

## [0.3.3] — 2026-12-17

### Security

- **Full-app security review** (WebView/DOM, IPC commands, external tools, file operations, privileged helpers and Tauri configuration); details and threat model notes are recorded in `SECURITY.md`.
- **Content Security Policy enabled**: `app.security.csp` replaces the previous `null` with a restrictive policy (`default-src 'self'`, `script-src 'self'`, `object-src 'none'`, `frame-src 'none'`, `base-uri 'self'`, `form-action 'none'`, explicit `connect-src` for Tauri IPC and explicit `img-src`/`media-src` for the asset protocol, `data:` and `blob:`).
- **Native Trash without the unmaintained `trash` crate**: `fs_delete` now calls `NSFileManager.trashItemAtURL:resultingItemURL:error:` through `objc2`/`objc2-foundation` (0.6 / 0.3), and refuses to modify the file-system root.
- **Path hardening**: `explorer.rs` commands validate that inputs are absolute and free of NUL bytes before touching the file system or calling `open`, `qlmanage` or `pbcopy`; `open_path` only accepts absolute paths or `x-apple.systempreferences:` deep links; app activation and `wifi_connect` reject option-like/NUL arguments; `app_icon` requires an absolute path; `force_quit_app` never signals PID 1.
- The optional root LaunchDaemon installer now sets explicit `root:wheel 755` on its directory, and `scripts/uninstall.sh` removes the `com.mariano.mactaskbar` data folder (settings and pinned apps).
- Added Rust unit tests covering path validation and native Trash deletion.

### Changed

- Removed the `trash` dependency; added `objc2` and `objc2-foundation`.

## [0.3.2] — 2026-12-17

### Changed

- **Dependency refresh (Tauri 2.x stable line; Tauri 3 remains alpha)**: `tauri` 2.13.0 → 2.13.1, `tauri-build` 2.8.0 → 2.8.1, `tauri-codegen`/`tauri-macros` 2.8.1, `tauri-runtime` 2.13.1, `tauri-runtime-wry` 2.14.0, `tauri-utils` 2.11.1.
- `sha2` 0.10.9 → 0.11.3; the SHA-256 file hash in the Explorer properties panel now formats the digest bytes directly (the new digest type no longer implements `LowerHex`).
- Transitive crates updated through `cargo update`: tokio 1.54.2, tracing 0.1.45, toml_edit 0.25.22, muda 0.22.3, mio 1.2.6, serial2 0.2.41, socket2 0.6.7, brotli 9.1.6, zlib-rs 0.6.10, version-compare 0.2.2, erased-serde 0.4.12, ctor 1.0.15, autocfg 1.5.2, field-offset 0.3.7, link-section 0.19.5, rustc-hash 2.1.5, indexmap 2.15.0; unused transitive crates (chrono, jiff, schemars, softbuffer, bytemuck, etc.) were dropped from the lockfile.
- Tooling: `rustup` self-updated 1.29.3 → 1.29.4; Rust stable 1.100.1 and Cargo 1.100.1 were already current.
- Verified after the update: release build without errors, stable ad-hoc-free `MacTaskbarRS Dev` signing via the dedicated keychain, two taskbars positioned correctly, Start menu stable, hover previews, context menus, and the settings panel.

## [0.3.1] — 2026-12-16

### Fixed

- **Pinned apps show their hover preview and window menu from any taskbar**: previously a pinned app only offered a preview when it had a window on that bar's display, so hovering a pinned app (for example Brave) from the other screen did nothing. Previews and context menus for pinned apps now list that display's windows first and then the app's windows on other displays; clicking a preview card or window entry focuses it (switching screens if needed).

## [0.3.0] — 2026-12-15

### Added

- **Taskbar settings panel** (`Configuración de la barra de tareas…` in the taskbar context menu): accent colour (azul, verde, violeta, naranja, rosa), bar opacity (60–100 %), lock the taskbar, show windowless running apps, hover previews on/off and delay (0–800 ms), clock with date/seconds, restore Explorer session, and "Restablecer ajustes". Changes apply live to every bar/window and are saved immediately.
- **`settings.json`** in `~/Library/Application Support/com.mariano.mactaskbar/` stores all preferences (`get_settings`, `update_settings`, `reset_settings`, `toggle_taskbar_lock`, `set_start_favorites`); every change emits `settings-changed` so bars, the Start menu and the settings panel stay in sync.
- **Lock taskbar**: "Bloquear la barra de tareas" in the taskbar menu (with check mark) disables pin/unpin, reset pinned and drag-reordering while locked; window actions keep working.
- **Start menu favourites**: right-click any tile or row to add/remove it from Favourites (★ marker). The list is persisted (`startFavorites`) and restored on next launch; defaults are used until customised.
- **Explorer session restore**: open tabs (path, split panes, view per pane), active tab, hidden-files toggle and each pane's view mode are autosaved and restored when `Restaurar la sesión al abrir` is enabled. Also remembers the Explorer window position and size (saved when closing the window, restored on next open and clamped above the taskbar).
- **Volume boost toggle** (150 %) is remembered between runs in addition to the per-app gains.

### Changed

- Taskbar context menu now includes "Configuración de la barra de tareas…" and a checkable "Bloquear la barra de tareas" entry (disabled "Restablecer apps fijadas" while locked).
- New Tauri window `settings.html` (480×640) anchored above the bar; hides on Escape, close button or focus loss.

## [0.2.4] — 2026-12-15

### Added

- **Reorder pinned apps by dragging**: press on a pinned icon in the taskbar and drag it left or right; the other icons shift live to show the drop position. The new order is saved to `pinned_apps.json`, shared by every taskbar (`reorder_pinned_apps` emits `pinned-changed`) and survives restarts. A drag never counts as a click (the app is not launched), and "Restablecer apps fijadas" in the taskbar menu restores the default order at any time.

## [0.2.3] — 2026-12-15

### Added

- **Pin / unpin apps**: right-click any running app and choose **Anclar a la barra de tareas**; pinned apps show **Desanclar de la barra de tareas**. The pinned list is persisted in `~/Library/Application Support/com.mariano.mactaskbar/pinned_apps.json`, shared by every taskbar through the `pinned-changed` event, and can be restored to the defaults from the taskbar menu. Pinned apps keep their running indicator and hover previews; a pinned app is no longer duplicated in the running-apps section.
- **Redesigned context menus**: app header with real icon and name, action icons for every entry, a **Ventanas** section listing each window of multi-window apps (click a window to focus it), Pin/Unpin entry, and "Finalizar tarea" only for apps that are actually running.
- **Taskbar background menu** (right-click an empty area of the bar): **Mostrar el escritorio** (minimizes every normal window through Accessibility), **Administrador de actividades**, **Configuración del sistema…** and **Restablecer apps fijadas**.
- New commands: `get_pinned_apps`, `pin_app`, `unpin_app`, `reset_pinned_apps`, `show_taskbar_menu`, `minimize_all_windows`.

### Fixed

- An in-flight hover thumbnail capture can no longer make the preview pop up after a context menu (or another explicit dismissal) opened.
- Menu payloads use camelCase consistently (`bundleId`, `pinId`, `separatorBefore`, `windowIndex`), so pinning stores the real bundle identifier and unpinning works for built-in entries such as Explorador.

## [0.2.2] — 2026-12-15

### Added

- **Dock-style running apps**: the taskbar now lists every regular running app, including minimized windows, windows on other Spaces and apps without windows (menu-bar helpers). Pinned apps that are running show the blue activity indicator, and real bundle icons are resolved at runtime through `window-bridge icon`.
- **Window previews on hover**: hovering a taskbar button (pinned or running) shows a panel above the bar with window thumbnails, titles, "Minimizada" badges and buttons **Minimizar/Restaurar**, **Maximizar/Restaurar tamaño** and **Cerrar**. A global pointer monitor drives hover so previews work even when MacTaskbarRS is not the active app.
- **Right-click context menu**: Windows-style menu for app buttons with Minimizar/Restaurar, Maximizar/Restaurar tamaño, Cerrar ventana, Minimizar todo, Maximizar todo, Cerrar todas las ventanas, Activar and **Finalizar tarea** (force quit).
- New commands: `toggle_maximize_window` (fills the usable area above the taskbar and restores the previous frame), `force_quit_app`, `show_window_menu`, `hide_window_menu`, `app_icon`, `set_hover_zones`.
- New native helper `scripts/window-bridge.swift` (AppKit + Accessibility) that enumerates running apps/windows and exports app icons.
- New Tauri windows `preview` and `menu` with their own HTML/CSS/JS.

### Changed

- Local signing moved to a dedicated keychain (`~/Library/Keychains/mactaskbar-signing.keychain-db`) with a password known to `scripts/build.sh`; `codesign` now unlocks it automatically, so rebuilding no longer shows the login-keychain password dialog. `scripts/setup-signing-cert.sh` creates that keychain and trusts the certificate.

### Fixed

- **Start menu no longer closes while moving the mouse over it**: `lift_windows` called `sync_taskbars` every 2 s, which repositioned the bar windows even when unchanged and stole key focus from Start. `sync_taskbars` now only moves/resizes a taskbar when its frame actually changed.
- Screen Recording permission prompts no longer repeat: thumbnails are captured with the system `screencapture` tool launched by the main app (plus `sips` resize) instead of a separate ScreenCaptureKit helper, so macOS attributes capture to MacTaskbarRS's existing grant.
- Maximize/restore respects the 33 px menu bar and 48 px taskbar on every display; windows that clamp their own size (e.g. System Settings, 865 px wide) are still tracked as maximized and restore their previous frame correctly. Maximizing a minimized window restores it first.
- Hover zones now refresh whenever a window's minimized/maximized state, title or position changes, so preview and context-menu labels/actions are never stale.
- Hover zones are stored per taskbar bar (keyed by display); a refresh on one display no longer overwrites the hover zones of the other display.
- Context menu closes when clicking outside it (global button-state polling, since accessory apps do not reliably get blur events) and the right-click that opens it is never treated as an outside click.
- Removed temporary hover/sync debug logging.

## [0.2.1] — 2026-12-14

### Added

- **Stable local signing**: `MacTaskbarRS Dev` self-signed code-signing certificate trusted for code signing, so the rebuilt app keeps its Accessibility grant without resetting TCC.
- **Multi-display taskbar**: the Rust backend creates one always-on-top bar per active display (`taskbar-<displayID>`), repositions them when displays change and removes stale bars when a monitor is disconnected.
- Each taskbar lists only the windows that live on its own display (`list_windows` now returns `display_id`), and the Start menu opens on the display whose bar was clicked.
- Secondary taskbars hide the duplicated tray (Wi-Fi, volume, clock grouping) and keep pinned apps, window buttons and clock.
- Tray warning icon when Accessibility is missing, with one-click access to System Settings → Privacy & Security → Accessibility.
- `--check-permissions` CLI flag prints `{"accessibility":true|false}` for the bundle.
- `scripts/setup-signing-cert.sh` creates a local `MacTaskbarRS Dev` code-signing certificate; `build.sh` now auto-detects it (or `MACTASKBAR_SIGN_IDENTITY`) so TCC grants survive rebuilds instead of resetting with every ad-hoc signature. `install.sh` no longer re-signs the copied bundle.

### Fixed

- `lift_windows` no longer skips windows on secondary displays (old `x >= main_width` filter), small windows (old `height < 600` filter) or short windows; it now computes the available area per display and moves or resizes **any** window that overlaps a taskbar above it.
- `lift_windows` re-reads the window height after resizing and repositions from the effective height, so apps that enforce a minimum window height (for example System Settings, 470 px) still end above the taskbar.
- `lift_windows` reports the Accessibility status back to the taskbar without triggering the system prompt; the tray warning icon is the only entry point to System Settings → Accessibility.
- Secondary taskbar detection no longer depends on WebView label APIs: the display id and secondary flag are injected into the WebView before the page loads.
- Explorer, Start menu and other Tauri windows are clamped to the display they occupy, including displays with negative coordinates.

## [0.2.0] — 2026-12-14

### Added

- **File Explorer** (Tauri window) with tabs, split view, breadcrumbs, editable path, search and filters.
- Details, icons, list and compact columns views; real image thumbnails through the Tauri asset protocol.
- Quick Look preview with `Space` / context menu.
- Embedded `zsh` terminal (`xterm.js` + `portable-pty`) that follows the active pane.
- File operations: new folder/file, cut/copy/paste, rename, move to Trash, reveal in Finder, copy path, properties with POSIX metadata and SHA-256.
- Sidebar quick places, volumes, favourites and colour tag legend.
- Status bar with selection size, free space, zoom and view switch.
- Explorer window is constrained above the taskbar without Accessibility.
- Tauri capability for `core:event` so PTY events reach the WebView.
- Professional documentation: English/Spanish README, architecture, permissions, shortcuts, building, changelog, license, security and contributing guides.
- Reference screenshots in `docs/screenshots/`.
- Build/install/package/uninstall scripts and GitHub Actions workflow.

### Changed

- Start menu includes the Explorer in favourites and search.
- Taskbar pinned apps include an Explorer folder icon.
- Taskbar, Start menu, Wi-Fi and volume popovers are positioned from the main display size at runtime; `lift_windows` also reads display bounds instead of using 1512×982 constants.
- App version bumped to 0.2.0 and Cargo metadata (authors, MIT license, description, keywords) added.
- Wi-Fi panel marks the connected network and groups helper processes; the native menu remains the source for nearby networks.
- Volume mixer now includes a real app list, per-app volume/mute and 150 % boost via Process Taps.

### Fixed

- Explorer double-click navigation no longer breaks when selection re-renders a row.
- Brave/Chromium/Electron helpers are grouped under the parent app and all owner PIDs are tapped together.
- Duplicate volume entries are filtered.
- Explorer maximised windows no longer extend below the taskbar.
- Removed Rust compiler warnings (unused Accessibility import and redundant AX value assignments).

### Known limitations

- Ad-hoc signing resets TCC grants on rebuild; use Developer ID for distribution.
- Finder tag filtering, recursive search, Miller columns, Bluetooth stream usage and output hot-swapping are still pending.
- Quick Look uses `qlmanage -p` and shows Apple’s `[DEBUG]` label.

## [0.1.0] — 2025-12-11

- Initial taskbar, Start menu, Wi-Fi fallback panel, volume panel, app icons and login helper.
