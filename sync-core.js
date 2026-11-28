// CV Builder AI — cloud sync engine.
// Runs in the extension's service worker (and in the web page), so a sync still
// finishes if the popup is closed.
// Data is encrypted here with a key made from your password; the server cannot read it.
(() => {
  const SYNC_SERVER = "https://muhammadjunaidkhan-cv-builder-backend.hf.space";

  // What follows you between devices. The sign-in key and temporary state do not.
  const SYNC_KEYS = [
    "profiles", "activeProfileId",
    "cerebrasKeys", "groqKeys", "geminiKeys", "qwenKeys",
    "provider", "cerebrasModel", "groqModel", "geminiModel", "qwenModel", "ollamaModel",
    "uiTemplate", "cv_output_format", "cv_page_layout",
    "formDraft", "cvHistory",
  ];
  const HISTORY_LIMIT = 10;
  const USERNAME_RE = /^[a-z0-9][a-z0-9._\/-]{2,39}$/;
  const MIN_PASSWORD = 8;

  const get = (keys) => new Promise((res) => chrome.storage.local.get(keys, res));
  const set = (items) => new Promise((res) => chrome.storage.local.set(items, res));
  const remove = (keys) => new Promise((res) => chrome.storage.local.remove(keys, res));

  class SyncError extends Error {}

  // ── Encoding and encryption ──────────────────────────────────────
  const toB64 = (bytes) => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const utf8 = (s) => new TextEncoder().encode(s);

  // Object keys are sorted so that equal values always compare as equal.
  const stable = (v) => {
    if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
    if (v && typeof v === "object") {
      return "{" + Object.keys(v).filter((k) => v[k] !== undefined).sort()
        .map((k) => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}";
    }
    return JSON.stringify(v === undefined ? null : v);
  };
  const hash = async (v) => toB64(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(stable(v)))));

  // One password gives two unrelated secrets: the encryption key (never leaves this
  // device) and the token that proves to the server that you may read and write.
  async function deriveAccount(username, password) {
    const material = await crypto.subtle.importKey("raw", utf8(password), "PBKDF2", false, ["deriveBits"]);
    const bits = new Uint8Array(await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: utf8("cvai-sync:v1:" + username), iterations: 600000 },
      material, 512));
    return { username, key: toB64(bits.slice(0, 32)), token: toB64(bits.slice(32)) };
  }

  const aesKey = (account) =>
    crypto.subtle.importKey("raw", fromB64(account.key), "AES-GCM", false, ["encrypt", "decrypt"]);

  async function encrypt(account, data) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(account), utf8(JSON.stringify(data)));
    return toB64(iv) + "." + toB64(new Uint8Array(sealed));
  }

  async function decrypt(account, blob) {
    try {
      const [iv, sealed] = blob.split(".");
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(iv) }, await aesKey(account), fromB64(sealed));
      return JSON.parse(new TextDecoder().decode(plain));
    } catch {
      throw new SyncError("The saved data could not be unlocked with this password.");
    }
  }

  // ── Server calls ─────────────────────────────────────────────────
  async function call(path, body) {
    let r;
    try {
      r = await fetch(SYNC_SERVER + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new SyncError("Cannot reach the server. Your data is safe on this device.");
    }
    if (r.status === 404) throw new SyncError("The server does not support sync yet. It needs to be updated.");
    if (r.status === 409) return { conflict: true };
    const json = await r.json().catch(() => ({}));
    if (!r.ok) throw new SyncError(typeof json.detail === "string" ? json.detail : "Server error " + r.status);
    return json;
  }

  const pull = (a) => call("/sync/pull", { username: a.username, token: a.token });
  const push = async (a, version, data) =>
    call("/sync/push", { username: a.username, token: a.token, base_version: version, blob: await encrypt(a, data) });

  // ── Local state ──────────────────────────────────────────────────
  // syncMeta remembers, per item, when it last changed and what it looked like then.
  async function readLocal() {
    const stored = await get([...SYNC_KEYS, "syncMeta"]);
    const meta = stored.syncMeta || {};
    const data = {};
    let dirty = false;
    for (const k of SYNC_KEYS) {
      if (stored[k] === undefined) continue;
      const h = await hash(stored[k]);
      if (!meta[k] || meta[k].h !== h) { meta[k] = { t: Date.now(), h }; dirty = true; }
      data[k] = { t: meta[k].t, v: stored[k] };
    }
    if (dirty) await set({ syncMeta: meta });
    return data;
  }

  // Writes items that came from the server. Returns the names that really changed.
  async function applyData(next, before) {
    const meta = (await get("syncMeta")).syncMeta || {};
    const items = {};
    const changed = [];
    for (const [k, entry] of Object.entries(next)) {
      if (!SYNC_KEYS.includes(k)) continue;
      const h = await hash(entry.v);
      meta[k] = { t: entry.t, h };
      if (!before[k] || (await hash(before[k].v)) !== h) { items[k] = entry.v; changed.push(k); }
    }
    // Meta goes first, so these writes are not mistaken for new local edits.
    await set({ syncMeta: meta });
    if (changed.length) await set(items);
    return changed;
  }

  // History from both devices is combined, so neither loses a generated CV.
  function mergeHistory(a, b) {
    const idOf = (item) => item?.meta?.requestId || stable(item?.meta || item);
    const timeOf = (item) => parseInt(String(item?.meta?.requestId || "").split("_")[0], 36) || 0;
    const seen = new Map();
    [...(a || []), ...(b || [])].forEach((item) => { if (!seen.has(idOf(item))) seen.set(idOf(item), item); });
    return [...seen.values()].sort((x, y) => timeOf(y) - timeOf(x)).slice(0, HISTORY_LIMIT);
  }

  // For each item the most recently changed copy wins.
  function merge(local, remote) {
    const out = { ...remote };
    for (const [k, mine] of Object.entries(local)) {
      const theirs = remote[k];
      if (!theirs) out[k] = mine;
      else if (k === "cvHistory") out[k] = { t: Math.max(mine.t, theirs.t), v: mergeHistory(mine.v, theirs.v) };
      else if (mine.t > theirs.t) out[k] = mine;
    }
    return out;
  }

  async function reconcile(account) {
    const changed = new Set();
    for (let attempt = 0; attempt < 4; attempt++) {
      const remote = await pull(account);
      const remoteData = remote.exists ? await decrypt(account, remote.blob) : {};
      const local = await readLocal();
      const merged = merge(local, remoteData);
      (await applyData(merged, local)).forEach((k) => changed.add(k));
      // Upload only if the server copy is out of date (this also restores it after a server restart).
      if (remote.exists && stable(merged) === stable(remoteData)) return [...changed];
      const result = await push(account, remote.version, merged);
      if (!result.conflict) return [...changed];
    }
    throw new SyncError("Another device is saving right now. Try again in a moment.");
  }

  // ── Actions ──────────────────────────────────────────────────────
  async function prepare(username, password) {
    const name = String(username || "").trim().toLowerCase();
    if (!USERNAME_RE.test(name)) {
      throw new SyncError("Username: 3-40 characters, using letters, numbers and . _ - /");
    }
    if (String(password || "").length < MIN_PASSWORD) {
      throw new SyncError("Password must be at least " + MIN_PASSWORD + " characters.");
    }
    return deriveAccount(name, password);
  }

  const finish = async (account, extra) => {
    await set({ syncAccount: account, syncStatus: { ok: true, at: Date.now() } });
    return { ok: true, username: account.username, ...extra };
  };

  // "Save profile": this device's data goes online under the username.
  async function save({ username, password, replace }) {
    const account = await prepare(username, password);
    let remote;
    try { remote = await pull(account); }
    catch (e) {
      if (/Wrong password/.test(e.message)) {
        throw new SyncError("That username is already taken. If it is yours, check the password.");
      }
      throw e;
    }
    if (remote.exists && !replace) return { ok: false, exists: true };
    const local = await readLocal();
    const now = Date.now();
    const meta = {};
    for (const [k, entry] of Object.entries(local)) { entry.t = now; meta[k] = { t: now, h: await hash(entry.v) }; }
    const result = await push(account, remote.version, local);
    if (result.conflict) throw new SyncError("That username was just changed elsewhere. Please try again.");
    await set({ syncMeta: meta });
    return finish(account, { changed: [] });
  }

  // "Auto load": the saved data replaces this device's profiles, keys and settings.
  async function load({ username, password }) {
    const account = await prepare(username, password);
    const remote = await pull(account);
    if (!remote.exists) {
      throw new SyncError("Nothing is saved under that username. Check the spelling, or open the device you saved from so it can upload again.");
    }
    const data = await decrypt(account, remote.blob);
    const local = await readLocal();
    if (local.cvHistory && data.cvHistory) {
      data.cvHistory = { t: data.cvHistory.t, v: mergeHistory(data.cvHistory.v, local.cvHistory.v) };
    }
    await set({ syncMeta: {} });
    const gone = Object.keys(local).filter((k) => !data[k] && k !== "cvHistory");
    if (gone.length) await remove(gone);
    const changed = await applyData(data, local);
    await set({ syncAccount: account });
    await reconcile(account);
    return finish(account, { changed: [...changed, ...gone] });
  }

  async function syncNow() {
    const { syncAccount } = await get("syncAccount");
    if (!syncAccount) return { ok: true, connected: false, changed: [] };
    try {
      const changed = await reconcile(syncAccount);
      await set({ syncStatus: { ok: true, at: Date.now() } });
      return { ok: true, connected: true, changed };
    } catch (e) {
      await set({ syncStatus: { ok: false, at: Date.now(), error: e.message } });
      throw e;
    }
  }

  async function disconnect() {
    await remove(["syncAccount", "syncMeta", "syncStatus"]);
    return { ok: true };
  }

  // One operation at a time.
  let queue = Promise.resolve();
  const enqueue = (job) => {
    const run = queue.then(job, job);
    queue = run.catch(() => {});
    return run;
  };

  const OPS = { save, load, now: syncNow, disconnect };

  // The popup redraws whatever changed. If it is closed, nobody is listening.
  const announce = (changed) => {
    Promise.resolve(chrome.runtime.sendMessage({ type: "syncApplied", changed: changed || [] })).catch(() => {});
  };

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action !== "sync" || !OPS[msg.op]) return;
    enqueue(() => OPS[msg.op](msg))
      .then((result) => { sendResponse(result); announce(result.changed); })
      .catch((e) => { sendResponse({ ok: false, error: e.message }); announce([]); });
    return true;
  });

  // Auto-save: shortly after anything changes on this device, upload it.
  let timer = null;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !Object.keys(changes).some((k) => SYNC_KEYS.includes(k))) return;
    enqueue(async () => {
      if (!(await get("syncAccount")).syncAccount) return;
      const before = stable((await get("syncMeta")).syncMeta || {});
      await readLocal(); // records the time of the edit
      if (stable((await get("syncMeta")).syncMeta || {}) === before) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        enqueue(syncNow).then((r) => announce(r.changed)).catch(() => announce([]));
      }, 1500);
    }).catch(() => {});
  });
})();
