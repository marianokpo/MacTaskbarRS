// Volume mixer: output/input sliders, mute, per-app gains and 150% boost.
// Audio processing is delegated to the Swift `audio-mixer` helper through Tauri commands.

const invoke = window.__TAURI__?.core?.invoke;

const outputNameEl = document.getElementById("output-name");
const outputSlider = document.getElementById("output-slider");
const outputValueEl = document.getElementById("output-value");
const outputMuteEl = document.getElementById("output-mute");

const inputNameEl = document.getElementById("input-name");
const inputSlider = document.getElementById("input-slider");
const inputValueEl = document.getElementById("input-value");
const inputMuteEl = document.getElementById("input-mute");

const appsEl = document.getElementById("apps");
const appsEmptyEl = document.getElementById("apps-empty");
const settingsEl = document.getElementById("settings");
const boostEl = document.getElementById("boost");
const boostControlEl = document.getElementById("boost-control");
const permissionEl = document.getElementById("permission");
const permissionTextEl = document.getElementById("permission-text");
const permissionAllowEl = document.getElementById("permission-allow");
const permissionSettingsEl = document.getElementById("permission-settings");
const footerNoteEl = document.querySelector(".footer-note");
const defaultNote = footerNoteEl ? footerNoteEl.textContent : "";

const SPEAKER_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4z"/><path d="M16 9a4.5 4.5 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/></svg>';

const STORAGE_KEY = "mactaskbar.volume.appGains";

let outputIcons = {};
let audioApps = [];
let appGains = {};
let appLastGain = {};
let appRefs = new Map();
let permission = "unknown";
let permissionPending = false;
let boostEnabled = false;
let appsTimer = null;
let outputTimer = null;
let inputTimer = null;
let masterTimer = null;
let appSendTimers = new Map();
let currentOutputLevel = 60;
let currentInputLevel = 60;
let currentOutputMuted = false;
let currentInputMuted = false;

function loadGains() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveGains() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(appGains));
  } catch {
    /* sin persistencia */
  }
}

appGains = loadGains();
for (const [key, value] of Object.entries(appGains)) {
  if (Number(value) > 0) appLastGain[key] = Number(value);
}

// The 150 % boost switch is remembered between runs too.
const BOOST_STORAGE_KEY = "mactaskbar.volume.boost";
try {
  boostEnabled = localStorage.getItem(BOOST_STORAGE_KEY) === "1";
} catch {
  boostEnabled = false;
}
boostEl.checked = boostEnabled;
boostControlEl.classList.toggle("on", boostEnabled);

function appKey(app) {
  return app.bundle || app.path || app.name || "app";
}

function maxGain() {
  return boostEnabled ? 1.5 : 1.0;
}

function effectiveGain(key) {
  const gain = Number(appGains[key] ?? 1);
  return Math.min(Math.max(Number.isFinite(gain) ? gain : 1, 0), maxGain());
}

function masterBoost() {
  return boostEnabled && currentOutputLevel > 100 ? currentOutputLevel / 100 : 1.0;
}

function updateTrack(slider, value, max, boosted) {
  const percent = Math.min(100, Math.max(0, (value / max) * 100));
  const tick = boosted ? (100 / max) * 100 : 100;
  const wrap = slider.closest(".slider-wrap");
  if (wrap) {
    wrap.style.setProperty("--tick", `${tick}%`);
    wrap.classList.toggle("boosted", boosted);
  }

  let gradient;
  if (boosted && percent > tick) {
    gradient = `linear-gradient(to right, var(--accent) 0%, var(--accent) ${tick}%, #ffb340 ${tick}%, #ffb340 ${percent}%, rgba(255,255,255,.18) ${percent}%, rgba(255,255,255,.18) 100%)`;
  } else {
    gradient = `linear-gradient(to right, var(--accent) 0%, var(--accent) ${percent}%, rgba(255,255,255,.18) ${percent}%, rgba(255,255,255,.18) 100%)`;
  }
  slider.style.setProperty("--track", gradient);
}

function updateOutputMute(muted) {
  currentOutputMuted = muted;
  outputMuteEl.classList.toggle("muted", muted);
  outputMuteEl.title = muted ? "Activar sonido" : "Silenciar";
  outputMuteEl.setAttribute("aria-label", outputMuteEl.title);
}

function updateInputMute(muted) {
  currentInputMuted = muted;
  inputMuteEl.classList.toggle("muted", muted);
  inputMuteEl.title = muted ? "Activar micrófono" : "Silenciar micrófono";
  inputMuteEl.setAttribute("aria-label", inputMuteEl.title);
}

