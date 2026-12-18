#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Mac Taskbar RS backend.
//!
//! Hosts the Tauri windows (taskbar, Start menu, quick settings and Explorer),
//! exposes native macOS integrations (window enumeration/lifting, Wi-Fi,
//! volume and Process Taps audio mixing) and forwards file-system/PTY work to
//! the Explorer module.

use accessibility::{AXAttribute, AXUIElement};
use accessibility_sys::{
    kAXValueTypeCGPoint, kAXValueTypeCGSize, AXIsProcessTrusted, AXUIElementRef,
    AXUIElementSetAttributeValue, AXValueCreate, AXValueGetValue, AXValueRef,
};
use core_foundation::base::{CFType, CFTypeRef, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::string::CFString;
use core_graphics::geometry::{CGPoint, CGSize};
use std::ffi::c_void;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::Manager;

#[cfg(target_os = "macos")]
extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
}

// Hover zones reported by every taskbar bar (global logical coordinates).
#[derive(Clone)]
struct HoverZone {
    key: String,
    rect: (f64, f64, f64, f64),
    request: PreviewRequest,
}

struct HoverRuntime {
    pending_key: Option<String>,
    pending_since: Option<Instant>,
    shown_key: Option<String>,
    hide_deadline: Option<Instant>,
    preview_rect: Option<(f64, f64, f64, f64)>,
    armed: bool,
}

// Each taskbar bar owns its zones; stored as (owner display id, zones) so one
// bar refreshing never overwrites the zones of another display.
static HOVER_ZONES: Mutex<Option<Arc<Vec<(u32, Vec<HoverZone>)>>>> = Mutex::new(None);
static MENU_RECT: Mutex<Option<(f64, f64, f64, f64)>> = Mutex::new(None);
// Becomes true once all mouse buttons are released after the menu opened, so the
// very right-click that opened it is never mistaken for an outside click.
static MENU_ARMED: AtomicBool = AtomicBool::new(false);
// Incremented whenever the preview is explicitly dismissed; an in-flight
// hover capture checks it before showing so it cannot pop up after a menu opens.
static PREVIEW_EPOCH: AtomicU64 = AtomicU64::new(0);

static HOVER_RUNTIME: Mutex<HoverRuntime> = Mutex::new(HoverRuntime {
    pending_key: None,
    pending_since: None,
    shown_key: None,
    hide_deadline: None,
    preview_rect: None,
    armed: true,
});
// Latest payloads so lazily created menu/preview windows can fetch their state
// when their page finishes loading (events emitted before load are not queued).
static LAST_MENU: Mutex<Option<WindowMenuPayload>> = Mutex::new(None);
static LAST_PREVIEW: Mutex<Option<PreviewPayload>> = Mutex::new(None);

#[tauri::command]
fn get_menu_state() -> Option<WindowMenuPayload> {
    LAST_MENU.lock().ok().and_then(|guard| guard.clone())
}

#[tauri::command]
fn get_preview_state() -> Option<PreviewPayload> {
    LAST_PREVIEW.lock().ok().and_then(|guard| guard.clone())
}

mod explorer;

// Window metadata returned to the taskbar running-window list.
#[derive(Serialize, Clone)]
struct WindowInfo {
    id: u32,
    pid: i32,
    title: String,
    minimized: bool,
    onscreen: bool,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    display_id: Option<u32>,
    maximized: bool,
}

// Running application grouped by bundle identifier (like the Dock).
#[derive(Serialize, Clone)]
struct RunningApp {
    key: String,
    name: String,
    bundle_id: String,
    path: String,
    pids: Vec<i32>,
    active: bool,
    hidden: bool,
    windows: Vec<WindowInfo>,
}

// Installed application discovered by scanning the standard Applications folders.
#[derive(Serialize, Clone)]
struct AppInfo {
    name: String,
    path: String,
}

#[derive(Deserialize)]
struct BridgeWindow {
    #[serde(default)]
    cg_id: u32,
    #[serde(default)]
    pid: i32,
    #[serde(default)]
    title: String,
    #[serde(default)]
    minimized: bool,
    #[serde(default)]
    onscreen: bool,
    #[serde(default)]
    x: f64,
    #[serde(default)]
    y: f64,
    #[serde(default)]
    width: f64,
    #[serde(default)]
    height: f64,
}

#[derive(Deserialize)]
struct BridgeApp {
    key: String,
    name: String,
    #[serde(default)]
    bundle_id: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    pids: Vec<i32>,
    #[serde(default)]
    active: bool,
    #[serde(default)]
    hidden: bool,
    #[serde(default)]
    windows: Vec<BridgeWindow>,
}

#[derive(Deserialize)]
struct BridgeList {
    #[serde(default)]
    apps: Vec<BridgeApp>,
}

fn window_bridge_helper() -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(resources) = exe.parent().and_then(|path| path.parent()) {
            let candidate = resources.join("Resources/window-bridge");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    let fallback = PathBuf::from("/Applications/MacTaskbarRS.app/Contents/Resources/window-bridge");
    if fallback.is_file() {
        Some(fallback)
    } else {
        None
    }
}

struct BridgeProcess {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

// Persistent `window-bridge serve` process and a short-lived window cache shared
// by all taskbars and the window-lift loop (avoids spawning a helper every poll).
static WINDOW_BRIDGE: Mutex<Option<BridgeProcess>> = Mutex::new(None);
static WINDOWS_CACHE: Mutex<Option<(Instant, Vec<RunningApp>)>> = Mutex::new(None);

fn spawn_bridge() -> Result<BridgeProcess, String> {
    let helper = window_bridge_helper().ok_or_else(|| "window-bridge no encontrado".to_string())?;
    let mut child = Command::new(helper)
        .arg("serve")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| error.to_string())?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "window-bridge sin stdin".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "window-bridge sin stdout".to_string())?;
    Ok(BridgeProcess {
        child,
        stdin,
        stdout: BufReader::new(stdout),
    })
}

fn bridge_request(request: &serde_json::Value) -> Result<serde_json::Value, String> {
    let line = request.to_string();
    let mut guard = WINDOW_BRIDGE
        .lock()
        .map_err(|_| "window-bridge bloqueado".to_string())?;
    for _attempt in 0..2 {
        if guard.is_none() {
            *guard = Some(spawn_bridge()?);
        }
        let process = guard.as_mut().expect("bridge just spawned");
        let sent = writeln!(process.stdin, "{line}").is_ok() && process.stdin.flush().is_ok();
        if sent {
            let mut response = String::new();
            match process.stdout.read_line(&mut response) {
                Ok(0) | Err(_) => { /* helper exited: restart below */ }
                Ok(_) => {
                    if let Ok(value) = serde_json::from_str::<serde_json::Value>(&response) {
                        return Ok(value);
                    }
                }
            }
        }
        if let Some(mut dead) = guard.take() {
            let _ = dead.child.kill();
            let _ = dead.child.wait();
        }
    }
    Err("window-bridge no respondió".to_string())
}

/// Enumerate every regular running application and its real windows, including
/// minimized windows and windows on other Spaces, through the persistent helper.
fn query_windows_from_bridge() -> Vec<RunningApp> {
    let Ok(value) = bridge_request(&serde_json::json!({ "cmd": "list" })) else {
        return Vec::new();
    };
    let Ok(list) = serde_json::from_value::<BridgeList>(value) else {
        return Vec::new();
    };

    list.apps
        .into_iter()
        .filter(|app| app.bundle_id != "com.mariano.mactaskbar")
        .map(|app| {
            let windows = app
                .windows
                .into_iter()
                .map(|window| {
                    let display =
                        display_containing(window.x, window.y, window.width, window.height);
                    let display_id = display.map(|display| display.id);
                    let maximized = display
                        .map(|display| {
                            is_window_maximized(
                                window.x,
                                window.y,
                                window.width,
                                window.height,
                                &display,
                                window.pid,
                                &window.title,
                            )
                        })
                        .unwrap_or(false);
                    WindowInfo {
                        id: window.cg_id,
                        pid: window.pid,
                        title: window.title,
                        minimized: window.minimized,
                        onscreen: window.onscreen,
                        x: window.x,
                        y: window.y,
                        width: window.width,
                        height: window.height,
                        display_id,
                        maximized,
                    }
                })
                .collect();
            RunningApp {
                key: app.key,
                name: app.name,
                bundle_id: app.bundle_id,
                path: app.path,
                pids: app.pids,
                active: app.active,
                hidden: app.hidden,
                windows,
            }
        })
        .collect()
}

/// Locate this process' own CGWindowID for the Explorer window (works even
/// when the window is minimized or on another Space).
#[cfg(target_os = "macos")]
fn find_own_explorer_cg_id(title: &str) -> u32 {
    use core_foundation::base::TCFType;
    use core_foundation::dictionary::CFDictionary;
    use core_foundation::number::CFNumber;
    use core_foundation::string::CFString;
    use core_graphics::window::{
        copy_window_info, kCGWindowListExcludeDesktopElements, kCGWindowListOptionAll,
        kCGWindowName, kCGWindowNumber, kCGWindowOwnerPID,
    };
    use std::ffi::c_void;

    let option = kCGWindowListOptionAll | kCGWindowListExcludeDesktopElements;
    let Some(list) = copy_window_info(option, 0) else {
        return 0;
    };
    let pid = std::process::id() as i32;
    let pid_key = unsafe { CFString::wrap_under_get_rule(kCGWindowOwnerPID) };
    let name_key = unsafe { CFString::wrap_under_get_rule(kCGWindowName) };
    let number_key = unsafe { CFString::wrap_under_get_rule(kCGWindowNumber) };
    for index in 0..list.len() {
        let Some(item) = list.get(index) else {
            continue;
        };
        let ptr: *const c_void = *item;
        let dict: CFDictionary<CFString, CFType> =
            unsafe { CFDictionary::wrap_under_get_rule(ptr as *const _) };
        let owner = dict
            .find(&pid_key)
            .and_then(|value| value.downcast::<CFNumber>())
            .and_then(|number| number.to_i32());
        if owner != Some(pid) {
            continue;
        }
        let name = dict
            .find(&name_key)
            .and_then(|value| value.downcast::<CFString>())
            .map(|value| value.to_string());
        if name.as_deref() != Some(title) {
            continue;
        }
        if let Some(id) = dict
            .find(&number_key)
            .and_then(|value| value.downcast::<CFNumber>())
            .and_then(|number| number.to_i32())
        {
            return id.max(0) as u32;
        }
    }
    0
}

/// Build the synthetic running-app entry for the Explorer window. The
/// persistent Swift helper filters by activation policy captured at launch, so
/// the app's own window is injected here while it is visible (visible/regular
/// app mode); this keeps the pinned Explorer icon and its hover preview in
/// sync without waiting for the helper's NSWorkspace cache.
#[cfg(target_os = "macos")]
fn own_explorer_running_app(app: &tauri::AppHandle) -> Option<RunningApp> {
    let window = app.get_webview_window("explorer")?;
    if !window.is_visible().unwrap_or(false) {
        return None;
    }
    let scale = window.scale_factor().unwrap_or(1.0) as f64;
    let position = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    let width = size.width as f64 / scale;
    let height = size.height as f64 / scale;
    if width < 120.0 || height < 80.0 {
        return None;
    }
    let x = position.x as f64 / scale;
    let y = position.y as f64 / scale;
    let title = "Explorador".to_string();
    let displays = active_displays();
    let display = display_containing(x, y, width, height);
    let display_id = display.map(|value| value.id);
    let maximized = display
        .map(|value| is_window_maximized(x, y, width, height, &value, std::process::id() as i32, &title))
        .unwrap_or(false);
    let scale_for_bundle = scale;
    let path = std::env::current_exe()
        .ok()
        .and_then(|exe| {
            exe.parent()
                .and_then(|p| p.parent())
                .and_then(|p| p.parent())
                .map(|p| p.to_path_buf())
        })
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();
    let _ = scale_for_bundle;
    let _ = displays;
    Some(RunningApp {
        key: "com.mariano.mactaskbar".to_string(),
        name: "Explorador".to_string(),
        bundle_id: "com.mariano.mactaskbar".to_string(),
        path,
        pids: vec![std::process::id() as i32],
        active: window.is_focused().unwrap_or(false),
        hidden: false,
        windows: vec![WindowInfo {
            id: find_own_explorer_cg_id(&title),
            pid: std::process::id() as i32,
            title,
            minimized: window.is_minimized().unwrap_or(false),
            onscreen: true,
            x,
            y,
            width,
            height,
            display_id,
            maximized,
        }],
    })
}

/// Cached window list: both taskbars and the lift loop poll independently, so a
/// 350 ms cache avoids duplicate helper round-trips.
fn list_windows_cached() -> Vec<RunningApp> {
    if let Ok(guard) = WINDOWS_CACHE.lock() {
        if let Some((at, apps)) = guard.as_ref() {
            if at.elapsed() < Duration::from_millis(350) {
                return apps.clone();
            }
        }
    }
    let apps = query_windows_from_bridge();
    if let Ok(mut guard) = WINDOWS_CACHE.lock() {
        *guard = Some((Instant::now(), apps.clone()));
    }
    apps
}

#[tauri::command]
fn list_windows(app: tauri::AppHandle) -> Vec<RunningApp> {
    let mut apps = list_windows_cached();
    #[cfg(target_os = "macos")]
    if let Some(explorer) = own_explorer_running_app(&app) {
        apps.push(explorer);
    }
    apps
}

