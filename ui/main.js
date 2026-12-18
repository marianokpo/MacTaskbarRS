// Taskbar entry point: pinned apps, running apps, tray popovers and clock.
// State is intentionally local; the Rust backend exposes all system integrations.

const startEl = document.getElementById("start");
const pinnedEl = document.getElementById("pinned");
const windowsEl = document.getElementById("windows");
const clockEl = document.getElementById("clock");
const wifiEl = document.getElementById("wifi");
const volumeEl = document.getElementById("volume");
const trayEl = document.getElementById("tray");
const liftWarningEl = document.getElementById("lift-warning");

const invoke = window.__TAURI__?.core?.invoke;

// Primary bars run the window lift; secondary bars only render UI.
let taskbarRole = { primary: true, displayId: null };

// Persisted user settings (see ui/settings.html); applied live on every bar.
const ACCENTS = {
  blue: "#4cc2ff",
  green: "#3ddc97",
  purple: "#b18cff",
  orange: "#ffa657",
  pink: "#ff7ab6",
};

let currentSettings = {
  lockTaskbar: false,
  accent: "blue",
  barOpacity: 0.92,
  showWindowlessApps: true,
  previewsEnabled: true,
  previewDelayMs: 200,
  showSeconds: false,
  showDate: true,
  explorerRestoreSession: true,
};

function applySettings(settings) {
  if (!settings) return;
  currentSettings = { ...currentSettings, ...settings };
  const accent = ACCENTS[currentSettings.accent] || ACCENTS.blue;
  document.documentElement.style.setProperty("--accent", accent);
  const opacity = Math.min(1, Math.max(0.6, Number(currentSettings.barOpacity ?? 0.92)));
  document.documentElement.style.setProperty("--bar-bg", `rgba(28, 28, 30, ${opacity})`);
  if (!currentSettings.previewsEnabled && invoke) {
    invoke("hide_window_preview", { delayMs: 0 }).catch(() => {});
  }
  renderClock();
  loadWindows(true);
}

async function loadSettings() {
  if (!invoke) return;
  try {
    applySettings(await invoke("get_settings"));
  } catch (error) {
    console.error(error);
  }
}

async function loadTaskbarRole() {
  // Secondary bars are loaded from index.html with their display id injected by
  // the Rust side, so they can hide the tray and filter windows.
  if (window.__TASKBAR_SECONDARY__) {
    taskbarRole = {
      primary: false,
      displayId: window.__TASKBAR_DISPLAY_ID__ ?? null,
    };
    trayEl?.classList.add("hidden");
    return;
  }

  if (!invoke) return;
  try {
    const role = await invoke("taskbar_role");
    taskbarRole = {
      primary: Boolean(role?.primary),
      displayId: role?.display_id ?? null,
    };
    if (!taskbarRole.primary && trayEl) {
      trayEl.classList.add("hidden");
    }
  } catch (error) {
    console.error(error);
  }
}

// Pinned apps are persisted by the Rust backend (pin/unpin from the context menu).
let pinnedApps = [];
let pinnedBundleIds = new Set();

const iconMap = {
  Explorador: "icons/explorer.svg",
  Finder: "icons/finder.png",
  "Brave Browser": "icons/brave.png",
  Apps: "icons/apps.png",
  Mensajes: "icons/messages.png",
  Messages: "icons/messages.png",
  Mail: "icons/mail.png",
  "App Store": "icons/appstore.png",
  "Configuración del Sistema": "icons/settings.png",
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
  Notas: "icons/notes.png",
  Notes: "icons/notes.png",
  Música: "icons/music.png",
  Music: "icons/music.png",
  "Vista Previa": "icons/preview.png",
  Preview: "icons/preview.png",
  Terminal: "icons/terminal.png",
};

// Real app icons (PNG data URLs) resolved at runtime from each app bundle.
const appIconCache = new Map();
const appIconPending = new Set();
let runningApps = [];
const pinnedRefs = new Map();

