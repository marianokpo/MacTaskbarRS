// Explorer frontend: tabs, dual panes, navigation, filtering, views, file operations,
// properties, Quick Look and the embedded xterm.js terminal. No framework or build step.

const invoke = window.__TAURI__?.core?.invoke;
const convertFileSrc = window.__TAURI__?.core?.convertFileSrc;
const tauriListen = window.__TAURI__?.event?.listen;

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const els = {
  tabs: $("#tabs"),
  newTab: $("#new-tab"),
  back: $("#back"),
  forward: $("#forward"),
  up: $("#up"),
  reload: $("#reload"),
  home: $("#home"),
  crumbs: $("#crumbs"),
  pathInput: $("#path-input"),
  copyPath: $("#copy-path"),
  editPath: $("#edit-path"),
  search: $("#search"),
  deepBtn: $("#deep-btn"),
  filterBtn: $("#filter-btn"),
  filterMenu: $("#filter-menu"),
  newBtn: $("#new-btn"),
  newMenu: $("#new-menu"),
  shareBtn: $("#share-btn"),
  shareMenu: $("#share-menu"),
  splitBtn: $("#split-btn"),
  terminalBtn: $("#terminal-btn"),
  hiddenBtn: $("#hidden-btn"),
  quickPlaces: $("#quick-places"),
  volumes: $("#volumes"),
  favorites: $("#favorites"),
  addFavorite: $("#add-favorite"),
  statusText: $("#status-text"),
  zoom: $("#zoom"),
  zoomOut: $("#zoom-out"),
  zoomIn: $("#zoom-in"),
  context: $("#context-menu"),
  promptModal: $("#prompt-modal"),
  promptTitle: $("#prompt-title"),
  promptInput: $("#prompt-input"),
  promptError: $("#prompt-error"),
  promptCancel: $("#prompt-cancel"),
  promptAccept: $("#prompt-accept"),
  propertiesModal: $("#properties-modal"),
  propertiesTitle: $("#properties-title"),
  propertiesBody: $("#properties-body"),
  propertiesClose: $("#properties-close"),
  propertiesDone: $("#properties-done"),
  propertiesHash: $("#properties-hash"),
  openwithModal: $("#openwith-modal"),
  openwithTitle: $("#openwith-title"),
  openwithTarget: $("#openwith-target"),
  openwithSearch: $("#openwith-search"),
  openwithHint: $("#openwith-hint"),
  openwithList: $("#openwith-list"),
  openwithError: $("#openwith-error"),
  openwithClose: $("#openwith-close"),
  openwithCustom: $("#openwith-custom"),
  openwithCancel: $("#openwith-cancel"),
  terminalPanel: $("#terminal-panel"),
  terminal: $("#terminal"),
  terminalClose: $("#terminal-close"),
  terminalClear: $("#terminal-clear"),
  previewPane: $("#preview-pane"),
  previewBody: $("#preview-body"),
  previewQuicklook: $("#preview-quicklook"),
  previewClose: $("#preview-close"),
};

// ---------------------------------------------------------------------------
// Application state
// ---------------------------------------------------------------------------

const state = {
  tabs: [],
  activeTabId: null,
  tabSeq: 1,
  closedTabs: [],
  home: "/",
  quick: [],
  volumes: [],
  favorites: loadJSON("explorer.favorites", []),
  showHidden: false,
  search: "",
  deepSearch: false,
  searchSeq: 0,
  searchTimer: null,
  filterType: "all",
  filterDate: "all",
  filterSize: "all",
  zoom: loadJSON("explorer.zoom", 64),
  clipboard: null,
  terminalOpen: false,
  terminalSession: null,
  terminal: null,
  fitAddon: null,
  termUnlisten: [],
  terminalResizeObserver: null,
  dragPaths: [],
  promptResolve: null,
  propertiesPath: null,
  openWithApps: null,
  openWithAppsPromise: null,
  openWithTargets: [],
  openWithRecent: loadJSON("explorer.openWithRecent", []),
  openWithFlat: [],
  openWithActive: -1,
  openWithQuery: "",
  openWithObserver: null,
  openWithIconCache: new Map(),
  openWithCustomBusy: false,
  previewOpen: loadJSON("explorer.previewOpen", true) !== false,
  previewTimer: null,
  previewToken: 0,
  previewKey: "",
  previewEntry: null,
  toastTimer: null,
};

function loadJSON(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

// Session = open tabs (path + view per pane), split state, active tab and hidden files.
const SESSION_KEY = "explorer.session";

let lastSessionText = "";

function saveSession() {
  if (!state.tabs.length) return;
  try {
    const data = {
      showHidden: Boolean(state.showHidden),
      activeIndex: Math.max(
        0,
        state.tabs.findIndex((tab) => tab.id === state.activeTabId),
      ),
      tabs: state.tabs
        .filter((tab) => tab && Array.isArray(tab.panes) && tab.panes[0]?.path)
        .map((tab) => ({
          split: Boolean(tab.split),
          active: tab.active === 1 ? 1 : 0,
          panes: tab.panes.slice(0, 2).map((pane) => ({
            path: pane.path || state.home,
            view: pane.view || "details",
            sort: { key: pane.sort?.key || "name", dir: pane.sort?.dir === -1 ? -1 : 1 },
          })),
        })),
    };
    const text = JSON.stringify(data);
    if (text === lastSessionText) return;
    lastSessionText = text;
    localStorage.setItem(SESSION_KEY, text);
  } catch {
    /* ignore storage errors */
  }
}

function loadSavedSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || !Array.isArray(data.tabs)) return null;
    const tabs = data.tabs
      .filter((tab) => tab && Array.isArray(tab.panes) && tab.panes[0]?.path)
      .slice(0, 12);
    if (!tabs.length) return null;
    return {
      showHidden: Boolean(data.showHidden),
      activeIndex: Number(data.activeIndex) || 0,
      tabs,
    };
  } catch {
    return null;
  }
}

function createPane(path) {
  return {
    path,
    entries: [],
    history: [path],
    historyIndex: 0,
    selection: new Set(),
    lastIndex: null,
    sort: { key: "name", dir: 1 },
    view: "details",
    loading: false,
    error: null,
    errorPermission: false,
    free: null,
    scroll: 0,
    searchEntries: null,
    searchRoot: null,
    searchTerm: "",
    searchLoading: false,
    searchError: null,
    searchTruncated: false,
    _deepSeq: 0,
  };
}

function createTab(path) {
  return {
    id: state.tabSeq++,
    panes: [createPane(path), createPane(path)],
    split: false,
    active: 0,
    title: baseName(path),
  };
}

function activeTab() {
  return state.tabs.find((tab) => tab.id === state.activeTabId) || state.tabs[0];
}

function activePane() {
  const tab = activeTab();
  return tab ? tab.panes[tab.active] : null;
}

function baseName(path) {
  if (!path || path === "/") return "Macintosh HD";
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] || path;
}

function parentPath(path) {
  if (!path || path === "/") return "/";
  const clean = path.replace(/\/+$/, "");
  const index = clean.lastIndexOf("/");
  if (index <= 0) return "/";
  return clean.slice(0, index);
}

function joinPath(base, name) {
  return base === "/" ? `/${name}` : `${base}/${name}`;
}

function normalizePath(path) {
  if (!path) return state.home;
  let value = path.trim();
  if (value === "~") return state.home;
  if (value.startsWith("~/")) value = `${state.home}/${value.slice(2)}`;
  if (!value.startsWith("/")) value = `${state.home}/${value}`;
  value = value.replace(/\/+/g, "/");
  if (value.length > 1) value = value.replace(/\/+$/, "");
  return value;
}

