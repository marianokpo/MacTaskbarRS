// Taskbar customization panel: every change is saved immediately by Rust.

const invoke = window.__TAURI__?.core?.invoke;
const listen = window.__TAURI__?.event?.listen;

const ACCENTS = {
  blue: "#4cc2ff",
  green: "#3ddc97",
  purple: "#b18cff",
  orange: "#ffa657",
  pink: "#ff7ab6",
};

const accentButtons = [...document.querySelectorAll(".swatch")];
const opacityInput = document.getElementById("opacity");
const opacityValue = document.getElementById("opacity-value");
const lockInput = document.getElementById("lock-taskbar");
const windowlessInput = document.getElementById("show-windowless");
const previewsInput = document.getElementById("previews-enabled");
const previewDelayInput = document.getElementById("preview-delay");
const previewDelayValue = document.getElementById("preview-delay-value");
const previewDelayRow = document.getElementById("preview-delay-row");
const showDateInput = document.getElementById("show-date");
const showSecondsInput = document.getElementById("show-seconds");
const explorerRestoreInput = document.getElementById("explorer-restore");
const resetButton = document.getElementById("reset");
const doneButton = document.getElementById("done");
const closeButton = document.getElementById("close");

let settings = null;
let saveTimer = null;
let pendingSave = false;

function flashSaved() {
  if (!doneButton) return;
  doneButton.textContent = "Guardado ✓";
  clearTimeout(flashSaved.timer);
  flashSaved.timer = setTimeout(() => {
    doneButton.textContent = "Listo";
  }, 900);
}

function selectedAccent() {
  const active = accentButtons.find((button) => button.classList.contains("selected"));
  return active?.dataset.accent || "blue";
}

function applyControls() {
  if (!settings) return;
  const accent = ACCENTS[settings.accent] ? settings.accent : "blue";
  document.documentElement.style.setProperty("--accent", ACCENTS[accent]);
  for (const button of accentButtons) {
    button.classList.toggle("selected", button.dataset.accent === accent);
  }
  const opacityPercent = Math.round((Number(settings.barOpacity ?? 0.92)) * 100);
  opacityInput.value = String(opacityPercent);
  opacityValue.textContent = `${opacityPercent} %`;
  lockInput.checked = Boolean(settings.lockTaskbar);
  windowlessInput.checked = Boolean(settings.showWindowlessApps);
  previewsInput.checked = Boolean(settings.previewsEnabled);
  const delay = Number(settings.previewDelayMs ?? 200);
  previewDelayInput.value = String(delay);
  previewDelayValue.textContent = `${delay} ms`;
  previewDelayInput.disabled = !settings.previewsEnabled;
  previewDelayRow.classList.toggle("disabled", !settings.previewsEnabled);
  showDateInput.checked = Boolean(settings.showDate);
  showSecondsInput.checked = Boolean(settings.showSeconds);
  explorerRestoreInput.checked = Boolean(settings.explorerRestoreSession);
}

function collectSettings() {
  return {
    ...settings,
    accent: selectedAccent(),
    barOpacity: Number(opacityInput.value) / 100,
    lockTaskbar: lockInput.checked,
    showWindowlessApps: windowlessInput.checked,
    previewsEnabled: previewsInput.checked,
    previewDelayMs: Number(previewDelayInput.value),
    showDate: showDateInput.checked,
    showSeconds: showSecondsInput.checked,
    explorerRestoreSession: explorerRestoreInput.checked,
  };
}

function scheduleSave() {
  if (!settings) return;
  settings = collectSettings();
  previewDelayInput.disabled = !settings.previewsEnabled;
  previewDelayRow.classList.toggle("disabled", !settings.previewsEnabled);
  pendingSave = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    pendingSave = false;
    if (!invoke || !settings) return;
    try {
      const saved = await invoke("update_settings", { settings });
      if (saved) settings = saved;
      flashSaved();
    } catch (error) {
      console.error(error);
    }
  }, 110);
}

function bindInputs() {
  for (const button of accentButtons) {
    button.addEventListener("click", () => {
      for (const other of accentButtons) other.classList.remove("selected");
      button.classList.add("selected");
      settings.accent = button.dataset.accent;
      document.documentElement.style.setProperty("--accent", ACCENTS[settings.accent]);
      scheduleSave();
    });
  }
  opacityInput.addEventListener("input", () => {
    opacityValue.textContent = `${opacityInput.value} %`;
    scheduleSave();
  });
  previewDelayInput.addEventListener("input", () => {
    previewDelayValue.textContent = `${previewDelayInput.value} ms`;
    scheduleSave();
  });
  for (const input of [
    lockInput,
    windowlessInput,
    previewsInput,
    showDateInput,
    showSecondsInput,
    explorerRestoreInput,
  ]) {
    input.addEventListener("change", () => scheduleSave());
  }
  resetButton.addEventListener("click", async () => {
    if (!invoke) return;
    try {
      const saved = await invoke("reset_settings");
      if (saved) {
        settings = saved;
        applyControls();
        flashSaved();
      }
    } catch (error) {
      console.error(error);
    }
  });
  doneButton.addEventListener("click", hide);
  closeButton.addEventListener("click", hide);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hide();
  });
}

async function hide() {
  clearTimeout(saveTimer);
  if (invoke) {
    if (pendingSave && settings) {
      pendingSave = false;
      await invoke("update_settings", { settings }).catch(console.error);
    }
    await invoke("hide_taskbar_settings").catch(console.error);
  }
}

function setSettings(next) {
  if (!next) return;
  settings = { ...next };
  applyControls();
}

async function init() {
  bindInputs();
  if (listen) {
    listen("settings-data", (event) => setSettings(event.payload)).catch(console.error);
    listen("settings-changed", (event) => {
      if (!event.payload) return;
      settings = { ...event.payload };
      // Preserve a range that is being dragged right now.
      if (document.activeElement !== opacityInput && document.activeElement !== previewDelayInput) {
        applyControls();
      } else {
        lockInput.checked = Boolean(settings.lockTaskbar);
        windowlessInput.checked = Boolean(settings.showWindowlessApps);
        previewsInput.checked = Boolean(settings.previewsEnabled);
        showDateInput.checked = Boolean(settings.showDate);
        showSecondsInput.checked = Boolean(settings.showSeconds);
        explorerRestoreInput.checked = Boolean(settings.explorerRestoreSession);
        for (const button of accentButtons) {
          button.classList.toggle("selected", button.dataset.accent === (settings.accent || "blue"));
        }
      }
    }).catch(console.error);
  }
  if (invoke) {
    try {
      setSettings(await invoke("get_settings"));
    } catch (error) {
      console.error(error);
    }
  }
}

init();
