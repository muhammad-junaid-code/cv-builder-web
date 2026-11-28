(() => {
// CV Builder AI — background.js v11 (Multi-Template CV)

const SERVER = "https://muhammadjunaidkhan-cv-builder-backend.hf.space";
const AUTH_STORAGE_KEY = "cvai_auth_token";

// ── Auth: verify saved token with server ──────────────────────────────────────
async function verifyStoredToken() {
  return new Promise((resolve) => {
    chrome.storage.local.get([AUTH_STORAGE_KEY], async (data) => {
      const token = data[AUTH_STORAGE_KEY];
      if (!token) { resolve(false); return; }
      try {
        const r = await fetch(`${SERVER}/auth/verify`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
          signal: AbortSignal.timeout(5000)
        });
        const json = await r.json();
        if (!json.valid) {
          chrome.storage.local.remove(AUTH_STORAGE_KEY);
        }
        resolve(json.valid === true);
      } catch {
        resolve(token ? true : false);
      }
    });
  });
}

const defaultProfile = "";

// ── Multitenant tracking: per-requestId generation state ─────────────────────
// Each generation is issued a unique requestId so parallel or stale requests
// never overwrite each other's results in storage.
const _activeGenerations = new Map(); // requestId -> AbortController

function _newRequestId() {
  return Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  if (msg.action === "startGenerate") {
    // Check if THIS TOKEN's generation is already running (not a global flag)
    const tokenKey = "genStatus_" + (msg.tokenHash || "default");
    chrome.storage.local.get([tokenKey], (data) => {
      const status = data[tokenKey];
      if (status && status.running) {
        const elapsed = status.startedAt ? Math.floor((Date.now() - status.startedAt) / 1000) : 9999;
        if (elapsed < 120) {
          sendResponse({ started: false, reason: "Already generating — please wait." });
          return;
        }
        // Stale lock (>2 min) — allow restart
      }

      const requestId = _newRequestId();
      const lockData  = { running: true, startedAt: Date.now(), requestId };
      chrome.storage.local.set({
        [tokenKey]: lockData,
        genStatus:  "running",
        genError:   "",
        genMeta:    { jobTitle: msg.jobTitle, startedAt: Date.now(), requestId, uiTemplate: msg.uiTemplate || "ui1" }
      });

      runGeneration(msg, requestId, tokenKey).catch(err => {
        chrome.storage.local.set({
          [tokenKey]: { running: false },
          genStatus:  "error",
          genError:   err.message
        });
        chrome.runtime.sendMessage({ type: "genError", error: err.message }).catch(() => {});
        notify("CV Builder AI — Error", err.message.slice(0, 100));
      });
      sendResponse({ started: true, requestId });
    });
    return true;
  }

  if (msg.action === "downloadCV") {
    chrome.storage.local.get(["pendingCV", "pendingMeta", "pendingProfileData", "pendingUITemplate", "cv_output_format", "cv_page_layout"], (data) => {
      if (!data.pendingCV) { sendResponse({ ok: false, error: "No CV data found" }); return; }
      const filename   = (data.pendingMeta && data.pendingMeta.filename) || "CV.pdf";
      const uiTemplate = data.pendingUITemplate || (data.pendingMeta && data.pendingMeta.uiTemplate) || "ui1";
      fetchAndDownloadPDF(data.pendingCV, filename, data.pendingProfileData || null, uiTemplate, data.cv_output_format, data.cv_page_layout)
        .then(() => sendResponse({ ok: true }))
        .catch(e => sendResponse({ ok: false, error: e.message }));
    });
    return true;
  }

  if (msg.action === "downloadHistCV") {
    chrome.storage.local.get(["cvHistory", "cv_output_format", "cv_page_layout"], (data) => {
      const item = (data.cvHistory || [])[msg.index];
      if (!item) { sendResponse({ ok: false, error: "Not found" }); return; }
      const filename   = (item.meta && item.meta.filename) || "CV.pdf";
      const uiTemplate = item.uiTemplate || (item.meta && item.meta.uiTemplate) || "ui1";
      fetchAndDownloadPDF(item.cv, filename, item.profileData || null, uiTemplate, data.cv_output_format, data.cv_page_layout)
        .then(() => sendResponse({ ok: true }))
        .catch(e => sendResponse({ ok: false, error: e.message }));
    });
    return true;
  }
});

