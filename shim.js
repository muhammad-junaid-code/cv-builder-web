// Stand-ins for the chrome.* APIs the extension uses, so its code runs in a normal browser.
(() => {
  // Older phone browsers (e.g. iOS before 16) lack AbortSignal.timeout, which every server call uses.
  if (typeof AbortSignal !== "undefined" && !AbortSignal.timeout) {
    AbortSignal.timeout = (ms) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; };
  }

  const PREFIX = "cvai:";
  const read = (key) => {
    const raw = localStorage.getItem(PREFIX + key);
    return raw === null ? undefined : JSON.parse(raw);
  };
  const later = (fn, ...args) => { if (fn) setTimeout(() => fn(...args), 0); };

  const changeListeners = [];
  const changed = (names) => {
    if (!names.length) return;
    const changes = Object.fromEntries(names.map((k) => [k, {}]));
    setTimeout(() => changeListeners.forEach((fn) => fn(changes, "local")), 0);
  };

  const local = {
    get(keys, cb) {
      const out = {};
      [].concat(keys).forEach((k) => {
        const v = read(k);
        if (v !== undefined) out[k] = v;
      });
      later(cb, out);
    },
    set(items, cb) {
      const names = [];
      Object.entries(items).forEach(([k, v]) => {
        if (v === undefined) return;
        const text = JSON.stringify(v);
        if (localStorage.getItem(PREFIX + k) !== text) names.push(k);
        localStorage.setItem(PREFIX + k, text);
      });
      changed(names);
      later(cb);
    },
    remove(keys, cb) {
      const names = [].concat(keys).filter((k) => localStorage.getItem(PREFIX + k) !== null);
      names.forEach((k) => localStorage.removeItem(PREFIX + k));
      changed(names);
      later(cb);
    },
  };

  const listeners = [];
  const runtime = {
    lastError: undefined,
    onMessage: { addListener: (fn) => listeners.push(fn) },
    sendMessage(msg, cb) {
      setTimeout(() => listeners.forEach((fn) => fn(msg, {}, (r) => cb && cb(r))), 0);
      return Promise.resolve();
    },
  };

  const downloads = {
    // Keeps the finished file so it can be shared or saved again from a tap.
    download({ url, filename }, cb) {
      fetch(url).then((r) => r.blob()).then((blob) => {
        const file = new File([blob], filename, { type: blob.type });
        window.cvSave(file);
        window.dispatchEvent(new CustomEvent("cvfile", { detail: file }));
        later(cb, 1);
      });
    },
  };

  window.cvSave = (file) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  };

  window.chrome = { storage: { local, onChanged: { addListener: (fn) => changeListeners.push(fn) } }, runtime, downloads, notifications: { create() {} } };
})();
