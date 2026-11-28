// Stand-ins for the chrome.* APIs the extension uses, so its code runs in a normal browser.
(() => {
  const PREFIX = "cvai:";
  const read = (key) => {
    const raw = localStorage.getItem(PREFIX + key);
    return raw === null ? undefined : JSON.parse(raw);
  };
  const later = (fn, ...args) => { if (fn) setTimeout(() => fn(...args), 0); };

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
      Object.entries(items).forEach(([k, v]) => {
        if (v !== undefined) localStorage.setItem(PREFIX + k, JSON.stringify(v));
      });
      later(cb);
    },
    remove(keys, cb) {
      [].concat(keys).forEach((k) => localStorage.removeItem(PREFIX + k));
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

  window.chrome = { storage: { local }, runtime, downloads, notifications: { create() {} } };
})();
