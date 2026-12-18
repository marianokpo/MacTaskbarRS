// Renders the Dock-style window previews emitted by the Rust backend.

const invoke = window.__TAURI__?.core?.invoke;
const listen = window.__TAURI__?.event?.listen;

const panelEl = document.getElementById("panel");
const cardsEl = document.getElementById("cards");
const permissionEl = document.getElementById("permission");
const permissionBtn = document.getElementById("permission-btn");

function iconNode(app, icon, big = false) {
  const el = document.createElement("span");
  el.className = big ? "big-icon" : "card-icon";
  if (icon) {
    const img = document.createElement("img");
    img.src = icon;
    img.alt = "";
    img.draggable = false;
    img.addEventListener("error", () => {
      img.remove();
      el.textContent = (app || "?").trim().charAt(0).toUpperCase();
    });
    el.appendChild(img);
  } else {
    el.textContent = (app || "?").trim().charAt(0).toUpperCase();
  }
  return el;
}

function hideSoon(delayMs = 0) {
  if (invoke) invoke("hide_window_preview", { delayMs }).catch(console.error);
}

function render(payload) {
  cardsEl.innerHTML = "";
  const app = payload?.app || "";
  const icon = payload?.icon || null;
  const bundleId = payload?.bundle_id || null;
  const windows = payload?.windows || [];

  for (const win of windows) {
    const card = document.createElement("div");
    card.className = "card";

    const head = document.createElement("div");
    head.className = "card-head";
    const title = document.createElement("span");
    title.className = "card-title";
    title.textContent = win.title || app;
    title.title = win.title || app;
    head.append(iconNode(app, icon), title);

    const thumb = document.createElement("div");
    thumb.className = "card-thumb";
    if (win.thumb) {
      const img = document.createElement("img");
      img.src = win.thumb;
      img.alt = "";
      img.draggable = false;
      thumb.appendChild(img);
    } else {
      const fallback = document.createElement("div");
      fallback.className = "thumb-fallback";
      fallback.appendChild(iconNode(app, icon, true));
      const label = document.createElement("span");
      label.textContent = win.minimized ? "Ventana minimizada" : "Sin miniatura disponible";
      fallback.appendChild(label);
      thumb.appendChild(fallback);
    }
    if (win.minimized) {
      const badge = document.createElement("span");
      badge.className = "min-badge";
      badge.textContent = "Minimizada";
      thumb.appendChild(badge);
    }

    const actions = document.createElement("div");
    actions.className = "card-actions";
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "pill-btn";
    toggleBtn.textContent = win.minimized ? "Restaurar" : "Minimizar";
    toggleBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!invoke) return;
      invoke("set_window_minimized", {
        pid: win.pid,
        title: win.title,
        x: win.x,
        y: win.y,
        minimized: !win.minimized,
        bundleId,
        app,
      })
        .catch(console.error)
        .finally(() => hideSoon(0));
    });
    const maxBtn = document.createElement("button");
    maxBtn.type = "button";
    maxBtn.className = "pill-btn";
    maxBtn.textContent = win.maximized ? "Rest. tamaño" : "Maximizar";
    maxBtn.title = win.maximized ? "Restaurar tamaño anterior" : "Maximizar sobre la barra";
    maxBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!invoke) return;
      invoke("toggle_maximize_window", {
        pid: win.pid,
        title: win.title,
        x: win.x,
        y: win.y,
      })
        .catch(console.error)
        .finally(() => hideSoon(0));
    });
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "pill-btn ghost";
    closeBtn.textContent = "Cerrar";
    closeBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!invoke) return;
      invoke("close_window", { pid: win.pid, title: win.title, x: win.x, y: win.y })
        .catch(console.error)
        .finally(() => hideSoon(0));
    });
    actions.append(toggleBtn, maxBtn, closeBtn);

    card.addEventListener("click", () => {
      if (!invoke) return;
      invoke("activate_window", {
        pid: win.pid,
        bundleId,
        app,
        title: win.title,
        x: win.x,
        y: win.y,
      })
        .catch(console.error)
        .finally(() => hideSoon(0));
    });

    card.append(head, thumb, actions);
    cardsEl.appendChild(card);
  }

  const missingThumbs = windows.some((win) => !win.thumb);
  permissionEl.classList.toggle("hidden", Boolean(payload?.permission) || !missingThumbs);
  panelEl.classList.remove("hidden");
}

permissionBtn.addEventListener("click", () => {
  if (invoke) invoke("open_screen_recording_settings").catch(console.error);
});

if (listen) {
  listen("preview-data", (event) => render(event.payload)).catch(console.error);
}
// Lazy preview window: fetch the pending payload in case the event fired before
// this page finished loading.
if (invoke) {
  invoke("get_preview_state")
    .then((payload) => {
      if (payload) render(payload);
    })
    .catch(console.error);
}
