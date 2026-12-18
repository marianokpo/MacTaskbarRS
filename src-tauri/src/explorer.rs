//! File explorer backend: directory listing, metadata, file operations,
//! properties/SHA-256 and PTY sessions for the embedded terminal.
//! Commands return raw values; formatting and UI state live in `ui/explorer.js`.

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

/// Reject empty, relative or NUL-containing paths before touching the file
/// system or passing them to system tools.
fn require_absolute(path: &str) -> Result<(), String> {
    if path.is_empty() || !path.starts_with('/') || path.contains('\0') {
        return Err(format!("ruta inválida: {path}"));
    }
    Ok(())
}

/// Same as `require_absolute`, and also refuse to modify the file-system root.
fn require_mutable_target(path: &str) -> Result<(), String> {
    require_absolute(path)?;
    if path == "/" {
        return Err("no se puede modificar la raíz del sistema".to_string());
    }
    Ok(())
}

/// Move a single path to the user's Trash with the native `NSFileManager` API.
fn trash_item(path: &str) -> Result<(), String> {
    use objc2::rc::Retained;
    use objc2_foundation::{NSFileManager, NSString, NSURL};

    let ns_path = NSString::from_str(path);
    let url = NSURL::fileURLWithPath(&ns_path);
    let manager = NSFileManager::defaultManager();
    let mut resulting: Option<Retained<NSURL>> = None;
    manager
        .trashItemAtURL_resultingItemURL_error(&url, Some(&mut resulting))
        .map_err(|error| error.localizedDescription().to_string())
}

#[derive(Serialize, Clone)]
/// One entry returned by `fs_read_dir`.
pub struct FileEntry {
    name: String,
    path: String,
    is_dir: bool,
    is_symlink: bool,
    size: u64,
    modified: Option<u64>,
    permissions: String,
    mode: u32,
    kind: String,
    extension: String,
}

#[derive(Serialize)]
/// Sidebar volume or quick-access location.
pub struct VolumeInfo {
    name: String,
    path: String,
}

#[derive(Serialize)]
/// Free and total bytes for a volume.
pub struct FreeSpace {
    free: u64,
    total: u64,
}

#[derive(Serialize)]
/// Detailed metadata shown in the properties modal.
pub struct FileProperties {
    name: String,
    path: String,
    is_dir: bool,
    is_symlink: bool,
    size: u64,
    modified: Option<u64>,
    created: Option<u64>,
    permissions: String,
    mode: u32,
    owner: String,
    group: String,
    items: Option<u64>,
    link_target: Option<String>,
}

fn mode_string(metadata: &fs::Metadata, is_symlink: bool) -> String {
    use std::os::unix::fs::PermissionsExt;
    let mode = metadata.permissions().mode();
    let kind = if is_symlink {
        'l'
    } else if metadata.is_dir() {
        'd'
    } else {
        '-'
    };
    let mut result = String::with_capacity(10);
    result.push(kind);
    for shift in [6, 3, 0] {
        let bits = (mode >> shift) & 0o7;
        result.push(if bits & 0o4 != 0 { 'r' } else { '-' });
        result.push(if bits & 0o2 != 0 { 'w' } else { '-' });
        result.push(if bits & 0o1 != 0 { 'x' } else { '-' });
    }
    result
}

fn kind_for(extension: &str) -> &'static str {
    match extension {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "heic" | "tif" | "tiff" | "bmp" | "svg" => "image",
        "rs" | "ts" | "tsx" | "js" | "jsx" | "py" | "swift" | "c" | "cc" | "cpp" | "h" | "hpp"
        | "go" | "java" | "kt" | "html" | "css" | "scss" | "json" | "yaml" | "yml" | "toml"
        | "xml" | "sh" | "zsh" | "bash" | "sql" | "vue" | "php" | "rb" => "code",
        "md" | "txt" | "rtf" | "doc" | "docx" | "pages" | "pdf" => "document",
        "mp3" | "wav" | "aiff" | "aif" | "m4a" | "flac" | "ogg" | "opus" => "audio",
        "mp4" | "mov" | "mkv" | "avi" | "webm" | "m4v" => "video",
        "zip" | "rar" | "7z" | "tar" | "gz" | "bz2" | "xz" | "dmg" | "iso" => "archive",
        "app" => "app",
        _ => "other",
    }
}

fn timestamp(metadata: &fs::Metadata, created: bool) -> Option<u64> {
    let time = if created {
        metadata.created().ok()
    } else {
        metadata.modified().ok()
    };
    time.and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .map(|value| value.as_secs())
}

#[tauri::command]
/// Return the current user home directory.
pub fn fs_home() -> String {
    std::env::var("HOME").unwrap_or_else(|_| "/".to_string())
}