function renderOutput() {
  const max = boostEnabled ? 150 : 100;
  const value = Math.min(currentOutputLevel, max);
  outputSlider.max = String(max);
  outputSlider.value = String(value);
  updateTrack(outputSlider, value, max, boostEnabled);
  outputValueEl.textContent = `${Math.round(value)}%`;
  updateOutputMute(currentOutputMuted);
}

function renderInput() {
  inputSlider.value = String(currentInputLevel);
  updateTrack(inputSlider, currentInputLevel, 100, false);
  inputValueEl.textContent = `${Math.round(currentInputLevel)}%`;
  updateInputMute(currentInputMuted);
}

function applyState(state) {
  currentOutputLevel = Number(state.output_level ?? 50);
  currentOutputMuted = Boolean(state.output_muted);
  currentInputLevel = Number(state.input_level ?? 50);
  currentInputMuted = Boolean(state.input_muted);

  outputNameEl.textContent = state.output_name || "Salida del sistema";
  inputNameEl.textContent = state.input_name || "Micrófono del sistema";
  renderOutput();
  renderInput();
}

async function loadState() {
  if (!invoke) return;
  try {
    applyState(await invoke("get_audio_state"));
  } catch (error) {
    console.error(error);
  }
}

function showPermission(message) {
  if (message) permissionTextEl.textContent = message;
  permissionEl.classList.remove("hidden");
}

function hidePermission() {
  permissionEl.classList.add("hidden");
}

async function ensureAudioPermission() {
  if (permission === "granted") return true;
  if (permissionPending) return false;

  permissionPending = true;
  showPermission("Solicitando permiso de audio del sistema…");

  try {
    const result = await invoke("audio_request_permission");
    permission = result?.permission || (result?.ok ? "granted" : "unknown");
    if (permission === "granted") {
      hidePermission();
      return true;
    }
    showPermission(
      permission === "denied"
        ? "Permiso denegado. Activalo en Ajustes > Privacidad y seguridad."
        : "No se pudo activar el permiso de audio."
    );
    return false;
  } catch (error) {
    showPermission(String(error));
    return false;
  } finally {
    permissionPending = false;
  }
}

function sendMaster() {
  if (!invoke) return;
  clearTimeout(masterTimer);
  masterTimer = setTimeout(() => {
    invoke("audio_set_master", { boost: masterBoost() }).catch(console.error);
  }, 60);
}

function sendAppGainNow(ref, gain) {
  if (!invoke || !ref?.app) return;
  invoke("audio_set_app", {
    key: ref.key,
    pid: ref.app.pid,
    gain,
  })
    .then((result) => {
      if (result && result.ok === false) {
        if (result.permission && result.permission !== "granted") {
          permission = result.permission;
          showPermission("Permiso de audio necesario para aplicar el volumen por app.");
        }
      }
    })
    .catch(console.error);
}

function sendAppGain(app, immediate = false) {
  const key = appKey(app);
  const gain = effectiveGain(key);
  if (gain === 1 && masterBoost() === 1) {
    // No tap is needed at 100%; if one existed, the engine tears it down.
  }
  if (permission !== "granted" && gain !== 1) return;

  const ref = appRefs.get(key);
  if (!ref) return;

  if (immediate) {
    clearTimeout(appSendTimers.get(key));
    sendAppGainNow(ref, gain);
  } else {
    clearTimeout(appSendTimers.get(key));
    appSendTimers.set(
      key,
      setTimeout(() => sendAppGainNow(ref, effectiveGain(key)), 100)
    );
  }
}

function sendAllAppGains() {
  for (const app of audioApps) sendAppGain(app);
}

function updateAppRow(ref, gain) {
  const max = boostEnabled ? 1.5 : 1.0;
  const value = Math.min(gain, max);
  const percent = Math.round(value * 100);
  ref.gain = gain;
  ref.slider.max = String(Math.round(max * 100));
  ref.slider.value = String(percent);
  updateTrack(ref.slider, percent, Math.round(max * 100), boostEnabled);
  ref.percent.textContent = `${percent}%`;
  ref.percent.classList.toggle("hot", value > 1);
  ref.mute.classList.toggle("muted", value === 0);
  ref.mute.title = value === 0 ? "Activar audio de la app" : "Silenciar app";
}

