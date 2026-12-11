// Web-only server status: replaces the extension's quick check, which gives up before
// a sleeping Hugging Face server has woken (that takes 1-3 minutes).
(() => {
  const BASE = "https://muhammadjunaidkhan-cv-builder-backend.hf.space";
  const GIVE_UP_MS = 4 * 60 * 1000;
  let running = null;
  let lastError = "";

  function show(state, text) {
    const dot = document.getElementById("serverDot");
    if (!dot) return;
    const onLogin = !!document.getElementById("serverText");
    dot.className = (onLogin ? "sdot " : "dot ") + state;
    const label = document.getElementById(onLogin ? "serverText" : "serverStatusText");
    if (label) label.textContent = text;
    const wrap = document.getElementById("serverStatus");
    if (wrap) wrap.title = state === "err" ? "Tap to check again" : text;
  }

  async function ping() {
    try {
      const r = await fetch(BASE + "/health", { signal: AbortSignal.timeout(15000), cache: "no-store" });
      if (!r.ok) { lastError = "server answered " + r.status; return false; }
      return (await r.json()).status === "ok";
    } catch (e) {
      lastError = e.name === "TimeoutError" || e.name === "AbortError" ? "no answer in 15s" : (e.message || e.name);
      return false;
    }
  }

  function check() {
    if (running) return running;
    running = (async () => {
      const start = Date.now();
      lastError = "";
      show("chk", "Connecting…");
      while (Date.now() - start < GIVE_UP_MS) {
        if (await ping()) { show("ok", "Server live"); return true; }
        show("chk", "Waking server… " + Math.round((Date.now() - start) / 1000) + "s" + (lastError ? " (" + lastError + ")" : ""));
        await new Promise((r) => setTimeout(r, 4000));
      }
      show("err", "Can't reach server (" + lastError + ") – tap to retry");
      return false;
    })().finally(() => { running = null; });
    return running;
  }

  // The extension's code calls checkServer(); point it here.
  window.checkServer = check;
  document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
  document.addEventListener("click", (e) => {
    if (e.target.closest("#serverStatus, .server-row")) check();
  });
  if (document.getElementById("serverText")) check(); // login page has no DOMContentLoaded call to replace
})();