function iconNode(app, iconSrc) {
  const icon = document.createElement("span");
  icon.className = "icon";
  const src = iconSrc || iconMap[app];
  if (src) {
    const img = document.createElement("img");
    img.src = src;
    img.alt = "";
    img.draggable = false;
    icon.appendChild(img);
  } else {
    icon.textContent = (app || "?").trim().charAt(0).toUpperCase();
    icon.style.background = "linear-gradient(145deg, #4b4b52, #242428)";
  }
  return icon;
}

function resolveAppIcon(app) {
  return iconMap[app.name] || appIconCache.get(app.key) || null;
}

// Fetch missing bundle icons once; re-render when one arrives.
function requestAppIcons(apps) {
  if (!invoke) return;
  for (const app of apps) {
    if (iconMap[app.name] || !app.path || appIconCache.has(app.key) || appIconPending.has(app.key)) {
      continue;
    }
    appIconPending.add(app.key);
    invoke("app_icon", { path: app.path })
      .then((url) => {
        appIconPending.delete(app.key);
        if (url) {
          appIconCache.set(app.key, url);
          loadWindows(true);
        }
      })
      .catch(() => appIconPending.delete(app.key));
  }
}

function pinnedIconKey(pin) {
  return pin.bundleId || pin.path || pin.id;
}

function resolvePinnedIcon(pin) {
  if (pin.icon) return pin.icon;
  const key = pinnedIconKey(pin);
  return appIconCache.get(key) || appIconCache.get(pin.id) || null;
}

// Resolve bundle icons for pinned apps that were added at runtime.
function requestPinnedIcons() {
  if (!invoke) return;
  for (const pin of pinnedApps) {
    if (pin.icon || !pin.path || pin.path === "__explorer") continue;
    const key = pinnedIconKey(pin);
    if (appIconCache.has(key) || appIconPending.has(key)) continue;
    appIconPending.add(key);
    invoke("app_icon", { path: pin.path })
      .then((url) => {
        appIconPending.delete(key);
        if (url) {
          appIconCache.set(key, url);
          renderPinned();
          loadWindows(true);
        }
      })
      .catch(() => appIconPending.delete(key));
  }
}

async function loadPinnedApps() {
  if (!invoke) return;
  try {
    const apps = await invoke("get_pinned_apps");
    pinnedApps = Array.isArray(apps) ? apps : [];
    pinnedBundleIds = new Set(pinnedApps.map((pin) => pin.bundleId).filter(Boolean));
    renderPinned();
    requestPinnedIcons();
    loadWindows(true);
  } catch (error) {
    console.error(error);
  }
}

// ---- Hover window previews -------------------------------------------------

let previewShowTimer = null;

function previewPayload(app, windows, anchorEl) {
  if (!app || !windows || windows.length === 0) return null;
  const rect = anchorEl.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return {
    x: rect.left,
    y: rect.top,
    width: rect.width,
    height: rect.height,
    app: app.name,
    icon: resolveAppIcon(app),
    bundleId: app.bundle_id || null,
    displayId: taskbarRole.displayId,
    anchorX: rect.left + rect.width / 2,
    windows: windows.map((win) => ({
      cgId: win.id,
      pid: win.pid,
      title: win.title,
      minimized: win.minimized,
      maximized: Boolean(win.maximized),
      x: win.x,
      y: win.y,
    })),
  };
}

// Windows-style right-click menu for a taskbar app (window actions, pin/unpin).
function openWindowMenu(app, windows, anchorEl, options = {}) {
  if (!invoke || !app) return;
  const rect = anchorEl.getBoundingClientRect();
  invoke("hide_window_preview", { delayMs: 0 }).catch(() => {});
  invoke("show_window_menu", {
    request: {
      app: app.name,
      icon: options.icon || resolveAppIcon(app),
      bundleId: app.bundle_id || null,
      pids: app.pids || [],
      path: options.path ?? app.path ?? "",
      pinned: Boolean(options.pinned),
      pinId: options.pinId || null,
      displayId: taskbarRole.displayId,
      anchorX: rect.left + rect.width / 2,
      windows: (windows || []).map((win) => ({
        cgId: win.id,
        pid: win.pid,
        title: win.title,
        minimized: Boolean(win.minimized),
        maximized: Boolean(win.maximized),
        x: win.x,
        y: win.y,
      })),
    },
  }).catch(console.error);
}