function commitAppGain(ref, gain) {
  const key = ref.key;
  appGains[key] = gain;
  if (gain > 0) appLastGain[key] = gain;
  saveGains();

  clearTimeout(appSendTimers.get(key));
  appSendTimers.set(
    key,
    setTimeout(async () => {
      if (gain !== 1 || masterBoost() !== 1) {
        if (!(await ensureAudioPermission())) {
          appGains[key] = 1;
          updateAppRow(ref, 1);
          saveGains();
          return;
        }
      }
      sendAppGainNow(ref, effectiveGain(key));
    }, 180)
  );
}

function appIcon(app) {
  const src = outputIcons[app.path];
  if (src) {
    const img = document.createElement("img");
    img.className = "app-icon";
    img.src = src;
    img.alt = "";
    img.draggable = false;
    return img;
  }
  const letter = document.createElement("span");
  letter.className = "app-icon letter";
  letter.textContent = (app.name || "?").trim().charAt(0).toUpperCase();
  return letter;
}

function renderApps(list) {
  audioApps = list;
  appRefs.clear();
  appsEl.replaceChildren();

  if (!list.length) {
    appsEmptyEl.classList.remove("hidden");
    return;
  }

  appsEmptyEl.classList.add("hidden");

  for (const app of list) {
    const key = appKey(app);
    const gain = effectiveGain(key);
    const isPlaying = Boolean(app.playing);

    const row = document.createElement("div");
    row.className = `app-row${isPlaying ? "" : " idle"}`;

    const mute = document.createElement("button");
    mute.className = "mute-btn small";
    mute.title = gain === 0 ? "Activar audio de la app" : "Silenciar app";
    mute.innerHTML = SPEAKER_SVG;

    const nameLine = document.createElement("div");
    nameLine.className = "app-name-line";
    const name = document.createElement("span");
    name.className = "app-name";
    name.textContent = app.name || "Aplicación";
    nameLine.appendChild(name);
    if (isPlaying) {
      const playing = document.createElement("span");
      playing.className = "playing";
      playing.innerHTML = "<i></i><i></i><i></i>";
      nameLine.appendChild(playing);
    }

    const sliderRow = document.createElement("div");
    sliderRow.className = "slider-row";
    const sliderWrap = document.createElement("div");
    sliderWrap.className = "slider-wrap";
    const slider = document.createElement("input");
    slider.type = "range";
    slider.className = "slider";
    slider.min = "0";
    slider.max = "100";
    slider.value = String(Math.round(gain * 100));
    sliderWrap.append(slider);
    const tick = document.createElement("span");
    tick.className = "tick";
    tick.setAttribute("aria-hidden", "true");
    sliderWrap.append(tick);

    const percent = document.createElement("span");
    percent.className = "percent";
    percent.textContent = `${Math.round(gain * 100)}%`;
    percent.classList.toggle("hot", gain > 1);
    sliderRow.append(sliderWrap, percent);

    const info = document.createElement("div");
    info.className = "app-info";
    info.append(nameLine, sliderRow);

    row.append(mute, appIcon(app), info);
    appsEl.appendChild(row);

    const ref = { app, row, slider, percent, mute, key, gain };
    appRefs.set(key, ref);
    updateAppRow(ref, gain);

    slider.addEventListener("input", () => {
      const value = Number(slider.value) / 100;
      appGains[key] = value;
      if (value > 0) appLastGain[key] = value;
      updateAppRow(ref, value);
      commitAppGain(ref, value);
    });

    mute.addEventListener("click", () => {
      const current = effectiveGain(key);
      const next = current === 0 ? appLastGain[key] || 1 : 0;
      appGains[key] = next;
      updateAppRow(ref, next);
      commitAppGain(ref, next);
    });
  }
}

async function loadApps() {
  if (!invoke) return;
  try {
    const list = await invoke("list_audio_apps");
    const key = JSON.stringify(list);
    if (key === JSON.stringify(audioApps) && appRefs.size === list.length) {
      // Keep updating active taps in case the app just started playing.
      for (const app of list) {
        const gain = effectiveGain(appKey(app));
        if (gain !== 1 || masterBoost() > 1) sendAppGain(app);
      }
      return;
    }
    renderApps(list);
    for (const app of list) {
      const gain = effectiveGain(appKey(app));
      if (gain !== 1 || masterBoost() > 1) sendAppGain(app);
    }
  } catch (error) {
    console.error(error);
  }
}