function formatSize(bytes) {
  if (!bytes || bytes < 1) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

function formatDate(seconds) {
  if (!seconds) return "—";
  const date = new Date(seconds * 1000);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86400000;
  const time = date.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
  if (date.getTime() >= startToday) return `Hoy ${time}`;
  if (date.getTime() >= startYesterday) return `Ayer ${time}`;
  return date.toLocaleDateString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function typeLabel(entry) {
  if (entry.is_dir) return "Carpeta";
  if (entry.is_symlink) return "Enlace";
  switch (entry.kind) {
    case "image": return `Imagen ${entry.extension.toUpperCase()}`;
    case "code": return `Código ${entry.extension.toUpperCase()}`;
    case "audio": return `Audio ${entry.extension.toUpperCase()}`;
    case "video": return `Video ${entry.extension.toUpperCase()}`;
    case "archive": return "Archivo comprimido";
    case "pdf": return "PDF";
    case "document": return `Documento ${entry.extension.toUpperCase()}`;
    default: return entry.extension ? entry.extension.toUpperCase() : "Archivo";
  }
}

function iconFor(entry) {
  if (entry.is_dir) return { id: "i-folder", cls: "folder" };
  if (entry.is_symlink) return { id: "i-link", cls: "link" };
  switch (entry.kind) {
    case "image": return { id: "i-image", cls: "image" };
    case "code": return { id: "i-code", cls: "code" };
    case "audio": return { id: "i-audio", cls: "audio" };
    case "video": return { id: "i-video", cls: "video" };
    case "archive": return { id: "i-archive", cls: "archive" };
    case "pdf": return { id: "i-pdf", cls: "pdf" };
    case "document": return { id: "i-file", cls: "document" };
    default: return { id: "i-file", cls: "" };
  }
}

function iconHTML(entry, cls = "file-ico") {
  const icon = iconFor(entry);
  return `<svg class="${cls} ${icon.cls}"><use href="#${icon.id}"/></svg>`;
}

const THUMB_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"]);

function thumbSource(entry) {
  if (!THUMB_EXTENSIONS.has(entry.extension)) return null;
  if (!convertFileSrc) return null;
  try {
    return convertFileSrc(entry.path);
  } catch {
    return null;
  }
}

// File types whose Quick Look thumbnail is a rendered page preview (used for
// PDFs/Office documents). Other types use the native file-type icon from
// NSWorkspace, because some qlmanage generators (DMG/3MF/STL/ZIP) never return.
const QUICKLOOK_ICON_EXTENSIONS = new Set([
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "rtf",
  "pages", "numbers", "keynote", "odt", "ods", "odp",
]);

const entryIconCache = new Map();
const entryIconPending = new Map();
const entryPreviewIconCache = new Map();
const tileTaskQueue = [];
let tileTaskActive = 0;
let quickLookTaskQueue = Promise.resolve();
const TILE_TASK_CONCURRENCY = 4;

function enqueueTileTask(task) {
  tileTaskQueue.push(task);
  pumpTileTaskQueue();
}

function pumpTileTaskQueue() {
  while (tileTaskActive < TILE_TASK_CONCURRENCY && tileTaskQueue.length) {
    const task = tileTaskQueue.shift();
    tileTaskActive += 1;
    Promise.resolve()
      .then(task)
      .catch(() => {})
      .finally(() => {
        tileTaskActive -= 1;
        pumpTileTaskQueue();
      });
  }
}

function loadEntryIcon(path, size) {
  const key = `${path}|${size}`;
  if (entryIconCache.has(key)) return Promise.resolve(entryIconCache.get(key));
  if (entryIconPending.has(key)) return entryIconPending.get(key);
  const promise = invoke("item_icon", { path, size })
    .then((url) => {
      entryIconPending.delete(key);
      if (url) entryIconCache.set(key, url);
      return url || null;
    })
    .catch(() => {
      entryIconPending.delete(key);
      return null;
    });
  entryIconPending.set(key, promise);
  return promise;
}

function tileIconSize() {
  return Math.min(256, Math.max(128, Math.round(state.zoom * 2)));
}

function applyTileIcon(tile, thumb, entry, url, kind, size) {
  if (!thumb.isConnected || !url) return;
  const img = document.createElement("img");
  img.src = url;
  img.alt = "";
  img.draggable = false;
  img.decoding = "async";
  img.className = kind === "photo" ? "photo-thumb" : `${kind}-thumb`;
  if (kind === "native") {
    img.addEventListener("error", () => {
      if (thumb.isConnected && !thumb.querySelector("img")) thumb.innerHTML = iconHTML(entry);
    });
  } else if (kind === "preview") {
    img.addEventListener("error", () => {
      delete thumb.dataset.previewReady;
      loadNativeTileIcon(tile, thumb, entry, size);
    });
  }
  thumb.replaceChildren(img);
}

function loadNativeTileIcon(tile, thumb, entry, size) {
  return loadEntryIcon(entry.path, size).then((url) => {
    if (!tile.isConnected || !url) return;
    if (thumb.dataset.previewReady === "1") return;
    applyTileIcon(tile, thumb, entry, url, "native", size);
  });
}

function loadQuickLookTileIcon(tile, thumb, entry, size) {
  const key = `${entry.path}|${size}`;
  if (entryPreviewIconCache.has(key)) {
    const url = entryPreviewIconCache.get(key);
    if (url) {
      // tilesNode is called before the grid is attached: defer cached
      // previews to the next task so the tile is connected before applying.
      enqueueTileTask(() => {
        if (!tile.isConnected) return;
        thumb.dataset.previewReady = "1";
        applyTileIcon(tile, thumb, entry, url, "preview", size);
      });
    }
    return;
  }
  quickLookTaskQueue = quickLookTaskQueue.then(async () => {
    if (!tile.isConnected) return;
    if (entryPreviewIconCache.has(key)) {
      const cached = entryPreviewIconCache.get(key);
      if (cached) {
        thumb.dataset.previewReady = "1";
        applyTileIcon(tile, thumb, entry, cached, "preview", size);
      }
      return;
    }
    try {
      const thumbPath = await invoke("fs_thumbnail", { path: entry.path, size });
      const url = thumbPath && convertFileSrc ? convertFileSrc(thumbPath) : null;
      entryPreviewIconCache.set(key, url || null);
      if (url && tile.isConnected) {
        thumb.dataset.previewReady = "1";
        applyTileIcon(tile, thumb, entry, url, "preview", size);
      }
    } catch {
      entryPreviewIconCache.set(key, null);
    }
  });
}

function queueRowIcon(container, entry) {
  const slot = container.querySelector(".entry-icon-slot");
  if (!slot) return;
  enqueueTileTask(() => {
    if (!slot.isConnected) return;
    return loadEntryIcon(entry.path, 64).then((url) => {
      if (!slot.isConnected || !url) return;
      const img = document.createElement("img");
      img.src = url;
      img.alt = "";
      img.draggable = false;
      img.className = "file-ico-img";
      slot.replaceChildren(img);
    });
  });
}

const TEXT_PREVIEW_EXTENSIONS = new Set([
  "txt", "text", "md", "markdown", "json", "jsonc", "js", "mjs", "cjs", "jsx",
  "ts", "tsx", "css", "scss", "less", "html", "htm", "xml", "yml", "yaml",
  "toml", "ini", "cfg", "conf", "properties", "sh", "zsh", "bash", "fish",
  "py", "rb", "rs", "go", "c", "h", "cc", "cpp", "hpp", "java", "kt", "swift",
  "php", "sql", "log", "csv", "tsv", "env", "gitignore", "gitattributes", "lock",
]);

function isTextPreviewEntry(entry) {
  if (!entry || entry.is_dir) return false;
  const ext = (entry.extension || "").toLowerCase();
  if (THUMB_EXTENSIONS.has(ext)) return false;
  if (TEXT_PREVIEW_EXTENSIONS.has(ext)) return true;
  if (ext) return false;
  return (
    /^(readme|license|licence|makefile|dockerfile|procfile|changelog|authors|notice|brewfile|gemfile|rakefile|justfile)$/i.test(entry.name) ||
    entry.name.startsWith(".")
  );
}

function isHidden(entry) {
  return entry.name.startsWith(".");
}

function normalizeText(value) {
  return (value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

// ---------------------------------------------------------------------------
// Derived data: filtering, sorting and formatting
// ---------------------------------------------------------------------------

function filterEntries(items) {
  const now = Date.now() / 1000;
  const filters = {
    today: now - 86400,
    week: now - 7 * 86400,
    month: now - 30 * 86400,
  };
  const search = normalizeText(state.search.trim());
  return items.filter((entry) => {
    if (!state.showHidden && isHidden(entry)) return false;
    if (search && !normalizeText(entry.name).includes(search)) return false;

    if (state.filterType !== "all") {
      if (state.filterType === "folder") {
        if (!entry.is_dir) return false;
      } else if (entry.kind !== state.filterType) {
        return false;
      }
    }

    if (state.filterDate !== "all") {
      if (!entry.modified || entry.modified < filters[state.filterDate]) return false;
    }

    if (state.filterSize !== "all" && !entry.is_dir) {
      if (state.filterSize === "small" && entry.size >= 1024 * 1024) return false;
      if (state.filterSize === "medium" && (entry.size < 1024 * 1024 || entry.size > 100 * 1024 * 1024)) return false;
      if (state.filterSize === "large" && entry.size <= 100 * 1024 * 1024) return false;
    }

    return true;
  });
}

function sortEntries(pane, items) {
  const { key, dir } = pane.sort;
  items.sort((a, b) => {
    if (key === "name" && a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    let result = 0;
    if (key === "name") result = a.name.localeCompare(b.name, "es", { numeric: true });
    else if (key === "modified") result = (a.modified || 0) - (b.modified || 0);
    else if (key === "size") result = a.size - b.size;
    else if (key === "type") result = typeLabel(a).localeCompare(typeLabel(b), "es");
    else if (key === "permissions") result = a.permissions.localeCompare(b.permissions);
    if (result === 0) result = a.path.localeCompare(b.path, "es", { numeric: true });
    return result * dir;
  });
  return items;
}

function visibleEntries(pane) {
  return sortEntries(pane, filterEntries(pane.entries));
}

function deepQuery() {
  const query = state.search.trim();
  return state.deepSearch && query.length >= 2 ? query : "";
}

function clearDeepSearch(pane) {
  pane.searchEntries = null;
  pane.searchRoot = null;
  pane.searchTerm = "";
  pane.searchLoading = false;
  pane.searchError = null;
  pane.searchTruncated = false;
}

function paneEntries(pane) {
  const query = deepQuery();
  if (!query) return visibleEntries(pane);
  if (!pane.searchEntries || pane.searchRoot !== pane.path || pane.searchTerm !== query) return [];
  return sortEntries(pane, filterEntries(pane.searchEntries));
}

async function runDeepSearch(pane, root, query, seq) {
  pane.searchLoading = true;
  pane.searchError = null;
  try {
    const result = await invoke("fs_search", {
      root,
      query,
      includeHidden: state.showHidden,
      maxResults: 200,
    });
    if ((pane._deepSeq ?? 0) !== seq || pane.path !== root || deepQuery() !== query) return;
    pane.searchEntries = Array.isArray(result?.entries) ? result.entries : [];
    pane.searchTruncated = Boolean(result?.truncated);
    pane.searchLoading = false;
  } catch (error) {
    if ((pane._deepSeq ?? 0) !== seq || pane.path !== root || deepQuery() !== query) return;
    pane.searchEntries = [];
    pane.searchLoading = false;
    pane.searchError = String(error);
  }
  renderPaneContent(pane, pane._index ?? 0);
  updateStatus();
  renderToolbar();
}

function scheduleDeepSearch() {
  clearTimeout(state.searchTimer);
  const tab = activeTab();
  const panes = tab ? (tab.split ? tab.panes : [tab.panes[tab.active]]) : [];
  const query = deepQuery();
  if (!query) {
    state.searchSeq += 1;
    for (const pane of activeTab()?.panes || []) clearDeepSearch(pane);
    return;
  }
  const seq = ++state.searchSeq;
  for (const pane of panes) {
    pane._deepSeq = seq;
    pane.searchLoading = true;
    pane.searchRoot = pane.path;
    pane.searchTerm = query;
    pane.searchEntries = null;
    pane.searchError = null;
  }
  renderPanes();
  updateStatus();
  state.searchTimer = setTimeout(() => {
    if (deepQuery() !== query) return;
    for (const pane of panes) {
      if ((pane._deepSeq ?? 0) === seq) runDeepSearch(pane, pane.path, query, seq);
    }
  }, 260);
}

function setStatusMessage(message) {
  if (!els.statusText) return;
  els.statusText.textContent = message;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(renderStatus, 2600);
}

// ---------------------------------------------------------------------------
// Preview side pane
// ---------------------------------------------------------------------------

function togglePreview(force = null) {
  state.previewOpen = typeof force === "boolean" ? force : !state.previewOpen;
  saveJSON("explorer.previewOpen", state.previewOpen);
  renderToolbar();
  updatePreviewPane(true);
}

function schedulePreview() {
  clearTimeout(state.previewTimer);
  state.previewTimer = setTimeout(() => updatePreviewPane(), 70);
}

function previewEmptyNode(text, icon = "i-eye") {
  const box = document.createElement("div");
  box.className = "preview-empty";
  box.innerHTML = `<svg class="ico"><use href="#${icon}"/></svg><span></span>`;
  box.querySelector("span").textContent = text;
  return box;
}

function previewIconNode(entry) {
  const icon = iconFor(entry);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "ico");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#${icon.id}`);
  svg.appendChild(use);
  return svg;
}

function appendPreviewMeta(body, entry, subtitle) {
  const meta = document.createElement("div");
  meta.className = "preview-meta";
  meta.appendChild(previewIconNode(entry));
  const text = document.createElement("div");
  text.className = "preview-meta-text";
  const name = document.createElement("div");
  name.className = "preview-name";
  name.textContent = entry.name;
  name.title = entry.path;
  const sub = document.createElement("div");
  sub.className = "preview-sub";
  sub.textContent = subtitle;
  text.append(name, sub);
  meta.appendChild(text);
  body.appendChild(meta);
}

function appendPreviewPath(body, path) {
  const node = document.createElement("div");
  node.className = "preview-path";
  node.textContent = path;
  body.appendChild(node);
}

function previewUnavailable(entry, message = "No hay una vista previa disponible para este archivo.") {
  const box = previewEmptyNode(message, "i-file");
  if (entry && invoke) {
    const actions = document.createElement("div");
    actions.className = "preview-actions";
    const quick = document.createElement("button");
    quick.type = "button";
    quick.className = "btn secondary";
    quick.textContent = "Abrir vista rápida";
    quick.addEventListener("click", () => {
      invoke("fs_quicklook", { path: entry.path }).catch(console.error);
    });
    actions.appendChild(quick);
    box.appendChild(actions);
  }
  return box;
}

function renderImagePreview(stage, entry, token, source = null, fallback = null) {
  const wrap = document.createElement("div");
  wrap.className = "preview-image-wrap";
  const img = document.createElement("img");
  img.src = source || (convertFileSrc ? convertFileSrc(entry.path) : "");
  img.alt = entry.name;
  img.loading = "lazy";
  img.draggable = false;
  img.addEventListener("error", () => {
    if (token !== state.previewToken) return;
    if (fallback) fallback();
    else wrap.replaceChildren(previewUnavailable(entry, "No se pudo cargar la vista previa de esta imagen."));
  });
  wrap.appendChild(img);
  stage.replaceChildren(wrap);
}

function loadNativePreviewStage(stage, entry, token) {
  stage.replaceChildren(previewEmptyNode("Cargando icono…", "i-reload"));
  loadEntryIcon(entry.path, 256).then((url) => {
    if (token !== state.previewToken) return;
    if (!url) {
      stage.replaceChildren(previewUnavailable(entry));
      return;
    }
    const wrap = document.createElement("div");
    wrap.className = "preview-image-wrap preview-native-wrap";
    const img = document.createElement("img");
    img.src = url;
    img.alt = entry.name;
    img.draggable = false;
    img.className = "preview-native-icon";
    wrap.appendChild(img);
    const note = document.createElement("div");
    note.className = "preview-note";
    note.textContent = "Ícono nativo del archivo. Usá «Vista rápida» para abrirlo con Quick Look.";
    stage.replaceChildren(wrap, note);
  }).catch(() => {
    if (token !== state.previewToken) return;
    stage.replaceChildren(previewUnavailable(entry));
  });
}

function loadThumbnailStage(stage, entry, token) {
  invoke("fs_thumbnail", { path: entry.path, size: 800 })
    .then((thumbPath) => {
      if (token !== state.previewToken) return;
      if (!thumbPath || !convertFileSrc) {
        loadNativePreviewStage(stage, entry, token);
        return;
      }
      renderImagePreview(stage, entry, token, convertFileSrc(thumbPath), () => {
        loadNativePreviewStage(stage, entry, token);
      });
    })
    .catch((error) => {
      if (token !== state.previewToken) return;
      if (isPermissionError(error)) {
        const err = document.createElement("div");
        err.className = "preview-error";
        err.textContent = friendlyFsError(entry.path, error);
        stage.replaceChildren(err);
      } else {
        loadNativePreviewStage(stage, entry, token);
      }
    });
}

function renderFilePreview(body, entry, token) {
  const ext = (entry.extension || "").toLowerCase();
  const isImage = THUMB_EXTENSIONS.has(ext);
  appendPreviewMeta(
    body,
    entry,
    `${typeLabel(entry)} · ${formatSize(entry.size)} · ${formatDate(entry.modified)}`
  );
  const stage = document.createElement("div");
  stage.className = "preview-stage";
  body.appendChild(stage);

  if (isImage) {
    renderImagePreview(stage, entry, token);
  } else if (isTextPreviewEntry(entry)) {
    stage.appendChild(previewEmptyNode("Cargando vista previa…", "i-reload"));
    invoke("fs_preview_text", { path: entry.path, maxBytes: 160000 })
      .then((data) => {
        if (token !== state.previewToken) return;
        if (!data || data.binary) {
          loadThumbnailStage(stage, entry, token);
          return;
        }
        const pre = document.createElement("pre");
        pre.className = "preview-text";
        pre.textContent = data.text || "(Archivo vacío)";
        stage.replaceChildren(pre);
        if (data.truncated) {
          const note = document.createElement("div");
          note.className = "preview-note";
          note.textContent = `Vista truncada: se muestran los primeros 160 KB de ${formatSize(data.size)}.`;
          stage.appendChild(note);
        }
        if (entry.extension && entry.extension.toLowerCase() === "svg") {
          // SVG is also listed as an image, so this branch is only a fallback.
        }
      })
      .catch((error) => {
        if (token !== state.previewToken) return;
        const err = document.createElement("div");
        err.className = "preview-error";
        err.textContent = friendlyFsError(entry.path, error);
        stage.replaceChildren(err);
      });
  } else if (QUICKLOOK_ICON_EXTENSIONS.has(ext) || /^(mp3|m4a|wav|flac|aac|ogg|mp4|mov|m4v|avi|mkv|webm)$/i.test(ext)) {
    stage.appendChild(previewEmptyNode("Generando vista previa…", "i-reload"));
    loadThumbnailStage(stage, entry, token);
  } else {
    loadNativePreviewStage(stage, entry, token);
  }
  appendPreviewPath(body, entry.path);
}

function updatePreviewPane(force = false) {
  if (!els.previewPane) return;
  els.previewPane.classList.toggle("hidden", !state.previewOpen);
  if (!state.previewOpen) {
    state.previewToken += 1;
    state.previewKey = "closed";
    state.previewEntry = null;
    els.previewQuicklook.disabled = true;
    els.previewBody.replaceChildren();
    return;
  }
  const pane = activePane();
  const selected = pane ? selectedEntries(pane) : [];
  const key = `${pane?.path || ""}|${selected.map((entry) => entry.path).join("\n")}`;
  if (!force && key === state.previewKey) return;
  state.previewKey = key;
  const token = ++state.previewToken;
  const body = els.previewBody;
  body.replaceChildren();
  body.scrollTop = 0;

  if (!selected.length) {
    state.previewEntry = null;
    els.previewQuicklook.disabled = true;
    body.appendChild(previewEmptyNode("Seleccioná un archivo para ver su vista previa.", "i-eye"));
    return;
  }
  if (selected.length > 1) {
    state.previewEntry = null;
    els.previewQuicklook.disabled = true;
    const total = selected.reduce((sum, entry) => sum + (entry.is_dir ? 0 : entry.size), 0);
    body.appendChild(
      previewEmptyNode(
        `${selected.length} elementos seleccionados${total ? ` · ${formatSize(total)}` : ""}. La vista previa muestra un archivo a la vez.`,
        "i-info"
      )
    );
    return;
  }
  const entry = selected[0];
  state.previewEntry = entry;
  els.previewQuicklook.disabled = Boolean(entry.is_dir);
  if (entry.is_dir) {
    appendPreviewMeta(body, entry, `Carpeta · Modificado ${formatDate(entry.modified)}`);
    body.appendChild(
      previewEmptyNode("Las carpetas se abren con doble clic. Seleccioná un archivo para ver su vista previa.", "i-folder")
    );
    appendPreviewPath(body, entry.path);
    return;
  }
  renderFilePreview(body, entry, token);
}

function updateStatus() {
  const pane = activePane();
  if (!pane) return;
  const visible = paneEntries(pane);
  const selected = visible.filter((entry) => pane.selection.has(entry.path));
  const selectedSize = selected.reduce((sum, entry) => sum + (entry.is_dir ? 0 : entry.size), 0);
  let text = selected.length
    ? `${selected.length} elemento${selected.length === 1 ? "" : "s"} seleccionado${selected.length === 1 ? "" : "s"}${selectedSize ? ` (${formatSize(selectedSize)})` : ""}`
    : `${visible.length} elemento${visible.length === 1 ? "" : "s"}`;
  if (pane.free) text += ` | Libre: ${formatSize(pane.free.free)} de ${formatSize(pane.free.total)}`;
  els.statusText.textContent = text;
  els.zoom.value = String(state.zoom);
  schedulePreview();
}

function renderStatus() {
  updateStatus();
  renderToolbar();
}

// ---------------------------------------------------------------------------
// Rendering: tabs, navigation, toolbar, sidebar, panes and status bar
// ---------------------------------------------------------------------------

function renderTabs() {
  els.tabs.replaceChildren();
  for (const tab of state.tabs) {
    const button = document.createElement("button");
    button.className = `tab${tab.id === state.activeTabId ? " active" : ""}`;
    button.innerHTML = `<svg class="tab-icon"><use href="#i-folder"/></svg><span class="tab-title"></span><span class="tab-close"><svg class="ico"><use href="#i-close"/></svg></span>`;
    button.querySelector(".tab-title").textContent = tab.title;
    button.addEventListener("click", () => activateTab(tab.id));
    button.querySelector(".tab-close").addEventListener("click", (event) => {
      event.stopPropagation();
      closeTab(tab.id);
    });
    els.tabs.appendChild(button);
  }
  els.tabs.scrollLeft = els.tabs.scrollWidth;
}

function renderCrumbs() {
  const pane = activePane();
  if (!pane) return;
  els.crumbs.replaceChildren();
  const root = state.volumes.find((volume) => volume.path === "/");
  let rootLabel = root ? root.name : "Macintosh HD";
  let rootPath = "/";
  let rest = pane.path.split("/").filter(Boolean);

  const volume = state.volumes.find(
    (item) => item.path !== "/" && (pane.path === item.path || pane.path.startsWith(`${item.path}/`))
  );
  if (volume) {
    rootLabel = volume.name;
    rootPath = volume.path;
    rest = pane.path.slice(volume.path.length).split("/").filter(Boolean);
  }

  const segments = [{ label: rootLabel, path: rootPath }];
  let current = rootPath === "/" ? "" : rootPath;
  for (const part of rest) {
    current = `${current}/${part}`;
    segments.push({ label: part, path: current });
  }

  segments.forEach((segment, index) => {
    if (index) {
      const sep = document.createElement("span");
      sep.className = "crumb-sep";
      sep.textContent = "›";
      els.crumbs.appendChild(sep);
    }
    const button = document.createElement("button");
    button.className = `crumb${index === segments.length - 1 ? " current" : ""}`;
    button.textContent = segment.label;
    button.title = segment.path;
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      navigate(activePane(), segment.path);
    });
    els.crumbs.appendChild(button);
  });
}

function renderNav() {
  const pane = activePane();
  if (!pane) return;
  els.back.disabled = pane.historyIndex <= 0;
  els.forward.disabled = pane.historyIndex >= pane.history.length - 1;
  els.up.disabled = pane.path === "/";
  els.pathInput.value = pane.path;
  renderCrumbs();
}

function renderToolbar() {
  const pane = activePane();
  const selected = pane ? paneEntries(pane).filter((entry) => pane.selection.has(entry.path)) : [];
  const count = selected.length;
  for (const button of $$(".toolbar [data-action]")) {
    const action = button.dataset.action;
    let disabled = false;
    if (["cut", "copy", "delete", "rename"].includes(action)) disabled = count === 0;
    if (action === "paste") disabled = !state.clipboard;
    if (action === "split" || action === "terminal" || action === "hidden") disabled = false;
    button.disabled = disabled;
    if (action === "split") button.classList.toggle("active", Boolean(activeTab()?.split));
    if (action === "terminal") button.classList.toggle("active", state.terminalOpen);
    if (action === "hidden") button.classList.toggle("active", state.showHidden);
    if (action === "preview") button.classList.toggle("active", state.previewOpen);
  }
  const view = pane?.view || "details";
  for (const button of $$("[data-view]")) {
    button.classList.toggle("active", button.dataset.view === view);
  }
  els.hiddenBtn.querySelector("use").setAttribute("href", state.showHidden ? "#i-eye" : "#i-eye-off");
}

function renderSidebar() {
  const pane = activePane();
  els.quickPlaces.replaceChildren();
  for (const place of state.quick) {
    els.quickPlaces.appendChild(sideItem(place.name, place.path, "i-folder", pane?.path === place.path));
  }
  els.volumes.replaceChildren();
  for (const volume of state.volumes) {
    const item = sideItem(volume.name, volume.path, "i-folder", pane?.path === volume.path, "device");
    els.volumes.appendChild(item);
  }
  els.favorites.replaceChildren();
  if (!state.favorites.length) {
    const empty = document.createElement("div");
    empty.className = "side-empty";
    empty.textContent = "Sin favoritos";
    els.favorites.appendChild(empty);
  }
  for (const item of state.favorites) {
    const button = sideItem(item.name, item.path, "i-folder", pane?.path === item.path);
    const remove = document.createElement("button");
    remove.className = "side-remove";
    remove.textContent = "×";
    remove.title = "Quitar de favoritos";
    remove.addEventListener("click", (event) => {
      event.stopPropagation();
      state.favorites = state.favorites.filter((favorite) => favorite.path !== item.path);
      saveJSON("explorer.favorites", state.favorites);
      renderSidebar();
    });
    button.appendChild(remove);
    els.favorites.appendChild(button);
  }
}

function sideItem(label, path, icon, active = false, extra = "") {
  const button = document.createElement("button");
  button.className = `side-item ${extra}${active ? " active" : ""}`;
  button.dataset.path = path;
  button.innerHTML = `<svg class="ico"><use href="#${icon}"/></svg><span class="side-label"></span>`;
  button.querySelector(".side-label").textContent = label;
  button.title = path;
  button.addEventListener("click", () => navigate(activePane(), path));
  return button;
}

function renderPanes() {
  const tab = activeTab();
  if (!tab) return;
  for (let index = 0; index < 2; index += 1) {
    const paneEl = document.getElementById(`pane-${index}`);
    const pane = tab.panes[index];
    paneEl.classList.toggle("hidden", index === 1 && !tab.split);
    paneEl.classList.toggle("active", tab.active === index);
    pane._index = index;
    document.getElementById(`pane-name-${index}`).textContent = baseName(pane.path);
    document.getElementById(`pane-path-${index}`).textContent = pane.path;
    document.getElementById(`pane-path-${index}`).title = pane.path;
    renderPaneContent(pane, index);
  }
}

function renderPaneContent(pane, index) {
  const content = document.getElementById(`pane-content-${index}`);
  const countEl = document.getElementById(`pane-count-${index}`);
  content.scrollTop = pane.scroll || 0;
  content.replaceChildren();

  const query = deepQuery();
  if (query) {
    content.classList.remove("details");
    const upToDate = pane.searchRoot === pane.path && pane.searchTerm === query;
    if (!upToDate || pane.searchLoading) {
      countEl.textContent = "· buscando…";
      content.appendChild(emptyNode(`Buscando “${query}” en subcarpetas…`, "i-search"));
      return;
    }
    if (pane.searchError) {
      countEl.textContent = "";
      content.appendChild(emptyNode(pane.searchError, "i-info"));
      return;
    }
    const results = paneEntries(pane);
    countEl.textContent = `· ${results.length}${pane.searchTruncated ? "+" : ""} resultado${results.length === 1 ? "" : "s"}`;
    if (!results.length) {
      content.appendChild(emptyNode("Sin resultados en subcarpetas", "i-search"));
      return;
    }
    content.appendChild(listNode(pane, results, true));
    return;
  }

  const visible = visibleEntries(pane);
  countEl.textContent = pane.loading
    ? "· cargando"
    : `· ${visible.length} elemento${visible.length === 1 ? "" : "s"}`;
  content.classList.toggle("details", pane.view === "details");

  if (pane.loading) {
    content.appendChild(emptyNode("Cargando…", "i-reload"));
    return;
  }
  if (pane.error) {
    const empty = emptyNode(pane.error, pane.errorPermission ? "i-lock" : "i-info");
    if (pane.errorPermission) {
      const actions = document.createElement("div");
      actions.className = "empty-actions";
      const settings = document.createElement("button");
      settings.type = "button";
      settings.className = "btn secondary";
      settings.textContent = "Abrir Ajustes de Archivos";
      settings.addEventListener("click", openFilesPrivacySettings);
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn primary";
      retry.textContent = "Reintentar";
      retry.addEventListener("click", () => readDirectory(pane, pane.path, { push: false }));
      actions.append(settings, retry);
      empty.appendChild(actions);
    }
    content.appendChild(empty);
    return;
  }
  if (!visible.length) {
    content.appendChild(
      emptyNode(state.search ? "Sin coincidencias" : "Esta carpeta está vacía", "i-folder")
    );
    return;
  }

  if (pane.view === "details") {
    content.appendChild(detailsNode(pane, visible));
  } else if (pane.view === "icons") {
    content.appendChild(tilesNode(pane, visible));
  } else if (pane.view === "list") {
    content.appendChild(listNode(pane, visible));
  } else {
    content.appendChild(columnsNode(pane, visible));
  }
}

function emptyNode(text, icon = "i-folder") {
  const empty = document.createElement("div");
  empty.className = "empty";
  empty.innerHTML = `<svg class="ico"><use href="#${icon}"/></svg><span></span>`;
  empty.querySelector("span").textContent = text;
  return empty;
}

function detailsNode(pane, visible) {
  const fragment = document.createDocumentFragment();
  const head = document.createElement("div");
  head.className = "details-head";
  const columns = [
    ["name", "Nombre"],
    ["modified", "Fecha de modificación"],
    ["type", "Tipo"],
    ["size", "Tamaño"],
    ["permissions", "Permisos"],
  ];
  for (const [key, label] of columns) {
    const cell = document.createElement("button");
    cell.className = `head${pane.sort.key === key ? " sorted" : ""}`;
    cell.innerHTML = `<span>${label}</span>${pane.sort.key === key ? `<span class="sort-indicator">${pane.sort.dir > 0 ? "▲" : "▼"}</span>` : ""}`;
    cell.addEventListener("click", () => {
      if (pane.sort.key === key) pane.sort.dir *= -1;
      else pane.sort = { key, dir: 1 };
      renderPaneContent(pane, pane._index);
    });
    head.appendChild(cell);
  }
  fragment.appendChild(head);

  for (const entry of visible) {
    fragment.appendChild(detailsRow(pane, entry));
  }
  return fragment;
}

function detailsRow(pane, entry) {
  const row = document.createElement("div");
  row.className = `row${pane.selection.has(entry.path) ? " selected" : ""}`;
  row.dataset.path = entry.path;
  if (entry.is_dir) row.dataset.folderPath = entry.path;

  const name = document.createElement("div");
  name.className = "cell name";
  name.innerHTML = `${entry.is_dir ? '<svg class="chevron"><use href="#i-chevron-right"/></svg>' : ""}<span class="entry-icon-slot">${iconHTML(entry)}</span><span class="name-text"></span>`;
  name.querySelector(".name-text").textContent = entry.name;

  const modified = document.createElement("div");
  modified.className = "cell modified";
  modified.textContent = formatDate(entry.modified);

  const type = document.createElement("div");
  type.className = "cell type";
  type.textContent = typeLabel(entry);

  const size = document.createElement("div");
  size.className = "cell size";
  size.textContent = entry.is_dir ? "—" : formatSize(entry.size);

  const perm = document.createElement("div");
  perm.className = "cell perm";
  perm.textContent = entry.permissions;

  row.append(name, modified, type, size, perm);
  wireRow(row, pane, entry);
  queueRowIcon(row, entry);
  return row;
}

function tilesNode(pane, visible) {
  const grid = document.createElement("div");
  grid.className = "tiles";
  for (const entry of visible) {
    const tile = document.createElement("div");
    tile.className = `tile${pane.selection.has(entry.path) ? " selected" : ""}`;
    tile.dataset.path = entry.path;
    if (entry.is_dir) tile.dataset.folderPath = entry.path;

    const thumb = document.createElement("div");
    thumb.className = "thumb";
    const source = thumbSource(entry);
    if (source) {
      const img = document.createElement("img");
      img.src = source;
      img.loading = "lazy";
      img.draggable = false;
      img.alt = "";
      img.className = "photo-thumb";
      img.addEventListener("error", () => {
        thumb.innerHTML = iconHTML(entry);
        const iconSize = tileIconSize();
        enqueueTileTask(() => loadNativeTileIcon(tile, thumb, entry, iconSize));
      });
      thumb.appendChild(img);
    } else {
      thumb.innerHTML = iconHTML(entry);
      const iconSize = tileIconSize();
      enqueueTileTask(() => loadNativeTileIcon(tile, thumb, entry, iconSize));
      if (QUICKLOOK_ICON_EXTENSIONS.has((entry.extension || "").toLowerCase())) {
        loadQuickLookTileIcon(tile, thumb, entry, iconSize);
      }
    }

    const label = document.createElement("div");
    label.className = "tile-name";
    label.textContent = entry.name;
    tile.append(thumb, label);
    wireRow(tile, pane, entry);
    grid.appendChild(tile);
  }
  return grid;
}

function relativeParent(path, root) {
  if (!root) return "";
  const prefix = root.endsWith("/") ? root : `${root}/`;
  const relative = path.startsWith(prefix) ? path.slice(prefix.length) : path;
  const slash = relative.lastIndexOf("/");
  return slash >= 0 ? relative.slice(0, slash) : "";
}

function listNode(pane, visible, showLocation = false) {
  const list = document.createElement("div");
  list.className = "list";
  for (const entry of visible) {
    const row = document.createElement("div");
    row.className = `row${pane.selection.has(entry.path) ? " selected" : ""}`;
    row.dataset.path = entry.path;
    if (entry.is_dir) row.dataset.folderPath = entry.path;
    const name = document.createElement("div");
    name.className = "cell name";
    name.innerHTML = `<span class="entry-icon-slot">${iconHTML(entry)}</span><span class="name-text"></span>${showLocation ? '<span class="entry-location"></span>' : ""}`;
    name.querySelector(".name-text").textContent = entry.name;
    if (showLocation) {
      const location = name.querySelector(".entry-location");
      const folder = relativeParent(entry.path, pane.searchRoot);
      location.textContent = folder || ".";
      location.title = entry.path;
    }
    const size = document.createElement("div");
    size.className = "cell size";
    size.textContent = entry.is_dir ? "—" : formatSize(entry.size);
    const modified = document.createElement("div");
    modified.className = "cell modified";
    modified.textContent = formatDate(entry.modified);
    row.append(name, size, modified);
    wireRow(row, pane, entry);
    queueRowIcon(row, entry);
    list.appendChild(row);
  }
  return list;
}

function columnsNode(pane, visible) {
  const columns = document.createElement("div");
  columns.className = "columns";
  for (const entry of visible) {
    const row = document.createElement("div");
    row.className = `row${pane.selection.has(entry.path) ? " selected" : ""}`;
    row.dataset.path = entry.path;
    if (entry.is_dir) row.dataset.folderPath = entry.path;
    const name = document.createElement("div");
    name.className = "cell name";
    name.innerHTML = `<span class="entry-icon-slot">${iconHTML(entry)}</span><span class="name-text"></span>`;
    name.querySelector(".name-text").textContent = entry.name;
    const size = document.createElement("div");
    size.className = "cell size";
    size.textContent = entry.is_dir ? "—" : formatSize(entry.size);
    row.append(name, size);
    wireRow(row, pane, entry);
    queueRowIcon(row, entry);
    columns.appendChild(row);
  }
  return columns;
}

function wireRow(element, pane, entry) {
  element.addEventListener("click", (event) => {
    event.stopPropagation();
    handleSelection(pane, entry, event);
    setActivePane(pane._index);
  });
  element.addEventListener("dblclick", (event) => {
    event.stopPropagation();
    openEntry(pane, entry);
  });
  element.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!pane.selection.has(entry.path)) {
      pane.selection.clear();
      pane.selection.add(entry.path);
      updateSelectionClasses(pane);
      updateStatus();
      renderToolbar();
    }
    setActivePane(pane._index);
    showContextMenu(event.clientX, event.clientY, pane, entry);
  });
  element.draggable = true;
  element.addEventListener("dragstart", (event) => {
    if (!pane.selection.has(entry.path)) {
      pane.selection.clear();
      pane.selection.add(entry.path);
      updateSelectionClasses(pane);
      updateStatus();
    }
    const paths = [...pane.selection];
    state.dragPaths = paths;
    event.dataTransfer.effectAllowed = "copyMove";
    event.dataTransfer.setData("text/plain", paths.join("\n"));
  });
  element.addEventListener("dragend", () => {
    state.dragPaths = [];
    $$(".drop-target").forEach((node) => node.classList.remove("drop-target"));
  });
  if (entry.is_dir) {
    element.addEventListener("dragover", (event) => {
      event.preventDefault();
      event.stopPropagation();
      element.classList.add("drop-target");
    });
    element.addEventListener("dragleave", () => element.classList.remove("drop-target"));
    element.addEventListener("drop", (event) => {
      event.preventDefault();
      event.stopPropagation();
      element.classList.remove("drop-target");
      handleDrop(event, entry.path);
    });
  }
}