function windowsForDisplay(app) {
  const all = app?.windows || [];
  if (taskbarRole.displayId == null) return all;
  return all.filter(
    (win) => win.display_id == null || win.display_id === taskbarRole.displayId,
  );
}

// Pinned apps appear on every taskbar. Their previews and context menu show the
// windows on this display first, followed by windows on other displays, so a
// pinned app always offers its preview no matter which screen the pointer is on.
function pinnedWindows(app) {
  const all = app?.windows || [];
  if (!all.length) return [];
  const local = windowsForDisplay(app);
  if (local.length === all.length) return local;
  const ids = new Set(local.map((win) => win.id + ":" + win.pid));
  const others = all.filter((win) => !ids.has(win.id + ":" + win.pid));
  return [...local, ...others];
}

const SELF_BUNDLE_ID = "com.mariano.mactaskbar";

// The Explorer pinned icon represents this app's own window once the Explorer
// is open (the app switches to Regular activation policy). Only its Explorer
// windows belong in the preview; lazy menus/popovers/previews are excluded.
function ownExplorerApp() {
  const raw = runningApps.find((entry) => entry.bundle_id === SELF_BUNDLE_ID);
  if (!raw) return null;
  const windows = (raw.windows || []).filter((win) => win.title === "Explorador");
  return { ...raw, name: "Explorador", windows };
}

function updatePinnedRunning() {
  const explorerApp = ownExplorerApp();
  for (const ref of pinnedRefs.values()) {
    const bundleId = ref.pin.bundleId;
    let app = null;
    if (ref.pin.path === "__explorer") {
      app = explorerApp && explorerApp.windows.length ? explorerApp : null;
    } else if (bundleId) {
      app = runningApps.find((entry) => entry.bundle_id === bundleId) || null;
    }
    ref.app = app;
    ref.el.classList.toggle("running", Boolean(app));
    ref.el.classList.toggle("active", Boolean(app?.active));
  }
}

// ---- Reordering pinned apps by dragging them along the bar ---------------

let pinnedDrag = null;
let suppressPinnedClick = false;

function pinnedOrderIds() {
  return [...pinnedEl.querySelectorAll(".app")].map((el) => el.dataset.pinId).filter(Boolean);
}

function startPinnedDrag(event, pin, el) {
  if (event.button !== 0 || currentSettings.lockTaskbar) return;
  const startX = event.clientX;
  const startY = event.clientY;
  let dragging = false;

  const onMove = (moveEvent) => {
    if (!dragging) {
      if (Math.abs(moveEvent.clientX - startX) < 6 && Math.abs(moveEvent.clientY - startY) < 6) {
        return;
      }
      dragging = true;
      pinnedDrag = { pinId: pin.id, el };
      el.classList.add("dragging");
      document.body.classList.add("reordering");
      try {
        el.setPointerCapture(moveEvent.pointerId);
      } catch {
        /* pointer capture is best-effort */
      }
      if (invoke) invoke("hide_window_preview", { delayMs: 0 }).catch(() => {});
    }
    const siblings = [...pinnedEl.querySelectorAll(".app:not(.dragging)")];
    let inserted = false;
    for (const sibling of siblings) {
      const rect = sibling.getBoundingClientRect();
      if (moveEvent.clientX < rect.left + rect.width / 2) {
        pinnedEl.insertBefore(el, sibling);
        inserted = true;
        break;
      }
    }
    if (!inserted) pinnedEl.appendChild(el);
  };

  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    if (!dragging) return;
    el.classList.remove("dragging");
    document.body.classList.remove("reordering");
    pinnedDrag = null;
    suppressPinnedClick = true;
    setTimeout(() => {
      suppressPinnedClick = false;
    }, 250);
    const newOrder = pinnedOrderIds();
    // Safety: if the DOM ever misses an entry mid-drag, append the remaining
    // pinned ids instead of sending a partial order.
    for (const entry of pinnedApps) {
      if (!newOrder.includes(entry.id)) newOrder.push(entry.id);
    }
    const oldOrder = pinnedApps.map((entry) => entry.id);
    if (JSON.stringify(newOrder) !== JSON.stringify(oldOrder) && invoke) {
      invoke("reorder_pinned_apps", { ids: newOrder }).catch(console.error);
    }
  };

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onUp);
}