/// Open System Settings on the Screen Recording pane without triggering the
/// system prompt (MacTaskbarRS is already registered once permission is granted).
#[tauri::command]
fn open_screen_recording_settings() -> Result<(), String> {
    Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        .status()
        .map_err(|e| e.to_string())
        .map(|_| ())
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PreviewWindowRequest {
    #[serde(default)]
    cg_id: u32,
    #[serde(default)]
    pid: i32,
    title: String,
    #[serde(default)]
    minimized: bool,
    #[serde(default)]
    maximized: bool,
    #[serde(default)]
    x: f64,
    #[serde(default)]
    y: f64,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PreviewRequest {
    app: String,
    #[serde(default)]
    icon: Option<String>,
    #[serde(default)]
    bundle_id: Option<String>,
    #[serde(default)]
    display_id: Option<u32>,
    anchor_x: f64,
    windows: Vec<PreviewWindowRequest>,
}

#[derive(Serialize, Clone)]
struct PreviewWindow {
    pid: i32,
    title: String,
    minimized: bool,
    maximized: bool,
    x: f64,
    y: f64,
    thumb: Option<String>,
}

#[derive(Serialize, Clone)]
struct PreviewPayload {
    app: String,
    icon: Option<String>,
    bundle_id: Option<String>,
    permission: bool,
    total: usize,
    windows: Vec<PreviewWindow>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct HoverZoneInput {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    app: String,
    #[serde(default)]
    icon: Option<String>,
    #[serde(default)]
    bundle_id: Option<String>,
    #[serde(default)]
    display_id: Option<u32>,
    anchor_x: f64,
    #[serde(default)]
    windows: Vec<PreviewWindowRequest>,
}

static APP_ICON_CACHE: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let value = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((value >> 18) & 63) as usize] as char);
        out.push(TABLE[((value >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((value >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(value & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

/// Resolve the real application icon from its bundle as a PNG data URL.
#[tauri::command]
fn app_icon(path: String) -> Option<String> {
    if path.is_empty() || path.contains('\0') || !path.starts_with('/') {
        return None;
    }
    if let Ok(cache) = APP_ICON_CACHE.lock() {
        if let Some((_, icon)) = cache.iter().find(|(cached, _)| cached == &path) {
            return Some(icon.clone());
        }
    }
    let response = bridge_request(&serde_json::json!({
        "cmd": "icon",
        "path": path,
        "size": 64,
    }))
    .ok()?;
    if response.get("ok").and_then(|value| value.as_bool()) != Some(true) {
        return None;
    }
    let data = response
        .get("data")
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty())?;
    let url = format!("data:image/png;base64,{data}");
    if let Ok(mut cache) = APP_ICON_CACHE.lock() {
        cache.push((path, url.clone()));
    }
    Some(url)
}

/// Native file/folder icons (NSWorkspace `icon(forFile:)`) served through the
/// persistent window bridge, cached by path and requested pixel size.
static ITEM_ICON_CACHE: Mutex<Option<HashMap<(String, u32), String>>> = Mutex::new(None);

fn item_icon_url(path: &str, size: u32) -> Option<String> {
    let key = (path.to_string(), size);
    if let Ok(guard) = ITEM_ICON_CACHE.lock() {
        if let Some(cache) = guard.as_ref() {
            if let Some(url) = cache.get(&key) {
                return Some(url.clone());
            }
        }
    }
    let response = bridge_request(&serde_json::json!({
        "cmd": "icon",
        "path": path,
        "size": size,
    }))
    .ok()?;
    if response.get("ok").and_then(|value| value.as_bool()) != Some(true) {
        return None;
    }
    let data = response
        .get("data")
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty())?;
    let url = format!("data:image/png;base64,{data}");
    if let Ok(mut guard) = ITEM_ICON_CACHE.lock() {
        let cache = guard.get_or_insert_with(HashMap::new);
        // Bound memory on folders with thousands of distinct files.
        if cache.len() >= 4096 {
            cache.clear();
        }
        cache.insert(key, url.clone());
    }
    Some(url)
}

#[tauri::command]
/// Return a rich native macOS icon for any file/folder path, for the
/// Explorer icon/list views. Runs off the UI thread because it talks to the
/// persistent window-bridge helper.
async fn item_icon(path: String, size: Option<u32>) -> Option<String> {
    if path.is_empty() || path.contains('\0') || !path.starts_with('/') {
        return None;
    }
    let side = size.unwrap_or(128).clamp(32, 256);
    tauri::async_runtime::spawn_blocking(move || item_icon_url(&path, side))
        .await
        .ok()
        .flatten()
}

/// Capture window thumbnails through the system `screencapture` tool. Because
/// it runs as a child of this app, macOS attributes Screen Recording to
/// MacTaskbarRS itself (already granted), instead of prompting for a helper.
fn capture_window_thumbnails(
    windows: &[PreviewWindowRequest],
) -> (HashMap<u32, String>, bool) {
    let permission = unsafe { CGPreflightScreenCaptureAccess() };
    if !permission {
        return (HashMap::new(), false);
    }

    let dir = std::env::temp_dir().join("mactaskbar-rs-previews");
    let _ = fs::create_dir_all(&dir);
    let mut thumbs: HashMap<u32, String> = HashMap::new();

    std::thread::scope(|scope| {
        let mut handles = Vec::new();
        for window in windows.iter().filter(|window| window.cg_id != 0).take(6) {
            let id = window.cg_id;
            let dir = dir.clone();
            handles.push(scope.spawn(move || {
                let raw = dir.join(format!("window-{id}.png"));
                let small = dir.join(format!("window-{id}-small.png"));
                let _ = fs::remove_file(&raw);
                let _ = fs::remove_file(&small);
                let status = Command::new("/usr/sbin/screencapture")
                    .args(["-x", "-o", "-l", &id.to_string()])
                    .arg(&raw)
                    .status();
                if !matches!(status, Ok(status) if status.success()) || !raw.is_file() {
                    return (id, None);
                }
                let status = Command::new("/usr/bin/sips")
                    .args(["-Z", "440"])
                    .arg(&raw)
                    .arg("--out")
                    .arg(&small)
                    .status();
                let path = if matches!(status, Ok(status) if status.success()) && small.is_file() {
                    small.clone()
                } else {
                    raw.clone()
                };
                let data = fs::read(&path).ok();
                let _ = fs::remove_file(&raw);
                let _ = fs::remove_file(&small);
                (id, data)
            }));
        }
        for handle in handles {
            if let Ok((id, Some(bytes))) = handle.join() {
                thumbs.insert(id, base64_encode(&bytes));
            }
        }
    });

    (thumbs, permission)
}

/// Capture thumbnails for the hovered app and show the preview panel just above
/// the taskbar, centred on the hovered button. When `zone_rect` is given the
/// pointer must still be inside it after capturing.
fn show_preview_now(
    app: &tauri::AppHandle,
    request: PreviewRequest,
    key: Option<String>,
    zone_rect: Option<(f64, f64, f64, f64)>,
) {
    use tauri::Emitter;

    let epoch = PREVIEW_EPOCH.load(Ordering::SeqCst);
    let (thumbs, permission) = capture_window_thumbnails(&request.windows);

    // The pointer may have left the button while thumbnails were captured.
    if let Some(rect) = zone_rect {
        let still_there = cursor_location()
            .map(|cursor| {
                let cx = cursor.x as f64;
                let cy = cursor.y as f64;
                cx >= rect.0 && cx < rect.0 + rect.2 && cy >= rect.1 && cy < rect.1 + rect.3
            })
            .unwrap_or(true);
        if !still_there {
            return;
        }
    }

    // A context menu (or another explicit dismissal) happened while capturing.
    if PREVIEW_EPOCH.load(Ordering::SeqCst) != epoch {
        return;
    }
    if MENU_RECT.lock().map(|guard| guard.is_some()).unwrap_or(false) {
        return;
    }

    let total = request.windows.len();
    let windows: Vec<PreviewWindow> = request
        .windows
        .iter()
        .take(6)
        .map(|window| PreviewWindow {
            pid: window.pid,
            title: window.title.clone(),
            minimized: window.minimized,
            maximized: window.maximized,
            x: window.x,
            y: window.y,
            thumb: thumbs
                .get(&window.cg_id)
                .map(|data| format!("data:image/png;base64,{data}")),
        })
        .collect();

    let count = windows.len().max(1) as f64;
    let width = (24.0 + count * 236.0 + (count - 1.0) * 10.0).min(980.0);
    let height = 252.0;
    let displays = active_displays();
    let display = request
        .display_id
        .and_then(|id| displays.iter().find(|display| display.id == id).copied())
        .unwrap_or_else(|| primary_display_from(&displays));
    let anchor_global_x = display.x + request.anchor_x;
    let taskbar_top = display.y + display.height - 48.0;
    let max_x = (display.x + display.width - width - 8.0).max(display.x);
    let x = (anchor_global_x - width / 2.0)
        .min(max_x)
        .max(display.x + 8.0);
    let y = (taskbar_top - height - 6.0).max(display.y + 8.0);

    let payload = PreviewPayload {
        app: request.app,
        icon: request.icon,
        bundle_id: request.bundle_id,
        permission,
        total,
        windows,
    };
    if let Ok(mut guard) = LAST_PREVIEW.lock() {
        *guard = Some(payload.clone());
    }

    if let Some(window) = ensure_window(app, "preview") {
        let _ = window.set_size(tauri::LogicalSize::new(width, height));
        let _ = window.set_position(tauri::LogicalPosition::new(x, y));
        let _ = app.emit_to("preview", "preview-data", &payload);
        let _ = window.show();
        if let Ok(mut state) = HOVER_RUNTIME.lock() {
            state.preview_rect = Some((x, y, width, height));
            state.shown_key = key;
            state.hide_deadline = None;
            state.pending_key = None;
            state.pending_since = None;
        }
    }
}

/// Show a preview directly (used by the hover monitor and as a manual command).
#[tauri::command]
fn show_window_preview(app: tauri::AppHandle, request: PreviewRequest) {
    show_preview_now(&app, request, None, None);
}

/// Hide the preview. An explicit hide re-arms hover only after the pointer
/// leaves all taskbar buttons, so clicking a preview action does not pop it up
/// again while the pointer is still over the preview area.
#[tauri::command]
fn hide_window_preview(app: tauri::AppHandle, delay_ms: Option<u64>) {
    PREVIEW_EPOCH.fetch_add(1, Ordering::SeqCst);
    let delay = delay_ms.unwrap_or(0).min(2000);
    if delay > 0 {
        std::thread::sleep(Duration::from_millis(delay));
    }
    if let Some(window) = app.get_webview_window("preview") {
        let _ = window.hide();
    }
    if let Ok(mut state) = HOVER_RUNTIME.lock() {
        state.preview_rect = None;
        state.shown_key = None;
        state.hide_deadline = None;
        state.pending_key = None;
        state.pending_since = None;
        state.armed = delay > 0;
    }
}

/// Register the hoverable buttons of one taskbar bar in global coordinates.
/// `bar_display_id` identifies which taskbar bar sent them.
#[tauri::command]
fn set_hover_zones(zones: Vec<HoverZoneInput>, bar_display_id: Option<u32>) {
    let displays = active_displays();
    let owner = bar_display_id
        .filter(|id| displays.iter().any(|display| display.id == *id))
        .unwrap_or_else(|| primary_display_from(&displays).id);
    let converted: Vec<HoverZone> = zones
        .into_iter()
        .filter(|zone| !zone.windows.is_empty())
        .map(|zone| {
            let display = zone
                .display_id
                .and_then(|id| displays.iter().find(|display| display.id == id).copied())
                .unwrap_or_else(|| primary_display_from(&displays));
            let bar_top = display.y + display.height - 48.0;
            let rect = (display.x + zone.x, bar_top + zone.y, zone.width, zone.height);
            let key = format!(
                "{}:{}:{}",
                display.id,
                zone.app,
                zone.windows
                    .iter()
                    .map(|window| format!("{}:{}", window.pid, window.title))
                    .collect::<Vec<_>>()
                    .join("|")
            );
            let request = PreviewRequest {
                app: zone.app,
                icon: zone.icon,
                bundle_id: zone.bundle_id,
                display_id: Some(display.id),
                anchor_x: zone.anchor_x,
                windows: zone.windows,
            };
            HoverZone {
                key,
                rect,
                request,
            }
        })
        .collect();
    if let Ok(mut guard) = HOVER_ZONES.lock() {
        let mut zones_by_display: Vec<(u32, Vec<HoverZone>)> = guard
            .as_ref()
            .map(|current| current.as_ref().clone())
            .unwrap_or_default();
        zones_by_display.retain(|(display_id, _)| *display_id != owner);
        zones_by_display.push((owner, converted));
        *guard = Some(Arc::new(zones_by_display));
    }
}

#[cfg(target_os = "macos")]
extern "C" {
    fn CGEventCreate(source: *const c_void) -> CFTypeRef;
    fn CGEventGetLocation(event: CFTypeRef) -> CGPoint;
    fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
}

fn cursor_location() -> Option<CGPoint> {
    unsafe {
        let event = CGEventCreate(std::ptr::null());
        if event.is_null() {
            return None;
        }
        let wrapped = CFType::wrap_under_create_rule(event);
        Some(CGEventGetLocation(wrapped.as_CFTypeRef()))
    }
}

/// Global pointer monitor: shows previews after a short dwell on any taskbar
/// button and hides them when the pointer leaves the button and the preview.
fn start_hover_monitor(app: tauri::AppHandle) {
    let mut previous_button_down = false;
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(60));
        let Some(cursor) = cursor_location() else {
            continue;
        };
        let cx = cursor.x as f64;
        let cy = cursor.y as f64;
        let now = Instant::now();
        let inside = |rect: (f64, f64, f64, f64)| {
            cx >= rect.0 && cx < rect.0 + rect.2 && cy >= rect.1 && cy < rect.1 + rect.3
        };

        // Close the right-click menu when a mouse button is pressed outside it.
        // The app is an accessory, so focus/blur events are not reliable here.
        let button_down = unsafe {
            CGEventSourceButtonState(0, 0) || CGEventSourceButtonState(0, 1)
        };
        let menu_rect = MENU_RECT.lock().ok().and_then(|guard| *guard);
        if let Some(rect) = menu_rect {
            if !button_down {
                MENU_ARMED.store(true, Ordering::SeqCst);
            } else if MENU_ARMED.load(Ordering::SeqCst)
                && !previous_button_down
                && !inside(rect)
            {
                if let Some(window) = app.get_webview_window("menu") {
                    let _ = window.hide();
                }
                if let Ok(mut guard) = MENU_RECT.lock() {
                    *guard = None;
                }
            }
            previous_button_down = button_down;
            // Do not pop up hover previews while the context menu is open.
            continue;
        }
        previous_button_down = button_down;

        let settings = load_settings();
        // Cheap Arc snapshot; zones themselves are never cloned unless shown.
        let zones_snapshot = HOVER_ZONES.lock().ok().and_then(|guard| guard.clone());
        let over_zone = if settings.previews_enabled {
            zones_snapshot.as_ref().and_then(|by_display| {
                by_display
                    .iter()
                    .flat_map(|(_, zones)| zones.iter())
                    .find(|zone| inside(zone.rect))
            })
        } else {
            None
        };

        enum Action {
            None,
            Hide,
            Show(PreviewRequest, String, (f64, f64, f64, f64)),
        }
        let action = {
            let Ok(mut state) = HOVER_RUNTIME.lock() else {
                continue;
            };
            let preview_rect = state.preview_rect;
            let over_preview = preview_rect.map(inside).unwrap_or(false);

            if over_preview {
                state.hide_deadline = None;
                Action::None
            } else if let Some(zone) = over_zone {
                state.hide_deadline = None;
                if !state.armed {
                    state.pending_key = None;
                    state.pending_since = None;
                    Action::None
                } else if state.shown_key.as_deref() == Some(zone.key.as_str()) {
                    state.pending_key = None;
                    state.pending_since = None;
                    Action::None
                } else if state.pending_key.as_deref() == Some(zone.key.as_str()) {
                    let elapsed = state
                        .pending_since
                        .map(|since| now.duration_since(since))
                        .unwrap_or_default();
                    if elapsed >= Duration::from_millis(settings.preview_delay_ms as u64) {
                        state.pending_key = None;
                        state.pending_since = None;
                        Action::Show(zone.request.clone(), zone.key.clone(), zone.rect)
                    } else {
                        Action::None
                    }
                } else {
                    state.pending_key = Some(zone.key.clone());
                    state.pending_since = Some(now);
                    Action::None
                }
            } else {
                state.armed = true;
                state.pending_key = None;
                state.pending_since = None;
                if preview_rect.is_some() {
                    match state.hide_deadline {
                        None => {
                            state.hide_deadline = Some(now + Duration::from_millis(240));
                            Action::None
                        }
                        Some(deadline) if now >= deadline => Action::Hide,
                        _ => Action::None,
                    }
                } else {
                    Action::None
                }
            }
        };

        match action {
            Action::None => {}
            Action::Hide => {
                if let Some(window) = app.get_webview_window("preview") {
                    let _ = window.hide();
                }
                if let Ok(mut state) = HOVER_RUNTIME.lock() {
                    state.preview_rect = None;
                    state.shown_key = None;
                    state.hide_deadline = None;
                }
            }
            Action::Show(request, key, rect) => {
                show_preview_now(&app, request, Some(key), Some(rect));
            }
        }
    });
}

fn ax_string_attr(window: &AXUIElement, name: &str) -> String {
    let attribute = AXAttribute::<CFType>::new(&CFString::new(name));
    window
        .attribute(&attribute)
        .ok()
        .and_then(|value| value.downcast::<CFString>())
        .map(|value| value.to_string())
        .unwrap_or_default()
}

fn ax_position(window: &AXUIElement) -> Option<CGPoint> {
    let attribute = AXAttribute::<CFType>::new(&CFString::new("AXPosition"));
    let value = window.attribute(&attribute).ok()?;
    let mut point = CGPoint { x: 0.0, y: 0.0 };
    let ok = unsafe {
        AXValueGetValue(
            value.as_CFTypeRef() as *mut c_void as AXValueRef,
            kAXValueTypeCGPoint,
            &mut point as *mut CGPoint as *mut c_void,
        )
    };
    if ok {
        Some(point)
    } else {
        None
    }
}

/// Find one of the app's Accessibility windows by title and top-left position.
fn find_ax_window(pid: i32, title: &str, x: f64, y: f64) -> Option<AXUIElement> {
    let application = AXUIElement::application(pid);
    let windows = application.attribute(&AXAttribute::windows()).ok()?;
    let mut best: Option<(AXUIElement, i32)> = None;
    for item in windows.iter() {
        let candidate: AXUIElement = (*item).clone();
        if ax_string_attr(&candidate, "AXRole") != "AXWindow" {
            continue;
        }
        let mut score = 0;
        if !title.is_empty() && ax_string_attr(&candidate, "AXTitle") == title {
            score += 4;
        }
        if let Some(position) = ax_position(&candidate) {
            let dx = (position.x as f64 - x).abs();
            let dy = (position.y as f64 - y).abs();
            if dx <= 4.0 && dy <= 4.0 {
                score += 3;
            } else if dx + dy <= 24.0 {
                score += 1;
            }
        }
        if score >= 3 && best.as_ref().map(|(_, s)| score > *s).unwrap_or(true) {
            best = Some((candidate, score));
        }
    }
    best.map(|(window, _)| window)
}

fn activate_app_by_bundle(bundle_id: Option<&str>, app: &str) -> Result<(), String> {
    let bundle = bundle_id.filter(|bundle| !bundle.is_empty());
    if app.is_empty()
        || app.contains('\0')
        || app.starts_with('-')
        || bundle.map(|value| value.contains('\0') || value.starts_with('-')).unwrap_or(false)
    {
        return Err(format!("app inválida: {app}"));
    }
    let status = match bundle {
        Some(bundle) => Command::new("open").args(["-b", bundle]).status(),
        None => Command::new("open").args(["-a", app]).status(),
    }
    .map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("no se pudo activar {app}"))
    }
}

fn set_ax_focused_window(application: &AXUIElement, window: &AXUIElement) {
    let attribute = CFString::new("AXFocusedWindow");
    unsafe {
        AXUIElementSetAttributeValue(
            application.as_CFTypeRef() as AXUIElementRef,
            attribute.as_concrete_TypeRef(),
            window.as_CFTypeRef(),
        );
    }
}

/// Bring a specific window to the front (restoring it first when minimized).
#[tauri::command]
fn activate_window(
    pid: i32,
    bundle_id: Option<String>,
    app: String,
    title: String,
    x: f64,
    y: f64,
) -> Result<(), String> {
    let window = find_ax_window(pid, &title, x, y)
        .ok_or_else(|| "ventana no encontrada".to_string())?;
    let _ = window.set_attribute(&AXAttribute::minimized(), CFBoolean::false_value());
    activate_app_by_bundle(bundle_id.as_deref(), &app)?;
    let _ = window.perform_action(&CFString::new("AXRaise"));
    let application = AXUIElement::application(pid);
    set_ax_focused_window(&application, &window);
    Ok(())
}

/// Minimize or restore a specific window.
#[tauri::command]
fn set_window_minimized(
    pid: i32,
    title: String,
    x: f64,
    y: f64,
    minimized: bool,
    bundle_id: Option<String>,
    app: String,
) -> Result<(), String> {
    let window = find_ax_window(pid, &title, x, y)
        .ok_or_else(|| "ventana no encontrada".to_string())?;
    if minimized {
        window
            .set_attribute(&AXAttribute::minimized(), CFBoolean::true_value())
            .map_err(|e| e.to_string())?;
    } else {
        let _ = window.set_attribute(&AXAttribute::minimized(), CFBoolean::false_value());
        activate_app_by_bundle(bundle_id.as_deref(), &app)?;
        let _ = window.perform_action(&CFString::new("AXRaise"));
        let application = AXUIElement::application(pid);
        set_ax_focused_window(&application, &window);
    }
    Ok(())
}

/// Press the close button of a specific window.
#[tauri::command]
fn close_window(pid: i32, title: String, x: f64, y: f64) -> Result<(), String> {
    let window = find_ax_window(pid, &title, x, y)
        .ok_or_else(|| "ventana no encontrada".to_string())?;
    let close = AXAttribute::<CFType>::new(&CFString::new("AXCloseButton"));
    let value = window.attribute(&close).map_err(|e| e.to_string())?;
    let button = unsafe {
        AXUIElement::wrap_under_get_rule(value.as_CFTypeRef() as AXUIElementRef)
    };
    button
        .perform_action(&CFString::new("AXPress"))
        .map_err(|e| e.to_string())
}

// Usable area of a display: below the menu bar and above the 48 px taskbar.
fn usable_bounds(display: &DisplayBounds) -> (f64, f64, f64, f64) {
    (
        display.x,
        display.y + 33.0,
        display.width,
        (display.height - 33.0 - 48.0).max(120.0),
    )
}

fn is_maximized_bounds(x: f64, y: f64, width: f64, height: f64, display: &DisplayBounds) -> bool {
    let (ux, uy, uw, uh) = usable_bounds(display);
    let fills_usable_area = (x - ux).abs() <= 8.0
        && (y - uy).abs() <= 8.0
        && (width - uw).abs() <= 12.0
        && (height - uh).abs() <= 12.0;
    if fills_usable_area {
        return true;
    }
    // Apps with a maximum window size (for example System Settings, 865 px wide)
    // cannot fill the whole usable area. Treat a window anchored at the usable
    // top-left corner and spanning (almost) the full usable height as maximized.
    (x - ux).abs() <= 10.0
        && (y - uy).abs() <= 10.0
        && (height - uh).abs() <= 16.0
        && width >= uw * 0.5
}

fn ax_size(window: &AXUIElement) -> Option<CGSize> {
    let attribute = AXAttribute::<CFType>::new(&CFString::new("AXSize"));
    let value = window.attribute(&attribute).ok()?;
    let mut size = CGSize {
        width: 0.0,
        height: 0.0,
    };
    let ok = unsafe {
        AXValueGetValue(
            value.as_CFTypeRef() as *mut c_void as AXValueRef,
            kAXValueTypeCGSize,
            &mut size as *mut CGSize as *mut c_void,
        )
    };
    if ok {
        Some(size)
    } else {
        None
    }
}

fn set_ax_frame(window: &AXUIElement, x: f64, y: f64, width: f64, height: f64) {
    let size_attr = AXAttribute::<CFType>::new(&CFString::new("AXSize"));
    let position_attr = AXAttribute::<CFType>::new(&CFString::new("AXPosition"));
    if let Some(value) = make_ax_value(
        kAXValueTypeCGSize,
        &CGSize { width, height },
    ) {
        let _ = window.set_attribute(&size_attr, value);
        std::thread::sleep(Duration::from_millis(40));
    }
    if let Some(value) = make_ax_value(kAXValueTypeCGPoint, &CGPoint { x, y }) {
        let _ = window.set_attribute(&position_attr, value);
    }
}

struct SavedFrame {
    pid: i32,
    title: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

static RESTORE_FRAMES: Mutex<Vec<SavedFrame>> = Mutex::new(Vec::new());

fn has_saved_frame(pid: i32, title: &str) -> bool {
    RESTORE_FRAMES
        .lock()
        .map(|store| {
            store
                .iter()
                .any(|frame| frame.pid == pid && frame.title == title)
        })
        .unwrap_or(false)
}

fn is_window_maximized(x: f64, y: f64, width: f64, height: f64, display: &DisplayBounds, pid: i32, title: &str) -> bool {
    has_saved_frame(pid, title) || is_maximized_bounds(x, y, width, height, display)
}

/// Maximize a window to the usable area above the taskbar, or restore its
/// previous frame when it is already maximized.
#[tauri::command]
fn toggle_maximize_window(pid: i32, title: String, x: f64, y: f64) -> Result<(), String> {
    let window = find_ax_window(pid, &title, x, y)
        .ok_or_else(|| "ventana no encontrada".to_string())?;
    let full_screen = AXAttribute::<CFType>::new(&CFString::new("AXFullScreen"));
    if window
        .attribute(&full_screen)
        .ok()
        .and_then(|value| value.downcast::<CFBoolean>())
        .map(|value| bool::from(value))
        .unwrap_or(false)
    {
        return Err("la ventana está en pantalla completa".to_string());
    }
    let position =
        ax_position(&window).ok_or_else(|| "no se pudo leer la posición".to_string())?;
    let size = ax_size(&window).ok_or_else(|| "no se pudo leer el tamaño".to_string())?;
    let displays = active_displays();
    let display = display_containing(
        position.x as f64,
        position.y as f64,
        size.width as f64,
        size.height as f64,
    )
    .unwrap_or_else(|| primary_display_from(&displays));
    let (ux, uy, uw, uh) = usable_bounds(&display);

    if is_window_maximized(
        position.x as f64,
        position.y as f64,
        size.width as f64,
        size.height as f64,
        &display,
        pid,
        &title,
    ) {
        let saved = RESTORE_FRAMES
            .lock()
            .ok()
            .and_then(|mut store| {
                store
                    .iter()
                    .rposition(|frame| frame.pid == pid && frame.title == title)
                    .map(|index| store.remove(index))
            });
        if let Some(frame) = saved {
            set_ax_frame(&window, frame.x, frame.y, frame.width, frame.height);
        } else {
            let width = (uw * 0.72).round();
            let height = (uh * 0.72).round();
            let rx = (ux + (uw - width) / 2.0).round();
            let ry = (uy + (uh - height) / 2.0).round();
            set_ax_frame(&window, rx, ry, width, height);
        }
    } else {
        if let Ok(mut store) = RESTORE_FRAMES.lock() {
            store.retain(|frame| !(frame.pid == pid && frame.title == title));
            store.push(SavedFrame {
                pid,
                title: title.clone(),
                x: position.x as f64,
                y: position.y as f64,
                width: size.width as f64,
                height: size.height as f64,
            });
        }
        set_ax_frame(&window, ux, uy, uw, uh);
    }
    Ok(())
}

/// Force-quit every process of an application (Windows' "End task").
#[tauri::command]
fn force_quit_app(pids: Vec<i32>, app: String) -> Result<(), String> {
    let self_pid = std::process::id() as i32;
    let mut terminated = false;
    for pid in pids {
        if pid <= 1 || pid == self_pid {
            continue;
        }
        let ok = Command::new("/bin/kill")
            .args(["-9", &pid.to_string()])
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
        terminated = terminated || ok;
    }
    if terminated {
        Ok(())
    } else {
        Err(format!("no se pudo finalizar {app}"))
    }
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WindowMenuRequest {
    app: String,
    #[serde(default)]
    icon: Option<String>,
    #[serde(default)]
    bundle_id: Option<String>,
    #[serde(default)]
    pids: Vec<i32>,
    #[serde(default)]
    path: String,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    pin_id: Option<String>,
    #[serde(default)]
    display_id: Option<u32>,
    anchor_x: f64,
    #[serde(default)]
    windows: Vec<PreviewWindowRequest>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WindowMenuItem {
    id: String,
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    danger: bool,
    separator_before: bool,
    disabled: bool,
    section: bool,
    checked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    window_index: Option<usize>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WindowMenuPayload {
    app: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bundle_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pin_id: Option<String>,
    pids: Vec<i32>,
    path: String,
    windows: Vec<PreviewWindowRequest>,
    items: Vec<WindowMenuItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    display_id: Option<u32>,
    anchor_x: f64,
}

fn menu_item(
    id: &str,
    label: &str,
    icon: &str,
    danger: bool,
    separator_before: bool,
    disabled: bool,
) -> WindowMenuItem {
    WindowMenuItem {
        id: id.to_string(),
        label: label.to_string(),
        icon: if icon.is_empty() {
            None
        } else {
            Some(icon.to_string())
        },
        danger,
        separator_before,
        disabled,
        section: false,
        checked: false,
        window_index: None,
    }
}

fn menu_section(label: &str) -> WindowMenuItem {
    WindowMenuItem {
        id: "section".to_string(),
        label: label.to_string(),
        icon: None,
        danger: false,
        separator_before: false,
        disabled: true,
        section: true,
        checked: false,
        window_index: None,
    }
}

fn menu_window_item(index: usize, title: &str) -> WindowMenuItem {
    WindowMenuItem {
        id: "activate-window".to_string(),
        label: title.to_string(),
        icon: Some("window".to_string()),
        danger: false,
        separator_before: false,
        disabled: false,
        section: false,
        checked: false,
        window_index: Some(index),
    }
}

fn show_menu_window(
    app: &tauri::AppHandle,
    payload: &WindowMenuPayload,
    display_id: Option<u32>,
    anchor_x: f64,
) -> Result<(), String> {
    use tauri::Emitter;

    let width = 292.0;
    let header = if payload.app.is_empty() { 0.0 } else { 46.0 };
    let mut height = 22.0 + header;
    for item in &payload.items {
        if item.separator_before {
            height += 9.0;
        }
        height += if item.section { 22.0 } else { 31.0 };
    }
    let displays = active_displays();
    let display = display_id
        .and_then(|id| displays.iter().find(|display| display.id == id).copied())
        .unwrap_or_else(|| primary_display_from(&displays));
    let bar_top = display.y + display.height - 48.0;
    let x = (display.x + anchor_x - width / 2.0)
        .min((display.x + display.width - width - 8.0).max(display.x))
        .max(display.x + 8.0);
    let y = (bar_top - height - 6.0).max(display.y + 8.0);

    if let Ok(mut guard) = LAST_MENU.lock() {
        *guard = Some(payload.clone());
    }
    if let Some(window) = ensure_window(app, "menu") {
        let _ = window.set_size(tauri::LogicalSize::new(width, height));
        let _ = window.set_position(tauri::LogicalPosition::new(x, y));
        let _ = app.emit_to("menu", "window-menu-data", payload);
        let _ = window.show();
        let _ = window.set_focus();
        MENU_ARMED.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = MENU_RECT.lock() {
            *guard = Some((x, y, width, height));
        }
    }
    Ok(())
}

/// Windows-style context menu for a taskbar app button (right click).
#[tauri::command]
fn show_window_menu(app: tauri::AppHandle, request: WindowMenuRequest) -> Result<(), String> {
    let windows = request.windows;
    let is_explorer = request.path == "__explorer";
    let mut items = Vec::new();
    if is_explorer {
        items.push(menu_item(
            "open-explorer",
            "Abrir Explorador",
            "folder",
            false,
            false,
            false,
        ));
    } else if windows.len() == 1 {
        let window = &windows[0];
        items.push(menu_item(
            "toggle-minimize",
            if window.minimized { "Restaurar" } else { "Minimizar" },
            if window.minimized { "restore" } else { "minimize" },
            false,
            false,
            false,
        ));
        items.push(menu_item(
            "toggle-maximize",
            if window.maximized { "Restaurar tamaño" } else { "Maximizar" },
            if window.maximized { "restore" } else { "maximize" },
            false,
            false,
            false,
        ));
        items.push(menu_item(
            "close-window",
            "Cerrar ventana",
            "close",
            false,
            true,
            false,
        ));
    } else if windows.len() > 1 {
        items.push(menu_section("Ventanas"));
        for (index, window) in windows.iter().take(8).enumerate() {
            let title = if window.title.trim().is_empty() {
                request.app.as_str()
            } else {
                window.title.as_str()
            };
            items.push(menu_window_item(index, title));
        }
        items.push(menu_item(
            "minimize-all",
            "Minimizar todo",
            "minimize",
            false,
            true,
            false,
        ));
        let all_maximized = windows.iter().all(|window| window.maximized);
        items.push(menu_item(
            "maximize-all",
            "Maximizar todo",
            "maximize",
            false,
            false,
            all_maximized,
        ));
        items.push(menu_item(
            "close-all",
            "Cerrar todas las ventanas",
            "close",
            false,
            false,
            false,
        ));
    } else {
        items.push(menu_item(
            "activate-app",
            if request.pids.is_empty() { "Abrir" } else { "Activar" },
            "open",
            false,
            false,
            false,
        ));
    }

    let lock_taskbar = load_settings().lock_taskbar;
    if lock_taskbar {
        // Taskbar customization is locked: no pin/unpin entry.
    } else if request.pinned {
        items.push(menu_item(
            "unpin-app",
            "Desanclar de la barra de tareas",
            "unpin",
            false,
            true,
            false,
        ));
    } else if !is_explorer
        && (!request.path.is_empty()
            || request
                .bundle_id
                .as_deref()
                .map(|bundle| !bundle.is_empty())
                .unwrap_or(false))
    {
        items.push(menu_item(
            "pin-app",
            "Anclar a la barra de tareas",
            "pin",
            false,
            true,
            false,
        ));
    }
    if !request.pids.is_empty() || !windows.is_empty() {
        items.push(menu_item(
            "force-quit",
            "Finalizar tarea",
            "end",
            true,
            true,
            false,
        ));
    }

    let payload = WindowMenuPayload {
        app: request.app,
        icon: request.icon,
        bundle_id: request.bundle_id,
        pin_id: request.pin_id,
        pids: request.pids,
        path: request.path,
        windows,
        items,
        display_id: request.display_id,
        anchor_x: request.anchor_x,
    };
    show_menu_window(&app, &payload, request.display_id, request.anchor_x)
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct TaskbarMenuRequest {
    #[serde(default)]
    display_id: Option<u32>,
    anchor_x: f64,
}

/// Context menu shown when right-clicking an empty area of the taskbar.
#[tauri::command]
fn show_taskbar_menu(app: tauri::AppHandle, request: TaskbarMenuRequest) -> Result<(), String> {
    let lock_taskbar = load_settings().lock_taskbar;
    let mut lock_item = menu_item(
        "toggle-lock",
        "Bloquear la barra de tareas",
        "lock",
        false,
        true,
        false,
    );
    lock_item.checked = lock_taskbar;
    let items = vec![
        menu_item(
            "show-desktop",
            "Mostrar el escritorio",
            "desktop",
            false,
            false,
            false,
        ),
        menu_item(
            "open-taskbar-settings",
            "Configuración de la barra de tareas…",
            "sliders",
            false,
            true,
            false,
        ),
        menu_item(
            "open-activity",
            "Administrador de actividades",
            "activity",
            false,
            false,
            false,
        ),
        menu_item(
            "open-settings",
            "Configuración del sistema…",
            "settings",
            false,
            false,
            false,
        ),
        lock_item,
        menu_item(
            "reset-pinned",
            "Restablecer apps fijadas",
            "reset",
            false,
            false,
            lock_taskbar,
        ),
    ];
    let payload = WindowMenuPayload {
        app: String::new(),
        icon: None,
        bundle_id: None,
        pin_id: None,
        pids: Vec::new(),
        path: String::new(),
        windows: Vec::new(),
        items,
        display_id: request.display_id,
        anchor_x: request.anchor_x,
    };
    show_menu_window(&app, &payload, request.display_id, request.anchor_x)
}

#[tauri::command]
fn hide_window_menu(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("menu") {
        let _ = window.hide();
    }
    if let Ok(mut guard) = MENU_RECT.lock() {
        *guard = None;
    }
}

// ---- Application settings (persisted) --------------------------------------

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
struct ExplorerBounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Default for ExplorerBounds {
    fn default() -> Self {
        Self {
            x: 116.0,
            y: 108.0,
            width: 1280.0,
            height: 800.0,
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", default)]
struct AppSettings {
    lock_taskbar: bool,
    accent: String,
    bar_opacity: f64,
    show_windowless_apps: bool,
    previews_enabled: bool,
    preview_delay_ms: u32,
    show_seconds: bool,
    show_date: bool,
    explorer_restore_session: bool,
    start_favorites: Option<Vec<String>>,
    explorer_bounds: Option<ExplorerBounds>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            lock_taskbar: false,
            accent: "blue".to_string(),
            bar_opacity: 0.92,
            show_windowless_apps: true,
            previews_enabled: true,
            preview_delay_ms: 200,
            show_seconds: false,
            show_date: true,
            explorer_restore_session: true,
            start_favorites: None,
            explorer_bounds: None,
        }
    }
}

impl AppSettings {
    fn normalized(mut self) -> Self {
        const ACCENTS: [&str; 5] = ["blue", "green", "purple", "orange", "pink"];
        if !ACCENTS.contains(&self.accent.as_str()) {
            self.accent = "blue".to_string();
        }
        if !self.bar_opacity.is_finite() {
            self.bar_opacity = 0.92;
        }
        self.bar_opacity = self.bar_opacity.clamp(0.6, 1.0);
        self.preview_delay_ms = self.preview_delay_ms.min(1200);
        self
    }
}

static SETTINGS_CACHE: Mutex<Option<AppSettings>> = Mutex::new(None);

fn app_data_dir() -> Option<PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(PathBuf::from(home).join("Library/Application Support/com.mariano.mactaskbar"))
}

fn settings_path() -> Option<PathBuf> {
    app_data_dir().map(|dir| dir.join("settings.json"))
}

fn read_settings_file() -> AppSettings {
    let Some(path) = settings_path() else {
        return AppSettings::default();
    };
    let Ok(content) = fs::read_to_string(&path) else {
        return AppSettings::default();
    };
    serde_json::from_str::<AppSettings>(&content)
        .unwrap_or_default()
        .normalized()
}

/// Cached settings for hot paths (hover monitor, menu builders).
fn load_settings() -> AppSettings {
    if let Ok(guard) = SETTINGS_CACHE.lock() {
        if let Some(cached) = guard.as_ref() {
            return cached.clone();
        }
    }
    let settings = read_settings_file();
    if let Ok(mut guard) = SETTINGS_CACHE.lock() {
        *guard = Some(settings.clone());
    }
    settings
}

fn write_settings_file(settings: &AppSettings) -> Result<AppSettings, String> {
    let normalized = settings.clone().normalized();
    let path = settings_path().ok_or_else(|| "no se encontró la carpeta de usuario".to_string())?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, json).map_err(|e| e.to_string())?;
    fs::rename(&temp, &path).map_err(|e| e.to_string())?;
    if let Ok(mut guard) = SETTINGS_CACHE.lock() {
        *guard = Some(normalized.clone());
    }
    Ok(normalized)
}

fn notify_settings_changed(app: &tauri::AppHandle, settings: &AppSettings) {
    use tauri::Emitter;
    let _ = app.emit("settings-changed", settings.clone().normalized());
}

#[tauri::command]
fn get_settings() -> AppSettings {
    read_settings_file()
}

/// Update the user-editable settings; app-managed fields (Explorer window bounds,
/// Start favourites) are preserved from the current file.
#[tauri::command]
fn update_settings(app: tauri::AppHandle, mut settings: AppSettings) -> Result<AppSettings, String> {
    let current = read_settings_file();
    settings.explorer_bounds = current.explorer_bounds;
    settings.start_favorites = current.start_favorites;
    let saved = write_settings_file(&settings)?;
    notify_settings_changed(&app, &saved);
    Ok(saved)
}

/// Restore appearance/behaviour defaults, keeping pinned apps, Start favourites
/// and the remembered Explorer window bounds.
#[tauri::command]
fn reset_settings(app: tauri::AppHandle) -> Result<AppSettings, String> {
    let current = read_settings_file();
    let mut defaults = AppSettings::default();
    defaults.start_favorites = current.start_favorites;
    defaults.explorer_bounds = current.explorer_bounds;
    let saved = write_settings_file(&defaults)?;
    notify_settings_changed(&app, &saved);
    Ok(saved)
}

#[tauri::command]
fn toggle_taskbar_lock(app: tauri::AppHandle) -> Result<AppSettings, String> {
    let mut settings = read_settings_file();
    settings.lock_taskbar = !settings.lock_taskbar;
    let saved = write_settings_file(&settings)?;
    notify_settings_changed(&app, &saved);
    Ok(saved)
}

/// Persist the Start menu favourites (app names). An empty list clears them.
#[tauri::command]
fn set_start_favorites(app: tauri::AppHandle, favorites: Vec<String>) -> Result<AppSettings, String> {
    let mut settings = read_settings_file();
    settings.start_favorites = Some(favorites);
    let saved = write_settings_file(&settings)?;
    notify_settings_changed(&app, &saved);
    Ok(saved)
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SettingsWindowRequest {
    #[serde(default)]
    display_id: Option<u32>,
    anchor_x: f64,
}

/// Open the taskbar customization panel above the bar.
#[tauri::command]
fn show_taskbar_settings(app: tauri::AppHandle, request: SettingsWindowRequest) -> Result<(), String> {
    use tauri::Emitter;
    let settings = read_settings_file();
    let width = 480.0;
    let height = 640.0;
    let displays = active_displays();
    let display = request
        .display_id
        .and_then(|id| displays.iter().find(|display| display.id == id).copied())
        .unwrap_or_else(|| primary_display_from(&displays));
    let bar_top = display.y + display.height - 48.0;
    let x = (display.x + request.anchor_x - width / 2.0)
        .min((display.x + display.width - width - 8.0).max(display.x))
        .max(display.x + 8.0);
    let y = (bar_top - height - 8.0).max(display.y + 8.0);
    if let Some(window) = ensure_window(&app, "settings") {
        let _ = window.set_size(tauri::LogicalSize::new(width, height));
        let _ = window.set_position(tauri::LogicalPosition::new(x, y));
        let _ = app.emit_to("settings", "settings-data", &settings);
        let _ = window.show();
        let _ = window.set_focus();
    }
    Ok(())
}

#[tauri::command]
fn hide_taskbar_settings(app: tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("settings") {
        let _ = window.hide();
    }
}

// ---- Pinned applications (persisted between runs) --------------------------

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PinnedApp {
    id: String,
    name: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    bundle_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    #[serde(default)]
    builtin: bool,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PinnedAppInput {
    name: String,
    #[serde(default)]
    path: String,
    #[serde(default)]
    bundle_id: String,
}

fn default_pinned_apps() -> Vec<PinnedApp> {
    let entry = |id: &str, name: &str, path: &str, bundle_id: &str, icon: &str, builtin: bool| PinnedApp {
        id: id.to_string(),
        name: name.to_string(),
        path: path.to_string(),
        bundle_id: bundle_id.to_string(),
        icon: Some(icon.to_string()),
        builtin,
    };
    vec![
        entry(
            "explorer",
            "Explorador",
            "__explorer",
            "",
            "icons/explorer.svg",
            true,
        ),
        entry(
            "com.apple.finder",
            "Finder",
            "/System/Library/CoreServices/Finder.app",
            "com.apple.finder",
            "icons/finder.png",
            false,
        ),
        entry(
            "com.brave.Browser",
            "Brave",
            "/Applications/Brave Browser.app",
            "com.brave.Browser",
            "icons/brave.png",
            false,
        ),
        entry(
            "com.apple.apps.launcher",
            "Apps",
            "/System/Applications/Apps.app",
            "com.apple.apps.launcher",
            "icons/apps.png",
            false,
        ),
        entry(
            "com.apple.MobileSMS",
            "Mensajes",
            "/System/Applications/Messages.app",
            "com.apple.MobileSMS",
            "icons/messages.png",
            false,
        ),
        entry(
            "com.apple.mail",
            "Mail",
            "/System/Applications/Mail.app",
            "com.apple.mail",
            "icons/mail.png",
            false,
        ),
        entry(
            "com.apple.AppStore",
            "App Store",
            "/System/Applications/App Store.app",
            "com.apple.AppStore",
            "icons/appstore.png",
            false,
        ),
        entry(
            "com.apple.systempreferences",
            "Configuración",
            "/System/Applications/System Settings.app",
            "com.apple.systempreferences",
            "icons/settings.png",
            false,
        ),
    ]
}

fn pinned_apps_path() -> Option<PathBuf> {
    app_data_dir().map(|dir| dir.join("pinned_apps.json"))
}

fn load_pinned_apps() -> Vec<PinnedApp> {
    let Some(path) = pinned_apps_path() else {
        return default_pinned_apps();
    };
    let Ok(content) = fs::read_to_string(&path) else {
        return default_pinned_apps();
    };
    serde_json::from_str::<Vec<PinnedApp>>(&content).unwrap_or_else(|_| default_pinned_apps())
}

fn save_pinned_apps(apps: &[PinnedApp]) -> Result<(), String> {
    let path = pinned_apps_path().ok_or_else(|| "no se encontró la carpeta de usuario".to_string())?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(apps).map_err(|e| e.to_string())?;
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, json).map_err(|e| e.to_string())?;
    fs::rename(&temp, &path).map_err(|e| e.to_string())
}

fn notify_pinned_changed(app: &tauri::AppHandle) {
    use tauri::Emitter;
    let _ = app.emit("pinned-changed", ());
}

#[tauri::command]
fn get_pinned_apps() -> Vec<PinnedApp> {
    load_pinned_apps()
}

#[tauri::command]
fn pin_app(app: tauri::AppHandle, app_info: PinnedAppInput) -> Result<(), String> {
    let mut apps = load_pinned_apps();
    let id = if !app_info.bundle_id.is_empty() {
        app_info.bundle_id.clone()
    } else {
        app_info.path.clone()
    };
    if id.is_empty() {
        return Err("la app no tiene identificador".to_string());
    }
    if !apps.iter().any(|pinned| pinned.id == id) {
        apps.push(PinnedApp {
            id,
            name: app_info.name,
            path: app_info.path,
            bundle_id: app_info.bundle_id,
            icon: None,
            builtin: false,
        });
        save_pinned_apps(&apps)?;
        notify_pinned_changed(&app);
    }
    Ok(())
}

#[tauri::command]
fn unpin_app(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let mut apps = load_pinned_apps();
    let before = apps.len();
    apps.retain(|pinned| pinned.id != id);
    if apps.len() != before {
        save_pinned_apps(&apps)?;
        notify_pinned_changed(&app);
    }
    Ok(())
}

/// Reorder the pinned apps following the given id order (drag & drop in the bar).
#[tauri::command]
fn reorder_pinned_apps(app: tauri::AppHandle, ids: Vec<String>) -> Result<(), String> {
    let mut apps = load_pinned_apps();
    let mut ordered: Vec<PinnedApp> = Vec::with_capacity(apps.len());
    for id in &ids {
        if let Some(index) = apps.iter().position(|pinned| &pinned.id == id) {
            ordered.push(apps.remove(index));
        }
    }
    // Keep any pinned app missing from `ids` at the end instead of losing it.
    ordered.append(&mut apps);
    save_pinned_apps(&ordered)?;
    notify_pinned_changed(&app);
    Ok(())
}

#[tauri::command]
fn reset_pinned_apps(app: tauri::AppHandle) -> Result<(), String> {
    save_pinned_apps(&default_pinned_apps())?;
    notify_pinned_changed(&app);
    Ok(())
}

/// "Show desktop": minimize every normal window of the running applications.
#[tauri::command]
fn minimize_all_windows() -> Result<(), String> {
    let full_screen_attr = AXAttribute::<CFType>::new(&CFString::new("AXFullScreen"));
    for running in list_windows_cached() {
        for pid in running.pids {
            let application = AXUIElement::application(pid);
            let Ok(windows) = application.attribute(&AXAttribute::windows()) else {
                continue;
            };
            for item in windows.iter() {
                let window: AXUIElement = (*item).clone();
                if ax_string_attr(&window, "AXRole") != "AXWindow" {
                    continue;
                }
                let is_full_screen = window
                    .attribute(&full_screen_attr)
                    .ok()
                    .and_then(|value| value.downcast::<CFBoolean>())
                    .map(|value| bool::from(value))
                    .unwrap_or(false);
                if is_full_screen {
                    continue;
                }
                let _ = window.set_attribute(&AXAttribute::minimized(), CFBoolean::true_value());
            }
        }
    }
    Ok(())
}

fn collect_apps(dir: &Path, out: &mut Vec<AppInfo>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) == Some("app") {
            let name = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("App")
                .to_string();
            out.push(AppInfo {
                name,
                path: path.to_string_lossy().to_string(),
            });
        }
    }
}

#[tauri::command]
fn list_apps() -> Vec<AppInfo> {
    let mut apps = Vec::new();
    for dir in [
        "/Applications",
        "/Applications/Utilities",
        "/System/Applications",
        "/System/Applications/Utilities",
    ] {
        collect_apps(Path::new(dir), &mut apps);
    }
    if let Some(home) = std::env::var_os("HOME") {
        let user_apps = Path::new(&home).join("Applications");
        collect_apps(&user_apps, &mut apps);
    }

    let mut seen = HashSet::new();
    apps.retain(|app| seen.insert(app.path.clone()));
    apps.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    apps
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    // Only absolute paths (apps/folders) and System Settings deep links are allowed;
    // reject relative or option-like arguments so `open` cannot be abused.
    let allowed = !path.is_empty()
        && !path.contains('\0')
        && !path.starts_with('-')
        && (path.starts_with('/') || path.starts_with("x-apple.systempreferences:"));
    if !allowed {
        return Err(format!("ruta no permitida: {path}"));
    }
    let status = Command::new("open")
        .arg(&path)
        .status()
        .map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("open terminó con {status}"))
    }
}

#[tauri::command]
fn activate_app(app: String, bundle_id: Option<String>) -> Result<(), String> {
    activate_app_by_bundle(bundle_id.as_deref(), &app)
}

#[derive(Clone, Copy)]
struct DisplayBounds {
    id: u32,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Enumerate all active displays with their global bounds in points.
fn active_displays() -> Vec<DisplayBounds> {
    use core_graphics::display::CGDisplay;

    let mut displays: Vec<DisplayBounds> = CGDisplay::active_displays()
        .unwrap_or_default()
        .into_iter()
        .map(|id| {
            let display = CGDisplay::new(id);
            let bounds = display.bounds();
            DisplayBounds {
                id,
                x: bounds.origin.x,
                y: bounds.origin.y,
                width: bounds.size.width,
                height: bounds.size.height,
            }
        })
        .filter(|display| display.width > 0.0 && display.height > 0.0)
        .collect();

    if displays.is_empty() {
        let display = CGDisplay::main();
        let bounds = display.bounds();
        displays.push(DisplayBounds {
            id: display.id,
            x: bounds.origin.x,
            y: bounds.origin.y,
            width: bounds.size.width,
            height: bounds.size.height,
        });
    }
    displays
}

fn primary_display_id() -> u32 {
    use core_graphics::display::CGDisplay;
    CGDisplay::main().id
}

fn primary_display_from(displays: &[DisplayBounds]) -> DisplayBounds {
    let primary = primary_display_id();
    displays
        .iter()
        .find(|display| display.id == primary)
        .copied()
        .unwrap_or(displays[0])
}

fn intersection_area(display: &DisplayBounds, x: f64, y: f64, width: f64, height: f64) -> f64 {
    let left = x.max(display.x);
    let top = y.max(display.y);
    let right = (x + width).min(display.x + display.width);
    let bottom = (y + height).min(display.y + display.height);
    (right - left).max(0.0) * (bottom - top).max(0.0)
}

/// Return the display that contains the window centre, or the one with the largest overlap.
fn display_containing(x: f64, y: f64, width: f64, height: f64) -> Option<DisplayBounds> {
    let displays = active_displays();
    let centre_x = x + width / 2.0;
    let centre_y = y + height / 2.0;
    if let Some(display) = displays.iter().find(|display| {
        centre_x >= display.x
            && centre_x < display.x + display.width
            && centre_y >= display.y
            && centre_y < display.y + display.height
    }) {
        return Some(*display);
    }
    displays.into_iter().max_by(|a, b| {
        intersection_area(a, x, y, width, height)
            .partial_cmp(&intersection_area(b, x, y, width, height))
            .unwrap_or(std::cmp::Ordering::Equal)
    })
}

/// Size and place a popover above the taskbar on the primary display.
fn position_right_popover(app: &tauri::AppHandle, label: &str, width: f64, height: f64) {
    let Some(window) = app.get_webview_window(label) else {
        return;
    };
    let display = primary_display_from(&active_displays());
    let x = (display.x + display.width - 8.0 - width).max(display.x);
    let y = (display.y + display.height - 48.0 - 8.0 - height).max(display.y + 8.0);
    let _ = window.set_size(tauri::LogicalSize::new(width, height));
    let _ = window.set_position(tauri::LogicalPosition::new(x, y));
}

/// Logical frame (x, y, width, height) of a Tauri window in global points.
fn window_frame(window: &tauri::WebviewWindow) -> Option<(f64, f64, f64, f64)> {
    let scale = window.scale_factor().ok()?;
    let position = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    Some((
        position.x as f64 / scale,
        position.y as f64 / scale,
        size.width as f64 / scale,
        size.height as f64 / scale,
    ))
}

fn frame_differs(current: Option<(f64, f64, f64, f64)>, x: f64, y: f64, width: f64, height: f64) -> bool {
    match current {
        None => true,
        Some((cx, cy, cw, ch)) => {
            (cx - x).abs() > 0.75
                || (cy - y).abs() > 0.75
                || (cw - width).abs() > 0.75
                || (ch - height).abs() > 0.75
        }
    }
}

/// Create secondary windows on first use so startup only builds the taskbars.
/// Hidden WKWebView windows are expensive (separate WebContent processes), so
/// Start, Explorer, popovers and panels are constructed only when first shown.
fn ensure_window(app: &tauri::AppHandle, label: &str) -> Option<tauri::WebviewWindow> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    if let Some(window) = app.get_webview_window(label) {
        return Some(window);
    }
    let builder = match label {
        "start" => WebviewWindowBuilder::new(app, "start", WebviewUrl::App("start.html".into()))
            .title("Inicio")
            .inner_size(720.0, 566.0)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .accept_first_mouse(true)
            .focused(true)
            .visible(false),
        "volume" => WebviewWindowBuilder::new(app, "volume", WebviewUrl::App("volume.html".into()))
            .title("Volumen")
            .inner_size(380.0, 560.0)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .accept_first_mouse(true)
            .focused(true)
            .visible(false),
        "wifi" => WebviewWindowBuilder::new(app, "wifi", WebviewUrl::App("wifi.html".into()))
            .title("Wi-Fi")
            .inner_size(340.0, 380.0)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .accept_first_mouse(true)
            .focused(true)
            .visible(false),
        "settings" => {
            WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
                .title("Configuración de la barra de tareas")
                .inner_size(480.0, 640.0)
                .resizable(false)
                .decorations(false)
                .transparent(true)
                .always_on_top(true)
                .skip_taskbar(true)
                .accept_first_mouse(true)
                .focused(true)
                .visible(false)
        }
        "menu" => WebviewWindowBuilder::new(app, "menu", WebviewUrl::App("menu.html".into()))
            .title("Menú")
            .inner_size(292.0, 180.0)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .accept_first_mouse(true)
            .focused(true)
            .visible(false),
        "preview" => {
            WebviewWindowBuilder::new(app, "preview", WebviewUrl::App("preview.html".into()))
                .title("Vista previa")
                .inner_size(260.0, 252.0)
                .resizable(false)
                .decorations(false)
                .transparent(true)
                .always_on_top(true)
                .skip_taskbar(true)
                .accept_first_mouse(true)
                .focused(false)
                .visible(false)
        }
        "explorer" => {
            WebviewWindowBuilder::new(app, "explorer", WebviewUrl::App("explorer.html".into()))
                .title("Explorador")
                .inner_size(1280.0, 800.0)
                .min_inner_size(960.0, 600.0)
                .resizable(true)
                .decorations(true)
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(18.0, 18.0))
                .accept_first_mouse(true)
                .focused(true)
                .visible(false)
        }
        _ => return None,
    };
    builder.build().ok()
}

/// Create/reposition one taskbar per active display and remove stale ones.
/// Windows are only moved when their frame actually changed: touching a window
/// every poll would steal key focus from the Start menu or other popovers.
fn sync_taskbars(app: &tauri::AppHandle) {
    use core_graphics::display::CGDisplay;
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    let displays = active_displays();
    let primary_id = CGDisplay::main().id;
    let bar_height = 48.0;

    if let Some(primary) = displays
        .iter()
        .find(|display| display.id == primary_id)
        .or_else(|| displays.first())
    {
        if let Some(bar) = app.get_webview_window("main") {
            let x = primary.x;
            let y = primary.y + primary.height - bar_height;
            if frame_differs(window_frame(&bar), x, y, primary.width, bar_height) {
                let _ = bar.set_size(tauri::LogicalSize::new(primary.width, bar_height));
                let _ = bar.set_position(tauri::LogicalPosition::new(x, y));
            }
        }
    }

    for display in displays.iter().filter(|display| display.id != primary_id) {
        let label = format!("taskbar-{}", display.id);
        let x = display.x;
        let y = display.y + display.height - bar_height;
        if let Some(bar) = app.get_webview_window(&label) {
            if frame_differs(window_frame(&bar), x, y, display.width, bar_height) {
                let _ = bar.set_size(tauri::LogicalSize::new(display.width, bar_height));
                let _ = bar.set_position(tauri::LogicalPosition::new(x, y));
            }
            if !bar.is_visible().unwrap_or(true) {
                let _ = bar.show();
            }
        } else {
            let builder = WebviewWindowBuilder::new(
                app,
                &label,
                WebviewUrl::App("index.html".into()),
            )
            .title("Mac Taskbar RS")
            .initialization_script(format!(
                "window.__TASKBAR_SECONDARY__ = true; window.__TASKBAR_DISPLAY_ID__ = {};",
                display.id
            ))
            .inner_size(display.width, bar_height)
            .position(x, y)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .accept_first_mouse(true)
            .focused(false)
            .visible(true)
            .shadow(false);
            let _ = builder.build();
        }
    }

    let valid_ids: HashSet<u32> = displays.iter().map(|display| display.id).collect();
    for (label, window) in app.webview_windows() {
        if let Some(id_text) = label.strip_prefix("taskbar-") {
            if let Ok(id) = id_text.parse::<u32>() {
                if !valid_ids.contains(&id) {
                    let _ = window.close();
                }
            }
        }
    }
}

/// Open System Settings directly on the Accessibility privacy pane.
#[tauri::command]
fn open_accessibility_settings() -> Result<(), String> {
    Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        .status()
        .map_err(|e| e.to_string())
        .map(|_| ())
}

/// Map a global point to the active display that contains it.
#[tauri::command]
fn display_at_point(x: f64, y: f64) -> Option<u32> {
    active_displays()
        .into_iter()
        .find(|display| {
            x >= display.x
                && x < display.x + display.width
                && y >= display.y
                && y < display.y + display.height
        })
        .map(|display| display.id)
}

#[derive(Serialize)]
struct TaskbarRole {
    primary: bool,
    display_id: Option<u32>,
}

/// Tell each taskbar WebView whether it is the primary bar and which display it owns.
#[tauri::command]
fn taskbar_role(window: tauri::WebviewWindow) -> TaskbarRole {
    let label = window.label();
    if let Some(id_text) = label.strip_prefix("taskbar-") {
        TaskbarRole {
            primary: false,
            display_id: id_text.parse::<u32>().ok(),
        }
    } else {
        TaskbarRole {
            primary: true,
            display_id: Some(primary_display_id()),
        }
    }
}

#[tauri::command]
fn show_start(app: tauri::AppHandle, display_id: Option<u32>) -> Result<(), String> {
    let window = ensure_window(&app, "start")
        .ok_or_else(|| "ventana Inicio no encontrada".to_string())?;
    let displays = active_displays();
    let display = display_id
        .and_then(|id| displays.iter().find(|display| display.id == id).copied())
        .unwrap_or_else(|| primary_display_from(&displays));
    let width = 720.0_f64.min((display.width - 16.0).max(360.0));
    let height = 566.0_f64.min((display.height - 56.0).max(320.0));
    let x = display.x + 8.0;
    let y = (display.y + display.height - 48.0 - 8.0 - height).max(display.y + 8.0);
    window
        .set_size(tauri::LogicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    window
        .set_position(tauri::LogicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    Ok(())
}

fn remember_explorer_bounds(window: &tauri::WebviewWindow) {
    let Ok(scale) = window.scale_factor() else {
        return;
    };
    let Ok(position) = window.outer_position() else {
        return;
    };
    let Ok(size) = window.outer_size() else {
        return;
    };
    if size.width == 0 || size.height == 0 || scale <= 0.0 {
        return;
    }
    let mut settings = read_settings_file();
    settings.explorer_bounds = Some(ExplorerBounds {
        x: position.x as f64 / scale,
        y: position.y as f64 / scale,
        width: size.width as f64 / scale,
        height: size.height as f64 / scale,
    });
    let _ = write_settings_file(&settings);
}

#[tauri::command]
fn show_explorer(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    set_explorer_app_mode(&app, true);
    let window = ensure_window(&app, "explorer")
        .ok_or_else(|| "ventana Explorador no encontrada".to_string())?;
    let was_visible = window.is_visible().unwrap_or(false);
    if !was_visible {
        if let Some(bounds) = load_settings().explorer_bounds.as_ref() {
            let _ = window.set_size(tauri::LogicalSize::new(
                bounds.width.max(640.0),
                bounds.height.max(420.0),
            ));
            let _ = window.set_position(tauri::LogicalPosition::new(bounds.x, bounds.y));
        }
    }
    window.show().map_err(|e| e.to_string())?;
    window.unminimize().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            apply_explorer_identity(&handle, true);
            activate_mac_application();
        });
    }
    let _ = fit_explorer_window(&window);
    Ok(())
}