// ── Core generation ───────────────────────────────────────────────────────────
async function runGeneration(msg, requestId, tokenKey) {

  let company_context = "";
  const companyName = (msg.companyName || "").trim();
  const companyUrl  = (msg.companyUrl  || "").trim();

  if (companyName || companyUrl) {
    try {
      company_context = await resolveCompanyContext(companyName, companyUrl);
    } catch(e) {
      console.warn("Company context fetch failed:", e.message);
    }
  }

  const response = await fetch(`${SERVER}/generate-cv`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(90000),
    body: JSON.stringify({
      job_title:        msg.jobTitle,
      job_description:  msg.jobDesc,
      years_exp:        msg.yearsExp || "",
      provider:         msg.provider || "cerebras",
      model:            msg.model    || "gpt-oss-120b",
      groq_keys:        msg.groqKeys      || [],
      cerebras_keys:    msg.cerebrasKeys  || [],
      gemini_keys:      msg.geminiKeys    || [],
      qwen_keys:        msg.qwenKeys      || [],
      ollama_model:     msg.ollamaModel   || "qwen2.5:7b",
      profile:          msg.profile || defaultProfile,
      profile_data:     msg.profileData || null,
      static_data:      msg.staticData,
      company_name:     companyName,
      company_context:  company_context,
      output_format:    msg.outputFormat || "pdf",
      page_layout:      msg.pageLayout   || "single",
      request_id:       requestId,    // multitenant isolation tag
    })
  });

  if (!response.ok) {
    let detail = `Server error ${response.status}`;
    try { const e = await response.json(); detail = e.detail || detail; } catch {}
    throw new Error(detail);
  }

  const result = await response.json();
  if (!result.cv) throw new Error("No CV data returned.");

  const cv  = result.cv;
  const profileData = msg.profileData || null;
  const uiTemplate  = msg.uiTemplate  || "ui1";

  const now = new Date();
  const profileName = profileData ? profileData.name : (msg.profileName || "Candidate");
  const meta = {
    jobTitle:      msg.jobTitle,
    requestId:     requestId,
    uiTemplate:    uiTemplate,
    provider:      (msg.provider === "cerebras" ? "Cerebras"
                    : msg.provider === "groq"    ? "Groq"
                    : msg.provider === "gemini"  ? "Gemini"
                    : msg.provider === "qwen"    ? "Qwen"
                    : "Ollama") + " / " + (result.model || ""),
    model:         result.model || "",
    date:          now.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }),
    time:          now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
    inferredYears: cv.totalYears || msg.yearsExp || "3+",
    filename:      buildFilename(profileName, cv.title || msg.jobTitle)
  };

  // Only write results if this requestId is still the active one
  // (prevents a slow previous request from overwriting a newer one)
  const lockKey = tokenKey || "genStatus_default";
  await new Promise(resolve => {
    chrome.storage.local.get([lockKey], (data) => {
      const lock = data[lockKey];
      if (lock && lock.requestId && lock.requestId !== requestId) {
        // A newer request has taken over — discard this stale result
        console.warn(`[multitenant] Stale result for requestId ${requestId} discarded (active: ${lock.requestId})`);
        resolve();
        return;
      }
      chrome.storage.local.set({
        pendingCV:          cv,
        pendingMeta:        meta,
        pendingProfileData: profileData,
        pendingUITemplate:  uiTemplate,
        genStatus:          "done",
        genError:           "",
        lastKeyUsed:        result.key_used || "",
        [lockKey]:          { running: false, requestId }
      }, resolve);
    });
  });

  chrome.storage.local.get("cvHistory", (data) => {
    const hist = data.cvHistory || [];
    hist.unshift({ cv, meta, profileData, uiTemplate });
    if (hist.length > 10) hist.pop();
    chrome.storage.local.set({ cvHistory: hist });
  });

  chrome.runtime.sendMessage({ type: "genDone", meta, requestId }).catch(() => {});
  notify("CV Builder AI — Ready!", `CV ready. Click 'Download CV' in the extension.`);
}