function updateSelectionClasses(pane) {
  const content = document.getElementById(`pane-content-${pane._index}`);
  if (!content) return;
  content.querySelectorAll("[data-path]").forEach((node) => {
    node.classList.toggle("selected", pane.selection.has(node.dataset.path));
  });
}

function handleSelection(pane, entry, event) {
  const visible = paneEntries(pane);
  const index = visible.findIndex((item) => item.path === entry.path);
  if (event.shiftKey && pane.lastIndex != null) {
    const start = Math.min(pane.lastIndex, index);
    const end = Math.max(pane.lastIndex, index);
    for (let cursor = start; cursor <= end; cursor += 1) {
      pane.selection.add(visible[cursor].path);
    }
  } else if (event.metaKey || event.ctrlKey) {
    if (pane.selection.has(entry.path)) pane.selection.delete(entry.path);
    else pane.selection.add(entry.path);
  } else {
    pane.selection.clear();
    pane.selection.add(entry.path);
  }
  pane.lastIndex = index;
  updateSelectionClasses(pane);
  updateStatus();
  renderToolbar();
}

function setActivePane(index) {
  const tab = activeTab();
  if (!tab || tab.active === index) return;
  tab.active = index;
  document.getElementById("pane-0")?.classList.toggle("active", index === 0);
  document.getElementById("pane-1")?.classList.toggle("active", index === 1);
  renderNav();
  renderSidebar();
  updateStatus();
  renderToolbar();
}