// A drag must never be interpreted as a click that launches the app.
pinnedEl.addEventListener(
  "click",
  (event) => {
    if (suppressPinnedClick) {
      event.preventDefault();
      event.stopPropagation();
      suppressPinnedClick = false;
    }
  },
  true,
);

// Pinned applications and the Explorer launcher.
function renderPinned() {
  if (pinnedDrag) return;
  pinnedEl.innerHTML = "";
  pinnedRefs.clear();
  for (const pin of pinnedApps) {
    const el = document.createElement("button");
    el.className = "app";
    el.dataset.pinId = pin.id;
    el.setAttribute("aria-label", pin.name);
    const icon = iconNode(pin.name, resolvePinnedIcon(pin));
    el.appendChild(icon);
    el.addEventListener("pointerdown", (event) => startPinnedDrag(event, pin, el));
    el.addEventListener("click", () => {
      if (!invoke) return;
      if (pin.path === "__explorer") {
        invoke("show_explorer").catch(console.error);
        return;
      }
      invoke("open_path", { path: pin.path }).catch(console.error);
    });
    pinnedRefs.set(pin.id, { app: null, el, pin });
    el.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      const ref = pinnedRefs.get(pin.id);
      const running = ref?.app || null;
      const target = running || {
        key: pinnedIconKey(pin),
        name: pin.name,
        bundle_id: pin.bundleId || "",
        path: pin.path || "",
        pids: [],
        active: false,
        hidden: false,
        windows: [],
      };
      openWindowMenu(
        target,
        running ? pinnedWindows(running) : [],
        el,
        {
          pinned: true,
          pinId: pin.id,
          path: pin.path || "",
          icon: resolvePinnedIcon(pin) || resolveAppIcon(target),
        },
      );
    });
    pinnedEl.appendChild(el);
  }
}

// Clock and running-app list.
let lastClockHtml = "";

function renderClock() {
  const now = new Date();
  const timeOptions = { hour: "2-digit", minute: "2-digit" };
  if (currentSettings.showSeconds) timeOptions.second = "2-digit";
  const time = now.toLocaleTimeString("es-AR", timeOptions);
  const dateHtml =
    currentSettings.showDate === false
      ? ""
      : `<div class="date">${now.toLocaleDateString("es-AR", {
          weekday: "short",
          day: "numeric",
          month: "short",
        })}</div>`;
  const html = `<div class="time">${time}</div>${dateHtml}`;
  if (html === lastClockHtml) return;
  lastClockHtml = html;
  clockEl.innerHTML = html;
}

function activateRunningApp(app) {
  if (!invoke) return;
  const windows = windowsForDisplay(app);
  const preferred = windows.find((win) => !win.minimized) || windows[0];
  if (preferred) {
    invoke("activate_window", {
      pid: preferred.pid,
      bundleId: app.bundle_id || null,
      app: app.name,
      title: preferred.title,
      x: preferred.x,
      y: preferred.y,
    }).catch(console.error);
  } else {
    invoke("activate_app", { app: app.name, bundleId: app.bundle_id || null }).catch(console.error);
  }
  invoke("hide_window_preview", { delayMs: 0 }).catch(() => {});
}

// Every running app is listed like the Dock: minimized windows and windows on
// other Spaces count too. Windows are still filtered per display; apps without
// any window (for example menu-bar apps) appear on the primary bar.
function buildViewApps() {
  const view = [];
  for (const app of runningApps) {
    const all = app.windows || [];
    if (all.length === 0) {
      if (taskbarRole.primary && currentSettings.showWindowlessApps !== false) {
        view.push({ ...app, viewWindows: [] });
      }
      continue;
    }
    const wins = windowsForDisplay(app);
    if (wins.length > 0) view.push({ ...app, viewWindows: wins });
  }
  view.sort((a, b) => a.name.localeCompare(b.name, "es"));
  return view;
}