/// Keep the Explorer above the taskbar on whichever display it currently occupies.
fn fit_explorer_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let position = window.outer_position().map_err(|e| e.to_string())?;
    let size = window.outer_size().map_err(|e| e.to_string())?;
    let x = position.x as f64 / scale;
    let y = position.y as f64 / scale;
    let width = size.width as f64 / scale;
    let height = size.height as f64 / scale;

    if width <= 0.0 || height <= 0.0 {
        return Ok(());
    }

    let displays = active_displays();
    let display = display_containing(x, y, width, height)
        .unwrap_or_else(|| primary_display_from(&displays));
    let menu_top = display.y + 33.0;
    let max_bottom = display.y + display.height - 48.0 - 8.0;
    let min_height = 600.0;

    let mut new_y = y.max(menu_top);
    let mut new_height = height;

    if new_y + new_height > max_bottom {
        new_height = (max_bottom - new_y).max(min_height);
        if new_y + new_height > max_bottom {
            new_y = (max_bottom - new_height).max(menu_top);
        }
    }

    if (new_y - y).abs() > 1.0 || (new_height - height).abs() > 1.0 {
        window
            .set_size(tauri::LogicalSize::new(width, new_height))
            .map_err(|e| e.to_string())?;
        window
            .set_position(tauri::LogicalPosition::new(x, new_y))
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
fn hide_start(app: tauri::AppHandle) -> Result<(), String> {
    let window = ensure_window(&app, "start")
        .ok_or_else(|| "ventana Inicio no encontrada".to_string())?;
    window.hide().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    if let Ok(output) = Command::new("id").arg("-u").output() {
        let uid = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if !uid.is_empty() {
            let target = format!("gui/{uid}/com.mariano.mactaskbar-rs");
            let _ = Command::new("launchctl").args(["bootout", &target]).status();
        }
    }
    app.exit(0);
}

#[tauri::command]
fn power_action(action: String) -> Result<(), String> {
    let script = match action.as_str() {
        "logout" => "tell application \"System Events\" to log out",
        "restart" => "tell application \"System Events\" to restart",
        "shutdown" => "tell application \"System Events\" to shut down",
        _ => return Err(format!("acción inválida: {action}")),
    };
    let status = Command::new("osascript")
        .arg("-e")
        .arg(script)
        .status()
        .map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("osascript terminó con {status}"))
    }
}