async function openEntry(pane, entry) {
  if (!invoke) return;
  if (entry.is_dir) {
    await navigate(pane, entry.path);
  } else {
    try {
      await invoke("fs_open", { path: entry.path });
      setStatusMessage(`Abriendo ${entry.name}…`);
    } catch (error) {
      setStatusMessage(String(error));
    }
  }
}

// ---------------------------------------------------------------------------
// File permissions and "Open with…"
// ---------------------------------------------------------------------------

const FS_PRIVACY_URL = "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders";

function isPermissionError(error) {
  return /Operation not permitted|os error 1\b|Permission denied|EACCES|EPERM/i.test(String(error || ""));
}

function friendlyFsError(path, error) {
  const raw = String(error ?? "").replace(/^Error:\s*/i, "");
  if (isPermissionError(raw)) {
    return `Sin permiso para acceder a “${baseName(path) || path}”. Si es una carpeta protegida, concedé acceso en Ajustes del Sistema › Privacidad y seguridad › Archivos y carpetas y volvé a intentar.`;
  }
  if (/No such file or directory|os error 2\b/i.test(raw)) {
    return `La carpeta ya no existe: ${path}`;
  }
  return raw;
}

function openFilesPrivacySettings() {
  if (invoke) invoke("open_path", { path: FS_PRIVACY_URL }).catch(console.error);
}

function shortAppPath(path) {
  const value = String(path || "");
  if (value.startsWith("/System/Applications/")) return `Sistema › ${value.slice("/System/Applications/".length)}`;
  if (value.startsWith("/Applications/")) return value.slice("/Applications/".length);
  const userApps = (state.home || "").replace(/\/$/, "") + "/Applications/";
  if (state.home && value.startsWith(userApps)) return `~/Aplicaciones/${value.slice(userApps.length)}`;
  return value;
}

function ensureOpenWithApps() {
  if (Array.isArray(state.openWithApps)) return Promise.resolve(state.openWithApps);
  if (!state.openWithAppsPromise) {
    state.openWithAppsPromise = invoke("list_apps")
      .then((apps) => {
        state.openWithApps = Array.isArray(apps)
          ? apps.filter((app) => app && typeof app.path === "string" && app.path.startsWith("/") && app.name)
          : [];
        return state.openWithApps;
      })
      .catch((error) => {
        state.openWithAppsPromise = null;
        throw error;
      });
  }
  return state.openWithAppsPromise;
}

function openWithDialog(pane, entry) {
  if (!invoke || !pane) return;
  let targets;
  if (entry) {
    const selected = selectedEntries(pane);
    const chosen = selected.some((item) => item.path === entry.path) ? selected : [entry];
    targets = chosen.map((item) => ({
      path: item.path,
      name: item.name || baseName(item.path),
      isDir: Boolean(item.is_dir),
    }));
  } else {
    targets = [{ path: pane.path, name: baseName(pane.path) || pane.path, isDir: true }];
  }
  if (!targets.length) return;

  hideMenus();
  state.openWithTargets = targets;
  state.openWithQuery = "";
  state.openWithActive = -1;
  state.openWithFlat = [];
  els.openwithSearch.value = "";
  els.openwithError.textContent = "";
  if (state.openWithObserver) {
    state.openWithObserver.disconnect();
    state.openWithObserver = null;
  }
  renderOpenWithTarget();
  els.openwithList.replaceChildren();
  const loading = document.createElement("div");
  loading.className = "openwith-empty";
  loading.textContent = "Cargando aplicaciones…";
  els.openwithList.appendChild(loading);
  els.openwithModal.classList.remove("hidden");
  setTimeout(() => els.openwithSearch.focus(), 30);

  ensureOpenWithApps()
    .then(() => {
      if (els.openwithModal.classList.contains("hidden") || state.openWithTargets !== targets) return;
      renderOpenWithList();
    })
    .catch((error) => {
      if (els.openwithModal.classList.contains("hidden") || state.openWithTargets !== targets) return;
      els.openwithList.replaceChildren();
      const failed = document.createElement("div");
      failed.className = "openwith-empty";
      failed.textContent = "No se pudieron cargar las aplicaciones instaladas. Usá “Elegir otra aplicación…”.";
      els.openwithList.appendChild(failed);
      els.openwithError.textContent = String(error);
    });
}

