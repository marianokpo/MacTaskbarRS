// Wi-Fi fallback panel: status, saved networks, native menu shortcut and optional password dialog.
// Nearby networks are shown by the native macOS Wi-Fi menu (see `open_wifi_menu` in Rust).

const invoke = window.__TAURI__?.core?.invoke;

const powerEl = document.getElementById("power");
const statusEl = document.getElementById("status");
const refreshEl = document.getElementById("refresh");
const hintEl = document.getElementById("hint");
const emptyEl = document.getElementById("empty");

const connectedSection = document.getElementById("connected-section");
const connectedList = document.getElementById("connected-list");
const knownSection = document.getElementById("known-section");
const knownList = document.getElementById("known-list");

const nativeEl = document.getElementById("native");
const nativeLabelEl = document.getElementById("native-label");
const openEl = document.getElementById("open");
const passwordEl = document.getElementById("password");
const passwordForm = document.getElementById("password-form");
const passwordSsidEl = document.getElementById("password-ssid");
const passwordInput = document.getElementById("password-input");
const passwordErrorEl = document.getElementById("password-error");
const passwordCancelEl = document.getElementById("password-cancel");
const passwordSubmitEl = document.getElementById("password-submit");

const LOCK_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="5" y="10.4" width="14" height="9.6" rx="2.2"/><path d="M8.6 10.4V8a3.4 3.4 0 0 1 6.8 0v2.4"/></svg>';
const CHECK_SVG =
  '<svg class="check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.4" stroke-width="1.7"/><path d="M8.4 12.2l2.4 2.3 4.8-5"/></svg>';

let busy = false;
let connecting = false;
let pendingNetwork = null;
let reloadQueued = false;
let accessibilityMode = false;

// Signal bars and row rendering.
function signalLevel(rssi) {
  if (rssi <= -100) return 0;
  if (rssi >= -55) return 4;
  if (rssi >= -67) return 3;
  if (rssi >= -78) return 2;
  return 1;
}

function makeSignal(rssi) {
  const signal = document.createElement("span");
  signal.className = "signal";
  signal.dataset.level = String(signalLevel(rssi));
  for (let index = 0; index < 4; index += 1) {
    signal.appendChild(document.createElement("i"));
  }
  return signal;
}

function makeRow(network) {
  const row = document.createElement("button");
  row.className = `network${network.connected ? " connected" : ""}`;
  row.title = network.connected
    ? `${network.ssid} (conectada)`
    : `Conectar a ${network.ssid}`;

  const ssid = document.createElement("span");
  ssid.className = "ssid";
  ssid.textContent = network.ssid;

  const badge = document.createElement("span");
  badge.className = "badge";
  if (network.connected) {
    badge.innerHTML = CHECK_SVG;
  } else if (network.secure) {
    badge.innerHTML = LOCK_SVG;
  }

  row.append(makeSignal(network.rssi), ssid, badge);

  if (!network.connected) {
    row.addEventListener("click", () => connectNetwork(network));
  }

  return row;
}

function fill(container, networks) {
  container.replaceChildren();
  for (const network of networks) {
    container.appendChild(makeRow(network));
  }
}

function hideSections() {
  for (const section of [connectedSection, knownSection]) {
    section.classList.add("hidden");
  }
  fill(connectedList, []);
  fill(knownList, []);
}

// State rendering.
function renderOff() {
  powerEl.checked = false;
  statusEl.textContent = "Wi-Fi desactivado";
  hideSections();
  hintEl.classList.add("hidden");
  emptyEl.textContent = "Activá Wi-Fi para ver las redes guardadas.";
  emptyEl.classList.remove("hidden");
}

function renderScan(scan) {
  powerEl.checked = Boolean(scan.power);

  if (!scan.power) {
    renderOff();
    return;
  }

  if (scan.connected) {
    statusEl.textContent = scan.current ? `Conectado a ${scan.current}` : "Conectado";
  } else {
    statusEl.textContent = "Wi-Fi activado, sin conexión";
  }

  const networks = scan.networks || [];
  const connected = networks.filter((network) => network.connected);
  const known = networks.filter((network) => !network.connected);

  fill(connectedList, connected);
  fill(knownList, known);

  connectedSection.classList.toggle("hidden", !connected.length);
  knownSection.classList.toggle("hidden", !known.length);

  if (!networks.length) {
    emptyEl.textContent = "No hay redes guardadas.";
    emptyEl.classList.remove("hidden");
  } else {
    emptyEl.classList.add("hidden");
  }
}

function resetNative() {
  accessibilityMode = false;
  nativeLabelEl.textContent = "Ver redes cercanas…";
  hintEl.classList.add("hidden");
  hintEl.textContent = "";
}