function buildFilename(name, title) {
  // "<Profile name> - <core CV title>.pdf": keep only the role part of the title
  // (before the first "|"), exactly as written; strip only characters illegal in filenames.
  const clean = (t) => String(t || "")
    .replace(/[\/:*?"<>|\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const under    = (t) => t.replace(/[\s-]+/g, "_").replace(/^_+|_+$/g, "");
  const profile  = under(clean(name)) || "Candidate";
  const coreRole = under(clean(String(title || "").split("|")[0])) || "CV";
  return profile + "_" + coreRole + ".pdf";
}

// ── Download a PDF from the backend ──────────────────────────────────────────
async function fetchAndDownloadPDF(cv, filename, profileData, uiTemplate, outputFormat, pageLayout) {
  const isDoc  = outputFormat === "doc";
  const layout = pageLayout === "multi" ? "multi" : "single";
  // Idempotent in both directions: strip any existing .pdf/.docx extension(s), then add the right one once.
  filename = String(filename || "CV").replace(/(\.(pdf|docx))+$/i, "") + (isDoc ? ".docx" : ".pdf");

  const response = await fetch(`${SERVER}/${isDoc ? "generate-docx" : "generate-pdf"}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cv, filename, profileData, ui_template: uiTemplate || "ui1", page_layout: layout })
  });

  if (!response.ok) {
    let detail = `${isDoc ? "DOCX" : "PDF"} server error ${response.status}`;
    try { const e = await response.json(); detail = e.detail || detail; } catch {}
    throw new Error(detail);
  }

  const arrayBuffer = await response.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  const binary = Array.from(bytes).map(b => String.fromCharCode(b)).join("");
  const base64 = btoa(binary);
  const mime = isDoc ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "application/pdf";
  const url = `data:${mime};base64,` + base64;

  return new Promise((resolve, reject) => {
    chrome.downloads.download({ url, filename, saveAs: false }, (id) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(id);
    });
  });
}

// ── Company context resolution ────────────────────────────────────────────────
async function resolveCompanyContext(companyName, companyUrl) {
  const MAX_CHARS = 3000;

  if (companyUrl) {
    let url = companyUrl.trim();
    if (!/^https?:\/\//i.test(url)) url = "https://" + url;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const html = await r.text();
        const text = htmlToPlainText(html);
        if (text.length > 100) {
          return `[Company website: ${url}]\n` + text.slice(0, MAX_CHARS);
        }
      }
    } catch(e) {
      console.warn("Company URL not reachable, falling back to search:", e.message);
    }
  }

  if (companyName) {
    const query  = encodeURIComponent(companyName + " company services products what they do");
    const ddgUrl = `https://html.duckduckgo.com/html/?q=${query}`;
    try {
      const r = await fetch(ddgUrl, {
        signal: AbortSignal.timeout(8000),
        headers: { "User-Agent": "Mozilla/5.0 (compatible; CVBuilder/1.0)" }
      });
      if (r.ok) {
        const html = await r.text();
        const text = htmlToPlainText(html);
        const snippets = extractSnippets(text, companyName);
        if (snippets.length > 80) {
          return `[Web search for: "${companyName}"]\n` + snippets.slice(0, MAX_CHARS);
        }
      }
    } catch(e) {
      console.warn("Web search failed:", e.message);
    }
  }

  if (companyName) {
    return `[Company name only — no web data fetched]: ${companyName}`;
  }

  return "";
}

function htmlToPlainText(html) {
  let text = html
    .replace(/<(script|style|svg|nav|header|footer|noscript)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ").replace(/&#\d+;/g, " ").replace(/&[a-z]+;/g, " ")
    .replace(/\s{3,}/g, "  ")
    .trim();
  return text;
}

function extractSnippets(text, companyName) {
  const lines = text.split(/[\n.!?]+/).map(l => l.trim()).filter(l => l.length > 30);
  const name  = companyName.toLowerCase();
  const scored = lines.map(l => {
    const ll = l.toLowerCase();
    let score = 0;
    if (ll.includes(name))                                              score += 3;
    if (/\b(provide|offer|deliver|service|product|platform|solution|connect|manage|automate|build|speciali[sz]e)\b/.test(ll)) score += 2;
    if (/\b(customer|client|enterprise|business|industry|sector)\b/.test(ll)) score += 1;
    return { l, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 30).map(x => x.l).join(". ");
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function notify(title, message) {
  chrome.notifications.create({
    type: "basic",
    iconUrl: "icons/icon128.png",
    title,
    message
  });
}
})();