// --- System volume, input device and audio mixer bridge ---

#[derive(Serialize)]
struct VolumeState {
    level: u8,
    muted: bool,
}

#[derive(Serialize)]
struct InputVolumeState {
    level: u8,
    muted: bool,
}

#[derive(Serialize)]
struct AudioState {
    output_name: String,
    output_level: u8,
    output_muted: bool,
    input_name: String,
    input_level: u8,
    input_muted: bool,
}

#[derive(Serialize, Deserialize)]
struct AudioApp {
    pid: i32,
    #[serde(default)]
    pids: Vec<i32>,
    name: String,
    path: String,
    bundle: String,
    #[serde(default)]
    playing: bool,
}

// Persistent stdin/stdout handle to the Swift `audio-mixer` helper.
struct AudioMixer {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

static AUDIO_DEVICE_CACHE: Mutex<Option<(Instant, String, String)>> = Mutex::new(None);
static LAST_INPUT_LEVEL: Mutex<u8> = Mutex::new(60);
static AUDIO_MIXER: Mutex<Option<AudioMixer>> = Mutex::new(None);

// --- Wi-Fi status, saved networks and native menu bridge ---

#[derive(Serialize)]
struct WifiStatus {
    power: bool,
    connected: bool,
}

#[derive(Serialize)]
struct WifiNetworkInfo {
    ssid: String,
    rssi: i32,
    secure: bool,
    known: bool,
    connected: bool,
}

#[derive(Serialize)]
struct WifiScanInfo {
    power: bool,
    connected: bool,
    current: Option<String>,
    networks: Vec<WifiNetworkInfo>,
}

#[derive(Serialize)]
struct WifiMenuStatus {
    opened: bool,
    trusted: bool,
}

fn run_osascript(script: &str) -> Result<String, String> {
    let output = Command::new("osascript")
        .args(["-e", script])
        .output()
        .map_err(|e| e.to_string())?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&output.stderr).trim().to_string())
    }
}