// Loading and applying changes.
async function load() {
  if (!invoke) return;
  if (busy) {
    reloadQueued = true;
    return;
  }

  busy = true;
  refreshEl.classList.add("spinning");
  statusEl.textContent = "Actualizando…";

  try {
    renderScan(await invoke("wifi_scan"));
  } catch (error) {
    statusEl.textContent = String(error);
  } finally {
    busy = false;
    refreshEl.classList.remove("spinning");
    if (reloadQueued) {
      reloadQueued = false;
      load();
    }
  }
}

// Optional password dialog for secure networks not yet saved.
function openPassword(network, message = "") {
  pendingNetwork = network;
  passwordSsidEl.textContent = network.ssid;
  passwordInput.value = "";
  passwordErrorEl.textContent = message;
  passwordEl.classList.remove("hidden");
  setTimeout(() => passwordInput.focus(), 30);
}

function closePassword() {
  pendingNetwork = null;
  passwordEl.classList.add("hidden");
  passwordInput.value = "";
  passwordErrorEl.textContent = "";
}

async function connectTo(network, password, fromDialog) {
  if (!invoke || connecting) return;

  connecting = true;
  statusEl.textContent = `Conectando a ${network.ssid}…`;

  if (fromDialog) {
    passwordSubmitEl.disabled = true;
    passwordErrorEl.textContent = "";
  }

  try {
    await invoke("wifi_connect", { ssid: network.ssid, password });
    if (fromDialog) closePassword();
    statusEl.textContent = `Conectado a ${network.ssid}`;
    setTimeout(load, 1600);
  } catch (error) {
    const message = String(error);
    if (fromDialog) {
      passwordErrorEl.textContent = message;
    } else if (network.secure) {
      openPassword(network, message);
    } else {
      statusEl.textContent = message;
    }
  } finally {
    connecting = false;
    passwordSubmitEl.disabled = false;
  }
}

function connectNetwork(network) {
  if (network.connected || connecting) return;
  if (network.secure && !network.known) {
    openPassword(network);
    return;
  }
  connectTo(network, null, false);
}

function showAccessibilityHint() {
  accessibilityMode = true;
  nativeLabelEl.textContent = "Abrir Accesibilidad…";
  hintEl.textContent =
    "Activá MacTaskbarRS en Accesibilidad para abrir el menú Wi-Fi de macOS.";
  hintEl.classList.remove("hidden");
}

nativeEl.addEventListener("click", async () => {
  if (!invoke) return;

  if (accessibilityMode) {
    try {
      await invoke("open_path", {
        path: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      });
      await invoke("hide_popover", { label: "wifi" });
    } catch (error) {
      console.error(error);
    }
    return;
  }

  try {
    const status = await invoke("open_wifi_menu");
    if (status?.opened) {
      await invoke("hide_popover", { label: "wifi" });
    } else {
      showAccessibilityHint();
    }
  } catch (error) {
    hintEl.textContent = String(error);
    hintEl.classList.remove("hidden");
  }
});

powerEl.addEventListener("change", async () => {
  if (!invoke) return;

  const on = powerEl.checked;
  powerEl.disabled = true;
  statusEl.textContent = on ? "Activando Wi-Fi…" : "Desactivando Wi-Fi…";

  try {
    const status = await invoke("wifi_toggle", { on });
    powerEl.checked = Boolean(status.power);
    if (status.power) {
      setTimeout(load, 700);
    } else {
      renderOff();
    }
  } catch (error) {
    powerEl.checked = !on;
    statusEl.textContent = String(error);
  } finally {
    powerEl.disabled = false;
  }
});

refreshEl.addEventListener("click", load);

passwordForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!pendingNetwork) return;

  const secret = passwordInput.value;
  if (!secret) {
    passwordErrorEl.textContent = "Ingresá la contraseña.";
    passwordInput.focus();
    return;
  }

  connectTo(pendingNetwork, secret, true);
});

passwordCancelEl.addEventListener("click", closePassword);

openEl.addEventListener("click", async () => {
  if (!invoke) return;
  try {
    await invoke("open_path", {
      path: "x-apple.systempreferences:com.apple.wifi-settings-extension",
    });
    await invoke("hide_popover", { label: "wifi" });
  } catch (error) {
    console.error(error);
  }
});

if (window.__TAURI__?.event?.listen) {
  window.__TAURI__.event
    .listen("popover-shown", (event) => {
      if (!event.payload || event.payload === "wifi") load();
    })
    .catch(console.error);
}
window.addEventListener("focus", () => {
  resetNative();
  load();
});

window.addEventListener("blur", () => {
  closePassword();
  if (invoke) invoke("hide_popover", { label: "wifi" }).catch(console.error);
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!passwordEl.classList.contains("hidden")) {
    closePassword();
    return;
  }
  if (invoke) invoke("hide_popover", { label: "wifi" }).catch(console.error);
});

load();
