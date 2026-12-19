<div align="center">
  <img src="docs/banner.svg" alt="Mac Taskbar RS" width="100%" />
  <p>
    <img alt="macOS 14.2+" src="https://img.shields.io/badge/macOS-14.2%2B-111?logo=apple&logoColor=white" />
    <img alt="Rust" src="https://img.shields.io/badge/Rust-stable-b7410e?logo=rust&logoColor=white" />
    <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24c8db?logo=tauri&logoColor=white" />
    <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-3da639" />
    <img alt="Release 0.6.5" src="https://img.shields.io/badge/release-0.6.5-blue" />
  </p>
  <p>
    <a href="https://github.com/marianokpo/MacTaskbarRS/releases/latest"><b>Download latest DMG</b></a>
    · <a href="README.es.md">Leer en español</a>
    · <a href="CHANGELOG.md">Changelog</a>
    · <a href="docs/PERMISSIONS.md">Permissions</a>
  </p>
</div>

## Quick install (DMG)

1. Download the latest `MacTaskbarRS-<version>.dmg` and its `.sha256` from **[Releases](https://github.com/marianokpo/MacTaskbarRS/releases/latest)**.
2. Open the DMG and drag **MacTaskbarRS.app** into **Applications**.
3. Launch it from `/Applications`. A local/self-signed build may show the Gatekeeper warning: right-click the app and choose **Open** (or System Settings → Privacy & Security → **Open Anyway**). Public release builds signed with Developer ID and notarized open normally.
4. Grant permissions the first time they are requested (details in [Permissions](#permissions)): **Accessibility**, **Screen & System Audio Recording**, **Automation (System Events)** and **Files and Folders** when the Explorer opens Documents/Desktop/Downloads/volumes. **Full Disk Access** is optional.
5. If you enabled Accessibility or Screen Recording while the app was running, quit and reopen it from `/Applications`.

The DMG includes `LEEME - Permisos.txt` (Spanish permission checklist), an `Applications` shortcut and the signed app. Signing, notarization and the full permission matrix are in [docs/DMG.md](docs/DMG.md) and [docs/PERMISSIONS.md](docs/PERMISSIONS.md).

> **Current build status — free local build (no paid Apple account required).**
> The published `v0.6.5` DMG is signed locally with the self-signed **`MacTaskbarRS Dev`** certificate; it is **not** signed with a paid Apple Developer ID and is **not** notarized. It works on this Mac and trusted Macs; on another Mac macOS may show a Gatekeeper warning (use *right-click → Open* or *System Settings → Privacy & Security → Open Anyway*). You do **not** need to pay for an Apple Developer Program to build, install or use the app: the free local build needs only macOS 14.2+, Xcode Command Line Tools (`xcode-select --install`) and Rust stable (`rustup`), then `./scripts/build.sh`, `./scripts/install.sh`, `./scripts/package.sh` and `./scripts/dmg.sh` (optionally `./scripts/setup-signing-cert.sh` once so TCC grants survive local rebuilds). A paid Developer ID + notarization is **optional** and only removes the Gatekeeper warning when distributing the DMG publicly; exact steps are in [docs/DMG.md](docs/DMG.md).

![Mac Taskbar RS taskbar](docs/screenshots/taskbar.png)

## Overview

Mac Taskbar RS replaces the default macOS Dock workflow with a compact, always-on-top taskbar and a set of native-feeling desktop tools built on **Tauri 2**, **Rust**, and small **Swift/CoreAudio** helpers:

- **Taskbar** — one full-width bottom bar per display: pinned apps with running indicators, every open app (like the Dock, even minimized or on another Space), grouped windows per display, tray icons and clock on the primary bar.
- **Window previews & actions** — hover an app to see thumbnails of its windows with **Minimizar/Restaurar**, **Maximizar/Restaurar tamaño** and **Cerrar**; right-click for a Windows-style menu with a header, icons, per-window entries for grouped apps, Minimizar/Maximizar/Cerrar, **Anclar o Desanclar de la barra de tareas** and **Finalizar tarea**. Right-clicking an empty area of the bar offers **Configuración de la barra de tareas…** (accent colour, opacity, lock, previews, clock, Explorer session), Mostrar el escritorio, Administrador de actividades, Configuración del sistema, Bloquear la barra de tareas and Restablecer apps fijadas. Pinned apps persist between runs and can be reordered by dragging them along the bar; Start favourites (right-click a tile to toggle), Explorer tabs/zoom/favourites/window bounds and per-app volume gains plus the 150 % boost switch are also remembered.
- **Start menu** — two-column launcher with categories, favourites grid, search (`⌘K`) and a compact profile/power footer.
- **Wi-Fi** — opens the native macOS Wi-Fi menu (real networks, connected network, passwords) when Accessibility is granted; otherwise shows a fallback panel with the connected network marked and saved networks.
- **Volume mixer** — output/input sliders, mute, a real list of apps with audio, per-app volume/mute and a **150% boost** using Core Audio Process Taps with a soft limiter.
- **Explorer** — a Dolphin/Windows Explorer inspired file manager with tabs, split view, breadcrumbs, recursive search, filters, a **preview side pane** and native macOS menu bar with Archivo/Editar/Ver/Ir/Ventana/Ayuda, **Abrir con…** (open files or whole folders in any app, e.g. Visual Studio Code as a workspace), image thumbnails, Quick Look, drag & drop, ZIP compress/extract, an embedded `zsh` terminal and a properties panel with SHA-256.

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/start-menu.png" alt="Start menu" width="420" /><br/><sub><b>Start menu</b> — categories, favourites, ⌘K search, profile and icon-only power actions.</sub></td>
    <td align="center"><img src="docs/screenshots/volume-mixer.png" alt="Volume mixer" width="300" /><br/><sub><b>Volume mixer</b> — output, input, apps, mute and 150% boost.</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/wifi-panel.png" alt="Wi-Fi panel" width="320" /><br/><sub><b>Wi-Fi fallback panel</b> — connected network marked; native menu provides all nearby networks.</sub></td>
    <td align="center"><img src="docs/screenshots/explorer-icons.png" alt="Explorer icon view with native icons and preview pane" width="640" /><br/><sub><b>Explorer</b> — native macOS file/folder icons, Quick Look PDF/Office previews, preview side pane and its own <b>Explorador</b> menu-bar identity.</sub></td>
  </tr>
</table>

### Explorer at a glance

![Explorer icon view with native icons, PDF previews and preview pane](docs/screenshots/explorer-icons.png)

<p align="center"><sub><b>Icon view</b> with real macOS icons, Quick Look page previews for PDF/Office, image thumbnails, preview side pane and the separate <b>Explorador</b> identity (menu bar, Dock folder icon, Cmd+Tab).</sub></p>

![Explorer split view with terminal](docs/screenshots/explorer-split-terminal.png)

<p align="center"><sub><b>Split view (F3)</b> with details + icons panes and the embedded terminal (F4) following the active folder.</sub></p>

| Details view | Image preview |
| --- | --- |
| ![Explorer details](docs/screenshots/explorer-details.png) | ![Quick Look preview](docs/screenshots/explorer-quicklook.png) |

## Highlights

- **Native-feeling UI** — dark translucent glass, SF-style typography, custom SVG icons, 16 px radii and subtle focus states.
- **Real system integration** — Accessibility window lift (any window overlapping the taskbar, on any display, is moved or resized above it), multi-display taskbars, native Wi-Fi menu, Core Audio taps, `portable-pty` terminals and `trash` for safe deletion.
- **Rust backend** — file operations, metadata, POSIX permissions, SHA-256, volume/free-space queries, audio mixer IPC and PTY management run outside the WebView.
- **Privacy-first defaults** — no telemetry, no network access, no analytics. Everything runs locally.
- **Fast login start** — optional `LaunchDaemon` + user watchdog bypass the ~60 s delay macOS applies to login items.
- **Single app bundle** — `MacTaskbarRS.app` contains the taskbar, Start menu, quick settings and Explorer.

## Explorer features

| Area | What is included |
| --- | --- |
| Tabs & navigation | `⌘T`, `⌘W`, `⌘⇧T`, back/forward, up, reload, Home, editable path (`⌘L`), copy path (`⌘⌥C`), context menu: open in new tab / open terminal here / **Abrir con…** and **Abrir carpeta con…** |
| Address bar | Clickable breadcrumbs, path editing with autocomplete-friendly input, copy path button |
| Search & filters | Instant filtering by name plus type (folders/images/code/documents/audio/video), modified date and size; recursive subfolder search with the magnifier toggle (BFS, bounded, skips symlinked/heavy folders) |
| Sidebar | Quick places (Desktop, Downloads, Documents, Images, Music, Movies, Code when present), volumes, favourites, colour tag legend |
| Views | Details, icons (real image thumbnails + native macOS file/folder icons, Quick Look page previews for PDF/Office), list, compact columns; zoom slider |
| Preview | Right-hand preview pane for the selected file: images, text/code (up to 160 KB), Quick Look thumbnails for PDFs/video/Office/audio, folder/selection summaries, and a native Quick Look button; toggle with **Vista previa** or *Ver → Vista previa* |
| File operations | New folder/file, cut, copy, paste, rename, move to Trash, compress to ZIP, extract ZIP (validated entries, no symlinks/traversal), reveal in Finder, copy path, properties |
| Open with… | Any installed `.app` or custom app bundle (native chooser), suggested editors/IDEs for folders (Visual Studio Code, Cursor, Zed, Xcode, terminals…), recent apps, icons, search and keyboard navigation; folders open as projects/workspaces in the chosen app |
| Drag & drop | Move between panes/folders; hold `⌥` to copy |
| Preview | Real image thumbnails in icon view; `Space` or context menu opens native Quick Look |
| Split view | `F3` — two independent panes with their own path, history, sort, view, selection and zoom |
| Terminal | `F4` — xterm.js + `portable-pty`; follows the active pane with transparent `cd` |
| Properties | Name, path, type, size, dates, POSIX mode, owner/group, item count, SHA-256 on demand |
| Status bar | Selection count/size, free space, zoom, view switch |

See [docs/SHORTCUTS.md](docs/SHORTCUTS.md) for the complete shortcut list.

### File access permissions

macOS protects **Desktop**, **Documents**, **Downloads**, removable and network volumes through TCC. The Explorer asks for each folder the first time it needs it, with the usage description stored in `Info.plist`; after you click **Allow** the grant is remembered across restarts and across updates signed with the same `MacTaskbarRS Dev` identity. If a folder is denied, the pane shows **Abrir Ajustes de Archivos** and **Reintentar**. Recursive searches started from Home skip the protected/content top-level folders (`Desktop`, `Documents`, `Downloads`, `Library`, `Movies`, `Music`, `Pictures`) so a search never triggers a stack of folder, Photos or Apple Music dialogs (searching inside them directly still works once allowed). To browse everything without per-folder prompts, grant **Full Disk Access** to MacTaskbarRS in System Settings → Privacy & Security. Details and reset commands: [docs/PERMISSIONS.md](docs/PERMISSIONS.md).

## Architecture

```mermaid
flowchart LR
  subgraph WebViews["Tauri WebViews (HTML/CSS/JS)"]
    TB[Taskbar]
    SM[Start menu]
    WI[Wi-Fi panel]
    VO[Volume mixer]
    EX[Explorer + xterm.js]
  end

  subgraph Rust["Rust core (main.rs + explorer.rs)"]
    IPC[Tauri commands]
    WIN[Window / AX window lift]
    WIFI[Wi-Fi bridge]
    AUDIO[Audio mixer bridge]
    FS[File system + PTY]
  end

  subgraph Helpers["Native helpers"]
    AM[audio-mixer<br/>Process Taps]
    AA[audio-apps<br/>CoreAudio process list]
  end

  subgraph macOS["macOS"]
    AX[Accessibility / WindowServer]
    CA[Core Audio]
    PTY[zsh / PTY]
    DISK[APFS / Trash / Volumes]
  end

  TB --> IPC
  SM --> IPC
  WI --> IPC
  VO --> IPC
  EX --> IPC
  IPC --> WIN --> AX
  IPC --> WIFI --> AX
  IPC --> AUDIO --> AM --> CA
  IPC --> AA --> CA
  IPC --> FS --> PTY
  FS --> DISK
```

More detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Requirements

- macOS **14.2 or newer** (Process Taps; macOS 15/26/27 recommended).
- **Xcode Command Line Tools** (`xcrun swiftc`, `codesign`).
- **Rust stable** (`rustup` / `cargo`).
- **No Node.js or npm required** — the UI is plain HTML/CSS/JS bundled by Tauri; xterm.js is vendored in `ui/vendor/`.
- No internet access at runtime. Building from source needs network access only for Cargo to fetch crates the first time.

## Build from source

```sh
git clone https://github.com/marianokpo/MacTaskbarRS.git mac-taskbar-rs
cd mac-taskbar-rs

# Run the Rust tests
cargo test --release --manifest-path src-tauri/Cargo.toml

# Build Swift helpers, Rust binary and the .app bundle
# (signed with MacTaskbarRS Dev when available, ad-hoc fallback)
./scripts/build.sh

# Copy to /Applications and restart the app
./scripts/install.sh
```

Optional login integration (fast start + watchdog):

```sh
./scripts/install-login-items.sh   # asks for administrator privileges
```

Create a distributable zip or DMG installer:

```sh
./scripts/package.sh
# -> dist/MacTaskbarRS-<version>.zip
./scripts/dmg.sh
# -> dist/MacTaskbarRS-<version>.dmg (+ .sha256)
```

The DMG contains the app, an `Applications` shortcut and a Spanish permissions guide; Developer ID signing, notarization and the permission matrix are documented in [docs/DMG.md](docs/DMG.md).

Manual build and signing instructions, including Developer ID notarization, are in [docs/BUILDING.md](docs/BUILDING.md).

## Permissions

macOS protects several capabilities behind Privacy & Security. Grant only what you need:

| Permission | Used for | Required? |
| --- | --- | --- |
| **Accessibility** | Stopping any window from being covered by the taskbar on every display; opening the native Wi-Fi menu | Recommended (the tray shows a warning icon and links to Settings when missing) |
| **Automation (System Events)** | Log out / restart / shut down from the Start menu; native Wi-Fi menu click | On first power action |
| **Screen Recording** | Window thumbnails in the hover previews (captured via `screencapture`); titles come from Accessibility | Recommended (without it previews show placeholder cards and an "Abrir Ajustes" shortcut) |
| **System Audio Recording** | Per-app volume, mute and 150% boost via Process Taps | Only for per-app volume / boost |
| **Files and Folders** | Explorer access to Documents, Desktop, Downloads, etc. | On first access |
| **Full Disk Access** | Unrestricted browsing in Explorer | Optional |

The explorer window itself is constrained above the taskbar by Tauri (no Accessibility required). While open it behaves like a regular macOS app (movable/resizable native window, own **Explorador** menu-bar identity, folder Dock icon and Cmd+Tab entry); closing it restores the *Mac Taskbar RS* Dock-less accessory mode. Secondary windows (Start, popovers, Explorer, previews, menus and settings) are created lazily on first use; a persistent `window-bridge` helper and a shared 350 ms window cache keep polling light. The taskbar spans every active display: each bar lists only the windows on its screen, and Start opens on the display whose bar you clicked. See [docs/PERMISSIONS.md](docs/PERMISSIONS.md) for TCC details and how to refresh permissions after rebuilding an ad-hoc signed app (after an ad-hoc rebuild the Accessibility entry may look enabled while being stale — toggle **MacTaskbarRS** off and on again).

## Repository layout

```
mac-taskbar-rs/
├── src-tauri/
│   ├── src/
│   │   ├── main.rs          # Taskbar, Start, Wi-Fi, volume bridge, AX lift, window setup
│   │   └── explorer.rs      # File system commands, properties/hash and PTY sessions
│   ├── capabilities/        # Tauri ACL (core:event listen/unlisten)
│   ├── tauri.conf.json      # Windows, asset protocol and bundle configuration
│   └── Cargo.toml
├── ui/
│   ├── index.html/main.js   # Taskbar window
│   ├── start.*              # Start menu
│   ├── wifi.*               # Wi-Fi panel
│   ├── volume.*             # Volume mixer
│   ├── explorer.*           # File explorer
│   ├── vendor/              # xterm.js + fit addon (vendored)
│   └── icons/               # App/tray icons
├── scripts/                 # Swift helpers, build/package/dmg/install/signing scripts
├── docs/                    # Architecture, permissions, DMG guide, shortcuts, screenshots
├── .github/workflows/       # CI (main/development) and tag-driven Release workflow
├── dist/MacTaskbarRS.app/   # App template (Info.plist, icon)
├── CHANGELOG.md
├── CONTRIBUTING.md
├── SECURITY.md
└── LICENSE
```

## Configuration

- **Startup delay**: install the LaunchDaemon via `scripts/install-login-items.sh`. The user watchdog checks every 10 s and relaunches the app if it is not running.
- **Wi-Fi menu position**: the native Wi-Fi item is clicked via `System Events`; if the menu bar layout changes, adjust `~/Library/Application Support/MacTaskbarRS/wifi-menu.json` with `{"rightOffset": 303}`.
- **App gains**: stored in the WebView `localStorage` under `mactaskbar.volume.appGains`.
- **Explorer favourites / zoom**: stored in `localStorage` (`explorer.favorites`, `explorer.zoom`).

## Known limitations

- **Signing / Gatekeeper**: local builds use the stable `MacTaskbarRS Dev` certificate so TCC grants survive rebuilds on this Mac; other Macs may require right-click → Open. Public distribution should use Developer ID + notarization ([docs/DMG.md](docs/DMG.md)); switching certificates requires granting TCC permissions once again.
- **Explorer tags**: colour tags are shown as a legend; reading/writing Finder tags through `xattr` is on the roadmap.
- **Columns view** is a compact multi-column layout, not Finder's Miller columns yet.
- **Quick Look** uses `qlmanage -p`, which shows Apple's `[DEBUG]` label in the preview title.
- **HEIC/TIFF** images fall back to a native file icon in icon view; use Quick Look (`Space`) or a thumbnail-capable format to preview them inline.
- **Audio taps**: one private aggregate is created per modified app. Switching output devices while taps are active requires resetting that app to 100 % and adjusting again so the tap is recreated on the new device. Bluetooth headsets may expose their microphone stream because `IOProcStreamUsage` is not restricted yet.
- **Wi-Fi**: macOS does not expose nearby SSIDs to third-party apps without Location permission; the native menu is used for real networks. Opening it requires Accessibility.
- **Window thumbnails** require Screen Recording; titles come from Accessibility, so without it previews still list windows but show placeholder cards.
- **No auto-hide** for the taskbar yet; it is always visible.

## Security & privacy

- The app runs entirely on-device. There is no telemetry, analytics or remote code.
- The Explorer executes file operations as the logged-in user; the embedded terminal is a real `zsh` process with the user's permissions.
- The Tauri asset protocol is enabled to load local image thumbnails. The Explorer is intended for local files only.
- The audio mixer uses Apple's Process Taps (macOS 14.2+) and a private TCC preflight/request call to show the system audio prompt before creating a muting tap. It never taps an app without permission.
- Report security issues privately as described in [SECURITY.md](SECURITY.md).

## Roadmap

- Finder-style Miller columns and an inline preview pane that does not rely on `qlmanage [DEBUG]`.
- Optional indexed search and Finder tag read/write via `xattr`.
- `IOProcStreamUsage` restriction and hot-swap on output device changes.
- First-run permission assistant directly in Settings.
- Auto-hide taskbar option.

## Releases and Git flow

- **`main`** — stable release history; every commit is a tested release state.
- **`development`** — integration branch for the next release; feature/fix branches open pull requests against `development`.
- **Release flow** — bump the version in `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, update `CHANGELOG.md`, merge `development` into `main`, then tag `vX.Y.Z`.
- **GitHub Releases** — pushing a `v*` tag triggers `.github/workflows/release.yml`, which runs tests, builds the `.zip`, `.dmg` and `.dmg.sha256`, extracts the matching `CHANGELOG.md` section and creates the release. GitHub automatically attaches the source archives (`Source code (zip)` / `tar.gz`).
- Local packaging is identical: `./scripts/package.sh` and `./scripts/dmg.sh`.

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) for the Git flow, coding conventions and review checklist. Code comments and identifiers are kept in English; the UI copy is currently in Spanish.

## License

[MIT](LICENSE) © 2026 Mariano Damian Abadie.

## Acknowledgements

- [Tauri](https://tauri.app/) and [Rust](https://www.rust-lang.org/)
- [xterm.js](https://xtermjs.org/) and [portable-pty](https://crates.io/crates/portable-pty)
- [trash](https://crates.io/crates/trash) and [sha2](https://crates.io/crates/sha2)
- Apple's Core Audio Process Taps documentation and the macOS developer community.