fn current_volume() -> Result<VolumeState, String> {
    let level = run_osascript("output volume of (get volume settings)")?
        .parse::<u8>()
        .unwrap_or(50);
    let muted = run_osascript("output muted of (get volume settings)")?
        .eq_ignore_ascii_case("true");
    Ok(VolumeState { level, muted })
}

#[tauri::command]
fn get_volume() -> Result<VolumeState, String> {
    current_volume()
}

#[tauri::command]
fn set_volume(level: u8) -> Result<(), String> {
    run_osascript(&format!("set volume output volume {level}"))?;
    Ok(())
}

#[tauri::command]
fn toggle_mute() -> Result<VolumeState, String> {
    run_osascript("set volume output muted not (output muted of (get volume settings))")?;
    current_volume()
}

fn audio_device_names() -> (String, String) {
    if let Ok(cache) = AUDIO_DEVICE_CACHE.lock() {
        if let Some((at, output, input)) = cache.as_ref() {
            if at.elapsed().as_secs() < 5 {
                return (output.clone(), input.clone());
            }
        }
    }

    let mut output_name = "Salida del sistema".to_string();
    let mut input_name = "Micrófono del sistema".to_string();

    if let Ok(result) = Command::new("/usr/sbin/system_profiler")
        .args(["SPAudioDataType", "-json"])
        .output()
    {
        if let Ok(value) = serde_json::from_slice::<serde_json::Value>(&result.stdout) {
            if let Some(items) = value["SPAudioDataType"][0]["_items"].as_array() {
                for item in items {
                    if item["coreaudio_default_audio_output_device"].as_str() == Some("spaudio_yes") {
                        if let Some(name) = item["_name"].as_str() {
                            output_name = name.to_string();
                        }
                    }
                    if item["coreaudio_default_audio_input_device"].as_str() == Some("spaudio_yes") {
                        if let Some(name) = item["_name"].as_str() {
                            input_name = name.to_string();
                        }
                    }
                }
            }
        }
    }

    if let Ok(mut cache) = AUDIO_DEVICE_CACHE.lock() {
        *cache = Some((Instant::now(), output_name.clone(), input_name.clone()));
    }

    (output_name, input_name)
}

