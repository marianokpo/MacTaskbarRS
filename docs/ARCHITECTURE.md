# Architecture

Mac Taskbar RS is a single Tauri 2 application bundle that hosts several WebViews and a Rust core. Native capabilities that are not available from Rust directly are delegated to small Swift/CoreAudio helpers.

## Process model

```
MacTaskbarRS.app
├── Contents/MacOS/mac-taskbar-rs        # Rust + Tauri host
├── Contents/Resources/audio-apps       # Swift CLI: CoreAudio process list
├── Contents/Resources/audio-mixer      # Swift CLI: Process Taps mixer
└── Contents/Resources/icon.icns
```

| Process | Role |
| --- | --- |
| `mac-taskbar-rs` | Tauri application, all windows, Rust commands, AX window lift, file system, PTY, audio/Wi-Fi bridges |
| `audio-apps` | Short-lived CLI that enumerates CoreAudio process objects and groups them by owning app |
| `audio-mixer` | Persistent CLI controlled over stdin/stdout. Owns Core Audio Process Taps and per-app aggregate devices |
| `qlmanage` | Spawned on demand for Quick Look previews |
| `osascript` / `System Events` | Power actions and native Wi-Fi menu click |
| `portable-pty` child (`zsh`) | Embedded Explorer terminal |

The Rust process is an **accessory** app (`ActivationPolicy::Accessory`): it has no Dock icon and no app menu.

## Windows

| Label | Size / position | Decorations | Purpose |
| --- | --- | --- | --- |
| `main` | 1512×48 at bottom (defaults); only window declared in `tauri.conf.json` | None, transparent, always on top | Primary taskbar |
| `taskbar-<displayID>` | Full width × 48 at the bottom of each extra display | None, transparent, always on top | Secondary taskbars, created at runtime |
| `start` | 720×566 above the bar | None, transparent, always on top | Start menu |
| `volume` | 380×560 above the bar | None, transparent, always on top | Volume mixer |
| `wifi` | 340×380 above the bar | None, transparent, always on top | Wi-Fi fallback panel |
| `explorer` | 1280×800, resizable | Native traffic lights, overlay title bar | File explorer |
| `preview` | 260–980×252 above the bar | None, transparent, always on top, non-activating | Dock-style window previews on hover |
| `menu` | 272 px wide above the bar | None, transparent, always on top, takes focus | Right-click menus: taskbar apps and taskbar background |
| `settings` | 480×640 above the bar | None, transparent, always on top, takes focus | Taskbar customization panel |

