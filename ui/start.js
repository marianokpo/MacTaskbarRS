// Start menu: categories, favourites grid, launcher search and power/profile footer.
// Apps come from Rust (`list_apps`); the Explorer entry is synthetic and opens the Tauri window.

const invoke = window.__TAURI__?.core?.invoke;

const searchEl = document.getElementById("search");
const navEl = document.getElementById("nav");
const gridEl = document.getElementById("grid");
const listEl = document.getElementById("list");
const viewsEl = document.getElementById("views");
const titleEl = document.getElementById("view-title");
const countEl = document.getElementById("view-count");
const avatarEl = document.getElementById("avatar");
const userNameEl = document.getElementById("user-name");
const userHandleEl = document.getElementById("user-handle");
const profileEl = document.getElementById("profile");
const hintEl = document.getElementById("power-hint");

const iconMap = {
  Explorador: "icons/explorer.svg",
  Finder: "icons/finder.png",
  "Brave Browser": "icons/brave.png",
  Apps: "icons/apps.png",
  Messages: "icons/messages.png",
  Mail: "icons/mail.png",
  "App Store": "icons/appstore.png",
  "System Settings": "icons/settings.png",
  "Nimble Commander": "icons/nimble.png",
  VLC: "icons/vlc.png",
  Shottr: "icons/shottr.png",
  Ice: "icons/ice.png",
  Rectangle: "icons/rectangle.png",
  AltTab: "icons/alttab.png",
  DockDoor: "icons/dockdoor.png",
  OpenCode: "icons/opencode.png",
  Hex: "icons/hex.png",
  Notes: "icons/notes.png",
  Music: "icons/music.png",
  Preview: "icons/preview.png",
  Terminal: "icons/terminal.png",
};

const VIEW_TITLES = {
  favorites: "Favoritos",
  all: "Todas las apps",
  internet: "Internet",
  desarrollo: "Desarrollo",
  utilidades: "Utilidades",
  sistema: "Sistema",
};

const FAVORITE_NAMES = [
  "Explorador",
  "Finder",
  "Brave Browser",
  "Mail",
  "Messages",
  "App Store",
  "System Settings",
  "Terminal",
  "Calendar",
];

const CATEGORY_NAMES = {
  internet: [
    "Brave Browser",
    "Safari",
    "Mail",
    "Messages",
    "FaceTime",
    "App Store",
    "Books",
    "Music",
    "Podcasts",
    "Maps",
    "News",
    "TV",
    "Freeform",
    "Tungsten Edge",
    "airi",
  ],
  desarrollo: [
    "Terminal",
    "OpenCode",
    "Hex",
    "Visual Studio Code",
    "Xcode",
    "Sublime Text",
    "Nova",
    "Zed",
    "Docker",
    "GitHub Desktop",
    "Nimble Commander",
    "OpenSCAD-2021.01",
    "Flash Studio",
    "Ollama",
    "Automator",
    "Shortcuts",
    "Script Editor",
  ],
  utilidades: [
    "Rectangle",
    "AltTab",
    "DockDoor",
    "Shottr",
    "Ice",
    "VLC",
    "Preview",
    "QuickTime Player",
    "Notes",
    "Calculator",
    "Keychain Access",
    "Disk Utility",
    "Archive Utility",
    "Screenshot",
    "Font Book",
    "ColorSync Utility",
    "Grapher",
    "Stickies",
    "TextEdit",
    "Dictionary",
    "Chess",
    "Photo Booth",
    "Image Capture",
  ],
  sistema: [
    "System Settings",
    "Finder",
    "App Store",
    "Activity Monitor",
    "Console",
    "Disk Utility",
    "Migration Assistant",
    "Terminal",
    "Software Update",
    "Print Center",
    "System Information",
    "VoiceOver Utility",
    "AirPort Utility",
  ],
};

