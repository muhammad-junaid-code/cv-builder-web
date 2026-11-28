// CV Builder AI — login.js
// All JS for login.html is here because Chrome extensions block inline <script> tags (CSP).

const SERVER = "https://muhammadjunaidkhan-cv-builder-backend.hf.space";
const STORAGE_KEY = "cvai_auth_token";

// ── Server health check ───────────────────────────────────────────
async function checkServer() {
  try {
    const r = await fetch(`${SERVER}/health`, { signal: AbortSignal.timeout(4000) });
    if (r.ok) {
      setServerStatus("ok", "Server online");
    } else {
      setServerStatus("err", "Server error");
    }
  } catch {
    setServerStatus("err", "Server unreachable");
  }
}

function setServerStatus(state, text) {
  document.getElementById("serverDot").className = "sdot " + state;
  document.getElementById("serverText").textContent = text;
}

// ── Auto-login: if valid token already saved, skip login screen ───
// Runs every time the popup opens. If a token is in storage:
//   • Server reachable  → verify; redirect to popup.html if valid
//   • Server offline    → trust cached token, redirect anyway (graceful offline)
//   • Token invalid     → clear it, stay on login screen
async function tryAutoLogin() {
  const saved = await getStoredToken();
  if (!saved) return; // no token at all — show the login form normally

  setStatus("Resuming session…", "inf");
  setLoading(true);

  try {
    const r = await fetch(`${SERVER}/auth/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: saved }),
      signal: AbortSignal.timeout(5000)
    });
    const json = await r.json();
    if (json.valid) {
      setStatus("✓ Session restored — opening…", "ok");
      setTimeout(() => window.location.replace("popup.html"), 400);
    } else {
      // Server says token is expired / revoked — clear it
      await removeStoredToken();
      setStatus("Session expired. Please re-enter your key.", "err");
      setLoading(false);
    }
  } catch {
    // Server offline — trust the cached token and let the user in
    setStatus("Server offline — using saved session.", "inf");
    setTimeout(() => window.location.replace("popup.html"), 600);
  }
}

// ── Login ─────────────────────────────────────────────────────────
async function doLogin() {
  const tokenRaw = document.getElementById("tokenInput").value.trim();
  if (!tokenRaw) { setStatus("Please enter your access key.", "err"); return; }

  setLoading(true);
  setStatus("Verifying key…", "inf");

  try {
    const r = await fetch(`${SERVER}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: tokenRaw }),
      signal: AbortSignal.timeout(8000)
    });

    const text = await r.text();
    let data = {};
    try { data = JSON.parse(text); } catch { data = {}; }

    if (r.ok && data.ok) {
      // Save the canonical uppercased token returned by the server
      await saveToken(data.token || tokenRaw.toUpperCase().replace(/\s/g, ""));
      setStatus("✓ Welcome! " + (data.label ? "(" + data.label + ") " : "") + "Opening…", "ok");
      setTimeout(() => window.location.replace("popup.html"), 600);
    } else {
      const errMsg = data.detail || data.message || text || ("HTTP " + r.status);
      setStatus("❌ " + errMsg, "err");
      setLoading(false);
    }
  } catch (e) {
    setStatus("❌ " + e.name + ": " + e.message, "err");
    setLoading(false);
  }
}