- The Explorer window is hidden at launch. The taskbar’s pinned **Explorador** button and `Start > Explorador` call `show_explorer`.
- The native red traffic light is intercepted with `CloseRequested` and hides the window instead of destroying it.
- **Multi-display layout**: `active_displays()` enumerates every active `CGDisplay` with its global bounds in points. `sync_taskbars` positions `main` on the primary display, creates one `taskbar-<displayID>` WebView per extra display from `index.html` and closes bars whose display disappeared. It runs at startup and on every `lift_windows` tick, so plugging or rearranging monitors is picked up within ~2 seconds. The coordinates in `tauri.conf.json` are only initial defaults for a 1512×982 display.
- Secondary bars receive `window.__TASKBAR_SECONDARY__ = true` and `window.__TASKBAR_DISPLAY_ID__` through an initialization script, so they hide the tray (Wi-Fi, volume and permission warning stay on the primary bar) without relying on WebView label APIs.
- `show_start(display_id)` places the Start menu on the display whose bar was clicked; `show_popover` positions the Wi-Fi and volume panels on the primary display. `display_at_point` maps a global point to a display.
- `list_windows` delegates to the native `window-bridge list` helper (NSWorkspace + Accessibility + CGWindowList). It returns every regular running app grouped by bundle id, with its real windows (including minimized and other-Space windows), `display_id` and `maximized` flags. Windowless running apps appear on the primary bar; running-app buttons are filtered by the display that hosts the taskbar. Pinned apps are shown on every bar and their previews/context menus list that display's windows first plus the app's windows on other displays (so hovering a pinned app always shows its preview).
- **Hover previews**: each taskbar sends its button rectangles and window data to Rust with `set_hover_zones`. A background thread polls the global cursor (`CGEventCreate`/`CGEventGetLocation`) and, after ~170 ms over a button, captures thumbnails for the app's windows (`screencapture -l <id>` + `sips -Z 440`, run as children of the app so Screen Recording is attributed to MacTaskbarRS), then emits `preview-data` to the `preview` window and places it above the bar. The preview stays open while the pointer is inside the panel or the button and hides shortly after leaving.
- **Settings**: `settings.json` in `~/Library/Application Support/com.mariano.mactaskbar/` (atomic writes, cached in memory for hot paths) stores accent, bar opacity, taskbar lock, windowless-apps toggle, previews enabled/delay, clock date/seconds, Explorer session restore, Start favourites (`startFavorites`) and the remembered Explorer window bounds (`explorerBounds`). `update_settings` preserves app-managed fields; every write emits `settings-changed` to all WebViews. The hover monitor reads `previewsEnabled`/`previewDelayMs` from the cache on every tick. The `settings` window hides on Escape, its close button or focus loss.
- **Start menu favourites**: tiles and rows support right-click to toggle an app in `startFavorites` (`set_start_favorites`); a ★ marks favourites in the grid and the "Todas las apps" list.
- **Explorer persistence**: `explorer.session` in WebView localStorage holds tabs (path + view per pane), split state, active tab and hidden-files toggle, autosaved every 1.5 s and on blur, restored on init when `explorerRestoreSession` is true. The Explorer window frame is saved to `settings.json` when the window is closed and re-applied by `show_explorer` before `fit_explorer_window` clamps it above the bar.
- **Pinned apps**: the pinned list lives in `~/Library/Application Support/com.mariano.mactaskbar/pinned_apps.json` (defaults: Explorador, Finder, Brave, Apps, Mensajes, Mail, App Store, Configuración). `pin_app`, `unpin_app`, `reorder_pinned_apps` (drag & drop order, missing ids are kept at the end) and `reset_pinned_apps` update it atomically and emit `pinned-changed`; every bar reloads the list with `get_pinned_apps`, re-renders its pinned section and pushes fresh hover zones. Runtime-pinned apps get their icon from `app_icon` and are matched to running apps by bundle id.
- **Context menus**: `show_window_menu` builds the app menu (header with icon + name, window list for multi-window apps, minimize/maximize/restore/close/close-all/minimize-all/maximize-all, pin/unpin and force-quit). `show_taskbar_menu` builds the background taskbar menu (Mostrar el escritorio → `minimize_all_windows`, Administrador de actividades, Configuración del sistema, Restablecer apps fijadas). Both share the `menu` window; an outside click is detected by the global pointer monitor (button state polling, armed only after the opening click is released) and the window also hides on focus loss.
- **Window actions**: `activate_window`, `set_window_minimized`, `toggle_maximize_window` (sets the AX frame to the usable area: display bounds minus the 33 px menu bar and 48 px taskbar, remembering the previous frame to restore), `close_window` (AX close button) and `force_quit_app` (`kill -9`). The right-click menu (`show_window_menu`) is rendered by the `menu` window, which hides itself on focus loss.
- `fit_explorer_window` keeps the Explorer above the taskbar (`screen_height - 48 - 8`) when it is shown, moved or resized. This works **without Accessibility** because it is our own window.
- Other apps are lifted above the taskbar by `lift_windows` using the Accessibility API; this requires the Accessibility permission. For every non-minimised, non-fullscreen `AXWindow` of height ≥ 100 px whose bottom edge overlaps the taskbar of the display it occupies, it moves the window up (small windows) or resizes it to end above the taskbar. Windows on every display are handled with that display's top menu bar (33 px) and 48 px taskbar. When Accessibility is not granted the taskbar shows a warning icon in the tray (it never triggers the system prompt automatically; clicking the icon opens System Settings → Accessibility).
- The Explorer uses `titleBarStyle: "Overlay"`, `hiddenTitle: true` and `trafficLightPosition` to show native macOS controls over the custom toolbar.

## IPC

The UI uses Tauri commands through `window.__TAURI__.core.invoke`. There is no HTTP server.

### Taskbar / shell commands