fn volume_settings() -> (u8, u8, bool) {
    let raw = run_osascript("get volume settings").unwrap_or_default();
    let mut output_level = 60;
    let mut input_level = 60;
    let mut output_muted = false;

    for part in raw.split(',') {
        let part = part.trim();
        if let Some(value) = part.strip_prefix("output volume:") {
            output_level = value.trim().parse().unwrap_or(output_level);
        } else if let Some(value) = part.strip_prefix("input volume:") {
            input_level = value.trim().parse().unwrap_or(input_level);
        } else if let Some(value) = part.strip_prefix("output muted:") {
            output_muted = value.trim().eq_ignore_ascii_case("true");
        }
    }

    (output_level, input_level, output_muted)
}

#[tauri::command]
fn get_audio_state() -> AudioState {
    let (output_name, input_name) = audio_device_names();
    let (output_level, input_level, output_muted) = volume_settings();
    AudioState {
        output_name,
        output_level,
        output_muted,
        input_name,
        input_level,
        input_muted: input_level == 0,
    }
}

#[tauri::command]
fn set_input_volume(level: u8) -> Result<(), String> {
    let level = level.min(100);
    if level > 0 {
        if let Ok(mut last) = LAST_INPUT_LEVEL.lock() {
            *last = level;
        }
    }
    run_osascript(&format!("set volume input volume {level}"))?;
    Ok(())
}

#[tauri::command]
fn toggle_input_mute() -> Result<InputVolumeState, String> {
    let (_, input_level, _) = volume_settings();
    let target = if input_level > 0 {
        if let Ok(mut last) = LAST_INPUT_LEVEL.lock() {
            *last = input_level;
        }
        0
    } else {
        LAST_INPUT_LEVEL
            .lock()
            .map(|value| (*value).max(20))
            .unwrap_or(60)
    };

    run_osascript(&format!("set volume input volume {target}"))?;
    Ok(InputVolumeState {
        level: target,
        muted: target == 0,
    })
}

fn audio_apps_helper() -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(resources) = exe.parent().and_then(|path| path.parent()) {
            let candidate = resources.join("Resources/audio-apps");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    let fallback =
        PathBuf::from("/Applications/MacTaskbarRS.app/Contents/Resources/audio-apps");
    if fallback.is_file() {
        Some(fallback)
    } else {
        None
    }
}

#[tauri::command]
fn list_audio_apps() -> Vec<AudioApp> {
    let Some(helper) = audio_apps_helper() else {
        return Vec::new();
    };
    let Ok(result) = Command::new(helper).output() else {
        return Vec::new();
    };
    if !result.status.success() {
        return Vec::new();
    }
    serde_json::from_slice(&result.stdout).unwrap_or_default()
}

fn audio_mixer_helper() -> Option<PathBuf> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(resources) = exe.parent().and_then(|path| path.parent()) {
            let candidate = resources.join("Resources/audio-mixer");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    let fallback = PathBuf::from("/Applications/MacTaskbarRS.app/Contents/Resources/audio-mixer");
    if fallback.is_file() {
        Some(fallback)
    } else {
        None
    }
}

fn start_audio_mixer() -> Result<AudioMixer, String> {
    let helper = audio_mixer_helper().ok_or_else(|| "motor de audio no encontrado".to_string())?;
    let mut child = Command::new(helper)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| error.to_string())?;

    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| "no se pudo abrir el motor de audio".to_string())?;
    let mut stdout = BufReader::new(
        child
            .stdout
            .take()
            .ok_or_else(|| "no se pudo leer el motor de audio".to_string())?,
    );

    let mut ready = String::new();
    stdout
        .read_line(&mut ready)
        .map_err(|error| error.to_string())?;
    if ready.trim().is_empty() {
        let _ = child.kill();
        return Err("el motor de audio no respondió".to_string());
    }

    Ok(AudioMixer {
        child,
        stdin,
        stdout,
    })
}

fn reset_audio_mixer(guard: &mut Option<AudioMixer>) {
    if let Some(mut mixer) = guard.take() {
        let _ = mixer.child.kill();
        let _ = mixer.child.wait();
    }
}

fn audio_mixer_command(payload: serde_json::Value) -> Result<serde_json::Value, String> {
    let mut guard = AUDIO_MIXER
        .lock()
        .map_err(|_| "motor de audio bloqueado".to_string())?;

    if guard.is_none() {
        *guard = Some(start_audio_mixer()?);
    }

    let result = (|| -> Result<serde_json::Value, String> {
        let mixer = guard
            .as_mut()
            .ok_or_else(|| "motor de audio no disponible".to_string())?;
        let line = serde_json::to_string(&payload).map_err(|error| error.to_string())?;
        writeln!(mixer.stdin, "{line}").map_err(|error| error.to_string())?;
        mixer.stdin.flush().map_err(|error| error.to_string())?;

        let mut response = String::new();
        mixer
            .stdout
            .read_line(&mut response)
            .map_err(|error| error.to_string())?;
        if response.trim().is_empty() {
            return Err("el motor de audio se cerró".to_string());
        }
        serde_json::from_str(response.trim()).map_err(|error| error.to_string())
    })();

    if result.is_err() {
        reset_audio_mixer(&mut guard);
    }

    result
}