const CATEGORY_RULES = {
  internet:
    /brave|safari|chrome|firefox|edge|mail|messages|facetime|zoom|slack|discord|telegram|whatsapp|spotify|music|podcast|app store|books|news|maps|weather|stocks|airi|tungsten/,
  desarrollo:
    /terminal|iterm|xcode|visual studio|opencode|hex|sublime|nova|zed|docker|github|openscad|flash studio|ollama|automator|shortcuts|script editor/,
  utilidades:
    /rectangle|alttab|dockdoor|shottr|ice|vlc|preview|quicktime|notes|calculator|keychain|archive|disk utility|screenshot|font book|colorsync|grapher|stickies|textedit|dictionary|chess|photo booth|image capture/,
  sistema:
    /system settings|system information|settings|finder|app store|activity monitor|console|disk utility|migration|software update|print center|airport utility/,
};

const state = {
  view: "favorites",
  query: "",
  apps: [],
  icons: {},
  focused: -1,
  home: "",
  confirmTimer: null,
  // null = use FAVORITE_NAMES; an array is the user's persisted list (settings.startFavorites).
  favoriteNames: null,
};

// Helpers: normalization, favourites and category matching.
function norm(value) {
  return (value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function currentFavoriteNames() {
  return Array.isArray(state.favoriteNames) ? state.favoriteNames : FAVORITE_NAMES;
}

function isFavorite(app) {
  return currentFavoriteNames().includes(app.name);
}

function favorites() {
  const byName = new Map(state.apps.map((app) => [app.name, app]));
  const picked = [];
  for (const name of currentFavoriteNames()) {
    const app = byName.get(name);
    if (app && !picked.includes(app)) picked.push(app);
  }
  if (picked.length < 8) {
    for (const app of state.apps) {
      if (picked.length >= 8) break;
      if (!picked.some((item) => item.path === app.path)) picked.push(app);
    }
  }
  return picked;
}

async function toggleFavorite(app) {
  if (!invoke || !app) return;
  const names = [...currentFavoriteNames()];
  const index = names.indexOf(app.name);
  if (index >= 0) names.splice(index, 1);
  else names.push(app.name);
  state.favoriteNames = names;
  render();
  try {
    const saved = await invoke("set_start_favorites", { favorites: names });
    if (saved && Array.isArray(saved.startFavorites)) {
      state.favoriteNames = saved.startFavorites;
      render();
    }
  } catch (error) {
    console.error(error);
  }
}

function inCategory(app, view) {
  const names = CATEGORY_NAMES[view] || [];
  if (names.includes(app.name)) return true;
  const rule = CATEGORY_RULES[view];
  return rule ? rule.test(norm(app.name)) : false;
}

// Rendering helpers.
function makeIcon(app) {
  const icon = document.createElement("span");
  icon.className = "icon";
  const src = state.icons[app.path] || iconMap[app.name];
  if (src) {
    const img = document.createElement("img");
    img.src = src;
    img.alt = "";
    img.draggable = false;
    icon.appendChild(img);
  } else {
    const letter = document.createElement("span");
    letter.className = "letter";
    letter.textContent = (app.name || "?").trim().charAt(0).toUpperCase();
    icon.appendChild(letter);
  }
  return icon;
}

async function launch(app) {
  if (!invoke) return;
  try {
    if (app.path === "__explorer") {
      await invoke("show_explorer");
    } else {
      await invoke("open_path", { path: app.path });
    }
    await invoke("hide_start");
    resetMenu();
  } catch (error) {
    console.error(error);
  }
}

function favoriteToggleHint(app) {
  return isFavorite(app) ? "Clic derecho para quitar de favoritos" : "Clic derecho para agregar a favoritos";
}

function makeTile(app) {
  const tile = document.createElement("button");
  tile.className = "tile" + (isFavorite(app) ? " favorite" : "");
  tile.title = `${app.path} · ${favoriteToggleHint(app)}`;
  const label = document.createElement("span");
  label.className = "label";
  label.textContent = app.name;
  tile.append(makeIcon(app), label);
  if (isFavorite(app)) {
    const star = document.createElement("span");
    star.className = "fav-star";
    star.textContent = "★";
    star.setAttribute("aria-hidden", "true");
    tile.appendChild(star);
  }
  tile.addEventListener("click", () => launch(app));
  tile.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    toggleFavorite(app);
  });
  return tile;
}