function renderOpenWithTarget() {
  const targets = state.openWithTargets || [];
  els.openwithTarget.replaceChildren();
  const strong = document.createElement("strong");
  if (targets.length === 1) {
    const target = targets[0];
    strong.textContent = target.name;
    els.openwithTarget.append("Abrir ", strong, " con:");
    els.openwithTitle.textContent = target.isDir ? "Abrir carpeta con…" : "Abrir con…";
    els.openwithHint.textContent = target.isDir
      ? "La carpeta se abrirá como proyecto o carpeta de trabajo en la aplicación elegida (por ejemplo, Visual Studio Code)."
      : "El archivo se abrirá con la aplicación elegida.";
  } else {
    strong.textContent = `${targets.length} elementos`;
    els.openwithTarget.append("Abrir ", strong, " con:");
    els.openwithTitle.textContent = "Abrir con…";
    els.openwithHint.textContent = "Los elementos seleccionados se abrirán con la misma aplicación.";
  }
}

function computeOpenWithSections(query) {
  const apps = Array.isArray(state.openWithApps) ? state.openWithApps : [];
  const byPath = new Map(apps.map((app) => [app.path, app]));
  const trimmed = query.trim();
  const q = normalizeText(trimmed);
  if (q) {
    const sections = [];
    const raw = trimmed.startsWith("~/") ? `${state.home}/${trimmed.slice(2)}` : trimmed;
    if (raw.startsWith("/") && raw.toLowerCase().endsWith(".app") && !byPath.has(raw)) {
      const file = raw.split("/").filter(Boolean).pop() || "Aplicación";
      sections.push({
        title: "Ruta personalizada",
        apps: [{ name: file.replace(/\.app$/i, ""), path: raw, custom: true }],
      });
    }
    const filtered = apps.filter(
      (app) => normalizeText(app.name).includes(q) || normalizeText(app.path).includes(q)
    );
    if (filtered.length) sections.push({ title: "Resultados", apps: filtered });
    return sections;
  }

  const sections = [];
  const seen = new Set();
  const addSection = (title, list) => {
    const unique = [];
    for (const app of list) {
      if (!app || !app.path || seen.has(app.path)) continue;
      seen.add(app.path);
      unique.push(app);
    }
    if (unique.length) sections.push({ title, apps: unique });
  };

  const hasDir = (state.openWithTargets || []).some((target) => target.isDir);
  if (hasDir) {
    const suggested = apps
      .filter(
        (app) =>
          /(visual studio code|vscode|cursor|zed|sublime text|atom|xcode|webstorm|intellij|pycharm|android studio|windsurf|terminal|iterm|warp|ghostty|kitty)/i.test(
            app.name
          ) ||
          /(visual studio code|cursor|zed|sublime text|xcode|iterm|warp|ghostty|kitty)/i.test(app.path)
      )
      .slice(0, 8);
    addSection("Sugeridas para carpetas", suggested);
  }

  const recents = (Array.isArray(state.openWithRecent) ? state.openWithRecent : [])
    .filter((item) => item && typeof item.path === "string" && item.path.startsWith("/"))
    .map(
      (item) =>
        byPath.get(item.path) || {
          name: item.name || baseName(item.path).replace(/\.app$/i, "") || "Aplicación",
          path: item.path,
        }
    );
  addSection("Recientes", recents);
  addSection("Todas las aplicaciones", apps);
  return sections;
}

function setOpenWithIcon(box, url) {
  if (!box || !box.isConnected) return;
  const img = document.createElement("img");
  img.src = url;
  img.alt = "";
  img.draggable = false;
  box.replaceChildren(img);
}

function loadOpenWithIcon(app, box) {
  if (!invoke || !box) return;
  const cached = state.openWithIconCache.get(app.path);
  if (cached) {
    setOpenWithIcon(box, cached);
    return;
  }
  invoke("app_icon", { path: app.path })
    .then((url) => {
      if (!url) return;
      state.openWithIconCache.set(app.path, url);
      setOpenWithIcon(box, url);
    })
    .catch(() => {});
}

function setOpenWithActive(index, scroll = true) {
  const flat = state.openWithFlat || [];
  if (!flat.length) {
    state.openWithActive = -1;
    return;
  }
  const next = ((index % flat.length) + flat.length) % flat.length;
  if (state.openWithActive >= 0 && flat[state.openWithActive]?.el) {
    flat[state.openWithActive].el.classList.remove("active");
  }
  state.openWithActive = next;
  const item = flat[next];
  if (!item) return;
  item.el.classList.add("active");
  item.el.setAttribute("aria-selected", "true");
  for (const other of flat) {
    if (other !== item) other.el.setAttribute("aria-selected", "false");
  }
  if (scroll) item.el.scrollIntoView({ block: "nearest" });
}

function renderOpenWithList() {
  if (state.openWithObserver) {
    state.openWithObserver.disconnect();
    state.openWithObserver = null;
  }
  const list = els.openwithList;
  list.replaceChildren();
  list.scrollTop = 0;
  state.openWithFlat = [];
  state.openWithActive = -1;
  const sections = computeOpenWithSections(state.openWithQuery);
  if (!sections.length) {
    const empty = document.createElement("div");
    empty.className = "openwith-empty";
    empty.textContent = "Sin aplicaciones para esa búsqueda. Probá con “Elegir otra aplicación…”.";
    list.appendChild(empty);
    return;
  }

  const observer =
    typeof IntersectionObserver === "function"
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              const index = Number(entry.target.dataset.openwithIndex);
              const item = state.openWithFlat[index];
              const box = entry.target.querySelector(".app-ico");
              if (item && box) loadOpenWithIcon(item.app, box);
              observer.unobserve(entry.target);
            }
          },
          { root: list, rootMargin: "80px" }
        )
      : null;
  state.openWithObserver = observer;

  for (const section of sections) {
    const header = document.createElement("div");
    header.className = "openwith-section";
    header.textContent = section.title;
    list.appendChild(header);
    for (const app of section.apps) {
      const index = state.openWithFlat.length;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "openwith-item";
      button.setAttribute("role", "option");
      button.dataset.openwithIndex = String(index);
      button.title = app.path;

      const iconBox = document.createElement("span");
      iconBox.className = "app-ico";
      iconBox.innerHTML = '<svg class="ico"><use href="#i-app-window"/></svg>';
      const name = document.createElement("span");
      name.className = "app-name";
      name.textContent = app.name;
      const pathEl = document.createElement("span");
      pathEl.className = "app-path";
      pathEl.textContent = shortAppPath(app.path);
      button.append(iconBox, name, pathEl);

      button.addEventListener("click", () => openWithRun(app));
      button.addEventListener("mouseenter", () => setOpenWithActive(index, false));
      list.appendChild(button);
      state.openWithFlat.push({ app, el: button });
      if (observer) observer.observe(button);
      else loadOpenWithIcon(app, iconBox);
    }
  }
  setOpenWithActive(0, false);
}

function rememberOpenWithApp(app) {
  const list = Array.isArray(state.openWithRecent) ? state.openWithRecent : [];
  const next = [
    { name: app.name, path: app.path },
    ...list.filter((item) => item && item.path !== app.path),
  ].slice(0, 6);
  state.openWithRecent = next;
  saveJSON("explorer.openWithRecent", next);
}

async function openWithRun(app) {
  if (!invoke || !app || !app.path) return;
  const targets = (state.openWithTargets || []).map((item) => item.path);
  if (!targets.length) return;
  els.openwithError.textContent = "";
  try {
    await invoke("fs_open_with", { paths: targets, app: app.path });
    const description =
      state.openWithTargets.length === 1
        ? `“${state.openWithTargets[0].name}”`
        : `${state.openWithTargets.length} elementos`;
    rememberOpenWithApp(app);
    closeOpenWith(true);
    setStatusMessage(`Abriendo ${description} con ${app.name}`);
  } catch (error) {
    if (!els.openwithModal.classList.contains("hidden")) {
      els.openwithError.textContent = String(error);
    } else {
      setStatusMessage(String(error));
    }
  }
}

async function chooseCustomOpenWithApp() {
  if (!invoke || state.openWithCustomBusy) return;
  state.openWithCustomBusy = true;
  els.openwithCustom.disabled = true;
  els.openwithError.textContent = "";
  try {
    const chosen = await invoke("fs_pick_app");
    if (chosen) {
      const path = String(chosen).replace(/\/+$/, "");
      const file = path.split("/").filter(Boolean).pop() || "Aplicación";
      const name = file.replace(/\.app$/i, "") || "Aplicación";
      await openWithRun({ name, path, custom: true });
    }
  } catch (error) {
    if (!els.openwithModal.classList.contains("hidden")) {
      els.openwithError.textContent = String(error);
    }
  } finally {
    state.openWithCustomBusy = false;
    els.openwithCustom.disabled = false;
  }
}

function closeOpenWith(force = false) {
  // The native application chooser is modal to this flow: while it is open,
  // keep the dialog (and its target list) alive underneath it.
  if (state.openWithCustomBusy && !force) return;
  els.openwithModal.classList.add("hidden");
  if (state.openWithObserver) {
    state.openWithObserver.disconnect();
    state.openWithObserver = null;
  }
  state.openWithFlat = [];
  state.openWithActive = -1;
  state.openWithTargets = [];
  els.openwithList.replaceChildren();
  els.openwithError.textContent = "";
}

// ---------------------------------------------------------------------------
// Navigation and history
// ---------------------------------------------------------------------------

async function readDirectory(pane, path, { push = true } = {}) {
  if (!invoke) return;
  pane.loading = true;
  pane.error = null;
  pane.errorPermission = false;
  pane._index = pane._index ?? 0;
  renderPaneContent(pane, pane._index);
  updateStatus();
  try {
    const entries = await invoke("fs_read_dir", { path });
    pane.path = path;
    pane.entries = entries;
    pane.loading = false;
    pane.selection.clear();
    pane.lastIndex = null;
    if (push) {
      pane.history = pane.history.slice(0, pane.historyIndex + 1);
      if (pane.history[pane.history.length - 1] !== path) pane.history.push(path);
      pane.historyIndex = pane.history.length - 1;
    }
    const tab = activeTab();
    if (tab) tab.title = baseName(tab.panes[tab.active].path);
    renderTabs();
    renderNav();
    renderSidebar();
    renderPanes();
    updateStatus();
    renderToolbar();
    if (state.terminalSession && state.terminalOpen) {
      invoke("pty_cd", { id: state.terminalSession, path }).catch(console.error);
    }
    loadFreeSpace(pane);
    if (deepQuery()) scheduleDeepSearch();
  } catch (error) {
    pane.loading = false;
    pane.path = path;
    pane.error = friendlyFsError(path, error);
    pane.errorPermission = isPermissionError(error);
    pane.entries = [];
    pane.selection.clear();
    pane.lastIndex = null;
    if (push) {
      pane.history = pane.history.slice(0, pane.historyIndex + 1);
      if (pane.history[pane.history.length - 1] !== path) pane.history.push(path);
      pane.historyIndex = pane.history.length - 1;
    }
    const tab = activeTab();
    if (tab) tab.title = baseName(tab.panes[tab.active].path);
    renderTabs();
    renderNav();
    renderSidebar();
    renderPanes();
    updateStatus();
    renderToolbar();
    if (deepQuery()) scheduleDeepSearch();
  }
}

function navigate(pane, path, options = {}) {
  if (!pane) return Promise.resolve();
  const target = normalizePath(path);
  if (!options.replaceHistory) {
    pane.history = pane.history.slice(0, pane.historyIndex + 1);
    if (pane.history[pane.history.length - 1] !== target) pane.history.push(target);
    pane.historyIndex = pane.history.length - 1;
  }
  return readDirectory(pane, target, { push: false });
}

function historyBack(pane) {
  if (!pane || pane.historyIndex <= 0) return;
  pane.historyIndex -= 1;
  readDirectory(pane, pane.history[pane.historyIndex], { push: false });
}

function historyForward(pane) {
  if (!pane || pane.historyIndex >= pane.history.length - 1) return;
  pane.historyIndex += 1;
  readDirectory(pane, pane.history[pane.historyIndex], { push: false });
}