#[tauri::command]
fn audio_status() -> Result<serde_json::Value, String> {
    audio_mixer_command(serde_json::json!({ "cmd": "status" }))
}

#[tauri::command]
fn audio_request_permission() -> Result<serde_json::Value, String> {
    audio_mixer_command(serde_json::json!({ "cmd": "permission" }))
}

#[tauri::command]
fn audio_set_app(
    key: String,
    pid: i32,
    gain: f64,
    pids: Option<Vec<i32>>,
) -> Result<serde_json::Value, String> {
    let pids = pids.filter(|items| !items.is_empty()).unwrap_or_else(|| vec![pid]);
    audio_mixer_command(serde_json::json!({
        "cmd": "set",
        "key": key,
        "pid": pid,
        "gain": gain,
        "pids": pids,
    }))
}

#[tauri::command]
fn audio_set_master(boost: f64) -> Result<serde_json::Value, String> {
    audio_mixer_command(serde_json::json!({
        "cmd": "master",
        "boost": boost,
    }))
}

#[tauri::command]
fn audio_stop_mixer() -> Result<(), String> {
    let mut guard = AUDIO_MIXER
        .lock()
        .map_err(|_| "motor de audio bloqueado".to_string())?;
    if let Some(mut mixer) = guard.take() {
        let _ = writeln!(mixer.stdin, "{}", serde_json::json!({ "cmd": "stop" }));
        let _ = mixer.stdin.flush();
        let _ = mixer.child.kill();
        let _ = mixer.child.wait();
    }
    Ok(())
}

fn wifi_power() -> bool {
    Command::new("/usr/sbin/networksetup")
        .args(["-getairportpower", "en0"])
        .output()
        .map(|output| String::from_utf8_lossy(&output.stdout).to_lowercase().contains("on"))
        .unwrap_or(false)
}

fn wifi_connected() -> bool {
    Command::new("/usr/sbin/networksetup")
        .args(["-getinfo", "Wi-Fi"])
        .output()
        .map(|output| String::from_utf8_lossy(&output.stdout).contains("IP address:"))
        .unwrap_or(false)
}

#[tauri::command]
fn wifi_status() -> WifiStatus {
    WifiStatus {
        power: wifi_power(),
        connected: wifi_connected(),
    }
}

#[tauri::command]
fn wifi_networks() -> Vec<String> {
    wifi_preferred_networks()
}

fn wifi_preferred_networks() -> Vec<String> {
    let Ok(output) = Command::new("/usr/sbin/networksetup")
        .args(["-listpreferredwirelessnetworks", "en0"])
        .output()
    else {
        return Vec::new();
    };
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .skip(1)
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect()
}

/// Return the connected network (inferred when needed) and saved networks.
#[tauri::command]
fn wifi_scan() -> WifiScanInfo {
    let power = wifi_power();
    let connected = wifi_connected();
    let preferred = wifi_preferred_networks();

    // macOS does not expose the current SSID without Location permission.
    // The first preferred network is the associated one in practice.
    let current = if connected {
        preferred.first().cloned()
    } else {
        None
    };

    let current_name = current.clone();
    let mut networks: Vec<WifiNetworkInfo> = preferred
        .into_iter()
        .map(|ssid| WifiNetworkInfo {
            connected: current_name.as_deref() == Some(ssid.as_str()),
            known: true,
            ssid,
            rssi: 0,
            secure: true,
        })
        .collect();

    networks.sort_by(|a, b| {
        b.connected
            .cmp(&a.connected)
            .then(a.ssid.to_lowercase().cmp(&b.ssid.to_lowercase()))
    });

    WifiScanInfo {
        power,
        connected,
        current,
        networks,
    }
}

fn wifi_menu_right_offset() -> f64 {
    let Ok(home) = std::env::var("HOME") else {
        return 303.0;
    };
    let path = std::path::Path::new(&home)
        .join("Library/Application Support/MacTaskbarRS/wifi-menu.json");
    let Ok(raw) = fs::read_to_string(path) else {
        return 303.0;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return 303.0;
    };
    value
        .get("rightOffset")
        .and_then(|item| item.as_f64())
        .filter(|offset| *offset > 0.0 && *offset < 800.0)
        .unwrap_or(303.0)
}

/// Open the native macOS Wi-Fi menu.
///
/// Prefers System Events UI scripting; when that fails and Accessibility is
/// granted, falls back to a synthetic click on the menu bar item.
#[tauri::command]
fn open_wifi_menu() -> Result<WifiMenuStatus, String> {
    use core_graphics::display::CGDisplay;
    use core_graphics::event::{CGEvent, CGEventTapLocation, CGEventType, CGMouseButton};
    use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};

    let trusted = unsafe { AXIsProcessTrusted() };
    if !trusted {
        return Ok(WifiMenuStatus {
            opened: false,
            trusted,
        });
    }

    let script = r#"tell application "System Events"
  tell process "MenuBarAgent"
    click menu bar item 1 of group 1 of group 3 of window 1
  end tell
end tell"#;
    let scripted = Command::new("osascript")
        .args(["-e", script])
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false);
    if scripted {
        return Ok(WifiMenuStatus {
            opened: true,
            trusted,
        });
    }

    let width = CGDisplay::main().bounds().size.width;
    let point = CGPoint {
        x: width - wifi_menu_right_offset(),
        y: 16.0,
    };

    let source = CGEventSource::new(CGEventSourceStateID::HIDSystemState)
        .map_err(|_| "no se pudo crear la fuente de eventos".to_string())?;

    let moved = CGEvent::new_mouse_event(
        source.clone(),
        CGEventType::MouseMoved,
        point,
        CGMouseButton::Left,
    )
    .map_err(|_| "no se pudo mover el cursor".to_string())?;
    moved.post(CGEventTapLocation::HID);
    std::thread::sleep(std::time::Duration::from_millis(80));

    let down = CGEvent::new_mouse_event(
        source.clone(),
        CGEventType::LeftMouseDown,
        point,
        CGMouseButton::Left,
    )
    .map_err(|_| "no se pudo generar el click".to_string())?;
    down.post(CGEventTapLocation::HID);
    std::thread::sleep(std::time::Duration::from_millis(60));

    let up = CGEvent::new_mouse_event(
        source,
        CGEventType::LeftMouseUp,
        point,
        CGMouseButton::Left,
    )
    .map_err(|_| "no se pudo liberar el click".to_string())?;
    up.post(CGEventTapLocation::HID);

    Ok(WifiMenuStatus {
        opened: true,
        trusted,
    })
}

#[tauri::command]
fn wifi_toggle(on: bool) -> Result<WifiStatus, String> {
    let state = if on { "on" } else { "off" };
    let output = Command::new("/usr/sbin/networksetup")
        .args(["-setairportpower", "en0", state])
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(WifiStatus {
        power: wifi_power(),
        connected: wifi_connected(),
    })
}

#[tauri::command]
fn wifi_connect(ssid: String, password: Option<String>) -> Result<WifiStatus, String> {
    if ssid.is_empty() || ssid.starts_with('-') || ssid.contains('\0') {
        return Err("nombre de red inválido".to_string());
    }
    if password.as_deref().map(|value| value.contains('\0')).unwrap_or(false) {
        return Err("contraseña inválida".to_string());
    }
    let mut command = Command::new("/usr/sbin/networksetup");
    command.args(["-setairportnetwork", "en0", &ssid]);
    if let Some(secret) = password.as_deref().filter(|value| !value.is_empty()) {
        command.arg(secret);
    }
    let output = command.output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(WifiStatus {
        power: wifi_power(),
        connected: wifi_connected(),
    })
}

#[tauri::command]
fn show_popover(app: tauri::AppHandle, label: String) -> Result<(), String> {
    if label != "volume" && label != "wifi" {
        return Err(format!("popover inválido: {label}"));
    }
    let window = ensure_window(&app, &label)
        .ok_or_else(|| format!("ventana {label} no encontrada"))?;
    match label.as_str() {
        "volume" => position_right_popover(&app, "volume", 380.0, 560.0),
        "wifi" => position_right_popover(&app, "wifi", 340.0, 380.0),
        _ => {}
    }
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())?;
    {
        use tauri::Emitter;
        let _ = app.emit("popover-shown", &label);
    }
    Ok(())
}

#[tauri::command]
fn hide_popover(app: tauri::AppHandle, label: String) -> Result<(), String> {
    let window = app
        .get_webview_window(&label)
        .ok_or_else(|| format!("ventana {label} no encontrada"))?;
    window.hide().map_err(|e| e.to_string())?;
    Ok(())
}

#[derive(Serialize)]
struct UserInfo {
    name: String,
    username: String,
    home: String,
}

#[tauri::command]
fn user_info() -> UserInfo {
    let username = std::env::var("USER")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            Command::new("whoami")
                .output()
                .ok()
                .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
        })
        .unwrap_or_default();

    let home = std::env::var("HOME")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| format!("/Users/{username}"));

    let name = Command::new("id")
        .arg("-F")
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| username.clone());

    UserInfo {
        name,
        username,
        home,
    }
}

#[tauri::command]
fn lock_screen() -> Result<(), String> {
    let status = Command::new("/usr/bin/pmset")
        .arg("displaysleepnow")
        .status()
        .map_err(|e| e.to_string())?;
    if status.success() {
        return Ok(());
    }
    let cg_session =
        "/System/Library/CoreServices/Menu Extras/User.menu/Contents/Resources/CGSession";
    let status = Command::new(cg_session)
        .arg("-suspend")
        .status()
        .map_err(|e| e.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("no se pudo bloquear la pantalla".to_string())
    }
}

#[derive(Serialize)]
struct LiftStatus {
    trusted: bool,
    adjusted: u32,
}

fn make_ax_value<T>(kind: u32, value: &T) -> Option<CFType> {
    let ax_value = unsafe { AXValueCreate(kind, value as *const T as *const c_void) };
    if ax_value.is_null() {
        None
    } else {
        Some(unsafe { CFType::wrap_under_create_rule(ax_value as CFTypeRef) })
    }
}

/// Lift normal windows above the taskbar using the Accessibility API.
/// Every display with a taskbar is handled: windows that overlap a bar are
/// moved up (small windows) or resized to end above it. Minimised and
/// full-screen windows are left untouched.
#[tauri::command]
fn lift_windows(app: tauri::AppHandle) -> Result<LiftStatus, String> {
    sync_taskbars(&app);
    // Never trigger the system prompt automatically: a stale TCC entry (after an
    // ad-hoc rebuild) cannot be fixed by prompting. The tray warning links to Settings.
    let trusted = unsafe { AXIsProcessTrusted() };
    if !trusted {
        return Ok(LiftStatus {
            trusted: false,
            adjusted: 0,
        });
    }

    let mut adjusted = 0;
    let mut seen_pids = HashSet::new();

    for running in list_windows(app.clone()) {
        for pid in running.pids {
        if pid <= 0 || !seen_pids.insert(pid) {
            continue;
        }

        let application = AXUIElement::application(pid);
        let Ok(windows) = application.attribute(&AXAttribute::windows()) else {
            continue;
        };

        for item in windows.iter() {
            let window = &*item;

            if window
                .attribute(&AXAttribute::minimized())
                .map(|value| bool::from(value))
                .unwrap_or(false)
            {
                continue;
            }

            let role = window
                .attribute(&AXAttribute::role())
                .map(|value| value.to_string())
                .unwrap_or_default();
            if role != "AXWindow" {
                continue;
            }

            let full_screen_attr = AXAttribute::<CFType>::new(&CFString::new("AXFullScreen"));
            if window
                .attribute(&full_screen_attr)
                .ok()
                .and_then(|value| value.downcast::<CFBoolean>())
                .map(|value| bool::from(value))
                .unwrap_or(false)
            {
                continue;
            }

            let position_attr = AXAttribute::<CFType>::new(&CFString::new("AXPosition"));
            let size_attr = AXAttribute::<CFType>::new(&CFString::new("AXSize"));
            let (Ok(position_value), Ok(size_value)) = (
                window.attribute(&position_attr),
                window.attribute(&size_attr),
            ) else {
                continue;
            };

            let mut point = CGPoint { x: 0.0, y: 0.0 };
            let mut size = CGSize {
                width: 0.0,
                height: 0.0,
            };
            let position_ref = position_value.as_CFTypeRef() as *mut c_void as AXValueRef;
            let size_ref = size_value.as_CFTypeRef() as *mut c_void as AXValueRef;
            let (got_position, got_size) = unsafe {
                let position_ok = AXValueGetValue(
                    position_ref,
                    kAXValueTypeCGPoint,
                    &mut point as *mut CGPoint as *mut c_void,
                );
                let size_ok = AXValueGetValue(
                    size_ref,
                    kAXValueTypeCGSize,
                    &mut size as *mut CGSize as *mut c_void,
                );
                (position_ok, size_ok)
            };
            if !got_position || !got_size {
                continue;
            }

            if size.height < 100.0 {
                continue;
            }

            let Some(display) = display_containing(point.x, point.y, size.width, size.height) else {
                continue;
            };
            let menu_bottom = display.y + 33.0;
            let taskbar_top = display.y + display.height - 48.0;
            let bottom = point.y + size.height;
            if bottom <= taskbar_top + 1.0 {
                continue;
            }

            let available_top = point.y.max(menu_bottom);
            let available_height = taskbar_top - available_top;
            let (new_y, new_height) = if available_height >= 300.0 {
                (available_top, available_height)
            } else {
                let height = size.height.min(taskbar_top - menu_bottom);
                ((taskbar_top - height).max(menu_bottom), height)
            };
            if new_height < 100.0 {
                continue;
            }
            if (new_y - point.y).abs() < 2.0 && (new_height - size.height).abs() < 2.0 {
                continue;
            }

            if let Some(value) = make_ax_value(
                kAXValueTypeCGSize,
                &CGSize {
                    width: size.width,
                    height: new_height,
                },
            ) {
                let _ = window.set_attribute(&size_attr, value);
                // Give the target app a moment to apply the new frame before reading it back.
                std::thread::sleep(std::time::Duration::from_millis(40));
            }

            // Some apps enforce a minimum window height and ignore a smaller
            // AXSize request, so re-read the effective height and place the
            // window from that height to keep its bottom edge above the bar.
            let mut effective_height = new_height;
            if let Ok(updated_size_value) = window.attribute(&size_attr) {
                let mut updated_size = CGSize {
                    width: 0.0,
                    height: 0.0,
                };
                let size_ref =
                    updated_size_value.as_CFTypeRef() as *mut c_void as AXValueRef;
                let ok = unsafe {
                    AXValueGetValue(
                        size_ref,
                        kAXValueTypeCGSize,
                        &mut updated_size as *mut CGSize as *mut c_void,
                    )
                };
                if ok && updated_size.height > 0.0 {
                    effective_height = updated_size.height;
                }
            }
            let final_y = if (effective_height - new_height).abs() > 1.0 {
                (taskbar_top - effective_height).max(menu_bottom)
            } else {
                new_y
            };

            if let Some(value) =
                make_ax_value(kAXValueTypeCGPoint, &CGPoint { x: point.x, y: final_y })
            {
                let _ = window.set_attribute(&position_attr, value);
            }
            adjusted += 1;
        }
        }
    }

    Ok(LiftStatus { trusted, adjusted })
}