/// Build a `FileEntry` from disk, resolving symlink targets for display only.
fn entry_from_path(entry_path: &Path, name: String) -> Option<FileEntry> {
    let symlink_metadata = fs::symlink_metadata(entry_path).ok()?;
    let is_symlink = symlink_metadata.file_type().is_symlink();
    let metadata = if is_symlink {
        fs::metadata(entry_path).unwrap_or_else(|_| symlink_metadata.clone())
    } else {
        symlink_metadata.clone()
    };
    let extension = entry_path
        .extension()
        .map(|value| value.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let kind = if metadata.is_dir() {
        "folder".to_string()
    } else if is_symlink {
        "link".to_string()
    } else {
        kind_for(&extension).to_string()
    };
    Some(FileEntry {
        name,
        path: entry_path.to_string_lossy().to_string(),
        is_dir: metadata.is_dir(),
        is_symlink,
        size: if metadata.is_dir() { 0 } else { metadata.len() },
        modified: timestamp(&metadata, false),
        permissions: mode_string(&metadata, is_symlink),
        mode: {
            use std::os::unix::fs::PermissionsExt;
            metadata.permissions().mode()
        },
        kind,
        extension,
    })
}

#[tauri::command]
/// Read a directory and return raw metadata for every entry.
pub fn fs_read_dir(path: String) -> Result<Vec<FileEntry>, String> {
    require_absolute(&path)?;
    let directory = PathBuf::from(&path);
    let read = fs::read_dir(&directory).map_err(|error| format!("{path}: {error}"))?;
    let mut entries = Vec::new();

    for item in read.flatten() {
        let entry_path = item.path();
        let name = item.file_name().to_string_lossy().to_string();
        if let Some(entry) = entry_from_path(&entry_path, name) {
            entries.push(entry);
        }
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(entries)
}

#[tauri::command]
/// Return existing standard user folders for the sidebar.
pub fn fs_quick_places() -> Vec<VolumeInfo> {
    let home = fs_home();
    let mut candidates = vec![
        ("Inicio".to_string(), home.clone()),
        ("Escritorio".to_string(), format!("{home}/Desktop")),
        ("Descargas".to_string(), format!("{home}/Downloads")),
        ("Documentos".to_string(), format!("{home}/Documents")),
        ("Imágenes".to_string(), format!("{home}/Pictures")),
        ("Música".to_string(), format!("{home}/Music")),
        ("Películas".to_string(), format!("{home}/Movies")),
        ("Código".to_string(), format!("{home}/Developer")),
    ];
    if !Path::new(&format!("{home}/Developer")).is_dir() {
        candidates.retain(|(name, _)| name != "Código");
    }
    candidates
        .into_iter()
        .filter(|(_, path)| Path::new(path).is_dir())
        .map(|(name, path)| VolumeInfo { name, path })
        .collect()
}

#[tauri::command]
/// Return the boot volume and any mounted volumes under /Volumes.
pub fn fs_volumes() -> Vec<VolumeInfo> {
    let mut volumes = Vec::new();

    let mut root_name = "Macintosh HD".to_string();
    if let Ok(output) = Command::new("/usr/sbin/diskutil").args(["info", "/"]).output() {
        let text = String::from_utf8_lossy(&output.stdout);
        if let Some(line) = text.lines().find(|line| line.trim_start().starts_with("Volume Name:")) {
            if let Some((_, value)) = line.split_once(':') {
                let value = value.trim();
                if !value.is_empty() {
                    root_name = value.to_string();
                }
            }
        }
    }
    volumes.push(VolumeInfo {
        name: root_name.clone(),
        path: "/".to_string(),
    });

    if let Ok(read) = fs::read_dir("/Volumes") {
        let skip = ["Recovery", "VM", "Preboot", "Update", "xarts", "iSCPreboot", "Hardware"];
        for item in read.flatten() {
            let path = item.path();
            if !path.is_dir() {
                continue;
            }
            let name = item.file_name().to_string_lossy().to_string();
            if name == root_name
                || skip.contains(&name.as_str())
                || volumes.iter().any(|volume| volume.name == name)
            {
                continue;
            }
            volumes.push(VolumeInfo {
                name,
                path: path.to_string_lossy().to_string(),
            });
        }
    }

    volumes
}

#[tauri::command]
/// Return free/total bytes for the volume containing `path`.
pub fn fs_free_space(path: String) -> Result<FreeSpace, String> {
    require_absolute(&path)?;
    let output = Command::new("/bin/df")
        .args(["-k", &path])
        .output()
        .map_err(|error| error.to_string())?;
    let text = String::from_utf8_lossy(&output.stdout);
    let line = text
        .lines()
        .nth(1)
        .ok_or_else(|| "df no devolvió datos".to_string())?;
    let fields: Vec<&str> = line.split_whitespace().collect();
    if fields.len() < 4 {
        return Err("salida de df inesperada".to_string());
    }
    let total = fields[1].parse::<u64>().unwrap_or(0) * 1024;
    let free = fields[3].parse::<u64>().unwrap_or(0) * 1024;
    Ok(FreeSpace { free, total })
}

#[tauri::command]
/// Return POSIX metadata, owner/group and direct item count.
pub fn fs_properties(path: String) -> Result<FileProperties, String> {
    require_absolute(&path)?;
    let target = Path::new(&path);
    let symlink_metadata = fs::symlink_metadata(target).map_err(|error| error.to_string())?;
    let is_symlink = symlink_metadata.file_type().is_symlink();
    let metadata = if is_symlink {
        fs::metadata(target).unwrap_or_else(|_| symlink_metadata.clone())
    } else {
        symlink_metadata.clone()
    };
    let name = target
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| path.clone());

    let mut owner = String::new();
    let mut group = String::new();
    if let Ok(output) = Command::new("/usr/bin/stat")
        .args(["-f", "%Su|%Sg", &path])
        .output()
    {
        let text = String::from_utf8_lossy(&output.stdout);
        let mut parts = text.trim().split('|');
        owner = parts.next().unwrap_or_default().to_string();
        group = parts.next().unwrap_or_default().to_string();
    }

    let items = if metadata.is_dir() {
        fs::read_dir(target)
            .ok()
            .map(|read| read.flatten().count() as u64)
    } else {
        None
    };

    Ok(FileProperties {
        name,
        path: path.clone(),
        is_dir: metadata.is_dir(),
        is_symlink,
        size: if metadata.is_dir() { 0 } else { metadata.len() },
        modified: timestamp(&metadata, false),
        created: timestamp(&metadata, true),
        permissions: mode_string(&metadata, is_symlink),
        mode: {
            use std::os::unix::fs::PermissionsExt;
            metadata.permissions().mode()
        },
        owner,
        group,
        items,
        link_target: if is_symlink {
            fs::read_link(target)
                .ok()
                .map(|value| value.to_string_lossy().to_string())
        } else {
            None
        },
    })
}

#[tauri::command]
/// Compute the SHA-256 of a file, streaming it in 64 KiB chunks.
pub fn fs_hash(path: String) -> Result<String, String> {
    require_absolute(&path)?;
    let mut file = fs::File::open(&path).map_err(|error| error.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        let read = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        hash.update(&buffer[..read]);
    }
    let digest = hash.finalize();
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    Ok(hex)
}

#[derive(Serialize)]
pub struct SearchResults {
    entries: Vec<FileEntry>,
    truncated: bool,
}

#[tauri::command]
/// Recursively search `root` for names containing `query` (case-insensitive).
/// Symlinked folders are not followed, hidden entries are skipped unless
/// requested, heavy folders are pruned, and depth/scan/result limits bound work.
pub fn fs_search(
    root: String,
    query: String,
    include_hidden: Option<bool>,
    max_results: Option<u32>,
) -> Result<SearchResults, String> {
    require_absolute(&root)?;
    let root_path = PathBuf::from(&root);
    if !root_path.is_dir() {
        return Err("la carpeta de búsqueda no existe".to_string());
    }
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(SearchResults {
            entries: Vec::new(),
            truncated: false,
        });
    }
    let include_hidden = include_hidden.unwrap_or(false);
    let limit = max_results.unwrap_or(200).clamp(1, 500) as usize;
    let mut entries = Vec::new();
    let mut truncated = false;
    let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::new();
    queue.push_back((root_path, 0));
    let home_dir = std::env::var_os("HOME").map(PathBuf::from);
    let mut scanned = 0usize;

    'outer: while let Some((dir, depth)) = queue.pop_front() {
        let Ok(read) = fs::read_dir(&dir) else {
            continue;
        };
        for item in read.flatten() {
            scanned += 1;
            if scanned > 60_000 {
                truncated = true;
                break 'outer;
            }
            let path = item.path();
            let name = item.file_name().to_string_lossy().to_string();
            let hidden = name.starts_with('.');
            if hidden && !include_hidden {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            let is_symlink = meta.file_type().is_symlink();
            if name.to_lowercase().contains(&needle) {
                if let Some(entry) = entry_from_path(&path, name.clone()) {
                    entries.push(entry);
                    if entries.len() >= limit {
                        truncated = true;
                        break 'outer;
                    }
                }
            }
            if depth < 6 && !is_symlink && meta.is_dir() {
                let lower = name.to_lowercase();
                let heavy = matches!(
                    lower.as_str(),
                    ".git" | "node_modules" | ".build" | "target" | "library" | ".trash"
                );
                // Do not descend into TCC-protected or media-library top-level
                // home folders during a recursive search: macOS would show one
                // permission dialog per folder (or a media-library prompt for
                // Music/Photos) even though the user only asked for a search.
                // Searching *inside* one of them still works normally.
                let protected_child = home_dir
                    .as_deref()
                    .map(|home| is_protected_home_child(home, &path))
                    .unwrap_or(false);
                let system_dir = is_top_level_system_dir(&path);
                if !heavy
                    && !protected_child
                    && !system_dir
                    && !lower.ends_with(".app")
                    && !lower.ends_with(".photoslibrary")
                {
                    queue.push_back((path, depth + 1));
                }
            }
        }
    }
    entries.sort_by(|a, b| a.path.to_lowercase().cmp(&b.path.to_lowercase()));
    Ok(SearchResults { entries, truncated })
}