async function loadIcons() {
  try {
    const response = await fetch("app-icons.json");
    if (response.ok) outputIcons = await response.json();
  } catch (error) {
    console.error(error);
  }
}

async function loadAudioStatus() {
  if (!invoke) return;
  try {
    const status = await invoke("audio_status");
    permission = status?.permission || "unknown";
  } catch (error) {
    console.error(error);
  }
}

function startAppsPolling() {
  if (appsTimer) return;
  loadApps();
  appsTimer = setInterval(loadApps, 2000);
}

function stopAppsPolling() {
  if (!appsTimer) return;
  clearInterval(appsTimer);
  appsTimer = null;
}

let loadInFlight = false;

async function load() {
  if (loadInFlight) return;
  loadInFlight = true;
  try {
    await loadState();
    await loadAudioStatus();
    startAppsPolling();
  } finally {
    loadInFlight = false;
  }
}

boostEl.addEventListener("change", async () => {
  const enabled = boostEl.checked;
  if (enabled && !(await ensureAudioPermission())) {
    boostEl.checked = false;
    return;
  }

  boostEnabled = enabled;
  try {
    localStorage.setItem(BOOST_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    /* ignore storage errors */
  }
  boostControlEl.classList.toggle("on", enabled);

  if (!enabled && currentOutputLevel > 100) {
    currentOutputLevel = 100;
    if (invoke) invoke("set_volume", { level: 100 }).catch(console.error);
  }

  renderOutput();
  renderApps(audioApps);
  sendMaster();
  sendAllAppGains();
});

outputSlider.addEventListener("input", () => {
  currentOutputLevel = Number(outputSlider.value);
  renderOutput();
  clearTimeout(outputTimer);
  outputTimer = setTimeout(async () => {
    if (currentOutputLevel > 100 && !(await ensureAudioPermission())) {
      currentOutputLevel = 100;
      renderOutput();
      if (invoke) invoke("set_volume", { level: 100 }).catch(console.error);
      sendMaster();
      return;
    }
    if (invoke) {
      invoke("set_volume", { level: Math.min(currentOutputLevel, 100) }).catch(
        console.error
      );
    }
    sendMaster();
    if (boostEnabled) sendAllAppGains();
  }, 100);
});

inputSlider.addEventListener("input", () => {
  currentInputLevel = Number(inputSlider.value);
  renderInput();
  clearTimeout(inputTimer);
  inputTimer = setTimeout(() => {
    if (invoke) invoke("set_input_volume", { level: currentInputLevel }).catch(console.error);
  }, 80);
});

outputMuteEl.addEventListener("click", async () => {
  if (!invoke) return;
  try {
    const state = await invoke("toggle_mute");
    currentOutputLevel = Number(state.level ?? currentOutputLevel);
    renderOutput();
    updateOutputMute(Boolean(state.muted));
  } catch (error) {
    console.error(error);
  }
});

inputMuteEl.addEventListener("click", async () => {
  if (!invoke) return;
  try {
    const state = await invoke("toggle_input_mute");
    currentInputLevel = Number(state.level ?? currentInputLevel);
    renderInput();
    updateInputMute(Boolean(state.muted));
  } catch (error) {
    console.error(error);
  }
});

settingsEl.addEventListener("click", async () => {
  if (!invoke) return;
  try {
    await invoke("open_path", {
      path: "x-apple.systempreferences:com.apple.Sound-Settings.extension",
    });
    await invoke("hide_popover", { label: "volume" });
  } catch (error) {
    console.error(error);
  }
});

permissionAllowEl.addEventListener("click", async () => {
  const granted = await ensureAudioPermission();
  if (granted) {
    hidePermission();
    sendMaster();
    sendAllAppGains();
  }
});

permissionSettingsEl.addEventListener("click", async () => {
  if (!invoke) return;
  try {
    await invoke("open_path", {
      path: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    });
    await invoke("hide_popover", { label: "volume" });
  } catch (error) {
    console.error(error);
  }
});

window.addEventListener("focus", load);
if (window.__TAURI__?.event?.listen) {
  window.__TAURI__.event
    .listen("popover-shown", (event) => {
      if (!event.payload || event.payload === "volume") load();
    })
    .catch(console.error);
}

window.addEventListener("blur", () => {
  stopAppsPolling();
  if (invoke) invoke("hide_popover", { label: "volume" }).catch(console.error);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && invoke) {
    invoke("hide_popover", { label: "volume" }).catch(console.error);
  }
});

loadIcons();
load();