function goUp(pane) {
  if (!pane) return;
  navigate(pane, parentPath(pane.path));
}

async function loadFreeSpace(pane) {
  if (!invoke || !pane.path) return;
  try {
    pane.free = await invoke("fs_free_space", { path: pane.path });
    updateStatus();
  } catch {
    /* ignore */
  }
}

function activateTab(id) {
  state.activeTabId = id;
  const tab = activeTab();
  if (!tab) return;
  renderAll();
  if (deepQuery()) scheduleDeepSearch();
  if (state.terminalSession && state.terminalOpen) {
    invoke("pty_cd", { id: state.terminalSession, path: tab.panes[tab.active].path }).catch(console.error);
  }
}

function newTab(path = null) {
  const target = path || activePane()?.path || state.home;
  const tab = createTab(target);
  state.tabs.push(tab);
  state.activeTabId = tab.id;
  renderAll();
  readDirectory(tab.panes[0], target, { push: false });
  if (deepQuery()) scheduleDeepSearch();
}

function closeTab(id) {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return;
  const [tab] = state.tabs.splice(index, 1);
  state.closedTabs.push(tab);
  state.closedTabs = state.closedTabs.slice(-8);
  if (!state.tabs.length) {
    newTab(state.home);
    return;
  }
  state.activeTabId = state.tabs[Math.min(index, state.tabs.length - 1)].id;
  renderAll();
}

function reopenTab() {
  const tab = state.closedTabs.pop();
  if (!tab) return;
  tab.id = state.tabSeq++;
  state.tabs.push(tab);
  state.activeTabId = tab.id;
  renderAll();
  readDirectory(tab.panes[tab.active], tab.panes[tab.active].path || state.home, { push: false });
}

function toggleSplit() {
  const tab = activeTab();
  if (!tab) return;
  tab.split = !tab.split;
  if (tab.split) {
    const target = tab.panes[tab.active].path;
    tab.panes[1].path = target;
    tab.panes[1].history = [target];
    tab.panes[1].historyIndex = 0;
    readDirectory(tab.panes[1], target, { push: false });
  } else {
    tab.active = 0;
  }
  renderPanes();
  renderToolbar();
}

function setView(view) {
  const pane = activePane();
  if (!pane) return;
  pane.view = view;
  renderPanes();
  renderToolbar();
  if (deepQuery()) scheduleDeepSearch();
}

function toggleHidden() {
  state.showHidden = !state.showHidden;
  renderPanes();
  renderToolbar();
  updateStatus();
  if (deepQuery()) scheduleDeepSearch();
}

async function openTerminalAt(path) {
  if (!invoke) return;
  const target = normalizePath(path || activePane()?.path || state.home);
  if (!state.terminalOpen) {
    state.terminalOpen = true;
    els.terminalPanel.classList.remove("hidden");
    els.terminalBtn.classList.add("active");
  }
  try {
    await ensureTerminal();
    fitTerminal();
    els.terminal.focus();
    if (state.terminalSession) await invoke("pty_cd", { id: state.terminalSession, path: target });
  } catch (error) {
    els.terminal.textContent = String(error);
  }
}

async function compressSelection() {
  const pane = activePane();
  if (!pane || !invoke) return;
  const entries = selectedEntries(pane);
  if (!entries.length) return;
  try {
    setStatusMessage("Comprimiendo…");
    const archive = await invoke("fs_compress", {
      paths: entries.map((entry) => entry.path),
      destination: pane.path,
    });
    setStatusMessage(`ZIP creado: ${baseName(archive)}`);
    await refreshPanes(pane);
  } catch (error) {
    setStatusMessage(String(error));
  }
}

async function extractArchive(entry, destination) {
  if (!invoke || !entry) return;
  try {
    setStatusMessage("Extrayendo…");
    const target = await invoke("fs_extract", { archive: entry.path, destination });
    setStatusMessage(`Extraído en ${baseName(target)}`);
    await refreshPanes(activePane());
  } catch (error) {
    setStatusMessage(String(error));
  }
}

function toggleTerminal() {
  state.terminalOpen = !state.terminalOpen;
  els.terminalPanel.classList.toggle("hidden", !state.terminalOpen);
  els.terminalBtn.classList.toggle("active", state.terminalOpen);
  if (state.terminalOpen) {
    ensureTerminal()
      .then(() => {
        fitTerminal();
        els.terminal.focus();
        const pane = activePane();
        if (state.terminalSession && pane) {
          invoke("pty_cd", { id: state.terminalSession, path: pane.path }).catch(console.error);
        }
      })
      .catch((error) => {
        els.terminal.textContent = String(error);
      });
  } else {
    const pane = activePane();
    if (pane) document.getElementById(`pane-content-${pane._index}`)?.focus();
  }
}

// ---------------------------------------------------------------------------
// Embedded terminal (xterm.js + portable-pty)
// ---------------------------------------------------------------------------

async function ensureTerminal() {
  if (state.terminal) return;
  if (!window.Terminal || !window.FitAddon?.FitAddon) {
    throw new Error("No se pudo cargar xterm.js");
  }
  const term = new window.Terminal({
    fontFamily: '"SF Mono", Menlo, Monaco, monospace',
    fontSize: 11.5,
    cursorBlink: true,
    allowTransparency: true,
    scrollback: 6000,
    theme: {
      background: "#101014",
      foreground: "#e8e8ee",
      cursor: "#4cc2ff",
      selectionBackground: "rgba(10,132,255,.32)",
      black: "#1a1a1f",
      red: "#ff6b66",
      green: "#7bd88f",
      yellow: "#ffd479",
      blue: "#6cb6ff",
      magenta: "#d5a6ff",
      cyan: "#7dd3fc",
      white: "#e8e8ee",
      brightBlack: "#777781",
      brightRed: "#ff8780",
      brightGreen: "#9ee8ab",
      brightYellow: "#ffe29a",
      brightBlue: "#93caff",
      brightMagenta: "#e2c2ff",
      brightCyan: "#a5e8ff",
      brightWhite: "#ffffff",
    },
  });
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(els.terminal);
  fit.fit();
  state.terminal = term;
  state.fitAddon = fit;

  const cwd = activePane()?.path || state.home;
  const id = await invoke("pty_start", {
    cwd,
    cols: term.cols,
    rows: term.rows,
  });
  state.terminalSession = id;
  term.onData((data) => {
    if (state.terminalSession) invoke("pty_write", { id: state.terminalSession, data }).catch(console.error);
  });

  if (tauriListen) {
    const unlistenOutput = await tauriListen("pty-output", (event) => {
      if (event.payload?.id === state.terminalSession) term.write(event.payload.data);
    });
    const unlistenExit = await tauriListen("pty-exit", (event) => {
      if (event.payload?.id === state.terminalSession) term.write("\r\n[proceso terminado]\r\n");
    });
    state.termUnlisten.push(unlistenOutput, unlistenExit);
  }

  if (window.ResizeObserver) {
    state.terminalResizeObserver = new ResizeObserver(() => fitTerminal());
    state.terminalResizeObserver.observe(els.terminalPanel);
  }
  term.writeln("\x1b[38;5;111mTerminal de Mac Taskbar RS — zsh\x1b[0m");
  term.writeln("");
}

function fitTerminal() {
  if (!state.fitAddon || !state.terminal) return;
  try {
    state.fitAddon.fit();
    if (state.terminalSession) {
      invoke("pty_resize", {
        id: state.terminalSession,
        cols: state.terminal.cols,
        rows: state.terminal.rows,
      }).catch(console.error);
    }
  } catch {
    /* ignore */
  }
}

function enterPathEdit() {
  const pane = activePane();
  if (!pane) return;
  els.crumbs.classList.add("hidden");
  els.pathInput.classList.remove("hidden");
  els.pathInput.value = pane.path;
  els.pathInput.focus();
  els.pathInput.select();
}

function exitPathEdit() {
  els.pathInput.classList.add("hidden");
  els.crumbs.classList.remove("hidden");
}

async function copyCurrentPath() {
  const pane = activePane();
  if (!pane || !invoke) return;
  try {
    await invoke("fs_copy_path", { path: pane.path });
    setStatusMessage("Ruta copiada");
  } catch (error) {
    setStatusMessage(String(error));
  }
}

function selectedEntries(pane) {
  return paneEntries(pane).filter((entry) => pane.selection.has(entry.path));
}

// Clicking empty pane space (not a row/tile/header) clears the selection.
function clearSelection(pane) {
  if (!pane || (pane.selection.size === 0 && pane.lastIndex == null)) return;
  pane.selection.clear();
  pane.lastIndex = null;
  updateSelectionClasses(pane);
  updateStatus();
  renderToolbar();
}

// ---------------------------------------------------------------------------
// Clipboard and file operations
// ---------------------------------------------------------------------------

function copySelection(cut = false) {
  const pane = activePane();
  if (!pane) return;
  const entries = selectedEntries(pane);
  if (!entries.length) return;
  state.clipboard = { mode: cut ? "cut" : "copy", paths: entries.map((entry) => entry.path) };
  renderToolbar();
  setStatusMessage(`${entries.length} elemento${entries.length === 1 ? "" : "s"} ${cut ? "cortado" : "copiado"}${entries.length === 1 ? "" : "s"}`);
}

async function pasteClipboard(target = null) {
  if (!state.clipboard || !invoke) return;
  const pane = activePane();
  const destination = target || pane.path;
  try {
    await invoke(state.clipboard.mode === "cut" ? "fs_move" : "fs_copy", {
      paths: state.clipboard.paths,
      destination,
    });
    if (state.clipboard.mode === "cut") state.clipboard = null;
    setStatusMessage("Listo");
    await refreshPanes(pane);
  } catch (error) {
    setStatusMessage(String(error));
  }
}

async function deleteSelection() {
  const pane = activePane();
  if (!pane) return;
  const entries = selectedEntries(pane);
  if (!entries.length) return;
  try {
    await invoke("fs_delete", { paths: entries.map((entry) => entry.path) });
    setStatusMessage("Movido a la Papelera");
    await refreshPanes(pane);
  } catch (error) {
    setStatusMessage(String(error));
  }
}

async function renameSelection() {
  const pane = activePane();
  if (!pane) return;
  const entries = selectedEntries(pane);
  if (entries.length !== 1) return;
  const entry = entries[0];
  const name = await askName("Renombrar", entry.name, "Renombrar");
  if (!name || name === entry.name) return;
  try {
    await invoke("fs_rename", { path: entry.path, newName: name });
    setStatusMessage("Renombrado");
    await refreshPanes(pane);
  } catch (error) {
    setStatusMessage(String(error));
  }
}

async function createFolder() {
  const pane = activePane();
  if (!pane) return;
  const name = await askName("Nueva carpeta", "Nueva carpeta", "Crear");
  if (!name) return;
  try {
    await invoke("fs_create_folder", { parent: pane.path, name });
    await refreshPanes(pane);
    setStatusMessage("Carpeta creada");
  } catch (error) {
    setStatusMessage(String(error));
  }
}

async function createFile() {
  const pane = activePane();
  if (!pane) return;
  const name = await askName("Nuevo archivo", "Sin título.txt", "Crear");
  if (!name) return;
  try {
    await invoke("fs_create_file", { parent: pane.path, name });
    await refreshPanes(pane);
    setStatusMessage("Archivo creado");
  } catch (error) {
    setStatusMessage(String(error));
  }
}

async function refreshPanes(pane) {
  const tab = activeTab();
  if (!tab) return;
  const targets = tab.split ? tab.panes : [tab.panes[tab.active]];
  await Promise.all(targets.map((item) => readDirectory(item, item.path, { push: false })));
  if (pane) loadFreeSpace(pane);
}

function askName(title, value, acceptLabel = "Guardar") {
  return new Promise((resolve) => {
    state.promptResolve = resolve;
    els.promptTitle.textContent = title;
    els.promptInput.value = value;
    els.promptError.textContent = "";
    els.promptAccept.textContent = acceptLabel;
    els.promptModal.classList.remove("hidden");
    setTimeout(() => {
      els.promptInput.focus();
      els.promptInput.select();
    }, 20);
  });
}

function closePrompt(value = null) {
  els.promptModal.classList.add("hidden");
  const resolve = state.promptResolve;
  state.promptResolve = null;
  if (resolve) resolve(value);
}