/// Build the macOS application menu used while the Explorer behaves as a
/// regular app. Actions are forwarded to the Explorer WebView as
/// `explorer-menu` events so the native menu and the in-window shortcuts share
/// the same implementation.
#[cfg(target_os = "macos")]
fn install_explorer_menu<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};

    let item = |id: &str, text: &str, accelerator: Option<&str>| {
        MenuItem::with_id(app, id, text, true, accelerator)
    };

    let app_menu = Submenu::new(app, "MacTaskbar RS", true)?;
    app_menu.append(&PredefinedMenuItem::about(
        app,
        Some("Acerca de MacTaskbar RS"),
        None,
    )?)?;
    app_menu.append(&PredefinedMenuItem::separator(app)?)?;
    app_menu.append(&PredefinedMenuItem::services(app, Some("Servicios"))?)?;
    app_menu.append(&PredefinedMenuItem::separator(app)?)?;
    app_menu.append(&PredefinedMenuItem::hide(
        app,
        Some("Ocultar MacTaskbar RS"),
    )?)?;
    app_menu.append(&PredefinedMenuItem::hide_others(
        app,
        Some("Ocultar las demás"),
    )?)?;
    app_menu.append(&PredefinedMenuItem::show_all(app, Some("Mostrar todo"))?)?;
    app_menu.append(&PredefinedMenuItem::separator(app)?)?;
    app_menu.append(&PredefinedMenuItem::quit(
        app,
        Some("Salir de MacTaskbar RS"),
    )?)?;

    let archivo = Submenu::new(app, "Archivo", true)?;
    archivo.append(&item(
        "explorer:new-tab",
        "Nueva pestaña",
        Some("CmdOrCtrl+T"),
    )?)?;
    archivo.append(&item(
        "explorer:new-folder",
        "Nueva carpeta",
        Some("CmdOrCtrl+Shift+N"),
    )?)?;
    archivo.append(&item("explorer:new-file", "Nuevo archivo", None)?)?;
    archivo.append(&PredefinedMenuItem::separator(app)?)?;
    archivo.append(&item(
        "explorer:close-tab",
        "Cerrar pestaña",
        Some("CmdOrCtrl+W"),
    )?)?;
    archivo.append(&PredefinedMenuItem::separator(app)?)?;
    archivo.append(&item("explorer:reveal", "Mostrar en Finder", None)?)?;
    archivo.append(&item("explorer:copy-path", "Copiar ruta", None)?)?;
    archivo.append(&item(
        "explorer:properties",
        "Propiedades",
        Some("CmdOrCtrl+I"),
    )?)?;

    let editar = Submenu::new(app, "Editar", true)?;
    editar.append(&item("explorer:cut", "Cortar", None)?)?;
    editar.append(&item("explorer:copy", "Copiar", None)?)?;
    editar.append(&item("explorer:paste", "Pegar", None)?)?;
    editar.append(&PredefinedMenuItem::separator(app)?)?;
    editar.append(&item("explorer:rename", "Renombrar", None)?)?;
    editar.append(&item("explorer:delete", "Mover a la papelera", None)?)?;
    editar.append(&PredefinedMenuItem::separator(app)?)?;
    editar.append(&item("explorer:select-all", "Seleccionar todo", None)?)?;

    let ver = Submenu::new(app, "Ver", true)?;
    ver.append(&item("explorer:view-details", "Detalles", None)?)?;
    ver.append(&item("explorer:view-icons", "Íconos", None)?)?;
    ver.append(&item("explorer:view-list", "Lista", None)?)?;
    ver.append(&item("explorer:view-columns", "Columnas", None)?)?;
    ver.append(&PredefinedMenuItem::separator(app)?)?;
    ver.append(&item("explorer:toggle-preview", "Vista previa", None)?)?;
    ver.append(&item(
        "explorer:toggle-hidden",
        "Mostrar archivos ocultos",
        None,
    )?)?;
    ver.append(&item("explorer:split", "Vista dividida", None)?)?;
    ver.append(&item("explorer:terminal", "Terminal", None)?)?;
    ver.append(&PredefinedMenuItem::separator(app)?)?;
    ver.append(&item("explorer:reload", "Recargar", Some("CmdOrCtrl+R"))?)?;
    ver.append(&PredefinedMenuItem::fullscreen(
        app,
        Some("Pantalla completa"),
    )?)?;

    let ir = Submenu::new(app, "Ir", true)?;
    ir.append(&item("explorer:back", "Atrás", None)?)?;
    ir.append(&item("explorer:forward", "Adelante", None)?)?;
    ir.append(&item("explorer:up", "Subir nivel", None)?)?;
    ir.append(&PredefinedMenuItem::separator(app)?)?;
    ir.append(&item(
        "explorer:home",
        "Inicio",
        Some("CmdOrCtrl+Shift+H"),
    )?)?;
    ir.append(&item("explorer:go-documents", "Documentos", None)?)?;
    ir.append(&item("explorer:go-downloads", "Descargas", None)?)?;
    ir.append(&item("explorer:go-desktop", "Escritorio", None)?)?;
    ir.append(&PredefinedMenuItem::separator(app)?)?;
    ir.append(&item(
        "explorer:edit-path",
        "Ir a la carpeta…",
        Some("CmdOrCtrl+L"),
    )?)?;
    ir.append(&item(
        "explorer:focus-search",
        "Buscar",
        Some("CmdOrCtrl+F"),
    )?)?;

    let ventana = Submenu::new(app, "Ventana", true)?;
    ventana.append(&PredefinedMenuItem::minimize(app, Some("Minimizar"))?)?;
    ventana.append(&PredefinedMenuItem::maximize(app, Some("Zoom"))?)?;
    ventana.append(&PredefinedMenuItem::separator(app)?)?;
    ventana.append(&PredefinedMenuItem::bring_all_to_front(
        app,
        Some("Traer todo al frente"),
    )?)?;

    let ayuda = Submenu::new(app, "Ayuda", true)?;
    ayuda.append(&item(
        "explorer:help",
        "Atajos del Explorador",
        None,
    )?)?;

    let menu = Menu::with_items(
        app,
        &[&app_menu, &archivo, &editar, &ver, &ir, &ventana, &ayuda],
    )?;
    app.set_menu(menu)?;
    Ok(())
}

/// Load the Explorer dock icon bundled in Contents/Resources, falling back to
/// the standard macOS folder icon if the resource is missing.
#[cfg(target_os = "macos")]
fn explorer_dock_image(app: &tauri::AppHandle) -> Option<objc2::rc::Retained<objc2_app_kit::NSImage>> {
    use objc2::AllocAnyThread;
    use objc2_app_kit::{NSImage, NSImageNameFolder};
    use objc2_foundation::NSString;
    if let Ok(resource_dir) = app.path().resource_dir() {
        let file = resource_dir.join("explorer-dock.png");
        if file.is_file() {
            let path = NSString::from_str(&file.to_string_lossy());
            if let Some(image) = NSImage::initWithContentsOfFile(NSImage::alloc(), &path) {
                return Some(image);
            }
        }
    }
    NSImage::imageNamed(unsafe { NSImageNameFolder })
}

#[cfg(target_os = "macos")]
#[repr(C)]
struct ProcessSerialNumber {
    high_long_of_psn: u32,
    low_long_of_psn: u32,
}

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn GetCurrentProcess(psn: *mut ProcessSerialNumber) -> i32;
    fn CPSSetProcessName(psn: *const ProcessSerialNumber, name: *const std::os::raw::c_char) -> i32;
}

/// Legacy LaunchServices/Carbon call that updates the live process name the
/// system uses for the visual menu-bar title, Dock label and process list.
#[cfg(target_os = "macos")]
fn set_system_process_name(name: &str) {
    let Ok(c_name) = std::ffi::CString::new(name) else {
        return;
    };
    let mut psn = ProcessSerialNumber {
        high_long_of_psn: 0,
        low_long_of_psn: 0,
    };
    unsafe {
        if GetCurrentProcess(&mut psn) == 0 {
            let _ = CPSSetProcessName(&psn, c_name.as_ptr());
        }
    }
}

/// Give the Explorer its own macOS identity while it is open: process/menu
/// title "Explorador" and a folder dock icon, distinct from the Dock-less
/// MacTaskbar RS accessory. Restored when the Explorer closes.
#[cfg(target_os = "macos")]
fn apply_explorer_identity(app: &tauri::AppHandle, active: bool) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;
    use objc2_foundation::{NSProcessInfo, NSString};
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let name = if active { "Explorador" } else { "Mac Taskbar RS" };
    let process = NSProcessInfo::processInfo();
    process.setProcessName(&NSString::from_str(name));
    set_system_process_name(name);
    if let Some(menu) = app.menu() {
        if let Ok(items) = menu.items() {
            if let Some(submenu) = items.first().and_then(|item| item.as_submenu()) {
                let _ = submenu.set_text(name);
            }
        }
    }
    let ns_app = NSApplication::sharedApplication(mtm);
    if active {
        if let Some(image) = explorer_dock_image(app) {
            unsafe { ns_app.setApplicationIconImage(Some(&image)) };
        }
    } else {
        // Reset to the bundle icon; the app is Accessory when the Explorer is
        // closed, so no Dock icon is visible anyway.
        unsafe { ns_app.setApplicationIconImage(None) };
    }
    ns_app.dockTile().display();
}

/// Bring MacTaskbarRS to the foreground; must run on the main thread.
#[cfg(target_os = "macos")]
fn activate_mac_application() {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let application = NSApplication::sharedApplication(mtm);
    #[allow(deprecated)]
    application.activateIgnoringOtherApps(true);
}

/// The taskbar is an accessory (LSUIElement, no Dock icon, no menu bar).
/// While the Explorer is open it behaves like a regular macOS app so it gets
/// its own menu bar, Dock presence, Cmd+Tab entry and normal window dragging.
#[cfg(target_os = "macos")]
fn set_explorer_app_mode(app: &tauri::AppHandle, active: bool) {
    use tauri::ActivationPolicy;
    let policy = if active {
        ActivationPolicy::Regular
    } else {
        ActivationPolicy::Accessory
    };
    let _ = app.set_activation_policy(policy);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        apply_explorer_identity(&handle, active);
        if active {
            activate_mac_application();
        }
    });
}

fn main() {
    // CLI diagnostic: report whether this bundle currently holds Accessibility.
    if std::env::args().any(|arg| arg == "--check-permissions") {
        let trusted = unsafe { AXIsProcessTrusted() };
        println!("{{\"accessibility\":{trusted}}}");
        return;
    }

    tauri::Builder::default()
        .manage(explorer::PtyState::default())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            {
                use tauri::ActivationPolicy;
                let _ = app.set_activation_policy(ActivationPolicy::Accessory);
                let _ = install_explorer_menu(app.handle());
            }
            let show_start_flag = std::env::args().any(|arg| arg == "--show-start");
            // Secondary windows are created on demand by ensure_window(); only the
            // taskbars are built at startup.
            // Position the primary bar and create one taskbar per extra display.
            sync_taskbars(app.handle());
            start_hover_monitor(app.handle().clone());
            if show_start_flag {
                let _ = show_start(app.handle().clone(), None);
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id: &str = event.id().as_ref();
            if let Some(action) = id.strip_prefix("explorer:") {
                use tauri::Emitter;
                let _ = app.emit_to("explorer", "explorer-menu", action.to_string());
            }
        })
        .on_window_event(|window, event| {
            if window.label() == "menu" || window.label() == "settings" {
                if let tauri::WindowEvent::Focused(false) = event {
                    let _ = window.hide();
                }
                return;
            }
            if window.label() == "explorer" {
                match event {
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        if let Some(webview) = window.app_handle().get_webview_window("explorer") {
                            remember_explorer_bounds(&webview);
                        }
                        let _ = window.hide();
                        #[cfg(target_os = "macos")]
                        set_explorer_app_mode(window.app_handle(), false);
                    }
                    tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_) => {
                        if let Some(webview) = window.app_handle().get_webview_window("explorer") {
                            let _ = fit_explorer_window(&webview);
                        }
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_windows,
            list_apps,
            open_path,
            activate_app,
            show_start,
            hide_start,
            show_explorer,
            taskbar_role,
            display_at_point,
            open_accessibility_settings,
            open_screen_recording_settings,
            app_icon,
            item_icon,
            show_window_preview,
            hide_window_preview,
            set_hover_zones,
            activate_window,
            set_window_minimized,
            toggle_maximize_window,
            close_window,
            force_quit_app,
            show_window_menu,
            show_taskbar_menu,
            hide_window_menu,
            get_menu_state,
            get_preview_state,
            get_settings,
            update_settings,
            reset_settings,
            toggle_taskbar_lock,
            set_start_favorites,
            show_taskbar_settings,
            hide_taskbar_settings,
            get_pinned_apps,
            pin_app,
            unpin_app,
            reorder_pinned_apps,
            reset_pinned_apps,
            minimize_all_windows,
            quit_app,
            power_action,
            get_volume,
            set_volume,
            toggle_mute,
            get_audio_state,
            set_input_volume,
            toggle_input_mute,
            list_audio_apps,
            audio_status,
            audio_request_permission,
            audio_set_app,
            audio_set_master,
            audio_stop_mixer,
            wifi_status,
            wifi_networks,
            wifi_scan,
            open_wifi_menu,
            wifi_toggle,
            wifi_connect,
            show_popover,
            hide_popover,
            lift_windows,
            user_info,
            lock_screen,
            explorer::fs_home,
            explorer::fs_read_dir,
            explorer::fs_search,
            explorer::fs_compress,
            explorer::fs_extract,
            explorer::fs_quick_places,
            explorer::fs_volumes,
            explorer::fs_free_space,
            explorer::fs_properties,
            explorer::fs_hash,
            explorer::fs_create_folder,
            explorer::fs_create_file,
            explorer::fs_rename,
            explorer::fs_delete,
            explorer::fs_copy,
            explorer::fs_move,
            explorer::fs_copy_path,
            explorer::fs_reveal,
            explorer::fs_open,
            explorer::fs_open_with,
            explorer::fs_pick_app,
            explorer::fs_preview_text,
            explorer::fs_thumbnail,
            explorer::fs_quicklook,
            explorer::pty_start,
            explorer::pty_write,
            explorer::pty_resize,
            explorer::pty_cd,
            explorer::pty_kill
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