/// Top-level home folders protected by macOS TCC or backed by media libraries
/// (`~/Desktop`, `~/Documents`, `~/Downloads`, `~/Library`, `~/Movies`,
/// `~/Music`, `~/Pictures`). Recursive search prunes them only when they are
/// children of the search root (i.e. the search started above them, typically
/// at `~`), so a single search cannot trigger folder, Photos or Apple Music
/// permission dialogs. Searching inside one of them still works normally.
fn is_protected_home_child(home: &Path, path: &Path) -> bool {
    if path.parent() != Some(home) {
        return false;
    }
    let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
        return false;
    };
    matches!(
        name.to_ascii_lowercase().as_str(),
        "desktop"
            | "documents"
            | "downloads"
            | "library"
            | "movies"
            | "music"
            | "pictures"
    )
}

/// Top-level macOS system directories that are not useful for a filename
/// search and can be huge or trigger volume/removable-volume TCC prompts when
/// scanning from `/`. They are pruned only when found below the search root.
fn is_top_level_system_dir(path: &Path) -> bool {
    matches!(
        path.to_str(),
        Some(
            "/Applications"
                | "/Library"
                | "/System"
                | "/Volumes"
                | "/private"
                | "/dev"
                | "/Network"
                | "/cores"
                | "/opt"
                | "/usr"
                | "/bin"
                | "/sbin"
        )
    )
}

fn is_safe_zip_entry(name: &str) -> bool {
    if name.is_empty()
        || name.contains('\0')
        || name.starts_with('/')
        || name.starts_with('\\')
    {
        return false;
    }
    if name.len() >= 2 && name.as_bytes()[1] == b':' {
        return false;
    }
    !name
        .split(|character| character == '/' || character == '\\')
        .any(|part| part == "..")
}