function makeRow(app) {
  const row = document.createElement("button");
  row.className = "row" + (isFavorite(app) ? " favorite" : "");
  row.title = `${app.path} · ${favoriteToggleHint(app)}`;
  const label = document.createElement("span");
  label.className = "label";
  label.textContent = app.name;
  row.append(makeIcon(app), label);
  if (isFavorite(app)) {
    const star = document.createElement("span");
    star.className = "fav-star";
    star.textContent = "★";
    star.setAttribute("aria-hidden", "true");
    row.appendChild(star);
  }
  row.addEventListener("click", () => launch(app));
  row.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    toggleFavorite(app);
  });
  return row;
}

// Renders either the favourites/category grid or the flat list used by search and All apps.
function render() {
  const query = norm(state.query.trim());
  let items;
  let mode;
  let heading;

  if (query) {
    items = state.apps.filter((app) => norm(app.name).includes(query));
    mode = "list";
    heading = "Resultados";
  } else if (state.view === "all") {
    items = state.apps;
    mode = "list";
    heading = VIEW_TITLES.all;
  } else {
    items =
      state.view === "favorites"
        ? favorites()
        : state.apps.filter((app) => inCategory(app, state.view));
    mode = "grid";
    heading = VIEW_TITLES[state.view] || VIEW_TITLES.favorites;
  }

  titleEl.textContent = heading;
  countEl.textContent = String(items.length);
  state.focused = -1;

  gridEl.replaceChildren();
  listEl.replaceChildren();
  gridEl.classList.toggle("hidden", mode !== "grid");
  listEl.classList.toggle("hidden", mode !== "list");

  const target = mode === "grid" ? gridEl : listEl;
  for (const app of items) {
    target.appendChild(mode === "grid" ? makeTile(app) : makeRow(app));
  }

  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = query ? "Sin resultados" : "No hay aplicaciones en esta categoría";
    target.appendChild(empty);
  }

  viewsEl.scrollTop = 0;
}

function visibleItems() {
  const container = state.query.trim() || state.view === "all" ? listEl : gridEl;
  return Array.from(container.querySelectorAll(".tile, .row"));
}

// Data loading.
async function loadIcons() {
  try {
    const response = await fetch("app-icons.json");
    if (response.ok) state.icons = await response.json();
  } catch (error) {
    console.error(error);
  }
}

async function loadApps() {
  if (!invoke) return;
  try {
    await loadIcons();
    state.apps = await invoke("list_apps");
    try {
      const settings = await invoke("get_settings");
      if (Array.isArray(settings?.startFavorites)) {
        state.favoriteNames = settings.startFavorites;
      }
    } catch (error) {
      console.error(error);
    }
    if (!state.apps.some((app) => app.name === "Finder")) {
      state.apps.push({
        name: "Finder",
        path: "/System/Library/CoreServices/Finder.app",
      });
    }
    if (!state.apps.some((app) => app.path === "__explorer")) {
      state.apps.push({
        name: "Explorador",
        path: "__explorer",
      });
    }
    state.apps.sort((a, b) =>
      a.name.toLowerCase().localeCompare(b.name.toLowerCase())
    );
    render();
  } catch (error) {
    console.error(error);
  }
}

async function loadUser() {
  if (!invoke) return;
  try {
    const info = await invoke("user_info");
    state.home = info.home || "";
    const displayName = info.name || info.username || "Usuario";
    avatarEl.textContent = displayName.trim().charAt(0).toUpperCase() || "?";
    userNameEl.textContent = displayName;
    userHandleEl.textContent = info.username ? `@${info.username}` : "";
  } catch (error) {
    console.error(error);
  }
}

function showHint(text) {
  hintEl.textContent = text;
  hintEl.classList.add("show");
}

function hideHint() {
  hintEl.classList.remove("show");
}

function clearConfirm(button) {
  if (button.dataset.tipOriginal) button.dataset.tip = button.dataset.tipOriginal;
  button.dataset.confirm = "0";
  button.classList.remove("confirming");
}

function resetView() {
  const changed = Boolean(state.query) || state.view !== "favorites";
  state.query = "";
  state.view = "favorites";
  searchEl.value = "";
  navEl
    .querySelectorAll(".nav-item")
    .forEach((item) =>
      item.classList.toggle("active", item.dataset.view === "favorites")
    );
  if (changed) render();
}