async function showProperties(path) {
  if (!path || !invoke) return;
  try {
    const data = await invoke("fs_properties", { path });
    state.propertiesPath = path;
    els.propertiesTitle.textContent = data.name;
    els.propertiesBody.replaceChildren();
    const rows = [
      ["Nombre", data.name, "value"],
      ["Ruta", data.path, "value path"],
      ["Tipo", data.is_dir ? "Carpeta" : data.is_symlink ? "Enlace" : "Archivo", "value"],
      ["Tamaño", data.is_dir ? (data.items != null ? `${data.items} elementos` : "—") : formatSize(data.size), "value"],
      ["Modificado", formatDate(data.modified), "value"],
      ["Creado", formatDate(data.created), "value"],
      ["Permisos", data.permissions, "value"],
      ["Dueño", `${data.owner}${data.group ? ` · ${data.group}` : ""}`, "value"],
    ];
    if (data.link_target) rows.push(["Destino", data.link_target, "value path"]);
    for (const [label, value, cls] of rows) {
      const labelEl = document.createElement("div");
      labelEl.className = "prop-label";
      labelEl.textContent = label;
      const valueEl = document.createElement("div");
      valueEl.className = `prop-value ${cls}`;
      valueEl.textContent = value;
      els.propertiesBody.append(labelEl, valueEl);
    }
    els.propertiesHash.disabled = Boolean(data.is_dir);
    els.propertiesHash.style.display = data.is_dir ? "none" : "";
    els.propertiesModal.classList.remove("hidden");
  } catch (error) {
    setStatusMessage(String(error));
  }
}

async function calculateHash() {
  if (!state.propertiesPath || !invoke) return;
  els.propertiesHash.disabled = true;
  els.propertiesHash.textContent = "Calculando…";
  try {
    const hash = await invoke("fs_hash", { path: state.propertiesPath });
    const label = document.createElement("div");
    label.className = "prop-label";
    label.textContent = "SHA-256";
    const value = document.createElement("div");
    value.className = "prop-value hash";
    value.textContent = hash;
    els.propertiesBody.append(label, value);
  } catch (error) {
    setStatusMessage(String(error));
  } finally {
    els.propertiesHash.disabled = false;
    els.propertiesHash.textContent = "Calcular SHA-256";
  }
}

function showContextMenu(x, y, pane, entry) {
  const hasSelection = pane.selection.size > 0;
  const items = [];
  if (entry) {
    items.push({ label: "Abrir", icon: "i-folder", action: () => openEntry(pane, entry) });
    items.push({ label: "Abrir con…", icon: "i-open-with", action: () => openWithDialog(pane, entry) });
    if (entry.is_dir) {
      items.push({ label: "Abrir en nueva pestaña", icon: "i-plus", action: () => newTab(entry.path) });
      items.push({ label: "Abrir terminal aquí", icon: "i-terminal", action: () => openTerminalAt(entry.path) });
    } else {
      items.push({ label: "Vista rápida", icon: "i-eye", shortcut: "Espacio", action: () => invoke("fs_quicklook", { path: entry.path }).catch(console.error) });
      if ((entry.extension || "").toLowerCase() === "zip") {
        items.push({ label: "Extraer aquí", icon: "i-archive", action: () => extractArchive(entry, pane.path) });
      }
    }
    items.push({ separator: true });
  } else {
    items.push({ label: "Nueva pestaña", icon: "i-plus", action: () => newTab(pane.path) });
    items.push({ label: "Abrir terminal aquí", icon: "i-terminal", action: () => openTerminalAt(pane.path) });
    items.push({ label: "Abrir esta carpeta con…", icon: "i-open-with", action: () => openWithDialog(pane, null) });
    items.push({ separator: true });
  }
  items.push({ label: "Copiar", icon: "i-copy", shortcut: "⌘C", disabled: !hasSelection, action: () => copySelection(false) });
  items.push({ label: "Cortar", icon: "i-cut", shortcut: "⌘X", disabled: !hasSelection, action: () => copySelection(true) });
  items.push({ label: "Pegar", icon: "i-paste", shortcut: "⌘V", disabled: !state.clipboard, action: () => pasteClipboard(entry?.is_dir ? entry.path : pane.path) });
  items.push({ label: "Renombrar", icon: "i-pen", shortcut: "F2", disabled: !hasSelection, action: renameSelection });
  items.push({ label: "Mover a la Papelera", icon: "i-trash", shortcut: "⌘⌫", danger: true, disabled: !hasSelection, action: deleteSelection });
  items.push({ label: "Comprimir (ZIP)", icon: "i-archive", disabled: !hasSelection, action: compressSelection });
  items.push({ separator: true });
  items.push({ label: "Mostrar en Finder", icon: "i-folder", disabled: !entry, action: () => entry && invoke("fs_reveal", { path: entry.path }).catch(console.error) });
  items.push({ label: "Copiar ruta", icon: "i-copy-path", action: async () => {
    const target = entry?.path || pane.path;
    await invoke("fs_copy_path", { path: target }).catch(console.error);
    setStatusMessage("Ruta copiada");
  }});
  items.push({ label: "Propiedades", icon: "i-info", shortcut: "⌥↵", action: () => showProperties(entry?.path || pane.path) });
  items.push({ separator: true });
  items.push({ label: "Nueva carpeta", icon: "i-folder-plus", shortcut: "⌘⇧N", action: createFolder });

  els.context.replaceChildren();
  for (const item of items) {
    if (item.separator) {
      const separator = document.createElement("div");
      separator.className = "menu-separator";
      els.context.appendChild(separator);
      continue;
    }
    const button = document.createElement("button");
    button.className = `menu-item${item.danger ? " danger" : ""}`;
    button.disabled = Boolean(item.disabled);
    button.innerHTML = `<svg class="ico"><use href="#${item.icon}"/></svg><span class="menu-label"></span>${item.shortcut ? `<span class="shortcut">${item.shortcut}</span>` : ""}`;
    button.querySelector(".menu-label").textContent = item.label;
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      els.context.classList.add("hidden");
      if (!item.disabled) item.action();
    });
    els.context.appendChild(button);
  }
  els.context.classList.remove("hidden");
  const rect = els.context.getBoundingClientRect();
  els.context.style.left = `${Math.min(x, window.innerWidth - rect.width - 8)}px`;
  els.context.style.top = `${Math.min(y, window.innerHeight - rect.height - 8)}px`;
}

function hideMenus() {
  els.newMenu.classList.add("hidden");
  els.shareMenu.classList.add("hidden");
  els.filterMenu.classList.add("hidden");
  els.context.classList.add("hidden");
}

function handleDrop(event, folderPath) {
  if (!state.dragPaths.length) return;
  const target = folderPath || activePane().path;
  const copy = event.altKey;
  const sources = state.dragPaths.filter((path) => {
    const parent = parentPath(path);
    return copy || parent !== target;
  });
  state.dragPaths = [];
  if (!sources.length) return;
  invoke(copy ? "fs_copy" : "fs_move", { paths: sources, destination: target })
    .then(() => {
      setStatusMessage(copy ? "Copiado" : "Movido");
      return refreshPanes(activePane());
    })
    .catch((error) => setStatusMessage(String(error)));
}

function renderAll() {
  renderTabs();
  renderNav();
  renderToolbar();
  renderSidebar();
  renderPanes();
  updateStatus();
  document.documentElement.style.setProperty("--icon-size", `${state.zoom}px`);
  document.documentElement.style.setProperty("--tile-size", `${state.zoom + 36}px`);
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

async function init() {
  if (!invoke) {
    els.statusText.textContent = "No se pudo conectar con el backend Rust.";
    return;
  }
  try {
    state.home = await invoke("fs_home");
  } catch {
    state.home = "/Users";
  }
  try {
    state.quick = await invoke("fs_quick_places");
    state.volumes = await invoke("fs_volumes");
  } catch {
    state.quick = [];
    state.volumes = [];
  }
  els.search.addEventListener("input", () => {
    state.search = els.search.value;
    if (state.deepSearch) scheduleDeepSearch();
    else for (const pane of activeTab()?.panes || []) clearDeepSearch(pane);
    renderPanes();
    updateStatus();
  });
  els.deepBtn.addEventListener("click", () => {
    state.deepSearch = !state.deepSearch;
    els.deepBtn.classList.toggle("active", state.deepSearch);
    els.search.placeholder = state.deepSearch
      ? "Buscar en subcarpetas…"
      : "Buscar en esta carpeta…";
    scheduleDeepSearch();
    renderPanes();
    updateStatus();
  });
  let settings = null;
  try {
    settings = await invoke("get_settings");
  } catch {
    settings = null;
  }
  const saved = settings?.explorerRestoreSession === false ? null : loadSavedSession();
  if (saved) {
    state.showHidden = saved.showHidden;
    state.tabs = saved.tabs.map((savedTab) => {
      const firstPath = savedTab.panes[0].path || state.home;
      const tab = createTab(firstPath);
      tab.split = Boolean(savedTab.split);
      tab.active = savedTab.active === 1 ? 1 : 0;
      tab.panes[0].path = firstPath;
      tab.panes[0].history = [firstPath];
      tab.panes[0].view = savedTab.panes[0].view || "details";
      if (savedTab.panes[0].sort?.key) {
        tab.panes[0].sort = { key: savedTab.panes[0].sort.key, dir: savedTab.panes[0].sort.dir === -1 ? -1 : 1 };
      }
      const secondPath = savedTab.panes[1]?.path || firstPath;
      tab.panes[1].path = secondPath;
      tab.panes[1].history = [secondPath];
      tab.panes[1].view = savedTab.panes[1]?.view || "details";
      if (savedTab.panes[1]?.sort?.key) {
        tab.panes[1].sort = { key: savedTab.panes[1].sort.key, dir: savedTab.panes[1].sort.dir === -1 ? -1 : 1 };
      }
      return tab;
    });
    const activeIndex = Math.min(Math.max(0, saved.activeIndex), state.tabs.length - 1);
    state.activeTabId = state.tabs[activeIndex].id;
    renderAll();
    bindEvents();
    for (const tab of state.tabs) {
      const panes = tab.split ? [tab.panes[0], tab.panes[1]] : [tab.panes[0]];
      for (const pane of panes) {
        // Missing folders show their error inside the pane instead of breaking restore.
        await readDirectory(pane, pane.path, { push: false });
      }
    }
    return;
  }
  const tab = createTab(state.home);
  state.tabs = [tab];
  state.activeTabId = tab.id;
  renderAll();
  await readDirectory(tab.panes[0], state.home, { push: false });
  bindEvents();
}

function bindEvents() {
  els.newTab.addEventListener("click", () => newTab());
  els.back.addEventListener("click", () => historyBack(activePane()));
  els.forward.addEventListener("click", () => historyForward(activePane()));
  els.up.addEventListener("click", () => goUp(activePane()));
  els.reload.addEventListener("click", () => refreshPanes(activePane()));
  els.home.addEventListener("click", () => navigate(activePane(), state.home));
  els.copyPath.addEventListener("click", copyCurrentPath);
  els.editPath.addEventListener("click", enterPathEdit);
  els.crumbs.addEventListener("click", (event) => {
    if (event.target === els.crumbs) enterPathEdit();
  });
  els.pathInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      const target = normalizePath(els.pathInput.value);
      exitPathEdit();
      navigate(activePane(), target);
    } else if (event.key === "Escape") {
      exitPathEdit();
    }
  });
  els.pathInput.addEventListener("blur", () => exitPathEdit());

  els.newBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    els.newMenu.classList.toggle("hidden");
    els.shareMenu.classList.add("hidden");
    els.filterMenu.classList.add("hidden");
  });
  els.shareBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    els.shareMenu.classList.toggle("hidden");
    els.newMenu.classList.add("hidden");
    els.filterMenu.classList.add("hidden");
  });
  els.filterBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    els.filterMenu.classList.toggle("hidden");
    els.newMenu.classList.add("hidden");
    els.shareMenu.classList.add("hidden");
  });

  for (const item of $$("#new-menu .menu-item, #share-menu .menu-item")) {
    item.addEventListener("click", (event) => {
      event.stopPropagation();
      hideMenus();
      const action = item.dataset.action;
      if (action === "new-folder") createFolder();
      else if (action === "new-file") createFile();
      else if (action === "reveal" && activePane()) invoke("fs_reveal", { path: activePane().path }).catch(console.error);
      else if (action === "copy-path") copyCurrentPath();
    });
  }

  for (const button of $$(".toolbar [data-action]")) {
    button.addEventListener("click", () => {
      const action = button.dataset.action;
      if (action === "cut") copySelection(true);
      else if (action === "copy") copySelection(false);
      else if (action === "paste") pasteClipboard();
      else if (action === "rename") renameSelection();
      else if (action === "delete") deleteSelection();
      else if (action === "split") toggleSplit();
      else if (action === "terminal") toggleTerminal();
      else if (action === "hidden") toggleHidden();
      else if (action === "preview") togglePreview();
      else if (action === "properties") showProperties(selectedEntries(activePane())[0]?.path || activePane()?.path);
      else if (action === "reveal") invoke("fs_reveal", { path: activePane()?.path }).catch(console.error);
      else if (action === "copy-path") copyCurrentPath();
    });
  }

  for (const button of $$("[data-view]")) {
    button.addEventListener("click", () => setView(button.dataset.view));
  }

  for (const button of $$("#filter-menu [data-filter-type]")) {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      state.filterType = button.dataset.filterType;
      $$("#filter-menu [data-filter-type]").forEach((item) => item.classList.toggle("active", item === button));
      renderPanes();
      updateStatus();
    });
  }
  for (const button of $$("#filter-menu [data-filter-date]")) {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      state.filterDate = button.dataset.filterDate;
      $$("#filter-menu [data-filter-date]").forEach((item) => item.classList.toggle("active", item === button));
      renderPanes();
      updateStatus();
    });
  }
  for (const button of $$("#filter-menu [data-filter-size]")) {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      state.filterSize = button.dataset.filterSize;
      $$("#filter-menu [data-filter-size]").forEach((item) => item.classList.toggle("active", item === button));
      renderPanes();
      updateStatus();
    });
  }

  els.addFavorite.addEventListener("click", () => {
    const pane = activePane();
    if (!pane) return;
    if (state.favorites.some((favorite) => favorite.path === pane.path)) return;
    state.favorites.push({ name: baseName(pane.path), path: pane.path });
    saveJSON("explorer.favorites", state.favorites);
    renderSidebar();
  });

  els.zoom.addEventListener("input", () => {
    state.zoom = Number(els.zoom.value);
    saveJSON("explorer.zoom", state.zoom);
    document.documentElement.style.setProperty("--icon-size", `${state.zoom}px`);
    document.documentElement.style.setProperty("--tile-size", `${state.zoom + 36}px`);
  });
  els.zoomOut.addEventListener("click", () => {
    els.zoom.value = String(Math.max(44, Number(els.zoom.value) - 8));
    els.zoom.dispatchEvent(new Event("input"));
  });
  els.zoomIn.addEventListener("click", () => {
    els.zoom.value = String(Math.min(128, Number(els.zoom.value) + 8));
    els.zoom.dispatchEvent(new Event("input"));
  });

  for (const [index, paneEl] of [document.getElementById("pane-0"), document.getElementById("pane-1")].entries()) {
    paneEl.addEventListener("mousedown", () => setActivePane(index));
    const content = document.getElementById(`pane-content-${index}`);
    content.addEventListener("dragover", (event) => {
      event.preventDefault();
      content.classList.add("drop-target");
    });
    content.addEventListener("dragleave", (event) => {
      if (!content.contains(event.relatedTarget)) content.classList.remove("drop-target");
    });
    content.addEventListener("drop", (event) => {
      event.preventDefault();
      content.classList.remove("drop-target");
      const pane = activeTab()?.panes[index];
      if (pane) handleDrop(event, pane.path);
    });
    content.addEventListener("contextmenu", (event) => {
      if (event.target.closest(".row, .tile")) return;
      event.preventDefault();
      const pane = activeTab()?.panes[index];
      if (!pane) return;
      setActivePane(index);
      showContextMenu(event.clientX, event.clientY, pane, null);
    });
    content.addEventListener("click", (event) => {
      if (event.target.closest(".row, .tile, .details-head, .head")) return;
      const pane = activeTab()?.panes[index];
      if (!pane) return;
      clearSelection(pane);
    });
    paneEl.querySelector(".pane-header")?.addEventListener("click", () => {
      const pane = activeTab()?.panes[index];
      if (pane) clearSelection(pane);
    });
  }

  els.openwithClose.addEventListener("click", closeOpenWith);
  els.openwithCancel.addEventListener("click", closeOpenWith);
  els.openwithModal.addEventListener("mousedown", (event) => {
    if (event.target === els.openwithModal) closeOpenWith();
  });
  els.openwithSearch.addEventListener("input", () => {
    state.openWithQuery = els.openwithSearch.value;
    renderOpenWithList();
  });
  els.openwithSearch.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      setOpenWithActive((state.openWithActive < 0 ? 0 : state.openWithActive) + 1, true);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      setOpenWithActive(
        (state.openWithActive <= 0 ? state.openWithFlat.length : state.openWithActive) - 1,
        true
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      const item = state.openWithFlat[state.openWithActive] || state.openWithFlat[0];
      if (item) openWithRun(item.app);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeOpenWith();
    }
  });
  els.openwithCustom.addEventListener("click", chooseCustomOpenWithApp);

  els.promptAccept.addEventListener("click", () => {
    const value = els.promptInput.value.trim();
    if (!value) {
      els.promptError.textContent = "Ingresá un nombre.";
      return;
    }
    closePrompt(value);
  });
  els.promptCancel.addEventListener("click", () => closePrompt(null));
  els.promptInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      els.promptAccept.click();
    } else if (event.key === "Escape") {
      // Close only the dialog; otherwise the window-level Escape handler
      // would also fire (after the modal is hidden) and clear the search.
      event.preventDefault();
      event.stopPropagation();
      closePrompt(null);
    }
  });

  els.propertiesClose.addEventListener("click", () => els.propertiesModal.classList.add("hidden"));
  els.propertiesDone.addEventListener("click", () => els.propertiesModal.classList.add("hidden"));
  els.propertiesHash.addEventListener("click", calculateHash);

  els.previewClose.addEventListener("click", () => togglePreview(false));
  els.previewQuicklook.addEventListener("click", () => {
    const entry = state.previewEntry;
    if (entry && !entry.is_dir && invoke) {
      invoke("fs_quicklook", { path: entry.path }).catch(console.error);
    }
  });

  els.terminalClose.addEventListener("click", toggleTerminal);
  els.terminalClear.addEventListener("click", () => state.terminal?.clear());

  document.addEventListener("click", () => hideMenus());
  document.addEventListener("keydown", handleKeydown);

  if (tauriListen) {
    // The window is reused; kill the PTY if the WebView is reloaded.
    window.addEventListener("beforeunload", () => {
      if (state.terminalSession) invoke("pty_kill", { id: state.terminalSession }).catch(() => {});
    });
  }
}

