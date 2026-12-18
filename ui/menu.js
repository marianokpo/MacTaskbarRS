// Taskbar context menus: app menu (window actions + pin/unpin) and the
// background taskbar menu. Items and window context come from Rust.

const invoke = window.__TAURI__?.core?.invoke;
const listen = window.__TAURI__?.event?.listen;

const headerEl = document.getElementById("header");
const headerIconEl = document.getElementById("header-icon");
const headerTitleEl = document.getElementById("header-title");
const itemsEl = document.getElementById("items");
let context = null;

// Stroke icons (24x24 viewBox) rendered at 16 px.
const ICONS = {
  minimize: '<path d="M5 12h14"/>',
  maximize: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  restore:
    '<rect x="3" y="8" width="13" height="13" rx="2"/><path d="M8 8V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  unpin:
    '<path d="M12 17v5"/><path d="M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89"/><path d="m2 2 20 20"/><path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11"/>',
  end: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>',
  open: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  window: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>',
  folder:
    '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  desktop:
    '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  settings:
    '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  reset:
    '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  sliders:
    '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
};

function iconNode(name) {
  if (!name || !ICONS[name]) return null;
  const span = document.createElement("span");
  span.className = "item-icon";
  span.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
  return span;
}

function renderHeader(payload) {
  headerIconEl.innerHTML = "";
  if (!payload?.app) {
    headerEl.classList.add("hidden");
    return;
  }
  headerEl.classList.remove("hidden");
  headerTitleEl.textContent = payload.app;
  headerTitleEl.title = payload.app;
  if (payload.icon) {
    const img = document.createElement("img");
    img.src = payload.icon;
    img.alt = "";
    img.draggable = false;
    img.addEventListener("error", () => {
      img.remove();
      headerIconEl.textContent = payload.app.trim().charAt(0).toUpperCase();
    });
    headerIconEl.appendChild(img);
  } else {
    headerIconEl.textContent = payload.app.trim().charAt(0).toUpperCase();
  }
}

async function hideMenu() {
  if (invoke) await invoke("hide_window_menu").catch(() => {});
}

async function runAction(item) {
  if (!context || !invoke) return;
  const { app, bundleId, path, pinId, pids, windows = [] } = context;
  const call = (cmd, args) => invoke(cmd, args).catch(console.error);
  const closeWindow = (win) =>
    call("close_window", { pid: win.pid, title: win.title, x: win.x, y: win.y });
  const minimizeWindow = (win, minimized) =>
    call("set_window_minimized", {
      pid: win.pid,
      title: win.title,
      x: win.x,
      y: win.y,
      minimized,
      bundleId: bundleId || null,
      app,
    });
  const maximizeWindow = (win) =>
    call("toggle_maximize_window", {
      pid: win.pid,
      title: win.title,
      x: win.x,
      y: win.y,
    });
  const activateWindow = (win) =>
    call("activate_window", {
      pid: win.pid,
      bundleId: bundleId || null,
      app,
      title: win.title,
      x: win.x,
      y: win.y,
    });

  switch (item.id) {
    case "activate-window": {
      const win = windows[item.windowIndex];
      if (win) await activateWindow(win);
      break;
    }
    case "toggle-minimize": {
      const win = windows[0];
      if (win) await minimizeWindow(win, !win.minimized);
      break;
    }
    case "toggle-maximize": {
      const win = windows[0];
      if (win) await maximizeWindow(win);
      break;
    }
    case "close-window": {
      const win = windows[0];
      if (win) await closeWindow(win);
      break;
    }
    case "minimize-all":
      await Promise.all(windows.map((win) => minimizeWindow(win, true)));
      break;
    case "maximize-all":
      for (const win of windows) {
        if (!win.maximized) await maximizeWindow(win);
      }
      break;
    case "close-all":
      await Promise.all(windows.map((win) => closeWindow(win)));
      break;
    case "activate-app": {
      const win = windows[0];
      if (win) await activateWindow(win);
      else await call("activate_app", { app, bundleId: bundleId || null });
      break;
    }
    case "open-explorer":
      await call("show_explorer");
      break;
    case "pin-app":
      await call("pin_app", {
        appInfo: { name: app, path: path || "", bundleId: bundleId || "" },
      });
      break;
    case "unpin-app":
      await call("unpin_app", { id: pinId || bundleId || path || "" });
      break;
    case "force-quit":
      await call("force_quit_app", { pids: pids || [], app });
      break;
    case "show-desktop":
      await call("minimize_all_windows");
      break;
    case "open-activity":
      await call("open_path", {
        path: "/System/Applications/Utilities/Activity Monitor.app",
      });
      break;
    case "open-settings":
      await call("open_path", {
        path: "x-apple.systempreferences:com.apple.preference.general",
      });
      break;
    case "reset-pinned":
      await call("reset_pinned_apps");
      break;
    case "open-taskbar-settings":
      await call("show_taskbar_settings", {
        request: {
          displayId: context.displayId ?? null,
          anchorX: Number(context.anchorX) || 0,
        },
      });
      break;
    case "toggle-lock":
      await call("toggle_taskbar_lock");
      break;
    default:
      break;
  }
  await hideMenu();
}

function render(payload) {
  context = payload;
  renderHeader(payload);
  itemsEl.innerHTML = "";
  for (const item of payload?.items || []) {
    if (item.separatorBefore) {
      const sep = document.createElement("div");
      sep.className = "sep";
      itemsEl.appendChild(sep);
    }
    if (item.section) {
      const section = document.createElement("div");
      section.className = "item section";
      section.textContent = item.label;
      itemsEl.appendChild(section);
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className =
      "item" +
      (item.danger ? " danger" : "") +
      (item.checked ? " checked" : "") +
      (item.windowIndex != null ? " window-item" : "");
    button.title = item.label;
    const icon = iconNode(item.checked ? "check" : item.icon);
    const label = document.createElement("span");
    label.className = "item-label";
    label.textContent = item.label;
    if (icon) button.appendChild(icon);
    button.appendChild(label);
    button.disabled = Boolean(item.disabled);
    button.addEventListener("click", () => {
      runAction(item);
    });
    itemsEl.appendChild(button);
  }
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") hideMenu();
});

if (listen) {
  listen("window-menu-data", (event) => render(event.payload)).catch(console.error);
}
// The menu window is created on first use: events emitted before its page
// finishes loading are not queued, so fetch the latest payload once ready.
if (invoke) {
  invoke("get_menu_state")
    .then((payload) => {
      if (payload && !context) render(payload);
    })
    .catch(console.error);
}