function resetMenu() {
  clearTimeout(state.confirmTimer);
  document.querySelectorAll(".power-btn").forEach(clearConfirm);
  hideHint();
  resetView();
}

// Search and category interactions.
searchEl.addEventListener("input", () => {
  state.query = searchEl.value;
  render();
});

navEl.addEventListener("click", (event) => {
  const button = event.target.closest(".nav-item");
  if (!button) return;
  state.view = button.dataset.view;
  state.query = "";
  searchEl.value = "";
  navEl
    .querySelectorAll(".nav-item")
    .forEach((item) => item.classList.toggle("active", item === button));
  render();
  searchEl.focus();
});

document.querySelectorAll(".quick-item").forEach((button) => {
  button.addEventListener("click", async () => {
    if (!invoke || !state.home) return;
    const folder = button.dataset.folder;
    const path =
      folder === "home"
        ? state.home
        : `${state.home}/${folder === "downloads" ? "Downloads" : "Documents"}`;
    try {
      await invoke("open_path", { path });
      await invoke("hide_start");
      resetMenu();
    } catch (error) {
      console.error(error);
    }
  });
});

profileEl.addEventListener("click", async () => {
  if (!invoke || !state.home) return;
  try {
    await invoke("open_path", { path: state.home });
    await invoke("hide_start");
    resetMenu();
  } catch (error) {
    console.error(error);
  }
});

// Power actions require a second click to confirm.
document.querySelectorAll(".power-btn").forEach((button) => {
  button.addEventListener("click", async () => {
    if (!invoke) return;
    const action = button.dataset.action;

    if (action !== "lock" && button.dataset.confirm !== "1") {
      document.querySelectorAll(".power-btn").forEach((other) => {
        if (other !== button) clearConfirm(other);
      });
      button.dataset.confirm = "1";
      button.dataset.tipOriginal = button.dataset.tip;
      button.dataset.tip = "Confirmar";
      button.classList.add("confirming");
      showHint(
        action === "shutdown" ? "Tocá de nuevo para apagar" : "Tocá de nuevo para confirmar"
      );
      clearTimeout(state.confirmTimer);
      state.confirmTimer = setTimeout(() => {
        clearConfirm(button);
        hideHint();
      }, 3200);
      return;
    }

    clearConfirm(button);
    hideHint();
    try {
      if (action === "lock") await invoke("lock_screen");
      else await invoke("power_action", { action });
      await invoke("hide_start");
    } catch (error) {
      console.error(error);
      showHint("No se pudo ejecutar la acción");
    }
  });
});

window.addEventListener("blur", () => {
  if (invoke) invoke("hide_start").catch(console.error);
  resetMenu();
});

document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    searchEl.focus();
    searchEl.select();
    return;
  }

  if (event.key === "/" && document.activeElement !== searchEl) {
    event.preventDefault();
    searchEl.focus();
    return;
  }

  if (event.key === "Escape") {
    if (searchEl.value) {
      resetView();
    } else {
      resetMenu();
      if (invoke) invoke("hide_start").catch(console.error);
    }
    return;
  }

  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const items = visibleItems();
    if (!items.length) return;
    event.preventDefault();
    const direction = event.key === "ArrowDown" ? 1 : -1;
    state.focused =
      ((state.focused + direction) % items.length + items.length) % items.length;
    items.forEach((item, index) =>
      item.classList.toggle("focused", index === state.focused)
    );
    items[state.focused].scrollIntoView({ block: "nearest" });
    return;
  }

  if (event.key === "Enter") {
    if (document.activeElement?.matches(".tile, .row")) return;
    const focused = document.querySelector(".tile.focused, .row.focused");
    const target = focused || visibleItems()[0];
    if (target) {
      event.preventDefault();
      target.click();
    }
  }
});

if (window.__TAURI__?.event?.listen) {
  window.__TAURI__.event
    .listen("settings-changed", (event) => {
      const favorites = event.payload?.startFavorites;
      if (!Array.isArray(favorites)) return;
      state.favoriteNames = favorites;
      render();
    })
    .catch(console.error);
}

loadApps();
loadUser();
searchEl.focus();