let lastWindowSignature = "";
let lastZonesSignature = "";
let lastPinnedState = "";
const appButtonRefs = new Map();

async function loadWindows(force = false) {
  if (!invoke) return;
  try {
    const apps = await invoke("list_windows");
    runningApps = Array.isArray(apps) ? apps : [];
    requestAppIcons(runningApps);
    updatePinnedRunning();

    const view = buildViewApps();
    const listed = view.filter(
      (app) =>
        app.bundle_id !== SELF_BUNDLE_ID &&
        !(app.bundle_id && pinnedBundleIds.has(app.bundle_id)),
    );
    const signature = JSON.stringify(
      listed.map((app) => ({
        k: app.key,
        n: app.name,
        a: app.active,
        i: resolveAppIcon(app) ? 1 : 0,
        w: app.viewWindows.map((win) => [win.id, win.pid, win.title, win.minimized]),
      })),
    );
    const changed = force || signature !== lastWindowSignature;
    if (changed) {
      lastWindowSignature = signature;
      windowsEl.innerHTML = "";
      appButtonRefs.clear();
      for (const app of listed) {
        const wins = app.viewWindows;
        const el = document.createElement("button");
        el.className = "win";
        if (app.active) el.classList.add("active");
        el.setAttribute("aria-label", app.name);

        const label = document.createElement("span");
        label.className = "label";
        label.textContent = app.name;

        el.append(iconNode(app.name, resolveAppIcon(app)), label);

        if (wins.length > 1) {
          const badge = document.createElement("span");
          badge.className = "badge";
          badge.textContent = String(wins.length);
          el.appendChild(badge);
        }

        el.addEventListener("click", () => activateRunningApp(app));
        el.addEventListener("contextmenu", (event) => {
          event.preventDefault();
          openWindowMenu(app, wins, el, {
            pinned: Boolean(app.bundle_id && pinnedBundleIds.has(app.bundle_id)),
            path: app.path || "",
            icon: resolveAppIcon(app),
          });
        });
        windowsEl.appendChild(el);
        appButtonRefs.set(app.key, el);
      }
    }

    // Rebuild hover zones when the listed-app DOM changed, or when a pinned
    // app's running/window state or button geometry changed. Comparing this
    // small pinned signature avoids serializing every zone and its icon data
    // URL on idle ticks while still picking up pinned apps opening/closing and
    // the Explorer being pinned to this app's own window.
    const pinnedState = JSON.stringify(
      [...pinnedRefs.values()].map((ref) => {
        const rect = ref.el.getBoundingClientRect();
        return [
          ref.pin.id,
          ref.el.isConnected ? 1 : 0,
          ref.app ? ref.app.key : "",
          pinnedWindows(ref.app).map((win) => [
            win.id,
            win.pid,
            win.title,
            win.minimized,
            win.maximized,
            win.x,
            win.y,
          ]),
          Math.round(rect.left),
          Math.round(rect.top),
          Math.round(rect.width),
          Math.round(rect.height),
        ];
      })
    );
    const expectedZones =
      listed.some((app) => appButtonRefs.has(app.key)) ||
      [...pinnedRefs.values()].some(
        (ref) => ref.app && ref.el.isConnected && pinnedWindows(ref.app).length > 0,
      );
    // If a first pass produced no zones while zones were expected (e.g. the
    // first layout pass had zero-size buttons), retry on the next tick.
    if (
      !changed &&
      pinnedState === lastPinnedState &&
      !(expectedZones && !lastZonesSignature)
    ) {
      return;
    }
    lastPinnedState = pinnedState;

    const zones = [];
    for (const app of listed) {
      const el = appButtonRefs.get(app.key);
      if (!el) continue;
      const zone = previewPayload(app, app.viewWindows, el);
      if (zone) zones.push(zone);
    }
    for (const ref of pinnedRefs.values()) {
      if (!ref.app || !ref.el.isConnected) continue;
      const wins = pinnedWindows(ref.app);
      if (!wins.length) continue;
      const zone = previewPayload(ref.app, wins, ref.el);
      if (zone) zones.push(zone);
    }
    const zonesSignature = JSON.stringify(
      zones.map((zone) => [
        zone.app,
        zone.x,
        zone.y,
        zone.width,
        zone.height,
        zone.icon,
        zone.windows.map((win) => [
          win.cgId,
          win.pid,
          win.title,
          win.minimized,
          win.maximized,
          win.x,
          win.y,
        ]),
      ]),
    );
    if (zones.length > 0 || !expectedZones) {
      if (force || zonesSignature !== lastZonesSignature) {
        lastZonesSignature = zonesSignature;
        invoke("set_hover_zones", { zones, barDisplayId: taskbarRole.displayId }).catch(console.error);
      }
    }
  } catch (error) {
    console.error(error);
  }
}

