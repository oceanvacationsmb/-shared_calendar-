const API_BASE_URL = "https://shared-calendar-api.onrender.com";
const STORAGE_KEY = "ocean_settings_admin_key";

const settingsAdminKey = document.getElementById("settingsAdminKey");
const rememberAdminKey = document.getElementById("rememberAdminKey");
const locksClientId = document.getElementById("locksClientId");
const locksClientSecret = document.getElementById("locksClientSecret");
const saveLocksBtn = document.getElementById("saveLocksBtn");
const checkLocksBtn = document.getElementById("checkLocksBtn");
const locksStatusBox = document.getElementById("locksStatusBox");
const gapsClientId = document.getElementById("gapsClientId");
const gapsClientSecret = document.getElementById("gapsClientSecret");
const loadBtn = document.getElementById("loadBtn");
const saveBtn = document.getElementById("saveBtn");
const statusBox = document.getElementById("statusBox");

const savedAdminKey = localStorage.getItem(STORAGE_KEY) || "";

if (savedAdminKey) {
  settingsAdminKey.value = savedAdminKey;
  rememberAdminKey.checked = true;
}

rememberAdminKey.addEventListener("change", () => {
  if (rememberAdminKey.checked && settingsAdminKey.value.trim()) {
    localStorage.setItem(STORAGE_KEY, settingsAdminKey.value.trim());
  } else {
    localStorage.removeItem(STORAGE_KEY);
  }
});

settingsAdminKey.addEventListener("input", () => {
  if (rememberAdminKey.checked) {
    localStorage.setItem(STORAGE_KEY, settingsAdminKey.value.trim());
  }
});

loadBtn.addEventListener("click", loadCurrentSettings);
saveBtn.addEventListener("click", saveSettings);
saveLocksBtn.addEventListener("click", saveLocksSettings);
checkLocksBtn.addEventListener("click", checkLocksSettings);
let locksDeployTimer, locksDeployChecks = 0;

function locksStatus(message, error = false) {
  locksStatusBox.textContent = message;
  locksStatusBox.className = `status-box ${error ? 'error' : 'ok'}`;
}

async function checkLocksSettings() {
  if (!requireAdminKey()) return;
  checkLocksBtn.disabled = true;
  try {
    const response = await fetch(`${API_BASE_URL}/api/settings/locks-env`, { headers: adminHeaders(), cache: 'no-store' });
    const data = await parseJsonResponse(response);
    if (data.deploying) {
      locksStatus('Guesty credentials saved. Ocean Pricing backend deployment is running.');
      saveLocksBtn.disabled = true;
    } else if (data.deployStatus === 'live') {
      locksStatus('Ocean Pricing backend is live with the updated Guesty credentials.');
      saveLocksBtn.disabled = false;
    } else if (data.deployStatus) {
      locksStatus(`Backend deployment ended: ${data.deployStatus}. Activation is not confirmed.`, true);
      saveLocksBtn.disabled = false;
    } else {
      locksStatus('Ocean Pricing backend connected. Guesty credentials update here; Gaps credentials stay separate.');
      saveLocksBtn.disabled = false;
    }
    clearTimeout(locksDeployTimer);
    if (data.deploying && locksDeployChecks++ < 40) locksDeployTimer = setTimeout(checkLocksSettings, 15000);
  } catch (error) {
    locksStatus(error.message || 'Could not check backend connection.', true);
  } finally { checkLocksBtn.disabled = false; }
}