#[tauri::command]
/// Compress items from the same parent folder into a .zip created in `destination`.
pub fn fs_compress(paths: Vec<String>, destination: String) -> Result<String, String> {
    require_absolute(&destination)?;
    let dest = PathBuf::from(&destination);
    if !dest.is_dir() {
        return Err("el destino no es una carpeta".to_string());
    }
    if paths.is_empty() {
        return Err("nada para comprimir".to_string());
    }
    let dest_canon = fs::canonicalize(&dest).map_err(|error| error.to_string())?;

    let mut items: Vec<(PathBuf, String, String)> = Vec::new();
    let mut common_parent: Option<PathBuf> = None;
    for path in &paths {
        require_mutable_target(path)?;
        let source = PathBuf::from(path);
        let metadata = fs::symlink_metadata(&source).map_err(|error| error.to_string())?;
        let file_type = metadata.file_type();
        if !(file_type.is_file() || file_type.is_dir() || file_type.is_symlink()) {
            return Err(
                "tipo de archivo no soportado para comprimir (solo archivos, carpetas y enlaces)"
                    .to_string(),
            );
        }
        let parent = source
            .parent()
            .ok_or_else(|| "sin carpeta padre".to_string())?
            .to_path_buf();
        match &common_parent {
            Some(existing) if existing != &parent => {
                return Err("los elementos deben estar en la misma carpeta".to_string());
            }
            None => common_parent = Some(parent),
            _ => {}
        }
        if metadata.is_dir() {
            let src_canon = fs::canonicalize(&source).map_err(|error| error.to_string())?;
            if dest_canon.starts_with(&src_canon) {
                return Err(
                    "no se puede crear el ZIP dentro de una carpeta que se está comprimiendo"
                        .to_string(),
                );
            }
        }
        let name = source
            .file_name()
            .ok_or_else(|| "nombre inválido".to_string())?
            .to_string_lossy()
            .to_string();
        items.push((source, format!("./{name}"), name));
    }
    let parent = common_parent.ok_or_else(|| "sin carpeta padre".to_string())?;
    let archive_name = if items.len() == 1 {
        format!("{}.zip", items[0].2)
    } else {
        "Archivos.zip".to_string()
    };
    let target = unique_target(&dest, std::ffi::OsStr::new(&archive_name))
        .ok_or_else(|| "no hay un nombre libre para el ZIP".to_string())?;
    let mut command = Command::new("/usr/bin/zip");
    command
        .arg("-r")
        .arg("-y")
        .arg("-q")
        .arg(&target)
        .current_dir(&parent);
    for (_, relative, _) in &items {
        command.arg(relative);
    }
    let output = command.output().map_err(|error| error.to_string())?;
    if !output.status.success() {
        let _ = fs::remove_file(&target);
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "no se pudo crear el ZIP".to_string()
        } else {
            stderr
        });
    }
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
/// Safely extract a .zip into a new folder inside `destination`. Entry names are
/// validated against traversal/absolute paths and symlink entries are rejected.
pub fn fs_extract(archive: String, destination: String) -> Result<String, String> {
    require_absolute(&archive)?;
    require_absolute(&destination)?;
    let archive_path = PathBuf::from(&archive);
    let dest = PathBuf::from(&destination);
    if !archive_path.is_file() {
        return Err("el archivo ZIP no existe".to_string());
    }
    if !dest.is_dir() {
        return Err("el destino no es una carpeta".to_string());
    }
    let is_zip = archive_path
        .extension()
        .map(|value| value.to_string_lossy().to_lowercase() == "zip")
        .unwrap_or(false);
    if !is_zip {
        return Err("solo se pueden extraer archivos .zip".to_string());
    }

    let listing = Command::new("/usr/bin/zipinfo")
        .arg("-1")
        .arg(&archive_path)
        .output()
        .map_err(|error| error.to_string())?;
    if !listing.status.success() {
        return Err("no se pudo leer el ZIP".to_string());
    }
    const MAX_ZIP_ENTRIES: usize = 50_000;
    let names = String::from_utf8_lossy(&listing.stdout);
    let mut count = 0usize;
    for line in names.lines() {
        if line.is_empty() {
            continue;
        }
        if !is_safe_zip_entry(line) {
            return Err(format!("entrada insegura en el ZIP: {line}"));
        }
        count += 1;
        if count > MAX_ZIP_ENTRIES {
            return Err("el ZIP tiene demasiadas entradas; extracción bloqueada".to_string());
        }
    }
    if count == 0 {
        return Err("el ZIP está vacío".to_string());
    }

    let metadata = Command::new("/usr/bin/zipinfo")
        .arg("-l")
        .arg(&archive_path)
        .output()
        .map_err(|error| error.to_string())?;
    if !metadata.status.success() {
        return Err("no se pudo inspeccionar el ZIP".to_string());
    }
    let details = String::from_utf8_lossy(&metadata.stdout);
    for line in details.lines() {
        let trimmed = line.trim_start();
        if trimmed.len() < 10 {
            continue;
        }
        let mode: String = trimmed.chars().take(10).collect();
        let mut chars = mode.chars();
        let first = chars.next().unwrap_or(' ');
        if matches!(first, '-' | 'd' | 'l') && chars.all(|c| "rwxstST-".contains(c)) && first == 'l'
        {
            return Err("el ZIP contiene enlaces simbólicos; extracción bloqueada".to_string());
        }
    }

    let stem = archive_path
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "Extraído".to_string());
    let target = unique_folder_target(&dest, &stem)
        .ok_or_else(|| "no hay un nombre libre para extraer".to_string())?;
    fs::create_dir_all(&target).map_err(|error| error.to_string())?;
    let output = Command::new("/usr/bin/ditto")
        .arg("-x")
        .arg("-k")
        .arg(&archive_path)
        .arg(&target)
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        let _ = fs::remove_dir_all(&target);
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "no se pudo extraer el ZIP".to_string()
        } else {
            stderr
        });
    }
    Ok(target.to_string_lossy().to_string())
}

fn validate_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\0') {
        return Err("nombre inválido".to_string());
    }
    Ok(())
}

/// True when anything (including a broken symlink) already occupies the path.
fn path_taken(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

/// Pick a free folder name inside `destination`, appending " 2", " 3"… to the
/// whole folder name (so "nota.txt" becomes "nota.txt 2", not "nota 2.txt").
fn unique_folder_target(destination: &Path, name: &str) -> Option<PathBuf> {
    let mut target = destination.join(name);
    if !path_taken(&target) {
        return Some(target);
    }
    for index in 2..10000 {
        target = destination.join(format!("{name} {index}"));
        if !path_taken(&target) {
            return Some(target);
        }
    }
    None
}

fn unique_target(destination: &Path, name: &std::ffi::OsStr) -> Option<PathBuf> {
    let mut target = destination.join(name);
    if !path_taken(&target) {
        return Some(target);
    }
    let stem = Path::new(name)
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "archivo".to_string());
    let extension = Path::new(name)
        .extension()
        .map(|value| format!(".{}", value.to_string_lossy()))
        .unwrap_or_default();
    for index in 2..10000 {
        target = destination.join(format!("{stem} {index}{extension}"));
        if !path_taken(&target) {
            return Some(target);
        }
    }
    None
}

fn copy_recursive(source: &Path, target: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(source).map_err(|error| error.to_string())?;
    if metadata.file_type().is_symlink() {
        let link = fs::read_link(source).map_err(|error| error.to_string())?;
        std::os::unix::fs::symlink(link, target).map_err(|error| error.to_string())?;
        return Ok(());
    }
    if metadata.is_dir() {
        fs::create_dir_all(target).map_err(|error| error.to_string())?;
        for item in fs::read_dir(source).map_err(|error| error.to_string())?.flatten() {
            copy_recursive(&item.path(), &target.join(item.file_name()))?;
        }
        return Ok(());
    }
    if metadata.is_file() {
        fs::copy(source, target).map_err(|error| error.to_string())?;
        return Ok(());
    }
    Err("tipo de archivo no soportado (solo archivos, carpetas y enlaces)".to_string())
}

#[tauri::command]
/// Create a new folder inside `parent`.
pub fn fs_create_folder(parent: String, name: String) -> Result<(), String> {
    require_absolute(&parent)?;
    validate_name(&name)?;
    fs::create_dir(Path::new(&parent).join(name)).map_err(|error| error.to_string())
}