| Command | Description |
| --- | --- |
| `list_windows` | Every regular running app with its windows (owner, title, PID, CG id, minimized, maximized, display) |
| `app_icon` | Resolves a bundle icon as a PNG data URL (cached) |
| `set_hover_zones`, `show_window_preview`, `hide_window_preview` | Global hover tracking and preview panel |
| `activate_window`, `set_window_minimized`, `toggle_maximize_window`, `close_window`, `force_quit_app` | Per-window actions used by previews and the context menu |
| `show_window_menu`, `show_taskbar_menu`, `hide_window_menu` | Right-click context menus (app button / taskbar background) |
| `get_pinned_apps`, `pin_app`, `unpin_app`, `reorder_pinned_apps`, `reset_pinned_apps` | Persistent pinned apps (order included) shared across taskbars |
| `minimize_all_windows` | "Mostrar el escritorio": minimizes all normal app windows |
| `get_settings`, `update_settings`, `reset_settings`, `toggle_taskbar_lock`, `set_start_favorites` | Persistent settings (`settings.json`) shared with all windows |
| `show_taskbar_settings`, `hide_taskbar_settings` | Taskbar customization panel |
| `open_screen_recording_settings` | Opens System Settings on the Screen Recording pane |
| `list_apps` | Scans `/Applications`, `/System/Applications` and `~/Applications` |
| `open_path`, `activate_app` | Opens a path or activates an app |
| `show_start`, `hide_start` | Start menu visibility |
| `show_explorer` | Shows + focuses + fits the Explorer |
| `power_action`, `lock_screen` | Log out, restart, shutdown, lock screen |
| `get_volume`, `set_volume`, `toggle_mute` | System output volume |
| `get_audio_state`, `set_input_volume`, `toggle_input_mute` | Output/input devices and input volume |
| `wifi_status`, `wifi_networks`, `wifi_scan`, `wifi_toggle`, `wifi_connect` | Wi-Fi fallback panel |
| `open_wifi_menu` | Clicks the native Wi-Fi menu bar item (Accessibility) |
| `user_info` | Display name, username, home |
| `lift_windows` | Syncs taskbars per display and lifts/resizes other apps' windows above the bar (returns `{trusted, adjusted}`) |
| `taskbar_role` | Tells each taskbar whether it is primary and its display id |
| `display_at_point` | Maps a global point to an active display id |
| `open_accessibility_settings` | Opens System Settings on the Accessibility privacy pane |

### Audio mixer bridge

| Command | Description |
| --- | --- |
| `list_audio_apps` | Runs `audio-apps`, returns apps, all owner PIDs and playing state |
| `audio_status` | Forwards `status` to the mixer helper |
| `audio_request_permission` | TCC preflight/request for `kTCCServiceAudioCapture` |
| `audio_set_app` | Sets per-app gain/mute for a key + PID list |
| `audio_set_master` | Sets the master boost (1.0–1.5) |
| `audio_stop_mixer` | Stops the helper and releases all taps |

`audio-mixer` receives one JSON object per line on stdin and returns one JSON object per line on stdout. Rust serializes access with a `Mutex` and restarts the helper if the pipe closes.

### Explorer commands

| Area | Commands |
| --- | --- |
| Read | `fs_home`, `fs_read_dir`, `fs_quick_places`, `fs_volumes`, `fs_free_space` |
| Metadata | `fs_properties`, `fs_hash` |
| Mutate | `fs_create_folder`, `fs_create_file`, `fs_rename`, `fs_delete`, `fs_copy`, `fs_move` |
| Integrate | `fs_open`, `fs_reveal`, `fs_copy_path`, `fs_quicklook` |
| Terminal | `pty_start`, `pty_write`, `pty_resize`, `pty_cd`, `pty_kill` |

The Explorer returns raw metadata (bytes, Unix timestamps, POSIX mode) and formats it in JavaScript, keeping the Rust layer independent from the UI language.

## File system layer

- `fs_read_dir` uses `std::fs` and `symlink_metadata`, returning name, path, type, size, modified time, mode string and a coarse `kind` (folder/image/code/audio/video/archive/pdf/document/link).
- Hidden files are filtered in the UI, so toggling `⌘⇧.` is instantaneous.
- Deletion uses the `trash` crate (native Trash); it never calls `rm`.
- Copy/move use recursive helpers and generate unique destination names (`name 2.ext`). Cross-device moves fall back to copy + remove.
- `fs_hash` streams the file through SHA-256 on demand.
- `fs_free_space` parses `df -k` for the current pane.

## Explorer state (frontend)

The Explorer is plain JavaScript (no framework). Each tab holds two `pane` objects:

```js
pane = {
  path, entries, history, historyIndex,
  selection: Set<path>, lastIndex,
  sort: { key, dir }, view: "details" | "icons" | "list" | "columns",
  loading, error, free, scroll
}
```

- Rendering is DOM-based; selection updates only swap CSS classes to keep double-click and drag events on the same nodes.
- Tabs, favourites and zoom are persisted in `localStorage`.
- Search/filtering is client-side over the current directory entries.
- Image thumbnails are loaded through Tauri’s asset protocol and `convertFileSrc`, with an icon fallback on error.

## Terminal

`pty_start` creates a PTY with `portable-pty`, spawns `/bin/zsh -l`, clones the reader into a thread and emits `pty-output` events. The frontend uses xterm.js + FitAddon, sends `pty_write`/`pty_resize`, and calls `pty_cd` when the active pane changes. Sessions live in `PtyState` (`Mutex<HashMap<u32, PtySession>>`).