async function saveLocksSettings() {
  if (!requireAdminKey()) return;
  const body = { GUESTY_CLIENT_ID: locksClientId.value.trim(), GUESTY_CLIENT_SECRET: locksClientSecret.value.trim() };
  if (!body.GUESTY_CLIENT_ID || !body.GUESTY_CLIENT_SECRET) return locksStatus('Enter both new Guesty credentials.', true);
  saveLocksBtn.disabled = true;
  locksDeployChecks = 0;
  locksClientId.value = ''; locksClientSecret.value = '';
  try {
    const response = await fetch(`${API_BASE_URL}/api/settings/locks-env`, { method: 'POST', headers: adminHeaders(), body: JSON.stringify(body) });
    await parseJsonResponse(response);
    locksStatus('Saved to Ocean Pricing backend environment. Deployment started.');
    clearTimeout(locksDeployTimer);
    locksDeployTimer = setTimeout(checkLocksSettings, 15000);
  } catch (error) {
    locksStatus(error.message || 'Could not save Guesty credentials.', true);
    saveLocksBtn.disabled = false;
  } finally { body.GUESTY_CLIENT_ID = ''; body.GUESTY_CLIENT_SECRET = ''; }
}

window.addEventListener('pagehide', () => {
  clearTimeout(locksDeployTimer); locksClientId.value = ''; locksClientSecret.value = '';
});

function adminHeaders() {
  return {
    "content-type": "application/json",
    "x-settings-admin-key": settingsAdminKey.value.trim()
  };
}

function showStatus(message, type = "ok") {
  statusBox.textContent = message;
  statusBox.className = `status-box ${type}`;
}

function clearStatus() {
  statusBox.textContent = "";
  statusBox.className = "status-box hidden";
}

function requireAdminKey() {
  if (!settingsAdminKey.value.trim()) {
    showStatus("Paste SETTINGS_ADMIN_KEY first.", "error");
    settingsAdminKey.focus();
    return false;
  }

  return true;
}

async function parseJsonResponse(response) {
  const text = await response.text();
  let data = {};

  if (text) {
    try {
      data = JSON.parse(text);
    } catch (err) {
      data = { message: text };
    }
  }

  if (!response.ok || data.ok === false) {
    throw new Error(data.message || `Request failed (${response.status})`);
  }

  return data;
}

async function loadCurrentSettings() {
  if (!requireAdminKey()) return;

  clearStatus();
  loadBtn.disabled = true;
  loadBtn.textContent = "Loading...";

  try {
    const response = await fetch(`${API_BASE_URL}/api/settings/render-env?v=${Date.now()}`, {
      method: "GET",
      headers: adminHeaders()
    });
    const data = await parseJsonResponse(response);
    const values = data.values || {};

    gapsClientId.value = "";
    gapsClientSecret.value = "";
    gapsClientId.placeholder = values.GUESTY_CLIENT_ID
      ? `Current saved: ${values.GUESTY_CLIENT_ID}`
      : "Paste Guesty client id";
    gapsClientSecret.placeholder = values.GUESTY_CLIENT_SECRET
      ? `Current saved: ${values.GUESTY_CLIENT_SECRET}`
      : "Paste Guesty client secret";

    const renderMessage = data.renderConfigured
      ? "Render is connected."
      : "Render API key or service id is missing.";

    showStatus(`Current settings loaded. ${renderMessage}`);
    await checkLocksSettings();
  } catch (err) {
    showStatus(err.message || "Failed to load current settings.", "error");
  } finally {
    loadBtn.disabled = false;
    loadBtn.textContent = "Load Current";
  }
}

async function saveSettings() {
  if (!requireAdminKey()) return;

  const body = {
    GUESTY_CLIENT_ID: gapsClientId.value,
    GUESTY_CLIENT_SECRET: gapsClientSecret.value
  };

  clearStatus();
  saveBtn.disabled = true;
  saveBtn.textContent = "Saving...";

  try {
    const response = await fetch(`${API_BASE_URL}/api/settings/render-env`, {
      method: "POST",
      headers: adminHeaders(),
      body: JSON.stringify(body)
    });
    const data = await parseJsonResponse(response);
    const changed = Array.isArray(data.changed) ? data.changed.join(", ") : "";

    showStatus(`Saved to Render. Deploy started. Updated: ${changed || "settings"}.`);
  } catch (err) {
    showStatus(err.message || "Failed to save settings.", "error");
  } finally {
    saveBtn.disabled = false;
    saveBtn.textContent = "Save Gaps API";
  }
}