#[tauri::command]
/// Create an empty file inside `parent`.
pub fn fs_create_file(parent: String, name: String) -> Result<(), String> {
    require_absolute(&parent)?;
    validate_name(&name)?;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(Path::new(&parent).join(name))
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[tauri::command]
/// Rename an entry inside its current parent folder.
pub fn fs_rename(path: String, new_name: String) -> Result<(), String> {
    require_mutable_target(&path)?;
    validate_name(&new_name)?;
    let source = Path::new(&path);
    let parent = source.parent().ok_or_else(|| "sin carpeta padre".to_string())?;
    let target = parent.join(&new_name);
    if path_taken(&target) {
        return Err("ya existe un elemento con ese nombre".to_string());
    }
    fs::rename(source, target).map_err(|error| error.to_string())
}

#[tauri::command]
/// Move paths to the macOS Trash with `NSFileManager.trashItemAtURL`.
pub fn fs_delete(paths: Vec<String>) -> Result<(), String> {
    for path in paths {
        require_mutable_target(&path)?;
        trash_item(&path).map_err(|error| format!("{path}: {error}"))?;
    }
    Ok(())
}

#[tauri::command]
/// Copy files or directories into `destination`, generating unique names.
pub fn fs_copy(paths: Vec<String>, destination: String) -> Result<(), String> {
    require_absolute(&destination)?;
    let destination = Path::new(&destination);
    if !destination.is_dir() {
        return Err("el destino no es una carpeta".to_string());
    }
    let dest_canon = fs::canonicalize(destination).map_err(|error| error.to_string())?;
    for path in paths {
        require_mutable_target(&path)?;
        let source = Path::new(&path);
        let Some(name) = source.file_name() else {
            continue;
        };
        let metadata = fs::symlink_metadata(source).map_err(|error| error.to_string())?;
        if metadata.is_dir() {
            let src_canon = fs::canonicalize(source).map_err(|error| error.to_string())?;
            if dest_canon.starts_with(&src_canon) {
                return Err("no se puede copiar una carpeta dentro de sí misma".to_string());
            }
        }
        let target = unique_target(destination, name)
            .ok_or_else(|| "no hay un nombre libre en el destino".to_string())?;
        copy_recursive(source, &target)?;
    }
    Ok(())
}

#[tauri::command]
/// Move files or directories into `destination` (rename or copy+remove).
pub fn fs_move(paths: Vec<String>, destination: String) -> Result<(), String> {
    require_absolute(&destination)?;
    let destination = Path::new(&destination);
    if !destination.is_dir() {
        return Err("el destino no es una carpeta".to_string());
    }
    let dest_canon = fs::canonicalize(destination).map_err(|error| error.to_string())?;
    for path in paths {
        require_mutable_target(&path)?;
        let source = Path::new(&path);
        let Some(name) = source.file_name() else {
            continue;
        };

        // Cutting and pasting into the same folder is a no-op (never a rename).
        if let Some(parent) = source.parent() {
            if let Ok(parent_canon) = fs::canonicalize(parent) {
                if parent_canon == dest_canon {
                    continue;
                }
            }
        }

        let metadata = fs::symlink_metadata(source).map_err(|error| error.to_string())?;
        if metadata.is_dir() {
            let src_canon = fs::canonicalize(source).map_err(|error| error.to_string())?;
            if dest_canon.starts_with(&src_canon) {
                return Err("no se puede mover una carpeta dentro de sí misma".to_string());
            }
        }

        let target = unique_target(destination, name)
            .ok_or_else(|| "no hay un nombre libre en el destino".to_string())?;
        if source == target {
            continue;
        }
        if fs::rename(source, &target).is_err() {
            copy_recursive(source, &target)?;
            // Use symlink_metadata so a symlink to a directory is removed as a link,
            // never recursively deleted through the link.
            let kind = fs::symlink_metadata(source).map_err(|error| error.to_string())?;
            if kind.is_dir() {
                fs::remove_dir_all(source).map_err(|error| error.to_string())?;
            } else {
                fs::remove_file(source).map_err(|error| error.to_string())?;
            }
        }
    }
    Ok(())
}

#[tauri::command]
/// Copy a path to the system clipboard with `pbcopy`.
pub fn fs_copy_path(path: String) -> Result<(), String> {
    require_absolute(&path)?;
    let mut child = Command::new("/usr/bin/pbcopy")
        .stdin(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(path.as_bytes())
            .map_err(|error| error.to_string())?;
    }
    let status = child.wait().map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("pbcopy terminó con {status}"))
    }
}