// ---------------------------------------------------------------------------
// Keyboard shortcuts
// ---------------------------------------------------------------------------

function handleKeydown(event) {
  const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
  const meta = event.metaKey || event.ctrlKey;
  const pane = activePane();
  const key = event.key.toLowerCase();

  if (event.key === "Escape") {
    hideMenus();
    if (!els.openwithModal.classList.contains("hidden")) closeOpenWith();
    else if (!els.promptModal.classList.contains("hidden")) closePrompt(null);
    else if (!els.propertiesModal.classList.contains("hidden")) els.propertiesModal.classList.add("hidden");
    else if (els.search.value) {
      els.search.value = "";
      state.search = "";
      if (state.deepSearch) scheduleDeepSearch();
      renderPanes();
      updateStatus();
    } else if (typing) event.target.blur();
    return;
  }

  if (!els.openwithModal.classList.contains("hidden")) return;
  if (els.promptModal.classList.contains("hidden") === false) return;
  if (typing && !meta) return;

  if (meta && key === "t" && !event.shiftKey) {
    event.preventDefault();
    newTab();
  } else if (meta && key === "w") {
    event.preventDefault();
    closeTab(state.activeTabId);
  } else if (meta && event.shiftKey && key === "t") {
    event.preventDefault();
    reopenTab();
  } else if (meta && key === "l") {
    event.preventDefault();
    enterPathEdit();
  } else if (meta && key === "f") {
    event.preventDefault();
    els.search.focus();
    els.search.select();
  } else if (meta && key === "i") {
    event.preventDefault();
    showProperties(selectedEntries(pane)[0]?.path || pane?.path);
  } else if (meta && key === "r") {
    event.preventDefault();
    refreshPanes(pane);
  } else if (meta && key === "[") {
    event.preventDefault();
    historyBack(pane);
  } else if (meta && key === "]") {
    event.preventDefault();
    historyForward(pane);
  } else if (meta && event.shiftKey && key === "h") {
    event.preventDefault();
    navigate(pane, state.home);
  } else if (meta && key === "c") {
    event.preventDefault();
    copySelection(false);
  } else if (meta && key === "x") {
    event.preventDefault();
    copySelection(true);
  } else if (meta && key === "v") {
    event.preventDefault();
    pasteClipboard();
  } else if (meta && event.shiftKey && key === "n") {
    event.preventDefault();
    createFolder();
  } else if (meta && event.shiftKey && event.key === ".") {
    event.preventDefault();
    toggleHidden();
  } else if (meta && event.altKey && key === "c") {
    event.preventDefault();
    copyCurrentPath();
  } else if (meta && (event.key === "Backspace" || event.key === "Delete")) {
    event.preventDefault();
    deleteSelection();
  } else if (event.key === "F2") {
    event.preventDefault();
    renameSelection();
  } else if (event.key === "F3") {
    event.preventDefault();
    toggleSplit();
  } else if (event.key === "F4") {
    event.preventDefault();
    toggleTerminal();
  } else if (event.altKey && event.key === "Enter") {
    event.preventDefault();
    showProperties(selectedEntries(pane)[0]?.path || pane?.path);
  } else if (event.key === " ") {
    const entries = selectedEntries(pane);
    if (entries.length && !entries[0].is_dir) {
      event.preventDefault();
      invoke("fs_quicklook", { path: entries[0].path }).catch(console.error);
    }
  } else if (event.key === "Enter") {
    const entries = selectedEntries(pane);
    if (entries.length) {
      event.preventDefault();
      openEntry(pane, entries[0]);
    }
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    if (!pane) return;
    event.preventDefault();
    const visible = paneEntries(pane);
    if (!visible.length) return;
    const current = visible.findIndex((entry) => pane.selection.has(entry.path));
    const direction = event.key === "ArrowDown" ? 1 : -1;
    const next = Math.min(visible.length - 1, Math.max(0, (current < 0 ? (direction > 0 ? -1 : visible.length) : current) + direction));
    pane.selection.clear();
    pane.selection.add(visible[next].path);
    pane.lastIndex = next;
    updateSelectionClasses(pane);
    updateStatus();
    renderToolbar();
    const selected = document.querySelector(`#pane-content-${pane._index} .row.selected, #pane-content-${pane._index} .tile.selected`);
    selected?.scrollIntoView({ block: "nearest" });
  }
}

function selectAllEntries() {
  const pane = activePane();
  if (!pane) return;
  const entries = paneEntries(pane);
  pane.selection.clear();
  if (entries.length) {
    for (const entry of entries) pane.selection.add(entry.path);
    pane.lastIndex = entries.length - 1;
  } else {
    pane.lastIndex = null;
  }
  updateSelectionClasses(pane);
  updateStatus();
  renderToolbar();
}

// Actions coming from the native macOS menu bar while the Explorer is active.
function handleExplorerMenu(action) {
  const pane = activePane();
  switch (action) {
    case "new-tab": newTab(); break;
    case "new-folder": createFolder(); break;
    case "new-file": createFile(); break;
    case "close-tab": closeTab(state.activeTabId); break;
    case "reveal":
      if (pane && invoke) invoke("fs_reveal", { path: selectedEntries(pane)[0]?.path || pane.path }).catch(console.error);
      break;
    case "copy-path": copyCurrentPath(); break;
    case "properties": showProperties(selectedEntries(pane)[0]?.path || pane?.path); break;
    case "cut": copySelection(true); break;
    case "copy": copySelection(false); break;
    case "paste": pasteClipboard(); break;
    case "rename": renameSelection(); break;
    case "delete": deleteSelection(); break;
    case "select-all": selectAllEntries(); break;
    case "view-details": setView("details"); break;
    case "view-icons": setView("icons"); break;
    case "view-list": setView("list"); break;
    case "view-columns": setView("columns"); break;
    case "reload": refreshPanes(activePane()); break;
    case "toggle-preview": togglePreview(); break;
    case "toggle-hidden": toggleHidden(); break;
    case "split": toggleSplit(); break;
    case "terminal": toggleTerminal(); break;
    case "back": historyBack(pane); break;
    case "forward": historyForward(pane); break;
    case "up": goUp(pane); break;
    case "home": if (pane) navigate(pane, state.home); break;
    case "edit-path": enterPathEdit(); break;
    case "focus-search":
      els.search.focus();
      els.search.select();
      break;
    case "go-desktop": if (pane) navigate(pane, `${state.home}/Desktop`); break;
    case "go-documents": if (pane) navigate(pane, `${state.home}/Documents`); break;
    case "go-downloads": if (pane) navigate(pane, `${state.home}/Downloads`); break;
    case "help":
      setStatusMessage("Atajos: ⌘T pestaña · ⌘W cerrar · ⌘L ruta · ⌘F buscar · F2 renombrar · F3 dividir · F4 terminal · Espacio vista rápida");
      break;
    default: break;
  }
}

if (window.__TAURI__?.event?.listen) {
  window.__TAURI__.event.listen("settings-changed", (event) => {
    if (event.payload?.explorerRestoreSession === false) {
      try {
        localStorage.removeItem(SESSION_KEY);
      } catch {
        /* ignore */
      }
    }
  }).catch(console.error);
  window.__TAURI__.event.listen("explorer-menu", (event) => {
    handleExplorerMenu(String(event.payload || ""));
  }).catch(console.error);
}
init();
setInterval(saveSession, 1500);
window.addEventListener("blur", saveSession);

