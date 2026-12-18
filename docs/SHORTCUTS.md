# Keyboard shortcuts

## Taskbar and Start menu

| Shortcut | Action |
| --- | --- |
| Click pinned **Explorador** / **Inicio › Explorador** | Open or focus the file Explorer |
| Click **Inicio** | Toggle the Start menu |
| `⌘K` (Start menu) | Focus the launcher search |
| `↑` / `↓` | Move through launcher results |
| `Enter` | Open the highlighted app |
| `Esc` | Clear search, or close the Start menu |
| Click outside | Close the Start menu |
| Click tray Wi-Fi | Open the native Wi-Fi menu (falls back to the panel) |
| Click tray volume | Open the volume mixer |

## Volume mixer

| Control | Action |
| --- | --- |
| Output slider | System output volume 0–100 % (or up to 150 % when boost is on) |
| Output mute button | Toggle system mute |
| `Máx 150 %` | Enable boost above 100 % (asks for System Audio Recording permission) |
| App slider | Per-app volume 0–150 % (native Process Tap + soft limiter) |
| App mute button | Mute/unmute that app |
| Input slider / mic button | Input volume and microphone mute |
| Gear | Open macOS Sound settings |
| `Esc` / click outside | Close the panel |

## Explorer

### Tabs and navigation

| Shortcut | Action |
| --- | --- |
| `⌘T` | New tab (current folder) |
| `⌘W` | Close active tab |
| `⌘⇧T` | Reopen last closed tab |
| `⌘[` / `⌘]` | Back / forward in the active pane |
| `⌘R` | Reload the active pane |
| `⌘⇧H` | Go to Home |
| `⌘L` | Edit the path in the address bar |
| `⌘⌥C` | Copy the current path |
| `⌘F` | Focus the search box |
| `Esc` | Close menus/modals or leave the current input |
| `↑` / `↓` | Move the selection through visible entries |
| `Enter` | Open the selected item |
| `Space` | Quick Look preview of the selected file |
| `F3` | Toggle split view |
| `F4` | Toggle the embedded terminal |

### File operations

| Shortcut | Action |
| --- | --- |
| `⌘⇧N` | New folder |
| `⌘C` / `⌘X` / `⌘V` | Copy / cut / paste |
| `F2` | Rename the selected item |
| `⌘⌫` (or `Delete`) | Move selection to Trash |
| `⌥Enter` | Properties (permissions, owner, SHA-256) |
| `⌘⇧.` | Show/hide dotfiles |

### Mouse

| Action | Result |
| --- | --- |
| Click | Select |
| `⌘`-click | Toggle selection |
| `⇧`-click | Select a range |
| Double-click | Open folder or file |
| Right-click | Context menu (Open, Quick Look, Cut/Copy/Paste, Rename, Trash, Reveal, Copy Path, Properties, New Folder) |
| Drag rows between panes/folders | Move (hold `⌥` to copy) |
| Drag a file onto a folder row | Move/copy into that folder |
| Status bar `−` / `+` or slider | Icon zoom |
| Toolbar/status view buttons | Details, icons, list, columns |

### Terminal

| Action | Result |
| --- | --- |
| `F4` | Show/hide terminal; first open starts `/bin/zsh -l` in the active pane |
| Navigate in Explorer | Sends a transparent `cd -- '<path>'` to the shell |
| Type / paste | Sent directly to the PTY via xterm.js |
| `Limpiar` | Clear the xterm.js buffer |
| `×` | Hide the terminal (the shell stays alive) |