// ── Admin: generate a new key ─────────────────────────────────────
async function generateKey() {
  const adminPass = document.getElementById("adminPass").value.trim();
  const label     = document.getElementById("keyLabel").value.trim() || "Extension Key";
  const daysVal   = document.getElementById("keyDays").value.trim();
  const days      = daysVal ? parseInt(daysVal, 10) : null;

  if (!adminPass) { setGenResult("Enter admin password first.", "err"); return; }

  const btn = document.getElementById("genKeyBtn");
  btn.disabled = true; btn.textContent = "…";

  try {
    const body = { admin_pass: adminPass, label };
    if (days && days > 0) body.days_valid = days;

    const r = await fetch(`${SERVER}/auth/generate-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000)
    });
    const data = await r.json();

    if (r.ok && data.token) {
      const generatedToken = data.token;
      // Show the key with a click-to-autofill link
      const el = document.getElementById("genResult");
      el.className = "ok";
      el.textContent = "✓ " + generatedToken + " ";

      const fillBtn = document.createElement("span");
      fillBtn.className = "autofill-btn";
      fillBtn.textContent = "→ Use this key";
      fillBtn.addEventListener("click", () => {
        const inp = document.getElementById("tokenInput");
        inp.value = generatedToken;
        inp.type = "text";
        document.getElementById("adminPanel").classList.remove("open");
        setStatus("Key filled in — click Sign In", "inf");
      });
      el.appendChild(fillBtn);
    } else {
      const err = data.detail || data.message || ("HTTP " + r.status);
      setGenResult("❌ " + err, "err");
    }
  } catch (e) {
    setGenResult("❌ " + e.message, "err");
  } finally {
    btn.disabled = false; btn.textContent = "Generate";
  }
}

// ── chrome.storage helpers (Promise wrappers) ─────────────────────
function getStoredToken() {
  return new Promise(resolve => {
    chrome.storage.local.get([STORAGE_KEY], data => resolve(data[STORAGE_KEY] || null));
  });
}
function saveToken(token) {
  return new Promise(resolve => {
    chrome.storage.local.set({ [STORAGE_KEY]: token }, resolve);
  });
}
function removeStoredToken() {
  return new Promise(resolve => {
    chrome.storage.local.remove(STORAGE_KEY, resolve);
  });
}

// ── UI helpers ────────────────────────────────────────────────────
function setStatus(msg, cls) {
  const el = document.getElementById("statusMsg");
  el.textContent = msg;
  el.className = cls || "";
}
function setGenResult(text, cls) {
  const el = document.getElementById("genResult");
  el.textContent = text;
  el.className = cls || "";
}
function setLoading(on) {
  const btn = document.getElementById("loginBtn");
  btn.disabled = on;
  if (on) {
    // Build spinner without innerHTML (avoids any CSP concerns)
    btn.textContent = "";
    const spinner = document.createElement("div");
    spinner.className = "spinner";
    const label = document.createTextNode(" Verifying…");
    btn.appendChild(spinner);
    btn.appendChild(label);
  } else {
    btn.textContent = "🔑 Sign In";
  }
}

// ── Boot ──────────────────────────────────────────────────────────
document.addEventListener("DOMContentLoaded", () => {
  checkServer();
  tryAutoLogin();

  // Sign-in button
  document.getElementById("loginBtn").addEventListener("click", doLogin);

  // Enter key in token field → login
  document.getElementById("tokenInput").addEventListener("keydown", e => {
    if (e.key === "Enter") doLogin();
  });

  // Admin panel toggle
  document.getElementById("adminToggle").addEventListener("click", () => {
    document.getElementById("adminPanel").classList.toggle("open");
  });

  // Generate key button + Enter in admin password field
  document.getElementById("genKeyBtn").addEventListener("click", generateKey);
  document.getElementById("adminPass").addEventListener("keydown", e => {
    if (e.key === "Enter") generateKey();
  });

  // Auto-format token input as CVAI-XXXX-XXXX-XXXX while typing
  document.getElementById("tokenInput").addEventListener("input", e => {
    const inp = e.target;
    const cursorPos = inp.selectionStart;
    const oldLen = inp.value.length;

    // Strip to alphanumeric only, uppercase, max 16 chars
    let raw = inp.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);

    // Re-insert dashes: XXXX-XXXX-XXXX-XXXX
    let fmt = raw;
    if      (raw.length > 12) fmt = raw.slice(0,4)+"-"+raw.slice(4,8)+"-"+raw.slice(8,12)+"-"+raw.slice(12);
    else if (raw.length > 8)  fmt = raw.slice(0,4)+"-"+raw.slice(4,8)+"-"+raw.slice(8);
    else if (raw.length > 4)  fmt = raw.slice(0,4)+"-"+raw.slice(4);

    inp.value = fmt;
    const adjusted = cursorPos + (fmt.length - oldLen);
    inp.setSelectionRange(adjusted, adjusted);
  });

  // Toggle key visibility (password ↔ text)
  const inp = document.getElementById("tokenInput");
  document.getElementById("toggleVis").addEventListener("click", () => {
    const saved = inp.value;
    inp.type = inp.type === "password" ? "text" : "password";
    inp.value = saved;
    inp.focus();
  });
});