startEl.addEventListener("click", async () => {
  if (!invoke) return;
  invoke("hide_window_preview", { delayMs: 0 }).catch(() => {});
  let displayId = taskbarRole.displayId;
  if (!taskbarRole.primary && displayId == null) {
    // Fallback when the injected display id is missing.
    try {
      const win = window.__TAURI__?.window?.getCurrentWindow?.();
      const position = win ? await win.outerPosition() : null;
      const scale = win ? await win.scaleFactor() : 1;
      if (position) {
        displayId = await invoke("display_at_point", {
          x: position.x / scale + 20,
          y: position.y / scale + 24,
        });
      }
    } catch (error) {
      console.error(error);
    }
  }
  invoke("show_start", { displayId }).catch(console.error);
});

async function showWifiPanel() {
  if (!invoke) return;
  try {
    await invoke("hide_popover", { label: "volume" }).catch(() => {});
    await invoke("show_popover", { label: "wifi" });
  } catch (error) {
    console.error(error);
  }
}

wifiEl.addEventListener("click", async () => {
  if (!invoke) return;
  invoke("hide_window_preview", { delayMs: 0 }).catch(() => {});
  try {
    const status = await invoke("open_wifi_menu");
    if (status?.opened) return;
  } catch (error) {
    console.error(error);
  }
  await showWifiPanel();
});

wifiEl.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  showWifiPanel();
});

volumeEl.addEventListener("click", () => {
  if (invoke) {
    invoke("hide_window_preview", { delayMs: 0 }).catch(() => {});
    invoke("hide_popover", { label: "wifi" }).catch(() => {});
    invoke("show_popover", { label: "volume" }).catch(console.error);
  }
});

// Right-click on an empty taskbar area opens the taskbar background menu.
const barEl = document.getElementById("bar");
barEl.addEventListener("contextmenu", (event) => {
  if (event.target.closest("button")) return;
  event.preventDefault();
  if (!invoke) return;
  invoke("hide_window_preview", { delayMs: 0 }).catch(() => {});
  invoke("show_taskbar_menu", {
    request: { displayId: taskbarRole.displayId, anchorX: event.clientX },
  }).catch(console.error);
});

// Another bar (or this one) changed the pinned apps: refresh.
if (window.__TAURI__?.event?.listen) {
  window.__TAURI__.event
    .listen("pinned-changed", () => loadPinnedApps())
    .catch(console.error);
  window.__TAURI__.event
    .listen("settings-changed", (event) => applySettings(event.payload))
    .catch(console.error);
}

let lastLiftTrusted = null;

async function liftWindows() {
  if (!invoke) return;
  try {
    const status = await invoke("lift_windows");
    const trusted = Boolean(status?.trusted);
    if (trusted !== lastLiftTrusted) {
      lastLiftTrusted = trusted;
      liftWarningEl?.classList.toggle("hidden", trusted);
    }
  } catch (error) {
    console.error(error);
  }
}

liftWarningEl?.addEventListener("click", () => {
  if (invoke) invoke("open_accessibility_settings").catch(console.error);
});

renderPinned();
renderClock();
setInterval(renderClock, 1000);
loadTaskbarRole().then(() => {
  loadPinnedApps();
  loadSettings();
  setInterval(loadWindows, 1000);
  if (taskbarRole.primary) {
    liftWindows();
    setInterval(liftWindows, 2000);
  }
});