The Tauri capability [`capabilities/default.json`](../src-tauri/capabilities/default.json) grants `core:event:listen`/`unlisten`; without it the WebView cannot receive PTY events.

## Wi-Fi strategy

macOS does not expose nearby SSIDs to third-party apps without Location permission. The taskbar therefore has two paths:

1. **Native menu (preferred)** — `open_wifi_menu` posts a click at the Wi-Fi menu bar item (via System Events if available, otherwise a CGEvent at a configurable right offset). The user gets real networks, the connected network and password prompts from macOS.
2. **Fallback panel** — if Accessibility is not available, the custom panel shows the connected network (first preferred network, a heuristic), saved networks, a power switch and shortcuts to Settings.

## Audio strategy

- `audio-apps` enumerates `kAudioHardwarePropertyProcessObjectList`, groups helper processes (Brave/Chromium/Electron) by the owning `.app` path and returns every owner PID.
- For each app with gain ≠ 100 % or with master boost active, `audio-mixer` creates:
  1. a private `CATapDescription` with `muteBehavior = .mutedWhenTapped` over all owner process objects;
  2. a private aggregate device whose main sub-device is the current default output and whose tap list contains the tap;
  3. an `AudioDeviceIOProc` that copies the tap input to the output, applies a ramped gain and a soft limiter.
- Master boost > 100 % is implemented as an extra multiplier on each tap. System volume remains 0–100; the UI maps >100 % to `set_volume(100)` + tap gain.
- TCC audio capture is preflighted/requested through the private TCC framework so a muting tap is never created before permission is granted.
- Taps are torn down when the app returns to 100 % and boost is 1.0, or when the app exits.

## Security considerations

- WebViews only load local assets; `csp` is currently `null` because the UI is fully local and uses inline SVG/styles.
- `assetProtocol` is enabled with a broad scope for thumbnails. Restrict the scope if you don’t need arbitrary local previews.
- The Explorer uses the user’s file system permissions and runs a real shell in the terminal.
- The login helper is an optional root LaunchDaemon; it only waits for the console user and launches the app. Review `scripts/start-at-login.sh` before installing.
- Prefer Developer ID signing + notarization for distribution; ad-hoc signatures reset TCC grants on rebuild.

## Security notes (v0.3.3)

- `tauri.conf.json` sets a restrictive CSP (local scripts only, explicit IPC/asset-protocol sources) and `capabilities/default.json` grants only Tauri core event permissions.
- Explorer deletes go to the macOS Trash through `NSFileManager.trashItemAtURL` (`objc2-foundation`); file commands validate absolute, NUL-free paths and refuse `/`.
- External tools (`open`, `qlmanage`, `pbcopy`, `networksetup`, `osascript`, `screencapture`, `sips`) are always spawned with argument vectors and validated inputs, never through a shell.
- See `SECURITY.md` for the full review and threat model.

## Performance architecture (v0.4.0)

- **Lazy windows**: `ensure_window(app, label)` builds `start`, `volume`, `wifi`, `explorer`, `preview`, `menu` and `settings` on first use with the same options that used to live in `tauri.conf.json`. At startup only `main` (plus one `taskbar-<displayID>` per extra display) is created, keeping two WebContent processes alive at idle instead of ten. Menu/preview pages call `get_menu_state` / `get_preview_state` on load to recover payloads emitted while their page was still loading.
- **Persistent window bridge**: `window-bridge serve` reads JSON-line requests (`list`, `icon`) from stdin; Rust keeps one `BridgeProcess` in `WINDOW_BRIDGE` (restarting it once if it dies). `list_windows_cached()` memoizes the result for 350 ms for both bars and `lift_windows`.
- **Hover monitor**: stores `HOVER_ZONES` as `Arc<Vec<(displayID, Vec<HoverZone>)>>`; each 60 ms tick only clones the `Arc`, iterates borrowed zones and clones the single hovered zone when a preview is shown.
- **No hidden polling**: volume/wifi/explorer/start pages are only loaded when their window is first created; `popover-shown` triggers `load()`, volume `startAppsPolling()` stops on blur and restarts on focus/popover-shown; the clock only rewrites its DOM when the rendered text changes; Explorer session autosave skips identical serialized sessions.
- **Explorer features**: `fs_search` (BFS recursive name search, `symlink_metadata`, skips hidden/heavy dirs/`.app`, depth 6, 60k scan cap, 200 results default), `fs_compress` (`zip -r -y`, same-parent items, refuses destination inside a compressed folder), `fs_extract` (validates entries with `zipinfo -1/-l`, blocks traversal/symlinks, extracts with `ditto` into a fresh folder). Per-pane sort and view are included in the restored session.