#[tauri::command]
/// Reveal a path in Finder.
pub fn fs_reveal(path: String) -> Result<(), String> {
    require_absolute(&path)?;
    Command::new("/usr/bin/open")
        .args(["-R", &path])
        .status()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[tauri::command]
/// Open a path with the default application.
pub fn fs_open(path: String) -> Result<(), String> {
    require_absolute(&path)?;
    Command::new("/usr/bin/open")
        .arg(&path)
        .status()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// Validate an "Open with…" request before invoking LaunchServices. Paths and
/// the application must be absolute, existing and free of NUL bytes; the
/// application must be a `.app` bundle so `open -a` cannot be abused with flags.
fn validate_open_with(paths: &[String], app: &str) -> Result<(), String> {
    if paths.is_empty() {
        return Err("no hay nada para abrir".to_string());
    }
    if app.is_empty() || app.contains('\0') || !app.starts_with('/') {
        return Err("aplicación inválida".to_string());
    }
    let app_path = Path::new(app);
    let is_app_bundle = app_path
        .extension()
        .map(|value| value.to_string_lossy().eq_ignore_ascii_case("app"))
        .unwrap_or(false);
    if !is_app_bundle {
        return Err("la aplicación debe ser un paquete .app".to_string());
    }
    let app_meta = fs::metadata(app_path).map_err(|_| "la aplicación no existe".to_string())?;
    if !app_meta.is_dir() {
        return Err("la aplicación no es un paquete .app válido".to_string());
    }
    for path in paths {
        require_absolute(path)?;
        if fs::metadata(path).is_err() {
            return Err(format!("el elemento no existe: {path}"));
        }
    }
    Ok(())
}

#[tauri::command]
/// Open one or more files/folders with a specific `.app` bundle. For a folder
/// this opens the folder itself (workspace/project mode in editors such as
/// Visual Studio Code).
pub fn fs_open_with(paths: Vec<String>, app: String) -> Result<(), String> {
    validate_open_with(&paths, &app)?;
    let output = Command::new("/usr/bin/open")
        .arg("-a")
        .arg(&app)
        .args(&paths)
        .output()
        .map_err(|error| error.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        Err(if stderr.is_empty() {
            "no se pudo abrir con la aplicación elegida".to_string()
        } else {
            stderr
        })
    }
}

#[tauri::command]
/// Show the native macOS application chooser and return the selected `.app`
/// path (or `None` if the user cancels). Runs in a blocking worker so the
/// WebView/IPC threads are never stalled by the modal picker.
pub async fn fs_pick_app() -> Result<Option<String>, String> {
    let script = r#"POSIX path of (choose application with title "Abrir con…" with prompt "Elegí una aplicación para abrir")"#;
    let output = tauri::async_runtime::spawn_blocking(move || {
        Command::new("/usr/bin/osascript")
            .arg("-e")
            .arg(script)
            .output()
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())?;
    if output.status.success() {
        let raw = String::from_utf8_lossy(&output.stdout)
            .trim()
            .trim_end_matches('/')
            .to_string();
        if raw.starts_with('/') && raw.to_ascii_lowercase().ends_with(".app") {
            return Ok(Some(raw));
        }
        return Ok(None);
    }
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let lower = stderr.to_lowercase();
    if lower.contains("cancel") || lower.contains("-128") {
        return Ok(None);
    }
    Err(if stderr.is_empty() {
        "no se pudo abrir el selector de aplicaciones".to_string()
    } else {
        stderr
    })
}

#[derive(Serialize)]
/// Text preview payload for the Explorer side panel.
pub struct PreviewText {
    text: String,
    truncated: bool,
    size: u64,
    binary: bool,
}

#[tauri::command]
/// Read the first `max_bytes` of a regular file for an inline text preview.
/// Binary files are detected and reported so the UI can use a Quick Look
/// thumbnail instead of dumping control characters.
pub fn fs_preview_text(path: String, max_bytes: Option<usize>) -> Result<PreviewText, String> {
    require_absolute(&path)?;
    let source = Path::new(&path);
    let meta = fs::metadata(source).map_err(|error| error.to_string())?;
    if !meta.is_file() {
        return Err("la vista previa de texto solo aplica a archivos".to_string());
    }
    let limit = max_bytes.unwrap_or(160_000).clamp(1024, 500_000) as u64;
    let file = fs::File::open(source).map_err(|error| error.to_string())?;
    let mut buffer = Vec::with_capacity(limit.min(65_536) as usize);
    file.take(limit)
        .read_to_end(&mut buffer)
        .map_err(|error| error.to_string())?;
    let sample = &buffer[..buffer.len().min(8192)];
    let control = sample
        .iter()
        .filter(|&&byte| byte < 0x09 || (byte > 0x0d && byte < 0x20))
        .count();
    let binary = sample.contains(&0) || (!sample.is_empty() && control * 10 > sample.len());
    let text = if binary {
        String::new()
    } else {
        String::from_utf8_lossy(&buffer).into_owned()
    };
    Ok(PreviewText {
        text,
        truncated: meta.len() > limit,
        size: meta.len(),
        binary,
    })
}

fn find_png(directory: &Path) -> Option<PathBuf> {
    fs::read_dir(directory)
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .find(|path| {
            path.is_file()
                && path
                    .extension()
                    .map(|value| value.to_string_lossy().eq_ignore_ascii_case("png"))
                    .unwrap_or(false)
        })
}

/// Generate (and cache in the temp directory) a Quick Look thumbnail PNG for
/// any file macOS can preview (PDFs, videos, audio, Office documents, …).
fn thumbnail_for(path: String, size: Option<u32>) -> Result<Option<String>, String> {
    require_absolute(&path)?;
    let source = Path::new(&path);
    let meta = fs::metadata(source).map_err(|error| error.to_string())?;
    if !meta.is_file() {
        return Ok(None);
    }
    let side = size.unwrap_or(720).clamp(128, 1600);
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    use std::hash::{Hash, Hasher};
    path.hash(&mut hasher);
    meta.len().hash(&mut hasher);
    side.hash(&mut hasher);
    if let Ok(modified) = meta.modified() {
        if let Ok(age) = modified.duration_since(UNIX_EPOCH) {
            age.as_secs().hash(&mut hasher);
            age.subsec_nanos().hash(&mut hasher);
        }
    }
    let directory = std::env::temp_dir()
        .join("mactaskbar-rs-explorer-previews")
        .join(format!("{:016x}", hasher.finish()));
    if let Some(existing) = find_png(&directory) {
        return Ok(Some(existing.to_string_lossy().to_string()));
    }
    let _ = fs::remove_dir_all(&directory);
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    let size_arg = side.to_string();
    let mut child = match Command::new("/usr/bin/qlmanage")
        .args(["-t", "-s", size_arg.as_str(), "-o"])
        .arg(&directory)
        .arg(source)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(value) => value,
        Err(error) => {
            let _ = fs::remove_dir_all(&directory);
            return Err(error.to_string());
        }
    };
    // Quick Look generators for some types (DMG, ZIP, 3D formats, …) can hang
    // indefinitely instead of returning an error. Never block a worker thread
    // for more than a couple of seconds: kill the helper and fall back to the
    // native file-type icon.
    let deadline = Instant::now() + Duration::from_millis(1800);
    let mut completed = false;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                completed = status.success();
                break;
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
        }
    }
    if !completed {
        let _ = fs::remove_dir_all(&directory);
        return Ok(None);
    }
    if let Some(png) = find_png(&directory) {
        return Ok(Some(png.to_string_lossy().to_string()));
    }
    let _ = fs::remove_dir_all(&directory);
    Ok(None)
}

#[tauri::command]
/// Return a cached Quick Look thumbnail path for the preview side panel.
/// Runs on a blocking worker because `qlmanage -t` spawns a helper process.
pub async fn fs_thumbnail(path: String, size: Option<u32>) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || thumbnail_for(path, size))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
/// Open a native Quick Look preview with `qlmanage -p`.
pub fn fs_quicklook(path: String) -> Result<(), String> {
    require_absolute(&path)?;
    Command::new("/usr/bin/qlmanage")
        .args(["-p", &path])
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

// MARK: - Terminal

pub struct PtySession {
    master: Box<dyn portable_pty::MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
}

/// Active PTY sessions keyed by numeric session id.
pub struct PtyState(pub Mutex<HashMap<u32, PtySession>>);

impl Default for PtyState {
    fn default() -> Self {
        Self(Mutex::new(HashMap::new()))
    }
}

static PTY_COUNTER: AtomicU32 = AtomicU32::new(1);

#[tauri::command]
/// Spawn `/bin/zsh -l` in a PTY and stream output through `pty-output` events.
pub fn pty_start(
    app: AppHandle,
    state: State<'_, PtyState>,
    cwd: String,
    cols: u16,
    rows: u16,
) -> Result<u32, String> {
    use portable_pty::{native_pty_system, CommandBuilder, PtySize};

    require_absolute(&cwd)?;
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| error.to_string())?;

    let mut command = CommandBuilder::new("/bin/zsh");
    command.arg("-l");
    command.cwd(cwd);
    let child = pair
        .slave
        .spawn_command(command)
        .map_err(|error| error.to_string())?;
    drop(pair.slave);

    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|error| error.to_string())?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|error| error.to_string())?;
    let id = PTY_COUNTER.fetch_add(1, Ordering::SeqCst);

    let session = PtySession {
        master: pair.master,
        writer,
        child,
    };
    state.0.lock().map_err(|_| "PTY bloqueado".to_string())?.insert(id, session);

    let app_handle = app.clone();
    thread::spawn(move || {
        let mut reader = reader;
        let mut buffer = [0u8; 8192];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => {
                    let data = String::from_utf8_lossy(&buffer[..read]).to_string();
                    let _ = app_handle.emit("pty-output", serde_json::json!({ "id": id, "data": data }));
                }
                Err(_) => break,
            }
        }
        let _ = app_handle.emit("pty-exit", serde_json::json!({ "id": id }));
    });

    Ok(id)
}

#[tauri::command]
/// Write user input to a PTY session.
pub fn pty_write(state: State<'_, PtyState>, id: u32, data: String) -> Result<(), String> {
    let mut sessions = state.0.lock().map_err(|_| "PTY bloqueado".to_string())?;
    let session = sessions.get_mut(&id).ok_or_else(|| "terminal no encontrada".to_string())?;
    session
        .writer
        .write_all(data.as_bytes())
        .map_err(|error| error.to_string())?;
    session.writer.flush().map_err(|error| error.to_string())
}

#[tauri::command]
/// Resize a PTY session (xterm.js FitAddon).
pub fn pty_resize(state: State<'_, PtyState>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    use portable_pty::PtySize;
    let sessions = state.0.lock().map_err(|_| "PTY bloqueado".to_string())?;
    let session = sessions.get(&id).ok_or_else(|| "terminal no encontrada".to_string())?;
    session
        .master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|error| error.to_string())
}

#[tauri::command]
/// Send a transparent `cd` to a PTY session.
pub fn pty_cd(state: State<'_, PtyState>, id: u32, path: String) -> Result<(), String> {
    let escaped = path.replace('\'', "'\\''");
    pty_write(state, id, format!("cd -- '{escaped}'\n"))
}

#[tauri::command]
/// Terminate and remove a PTY session.
pub fn pty_kill(state: State<'_, PtyState>, id: u32) -> Result<(), String> {
    let mut sessions = state.0.lock().map_err(|_| "PTY bloqueado".to_string())?;
    if let Some(mut session) = sessions.remove(&id) {
        let _ = session.child.kill();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reject_relative_and_root_targets() {
        assert!(require_absolute("relative/path").is_err());
        assert!(require_absolute("").is_err());
        assert!(require_absolute("/tmp/a\0b").is_err());
        assert!(require_absolute("/tmp/ok").is_ok());
        assert!(require_mutable_target("/").is_err());
        assert!(require_mutable_target("/tmp/ok").is_ok());
    }

    #[test]
    fn delete_uses_native_trash() {
        let name = format!("mactaskbar-rs-trash-test-{}.txt", std::process::id());
        let path = std::env::temp_dir().join(&name);
        fs::write(&path, b"trash test").expect("write temp file");
        fs_delete(vec![path.to_string_lossy().to_string()]).expect("trash item");
        assert!(!path.exists(), "source file should no longer exist after trashing");
        if let Some(home) = std::env::var_os("HOME") {
            let _ = fs::remove_file(PathBuf::from(home).join(".Trash").join(&name));
        }
    }

    fn temp_dir_for(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "mactaskbar-rs-test-{label}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create test dir");
        dir
    }

    #[test]
    fn move_into_same_folder_is_noop() {
        let root = temp_dir_for("move-same");
        let file = root.join("nota.txt");
        fs::write(&file, b"hola").unwrap();
        fs_move(vec![file.to_string_lossy().to_string()], root.to_string_lossy().to_string()).unwrap();
        assert!(file.exists(), "file must keep its original name");
        assert!(!root.join("nota 2.txt").exists(), "must not rename to 'nota 2.txt'");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn copy_into_broken_symlink_gets_unique_name() {
        let root = temp_dir_for("broken-link");
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();
        let src = src_dir.join("archivo.txt");
        fs::write(&src, b"nuevo").unwrap();
        let outside = root.join("outside.txt");
        fs::write(&outside, b"original").unwrap();
        std::os::unix::fs::symlink(&outside, dst_dir.join("archivo.txt")).unwrap();
        // Make the symlink broken: its target no longer exists.
        fs::remove_file(&outside).unwrap();

        fs_copy(vec![src.to_string_lossy().to_string()], dst_dir.to_string_lossy().to_string()).unwrap();
        assert!(dst_dir.join("archivo 2.txt").exists(), "copy should use a free name");
        assert!(fs::symlink_metadata(dst_dir.join("archivo.txt")).unwrap().file_type().is_symlink());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn reject_copy_or_move_folder_into_itself() {
        let root = temp_dir_for("self-nested");
        let folder = root.join("carpeta");
        let sub = folder.join("sub");
        fs::create_dir_all(&sub).unwrap();
        fs::write(folder.join("dato.txt"), b"x").unwrap();
        let folder_s = folder.to_string_lossy().to_string();
        let sub_s = sub.to_string_lossy().to_string();
        assert!(fs_copy(vec![folder_s.clone()], folder_s.clone()).is_err());
        assert!(fs_copy(vec![folder_s.clone()], sub_s.clone()).is_err());
        assert!(fs_move(vec![folder_s.clone()], sub_s.clone()).is_err());
        assert!(folder.join("dato.txt").exists(), "source must be untouched");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn zip_entry_validation_blocks_traversal() {
        assert!(is_safe_zip_entry("carpeta/archivo.txt"));
        assert!(is_safe_zip_entry("a/../b") == false);
        assert!(!is_safe_zip_entry("../evil.txt"));
        assert!(!is_safe_zip_entry("/etc/passwd"));
        assert!(!is_safe_zip_entry("..\\evil"));
        assert!(!is_safe_zip_entry("C:evil"));
        assert!(!is_safe_zip_entry("a\0b"));
    }

    #[test]
    fn compress_and_extract_roundtrip() {
        let root = temp_dir_for("zip-roundtrip");
        let src = root.join("src");
        let out = root.join("out");
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&out).unwrap();
        let file_a = src.join("uno.txt");
        let file_b = src.join("dos.txt");
        fs::write(&file_a, b"uno").unwrap();
        fs::write(&file_b, b"dos").unwrap();
        let archive = fs_compress(
            vec![file_a.to_string_lossy().to_string(), file_b.to_string_lossy().to_string()],
            src.to_string_lossy().to_string(),
        )
        .expect("compress");
        assert!(Path::new(&archive).is_file());
        let extracted = fs_extract(archive.clone(), out.to_string_lossy().to_string()).expect("extract");
        let extracted_dir = PathBuf::from(&extracted);
        assert_eq!(extracted_dir.file_name().unwrap(), "Archivos");
        assert!(extracted_dir.join("uno.txt").is_file());
        assert!(extracted_dir.join("dos.txt").is_file());
        let extracted_again = fs_extract(archive, out.to_string_lossy().to_string()).expect("extract again");
        assert_eq!(Path::new(&extracted_again).file_name().unwrap(), "Archivos 2");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn extract_rejects_symlink_entries() {
        let root = temp_dir_for("zip-symlink");
        let src = root.join("pkg");
        let out = root.join("out");
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&out).unwrap();
        fs::write(src.join("real.txt"), b"x").unwrap();
        std::os::unix::fs::symlink("/tmp", src.join("link")).unwrap();
        let archive = fs_compress(vec![src.to_string_lossy().to_string()], root.to_string_lossy().to_string()).expect("compress folder");
        let result = fs_extract(archive, out.to_string_lossy().to_string());
        assert!(result.is_err(), "archives with symlinks must be rejected");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn search_finds_nested_files_and_respects_hidden() {
        let root = temp_dir_for("search-nested");
        let nested = root.join("a").join("b");
        fs::create_dir_all(&nested).unwrap();
        fs::create_dir_all(root.join(".oculta")).unwrap();
        fs::write(nested.join("aguja.txt"), b"x").unwrap();
        fs::write(root.join(".aguja-oculta"), b"x").unwrap();
        fs::write(root.join(".oculta").join("aguja.txt"), b"x").unwrap();
        fs::write(root.join("otro.txt"), b"x").unwrap();

        let visible = fs_search(
            root.to_string_lossy().to_string(),
            "AGUJA".to_string(),
            None,
            None,
        )
        .expect("search");
        let names: Vec<&str> = visible.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["aguja.txt"]);
        assert!(visible.entries[0].path.ends_with("a/b/aguja.txt"));

        let with_hidden = fs_search(
            root.to_string_lossy().to_string(),
            "aguja".to_string(),
            Some(true),
            Some(2),
        )
        .expect("search hidden");
        assert_eq!(with_hidden.entries.len(), 2);
        assert!(with_hidden.truncated);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn compress_refuses_archive_inside_compressed_folder() {
        let root = temp_dir_for("zip-dest-inside");
        let folder = root.join("carpeta");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("dato.txt"), b"x").unwrap();
        let result = fs_compress(
            vec![folder.to_string_lossy().to_string()],
            folder.to_string_lossy().to_string(),
        );
        assert!(result.is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn protected_home_children_are_pruned() {
        let home = Path::new("/Users/mariano");
        assert!(is_protected_home_child(home, Path::new("/Users/mariano/Documents")));
        assert!(is_protected_home_child(home, Path::new("/Users/mariano/Desktop")));
        assert!(is_protected_home_child(home, Path::new("/Users/mariano/Downloads")));
        assert!(is_protected_home_child(home, Path::new("/Users/mariano/Library")));
        assert!(is_protected_home_child(home, Path::new("/Users/mariano/Movies")));
        assert!(is_protected_home_child(home, Path::new("/Users/mariano/Music")));
        assert!(is_protected_home_child(home, Path::new("/Users/mariano/Pictures")));
        assert!(!is_protected_home_child(home, Path::new("/Users/mariano/Projects")));
        assert!(!is_protected_home_child(home, Path::new("/Users/mariano/Documents/sub")));
        assert!(!is_protected_home_child(home, Path::new("/Users/other/Documents")));
        assert!(is_top_level_system_dir(Path::new("/Volumes")));
        assert!(is_top_level_system_dir(Path::new("/System")));
        assert!(!is_top_level_system_dir(Path::new("/System/Library")));
        assert!(!is_top_level_system_dir(Path::new("/Users/mariano/Projects")));
    }

    #[test]
    fn open_with_validation_rejects_unsafe_values() {
        let root = temp_dir_for("open-with");
        let app_dir = root.join("Editor.app");
        let file = root.join("nota.txt");
        fs::create_dir_all(&app_dir).unwrap();
        fs::write(&file, b"x").unwrap();
        let app = app_dir.to_string_lossy().to_string();
        let file_str = file.to_string_lossy().to_string();

        assert!(validate_open_with(&[file_str.clone()], &app).is_ok());
        assert!(validate_open_with(&[root.to_string_lossy().to_string()], &app).is_ok());
        assert!(validate_open_with(&[], &app).is_err());
        assert!(validate_open_with(&["relativa.txt".to_string()], &app).is_err());
        assert!(validate_open_with(&[file_str.clone()], "relativa.app").is_err());
        assert!(validate_open_with(&[file_str.clone()], &file_str).is_err());
        assert!(validate_open_with(
            &[file_str.clone()],
            &root.join("NoExiste.app").to_string_lossy().to_string()
        )
        .is_err());
        assert!(validate_open_with(
            &[root.join("no-existe.txt").to_string_lossy().to_string()],
            &app
        )
        .is_err());
        assert!(validate_open_with(&[file_str], &format!("{app}\0extra")).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn preview_text_reads_truncates_and_detects_binary() {
        let root = temp_dir_for("preview-text");
        let text_file = root.join("nota.txt");
        let payload = "a".repeat(3000);
        fs::write(&text_file, payload.as_bytes()).unwrap();
        let preview = fs_preview_text(text_file.to_string_lossy().to_string(), Some(1024))
            .expect("preview text");
        assert_eq!(preview.text.len(), 1024);
        assert!(preview.truncated);
        assert!(!preview.binary);
        assert_eq!(preview.size, 3000);

        let binary_file = root.join("binario.bin");
        fs::write(&binary_file, [0u8, 1, 2, 3, 4, 5, 6, 7]).unwrap();
        let binary = fs_preview_text(binary_file.to_string_lossy().to_string(), None)
            .expect("preview binary");
        assert!(binary.binary);
        assert!(binary.text.is_empty());

        assert!(fs_preview_text("relativa.txt".to_string(), None).is_err());
        assert!(fs_preview_text(root.to_string_lossy().to_string(), None).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn copy_path_rejects_relative_and_empty() {
        assert!(fs_copy_path("relativa.txt".to_string()).is_err());
        assert!(fs_copy_path(String::new()).is_err());
        assert!(fs_copy_path("/tmp/a\0b".to_string()).is_err());
    }
}