## Open with and file permissions (v0.5.0)

- **Open with dialog** (`#openwith-modal`): lists apps from `list_apps` with a cached, lazily loaded icon per row (IntersectionObserver + `app_icon`), sections for folder suggestions (Visual Studio Code, Cursor, Zed, Xcode, terminals…), recent apps (`localStorage: explorer.openWithRecent`) and all apps; the search box also accepts an absolute `.app` path. Selecting an app calls `fs_open_with(paths, app)`, which validates absolute existing targets and a real `.app` bundle before `/usr/bin/open -a <app> <paths...>`. For folders this opens the folder itself (workspace/project mode in editors). **Elegir otra aplicación…** calls `fs_pick_app` (`osascript` `choose application` in `tauri::async_runtime::spawn_blocking`, returning `None` on cancel).
- **Protected home folders**: `fs_search` prunes `~/Desktop`, `~/Documents`, `~/Downloads`, `~/Library`, `~/Movies`, `~/Music` and `~/Pictures` only when they are direct children of the search root; starting a recursive search inside one of them still traverses it. This prevents a single search from Home from producing several TCC prompts (files/folders, Photos, Apple Music/media library).
- **Permission errors**: `fs_read_dir` failures are mapped by `friendlyFsError`; EPERM/EACCES shows a lock state with **Abrir Ajustes de Archivos** (`x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders`) and **Reintentar**. The failed target path is kept in `pane.path`, history, tab title, breadcrumbs and sidebar so the error is not shown under the previous folder.
- **Info.plist usage strings** for Desktop, Documents, Downloads, removable volumes and network volumes are written by `build.sh`; stable signing with `MacTaskbarRS Dev` keeps TCC grants across rebuilds.


## Native app behaviour and preview pane (v0.6.0)

- **Explorer identity**: `Info.plist` uses `CFBundleName = Explorador` for the visual macOS application-menu title while `CFBundleDisplayName = Mac Taskbar RS` remains the bundle/Finder/TCC display name; `build.sh` keeps `CFBundleName` set. `set_explorer_app_mode` also calls `apply_explorer_identity` on the main thread: `NSProcessInfo.setProcessName("Explorador")`, `CPSSetProcessName` for the live LaunchServices/Dock/Cmd+Tab process name, updates the first native submenu title, loads `Contents/Resources/explorer-dock.png` (generated from `ui/icons/explorer.svg`) as `NSApplication.applicationIconImage` and refreshes the Dock tile; closing restores `Mac Taskbar RS` at runtime and clears the custom icon. This keeps the Explorer visually and textually distinct from the MacTaskbar RS taskbar agent in the menu bar, Dock and Cmd+Tab.
- **Activation policy switch**: `show_explorer` sets `ActivationPolicy::Regular` and activates `NSApplication` via `objc2-app-kit` (main thread); `CloseRequested` on `explorer` hides the window and restores `Accessory`. The native menu (`tauri::menu`, installed in `setup`) becomes visible whenever the app is Regular; closing the Explorer makes the taskbar Dock-less again. Menu items emit `explorer-menu` events consumed by `handleExplorerMenu` in `ui/explorer.js`.
- **Drag/resize**: `capabilities/default.json` grants `core:window:allow-start-dragging` and `core:window:allow-start-resize-dragging`; the existing `data-tauri-drag-region` header and native overlay titlebar now move/resize the window like a regular app.
- **Explorer pinned icon / hover previews**: `window-bridge list` is cached/stale for the app's own activation-policy switch, so `query_windows_from_bridge` filters `com.mariano.mactaskbar` and the `list_windows` command injects one synthetic `Explorador` entry while the Explorer window is visible (real CGWindowID resolved via `CGWindowListCopyWindowInfo`, logical bounds, focused/minimized state). `ui/main.js` maps that entry to the built-in Explorer pin and compares a compact pinned-button/window signature (`lastPinnedState`) before rebuilding hover zones, so previews work from the first second and when the Explorer opens/closes without serializing zones on idle ticks.
- **Preview pane**: `ui/explorer.html` adds `.content-row` (panes + `#preview-pane`). `updateStatus` schedules `updatePreviewPane`; images use `convertFileSrc(path)`; text uses `fs_preview_text` (bounded read + binary detection); other files use `fs_thumbnail` (`qlmanage -t` in `spawn_blocking`, cached PNG under the system temp dir keyed by path/size/mtime), rendered as an `<img>` and falling back to `Abrir vista rápida`. The preview pane state is persisted as `explorer.previewOpen`.
