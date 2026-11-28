// CV Builder AI — popup.js v7 (Auth + Dynamic Multi-Profile)

const SERVER = "https://muhammadjunaidkhan-cv-builder-backend.hf.space";
const AUTH_STORAGE_KEY = "cvai_auth_token";

// ── Groq / Cerebras model dropdowns: fetched live from the backend's /models
// endpoint (which in turn calls each provider's API) instead of hardcoded
// lists, so newly added/retired models show up with no extension update. ──
const MODELS_CACHE_TTL_MS = 15 * 60 * 1000; // 15 min client-side cache
const MODEL_FALLBACKS = {
  groq: [
    { provider: "groq", id: "openai/gpt-oss-20b",  name: "openai/gpt-oss-20b" },
    { provider: "groq", id: "openai/gpt-oss-120b", name: "openai/gpt-oss-120b" },
  ],
  cerebras: [
    { provider: "cerebras", id: "gpt-oss-120b", name: "gpt-oss-120b" },
  ],
};

function fillModelSelect(selectId, models, savedValue) {
  const sel = document.getElementById(selectId);
  if (!sel || !models || !models.length) return;
  sel.innerHTML = "";
  models.forEach(m => {
    const opt = document.createElement("option");
    opt.value = m.id;
    opt.textContent = m.name || m.id;
    sel.appendChild(opt);
  });
  const hasSaved = savedValue && Array.from(sel.options).some(o => o.value === savedValue);
  sel.value = hasSaved ? savedValue : sel.options[0].value;
}

async function loadDynamicModels(cerebrasModel, groqModel) {
  const cached = await new Promise(res => chrome.storage.local.get(["modelsCache"], d => res(d.modelsCache)));
  if (cached && cached.ts && (Date.now() - cached.ts) < MODELS_CACHE_TTL_MS
      && cached.groq?.length && cached.cerebras?.length) {
    fillModelSelect("groqModelSelect", cached.groq, groqModel);
    fillModelSelect("cerebrasModelSelect", cached.cerebras, cerebrasModel);
    return;
  }

  // Show something immediately so the dropdown is never empty while we fetch.
  fillModelSelect("groqModelSelect", MODEL_FALLBACKS.groq, groqModel);
  fillModelSelect("cerebrasModelSelect", MODEL_FALLBACKS.cerebras, cerebrasModel);

  try {
    const { groqKeys, cerebrasKeys } = await new Promise(res =>
      chrome.storage.local.get(["groqKeys", "cerebrasKeys"], d =>
        res({ groqKeys: d.groqKeys || [], cerebrasKeys: d.cerebrasKeys || [] }))
    );
    const r = await fetch(`${SERVER}/models`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ groq_keys: groqKeys, cerebras_keys: cerebrasKeys }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const { models } = await r.json();
    const groqModels     = (models || []).filter(m => m.provider === "groq");
    const cerebrasModels = (models || []).filter(m => m.provider === "cerebras");

    if (groqModels.length)     fillModelSelect("groqModelSelect", groqModels, groqModel);
    if (cerebrasModels.length) fillModelSelect("cerebrasModelSelect", cerebrasModels, cerebrasModel);

    chrome.storage.local.set({
      modelsCache: {
        groq:     groqModels.length     ? groqModels     : MODEL_FALLBACKS.groq,
        cerebras: cerebrasModels.length ? cerebrasModels : MODEL_FALLBACKS.cerebras,
        ts: Date.now(),
      },
    });
  } catch (e) {
    console.warn("[CV Builder] /models fetch failed, keeping fallback list:", e);
  }
}

// ── Auth gate: verify token on every popup open ───────────────────────────────
// Behaviour:
//   • No saved token          → redirect to login
//   • Token saved, server up  → verify with server; redirect only if explicitly invalid
//   • Token saved, server down → allow in (graceful offline degradation)
async function checkAuthOrRedirect() {
  return new Promise((resolve) => {
    chrome.storage.local.get([AUTH_STORAGE_KEY], async (data) => {
      const token = data[AUTH_STORAGE_KEY];
      if (!token) {
        // No token at all — must log in
        window.location.replace("login.html");
        resolve(false);
        return;
      }
      // Token exists — try to verify with server
      try {
        const r = await fetch(`${SERVER}/auth/verify`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
          signal: AbortSignal.timeout(4000)
        });
        const json = await r.json();
        if (json.valid === false) {
          // Server explicitly says token is invalid / expired / revoked
          chrome.storage.local.remove(AUTH_STORAGE_KEY);
          window.location.replace("login.html");
          resolve(false);
        } else {
          // valid === true  (or any truthy value)
          resolve(true);
        }
      } catch {
        // Server offline or timeout — keep the user logged in with the saved token.
        // They will get proper verification next time the server is reachable.
        resolve(true);
      }
    });
  });
}

function logOut() {
  chrome.storage.local.remove(AUTH_STORAGE_KEY, () => {
    window.location.replace("login.html");
  });
}

// Web version starts blank: no personal data is shipped with a public page.
const DEFAULT_PROFILES = [
  { id: "profile_me", name: "My Profile", links: [], work: [], edu: [], skills: "" }
];

// ══════════════════════════════════════════════════════════════════
// PROFILE STORAGE HELPERS
// ══════════════════════════════════════════════════════════════════
function loadProfiles(cb) {
  chrome.storage.local.get(["profiles", "activeProfileId"], (data) => {
    let profiles = data.profiles;
    let activeId = data.activeProfileId;

    // First-run: seed with Junaid
    if (!profiles || !profiles.length) {
      profiles = DEFAULT_PROFILES;
      activeId = DEFAULT_PROFILES[0].id;
      chrome.storage.local.set({ profiles, activeProfileId: activeId });
    }

    if (!activeId && profiles.length) {
      activeId = profiles[0].id;
      chrome.storage.local.set({ activeProfileId: activeId });
    }

    cb(profiles, activeId);
  });
}

function saveProfiles(profiles, cb) {
  chrome.storage.local.set({ profiles }, cb);
}

function getActiveProfile(profiles, activeId) {
  return profiles.find(p => p.id === activeId) || profiles[0] || null;
}

function profileToText(p) {
  if (!p) return "";
  const parts = [];
  parts.push(`Name: ${p.name}`);
  if (p.links && p.links.length) {
    parts.push("Contact: " + p.links.map(l => `${l.label}: ${l.value}`).join(" | "));
  }
  if (p.work && p.work.length) {
    p.work.forEach(w => {
      parts.push(`Company: ${w.company} | Role: ${w.role} | ${w.from}–${w.to}`);
      if (w.bullets) parts.push(w.bullets);
    });
  }
  if (p.edu && p.edu.length) {
    p.edu.forEach(e => {
      parts.push(`Education: ${e.degree} at ${e.institution} (${e.from}–${e.to})${e.note ? " — " + e.note : ""}`);
    });
  }
  if (p.skills) parts.push("Skills & Notes: " + p.skills);
  return parts.join("\n");
}

function generateId() {
  return "profile_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);
}

// ══════════════════════════════════════════════════════════════════
// PROFILE LIST RENDERING
// ══════════════════════════════════════════════════════════════════
function renderProfileList(profiles, activeId) {
  const container = document.getElementById("profileList");

  // Update header badge
  const active = getActiveProfile(profiles, activeId);
  const badge  = document.getElementById("headerProfileBadge");
  if (badge) badge.textContent = active ? "👤 " + active.name : "";

  if (!profiles.length) {
    container.innerHTML = '<div class="no-profiles">No profiles yet. Click "Add New Profile" to create one.</div>';
    return;
  }

  container.innerHTML = profiles.map((p, i) => {
    const isActive  = p.id === activeId;
    const linkPills = (p.links || []).map(l =>
      `<span class="profile-meta-link">${l.icon || ""} ${escAttr(l.value)}</span>`
    ).join("");
    const workHint = (p.work || []).length ? `· ${p.work.length} job${p.work.length > 1 ? "s" : ""}` : "";
    const eduHint  = (p.edu  || []).length ? `· ${p.edu.length} edu` : "";

    return `<div class="profile-card ${isActive ? "selected" : ""}" data-id="${escAttr(p.id)}">
      <div class="profile-card-top">
        <input type="radio" class="profile-radio" name="activeProfile" value="${escAttr(p.id)}" ${isActive ? "checked" : ""} />
        <span class="profile-card-name">${escAttr(p.name)}</span>
        ${isActive ? '<span class="selected-indicator">✓ Active</span>' : ""}
        <div class="profile-card-actions">
          <button class="profile-action-btn edit-btn" data-idx="${i}" title="Edit">✏️</button>
          <button class="profile-action-btn del profile-del-btn" data-id="${escAttr(p.id)}" title="Delete">🗑</button>
        </div>
      </div>
      ${linkPills ? `<div class="profile-meta-links">${linkPills}</div>` : ""}
      ${(workHint || eduHint) ? `<div style="font-size:9px;color:#333;margin-top:4px;padding-left:22px;">${workHint} ${eduHint}</div>` : ""}
    </div>`;
  }).join("");

  // Radio select
  container.querySelectorAll(".profile-radio").forEach(radio => {
    radio.addEventListener("change", () => {
      const newId = radio.value;
      chrome.storage.local.set({ activeProfileId: newId }, () => {
        loadProfiles((profiles, activeId) => renderProfileList(profiles, activeId));
      });
    });
  });

  // Edit button — always load fresh from storage so any deletion is reflected
  container.querySelectorAll(".edit-btn").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.dataset.idx);
      chrome.storage.local.get(["profiles"], (data) => {
        const freshProfiles = data.profiles || profiles;
        openEditor(freshProfiles[idx], idx);
      });
    });
  });

  // Delete button
  container.querySelectorAll(".profile-del-btn").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const pid = btn.dataset.id;
      if (profiles.length <= 1) {
        alert("You must have at least one profile.");
        return;
      }
      if (!confirm("Delete this profile?")) return;
      chrome.storage.local.get(["profiles", "activeProfileId"], (data) => {
        let profs = (data.profiles || []).filter(p => p.id !== pid);
        let newActive = data.activeProfileId;
        if (newActive === pid) newActive = profs[0]?.id || "";
        chrome.storage.local.set({ profiles: profs, activeProfileId: newActive }, () => {
          loadProfiles((profiles, activeId) => renderProfileList(profiles, activeId));
        });
      });
    });
  });

  // Click card to select
  container.querySelectorAll(".profile-card").forEach(card => {
    card.addEventListener("click", (e) => {
      if (e.target.closest("button") || e.target.type === "radio") return;
      const pid = card.dataset.id;
      card.querySelector(".profile-radio").checked = true;
      chrome.storage.local.set({ activeProfileId: pid }, () => {
        loadProfiles((profiles, activeId) => renderProfileList(profiles, activeId));
      });
    });
  });
}

// ══════════════════════════════════════════════════════════════════
// PROFILE EDITOR
// ══════════════════════════════════════════════════════════════════
let editorProfileIdx = -1; // -1 = new

function openEditor(profile, idx) {
  editorProfileIdx = idx !== undefined ? idx : -1;
  const editor = document.getElementById("profileEditor");
  editor.classList.add("open");

  document.getElementById("editorTitle").textContent = idx !== undefined ? "✏️ Edit Profile" : "➕ New Profile";
  document.getElementById("edName").value     = profile?.name     || "";
  document.getElementById("edSkills").value   = profile?.skills   || "";
  document.getElementById("edCertNote").value = profile?.certNote || "";

  renderLinksEditor(profile?.links || []);
  renderWorkEditor(profile?.work   || []);
  renderEduEditor(profile?.edu     || []);
  renderCertsEditor(profile?.certs || []);

  editor.scrollIntoView({ behavior: "smooth", block: "start" });
}

function closeEditor() {
  document.getElementById("profileEditor").classList.remove("open");
  editorProfileIdx = -1;
}

// ── Links ──────────────────────────────────────────────────────
const LINK_ICONS = ["📧","📱","📍","💼","🐦","🌐","💻","📂","🔗"];
function renderLinksEditor(links) {
  const container = document.getElementById("linksContainer");
  container.innerHTML = "";
  links.forEach((l, i) => addLinkRow(container, l, i));
}

function addLinkRow(container, link, i) {
  const div = document.createElement("div");
  div.className = "link-row";
  div.dataset.idx = i;
  div.innerHTML = `
    <select class="link-icon-sel" style="width:46px;padding:4px 4px;font-size:13px;background:#111118;color:#e0e0e0;border:1px solid #1e1e2e;border-radius:6px;">
      ${LINK_ICONS.map(ic => `<option value="${ic}" ${ic === (link?.icon || "🔗") ? "selected" : ""}>${ic}</option>`).join("")}
    </select>
    <input type="text" class="link-label-inp sm" placeholder="Label (e.g. Gmail)" style="width:80px;flex:none;" value="${escAttr(link?.label || "")}" />
    <input type="text" class="link-val-inp sm" placeholder="Value / URL" style="flex:1;" value="${escAttr(link?.value || "")}" />
    <button class="link-del" title="Remove">×</button>
  `;
  div.querySelector(".link-del").addEventListener("click", () => {
    div.remove();
    saveEditorToStorage();   // persist deletion immediately
  });
  container.appendChild(div);
}

document.getElementById("addLinkBtn").addEventListener("click", () => {
  const container = document.getElementById("linksContainer");
  addLinkRow(container, {}, container.children.length);
});

function collectLinks() {
  return Array.from(document.getElementById("linksContainer").children).map(div => ({
    icon:  div.querySelector(".link-icon-sel")?.value  || "🔗",
    label: div.querySelector(".link-label-inp")?.value.trim() || "",
    value: div.querySelector(".link-val-inp")?.value.trim()   || "",
  })).filter(l => l.value);
}

// ── Work Experience ───────────────────────────────────────────
function renderWorkEditor(works) {
  const container = document.getElementById("workContainer");
  container.innerHTML = "";
  works.forEach((w, i) => addWorkEntry(container, w, i));
}

function addWorkEntry(container, work, i) {
  const div = document.createElement("div");
  div.className = "entry-card";
  div.innerHTML = `
    <button class="entry-del-btn" title="Remove">×</button>
    <div class="mini-row">
      <div><label style="margin-bottom:4px;">Company</label><input type="text" class="sm w-company" placeholder="e.g. Google" value="${escAttr(work?.company || "")}" /></div>
      <div><label style="margin-bottom:4px;">Job Title <span class="opt-label">(optional)</span></label><input type="text" class="sm w-role" placeholder="e.g. Software Engineer" value="${escAttr(work?.role || "")}" /></div>
    </div>
    <div class="mini-row">
      <div><label style="margin-bottom:4px;">From <span class="opt-label">(optional)</span></label><input type="text" class="sm w-from" placeholder="2020" value="${escAttr(work?.from || "")}" /></div>
      <div><label style="margin-bottom:4px;">To <span class="opt-label">(optional)</span></label><input type="text" class="sm w-to" placeholder="Present" value="${escAttr(work?.to || "")}" /></div>
    </div>
    <label style="margin-bottom:4px;">Responsibilities / Bullets <span class="opt-label">(optional)</span></label>
    <textarea class="sm w-bullets" rows="3" placeholder="Key responsibilities, one per line...">${escAttr(work?.bullets || "")}</textarea>
  `;
  div.querySelector(".entry-del-btn").addEventListener("click", () => {
    div.remove();
    saveEditorToStorage();   // persist deletion immediately
  });
  container.appendChild(div);
}

document.getElementById("addWorkBtn").addEventListener("click", () => {
  const container = document.getElementById("workContainer");
  addWorkEntry(container, {}, container.children.length);
});

function collectWork() {
  return Array.from(document.getElementById("workContainer").children).map(div => ({
    company: div.querySelector(".w-company")?.value.trim() || "",
    role:    div.querySelector(".w-role")?.value.trim()    || "",
    from:    div.querySelector(".w-from")?.value.trim()    || "",
    to:      div.querySelector(".w-to")?.value.trim()      || "",
    bullets: div.querySelector(".w-bullets")?.value.trim() || "",
  })).filter(w => w.company);
}

// ── Education ─────────────────────────────────────────────────
function renderEduEditor(edus) {
  const container = document.getElementById("eduContainer");
  container.innerHTML = "";
  edus.forEach((e, i) => addEduEntry(container, e, i));
}

function addEduEntry(container, edu, i) {
  const div = document.createElement("div");
  div.className = "entry-card";
  div.innerHTML = `
    <button class="entry-del-btn" title="Remove">×</button>
    <div class="mini-row">
      <div><label style="margin-bottom:4px;">Institution</label><input type="text" class="sm e-inst" placeholder="e.g. MIT" value="${escAttr(edu?.institution || "")}" /></div>
      <div><label style="margin-bottom:4px;">Degree <span class="opt-label">(optional)</span></label><input type="text" class="sm e-deg" placeholder="e.g. BSCS, MBA" value="${escAttr(edu?.degree || "")}" /></div>
    </div>
    <div class="mini-row">
      <div><label style="margin-bottom:4px;">From <span class="opt-label">(optional)</span></label><input type="text" class="sm e-from" placeholder="2016" value="${escAttr(edu?.from || "")}" /></div>
      <div><label style="margin-bottom:4px;">To <span class="opt-label">(optional)</span></label><input type="text" class="sm e-to" placeholder="2020" value="${escAttr(edu?.to || "")}" /></div>
    </div>
    <label style="margin-bottom:4px;">Notes <span class="opt-label">(optional — GPA, honours, etc.)</span></label>
    <input type="text" class="sm e-note" placeholder="e.g. Gold Medal, CGPA 3.97" value="${escAttr(edu?.note || "")}" />
  `;
  div.querySelector(".entry-del-btn").addEventListener("click", () => {
    div.remove();
    saveEditorToStorage();   // persist deletion immediately
  });
  container.appendChild(div);
}

document.getElementById("addEduBtn").addEventListener("click", () => {
  const container = document.getElementById("eduContainer");
  addEduEntry(container, {}, container.children.length);
});

function collectEdu() {
  return Array.from(document.getElementById("eduContainer").children).map(div => ({
    institution: div.querySelector(".e-inst")?.value.trim() || "",
    degree:      div.querySelector(".e-deg")?.value.trim()  || "",
    from:        div.querySelector(".e-from")?.value.trim() || "",
    to:          div.querySelector(".e-to")?.value.trim()   || "",
    note:        div.querySelector(".e-note")?.value.trim() || "",
  })).filter(e => e.institution);
}

// ── Certifications ────────────────────────────────────────────
function renderCertsEditor(certs) {
  const container = document.getElementById("certContainer");
  container.innerHTML = "";
  (certs || []).forEach((c, i) => addCertEntry(container, c, i));
}

function addCertEntry(container, cert, i) {
  const div = document.createElement("div");
  div.className = "entry-card";
  div.innerHTML = `
    <button class="entry-del-btn" title="Remove">×</button>
    <div class="mini-row">
      <div><label style="margin-bottom:4px;">Certificate Name <span class="opt-label">(optional)</span></label><input type="text" class="sm c-name" placeholder="e.g. AWS Certified Developer" value="${escAttr(cert?.name || "")}" /></div>
      <div><label style="margin-bottom:4px;">Issuing Platform <span class="opt-label">(optional)</span></label><input type="text" class="sm c-issuer" placeholder="e.g. Coursera, AWS" value="${escAttr(cert?.issuer || "")}" /></div>
    </div>
    <label style="margin-bottom:4px;">Certificate Link <span class="opt-label">(optional)</span></label>
    <input type="text" class="sm c-link" placeholder="https://credential.link/..." value="${escAttr(cert?.link || "")}" style="margin-bottom:8px;" />
    <label style="margin-bottom:4px;">Description <span class="opt-label">(optional)</span></label>
    <textarea class="sm c-desc" rows="2" placeholder="Brief description of what this certification covers...">${escAttr(cert?.description || "")}</textarea>
  `;
  div.querySelector(".entry-del-btn").addEventListener("click", () => {
    div.remove();
    saveEditorToStorage();
  });
  container.appendChild(div);
}

document.getElementById("addCertBtn").addEventListener("click", () => {
  const container = document.getElementById("certContainer");
  addCertEntry(container, {}, container.children.length);
});

function collectCerts() {
  return Array.from(document.getElementById("certContainer").children).map(div => ({
    name:        div.querySelector(".c-name")?.value.trim()   || "",
    issuer:      div.querySelector(".c-issuer")?.value.trim() || "",
    link:        div.querySelector(".c-link")?.value.trim()   || "",
    description: div.querySelector(".c-desc")?.value.trim()   || "",
  })).filter(c => c.name || c.issuer || c.link || c.description);
}

// ── Silent auto-save: persist current editor state to storage immediately ─────
// Called whenever an entry is deleted (×) so the change survives close/reopen.
function saveEditorToStorage() {
  const name = document.getElementById("edName").value.trim();
  if (!name) return;   // editor not fully open yet — skip
  if (editorProfileIdx < 0) return;   // new unsaved profile — skip (no id yet)

  const profile = {
    name,
    links:    collectLinks(),
    work:     collectWork(),
    edu:      collectEdu(),
    certs:    collectCerts(),
    certNote: document.getElementById("edCertNote").value.trim(),
    skills:   document.getElementById("edSkills").value.trim(),
  };

  chrome.storage.local.get(["profiles", "activeProfileId"], (data) => {
    const profiles = data.profiles || DEFAULT_PROFILES;
    if (editorProfileIdx >= 0 && profiles[editorProfileIdx]) {
      profile.id = profiles[editorProfileIdx].id;
      profiles[editorProfileIdx] = profile;
      chrome.storage.local.set({ profiles }, () => {
        // Update header badge silently
        loadProfiles((p, a) => {
          const badge = document.getElementById("headerProfileBadge");
          if (badge) {
            const active = p.find(x => x.id === a);
            if (active) badge.textContent = "👤 " + active.name;
          }
        });
      });
    }
  });
}

// ── Save profile from editor ───────────────────────────────────
document.getElementById("saveProfileBtn").addEventListener("click", () => {
  const name = document.getElementById("edName").value.trim();
  if (!name) { alert("Please enter a name."); return; }

  const profile = {
    id:       editorProfileIdx >= 0 ? null : generateId(), // will be set below
    name,
    links:    collectLinks(),
    work:     collectWork(),
    edu:      collectEdu(),
    certs:    collectCerts(),
    certNote: document.getElementById("edCertNote").value.trim(),
    skills:   document.getElementById("edSkills").value.trim(),
  };

  chrome.storage.local.get(["profiles", "activeProfileId"], (data) => {
    let profiles = data.profiles || DEFAULT_PROFILES;
    let activeId = data.activeProfileId;

    if (editorProfileIdx >= 0 && profiles[editorProfileIdx]) {
      // Editing existing
      profile.id = profiles[editorProfileIdx].id;
      profiles[editorProfileIdx] = profile;
    } else {
      // New profile
      if (!profile.id) profile.id = generateId();
      profiles.push(profile);
      activeId = profile.id; // auto-select new profile
    }

    chrome.storage.local.set({ profiles, activeProfileId: activeId }, () => {
      const msg = document.getElementById("profileSavedMsg");
      msg.textContent = "✓ Saved!";
      setTimeout(() => { msg.textContent = ""; closeEditor(); }, 1000);
      loadProfiles((profiles, activeId) => renderProfileList(profiles, activeId));
    });
  });
});

document.getElementById("editorCloseBtn").addEventListener("click", closeEditor);
document.getElementById("addProfileBtn").addEventListener("click", () => openEditor(null));

// ══════════════════════════════════════════════════════════════════
// PERSISTENCE — form fields
// ══════════════════════════════════════════════════════════════════
function persistFields() {
  chrome.storage.local.set({
    formDraft: {
      jobTitle:    document.getElementById("jobTitle").value,
      jobDesc:     document.getElementById("jobDesc").value,
      yearsExp:    document.getElementById("yearsExp").value,
      companyName: document.getElementById("companyName").value,
      companyUrl:  document.getElementById("companyUrl").value,
    }
  });
}

function restoreFields() {
  chrome.storage.local.get("formDraft", (data) => {
    const d = data.formDraft || {};
    if (d.jobTitle    !== undefined) document.getElementById("jobTitle").value    = d.jobTitle;
    if (d.jobDesc     !== undefined) document.getElementById("jobDesc").value     = d.jobDesc;
    if (d.yearsExp    !== undefined) document.getElementById("yearsExp").value    = d.yearsExp;
    if (d.companyName !== undefined) document.getElementById("companyName").value = d.companyName;
    if (d.companyUrl  !== undefined) document.getElementById("companyUrl").value  = d.companyUrl;
  });
}

// ══════════════════════════════════════════════════════════════════
// TAB SWITCHING
// ══════════════════════════════════════════════════════════════════
function switchTab(name) {
  document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
  document.querySelectorAll(".panel").forEach(p => p.classList.remove("active"));
  document.getElementById("tab-" + name).classList.add("active");
  document.getElementById("panel-" + name).classList.add("active");
  if (name === "history") loadHistory();
  if (name === "profile") loadProfiles((profiles, activeId) => renderProfileList(profiles, activeId));
}

// ══════════════════════════════════════════════════════════════════
// UI TEMPLATE SELECTION
// ══════════════════════════════════════════════════════════════════
let currentUITemplate = "ui1";

const UI_TEMPLATE_META = {
  ui1: { label: "UI 1", title: "Classic Executive",  desc: "Centered header · B&W · 2-col projects" },
  ui2: { label: "UI 2", title: "Modern Sidebar",     desc: "Teal sidebar · 2-column layout" },
  ui3: { label: "UI 3", title: "Contemporary Card",  desc: "Navy & gold · Asymmetric header" },
  ui4: { label: "UI 4", title: "Executive Dark",     desc: "Charcoal sidebar · Gold accent" },
  ui5: { label: "UI 5", title: "Clean Minimal",      desc: "White canvas · Emerald accent" },
  ui6: { label: "UI 6", title: "Bold Split",         desc: "Indigo header · Coral accent" },
};

function setUITemplate(id) {
  currentUITemplate = id;
  Object.keys(UI_TEMPLATE_META).forEach(t => {
    const btn = document.getElementById("uiTpl_" + t);
    if (btn) btn.classList.toggle("active", t === id);
  });
  chrome.storage.local.set({ uiTemplate: id });
}

// ══════════════════════════════════════════════════════════════════
// OUTPUT FORMAT + PAGE LAYOUT
// ══════════════════════════════════════════════════════════════════
const FORMAT_KEY = "cv_output_format";   // "pdf" | "doc"
const LAYOUT_KEY = "cv_page_layout";     // "single" | "multi"
let currentOutputFormat = "pdf";
let currentPageLayout   = "single";

function formatLabel()   { return currentOutputFormat === "doc" ? "DOC" : "PDF"; }
function downloadLabel() { return "⬇ Download " + formatLabel(); }

function updateFormatUI() {
  document.querySelectorAll('input[name="cvOutputFormat"]').forEach(r => { r.checked = r.value === currentOutputFormat; });
  document.querySelectorAll('input[name="cvPageLayout"]').forEach(r => { r.checked = r.value === currentPageLayout; });
  document.getElementById("outputFormatHelp").textContent = currentOutputFormat === "doc" ? "Editable Word document." : "";
  document.getElementById("pageLayoutHelp").textContent   = currentPageLayout === "multi"
    ? "Best for 5+ years experience. Sections never split across pages." : "";
  const dl = document.getElementById("downloadCVBtn");
  if (dl && dl.style.display !== "none" && !/Downloading|Downloaded/.test(dl.textContent)) dl.textContent = downloadLabel();
}

function restoreFormatLayout() {
  chrome.storage.local.get([FORMAT_KEY, LAYOUT_KEY], (d) => {
    currentOutputFormat = d[FORMAT_KEY] === "doc"   ? "doc"   : "pdf";
    currentPageLayout   = d[LAYOUT_KEY] === "multi" ? "multi" : "single";
    updateFormatUI();
  });
}

function wireFormatLayout() {
  document.querySelectorAll('input[name="cvOutputFormat"]').forEach(r => r.addEventListener("change", () => {
    if (!r.checked) return;
    currentOutputFormat = r.value;
    chrome.storage.local.set({ [FORMAT_KEY]: currentOutputFormat });
    updateFormatUI();
  }));
  document.querySelectorAll('input[name="cvPageLayout"]').forEach(r => r.addEventListener("change", () => {
    if (!r.checked) return;
    currentPageLayout = r.value;
    chrome.storage.local.set({ [LAYOUT_KEY]: currentPageLayout });
    updateFormatUI();
  }));
}

// ══════════════════════════════════════════════════════════════════
// PROVIDER TOGGLE
// ══════════════════════════════════════════════════════════════════
let currentProvider = "cerebras";

function setProvider(prov) {
  currentProvider = prov;
  const labels = { cerebras: "Cerebras — fast & free", groq: "Groq — fast & free", gemini: "Gemini — free & smart", qwen: "Qwen — free tier (DashScope)", ollama: "Ollama — local" };
  document.getElementById("headerSub").textContent = labels[prov] || prov;

  ["cerebras", "groq", "gemini", "qwen", "ollama"].forEach(p => {
    const idMap = { cerebras: "provCerebras", groq: "provGroq", gemini: "provGemini", qwen: "provQwen", ollama: "provOllama" };
    const btn = document.getElementById(idMap[p]);
    if (btn) btn.classList.toggle("active", p === prov);
    const sec = document.getElementById(p + "Section");
    if (sec) sec.style.display = p === prov ? "block" : "none";
  });

  chrome.storage.local.set({ provider: prov });
}

// ══════════════════════════════════════════════════════════════════
// KEY MANAGEMENT
// ══════════════════════════════════════════════════════════════════
function renderKeyList(listId, keys, statuses) {
  const list = document.getElementById(listId);
  if (!list) return;

  if (!keys.length) {
    const phMap = {
      cerebrasKeyList: 'No keys yet.<br>Get one free at <a href="https://cloud.cerebras.ai" target="_blank" style="color:#60a5fa">cloud.cerebras.ai</a>',
      groqKeyList:     'No keys yet.<br>Get one free at <a href="https://console.groq.com" target="_blank" style="color:#60a5fa">console.groq.com</a>',
      geminiKeyList:   'No keys yet.<br>Get one free at <a href="https://aistudio.google.com" target="_blank" style="color:#60a5fa">aistudio.google.com</a>',
      qwenKeyList:     'No keys yet.<br>Get one free at <a href="https://bailian.console.aliyun.com" target="_blank" style="color:#f59e0b">bailian.console.aliyun.com</a>',
    };
    const ph = phMap[listId] || 'No keys yet.';
    list.innerHTML = `<div style="font-size:11px;color:#333;text-align:center;padding:10px 0;">${ph}</div>`;
    return;
  }

  list.innerHTML = keys.map((k, i) => {
    const st    = statuses ? statuses[i] : null;
    const cls   = st === "ok" ? "ok" : st === "rate_limited" ? "limited" : (st && st !== "idle") ? "invalid" : "";
    const badge = st === "ok"           ? '<span class="key-status ks-ok">✓ OK</span>'
                : st === "rate_limited" ? '<span class="key-status ks-limited">⚠ Limited</span>'
                : (st && st !== "idle") ? '<span class="key-status ks-invalid">✗ Bad</span>'
                :                        '<span class="key-status ks-idle">—</span>';
    return `<div class="key-row ${cls}">
      <span class="key-num">${i + 1}</span>
      <input class="key-input" type="password" value="${escAttr(k)}"
        placeholder="API key..."
        data-idx="${i}" data-list="${listId}" />
      ${badge}
      <button class="key-del" data-idx="${i}" data-list="${listId}" title="Remove">×</button>
    </div>`;
  }).join("");

  list.querySelectorAll(".key-del").forEach(btn => {
    btn.addEventListener("click", () => {
      const listStoreMap = { cerebrasKeyList: "cerebrasKeys", groqKeyList: "groqKeys", geminiKeyList: "geminiKeys", qwenKeyList: "qwenKeys" };
      const storeKey = listStoreMap[btn.dataset.list] || "groqKeys";
      chrome.storage.local.get(storeKey, (data) => {
        const keys = (data[storeKey] || []).slice();
        keys.splice(parseInt(btn.dataset.idx), 1);
        chrome.storage.local.set({ [storeKey]: keys }, () => renderKeyList(btn.dataset.list, keys, null));
      });
    });
  });

  list.querySelectorAll(".key-input").forEach(inp => {
    inp.addEventListener("input", () => {
      const listStoreMap2 = { cerebrasKeyList: "cerebrasKeys", groqKeyList: "groqKeys", geminiKeyList: "geminiKeys", qwenKeyList: "qwenKeys" };
      const storeKey = listStoreMap2[inp.dataset.list] || "groqKeys";
      const keys = Array.from(document.querySelectorAll(`#${inp.dataset.list} .key-input`)).map(i => i.value.trim());
      chrome.storage.local.set({ [storeKey]: keys });
    });
  });
}

function addKey(listId, storeKey) {
  chrome.storage.local.get(storeKey, (data) => {
    const keys = (data[storeKey] || []).slice();
    keys.push("");
    chrome.storage.local.set({ [storeKey]: keys }, () => {
      renderKeyList(listId, keys, null);
      const inputs = document.querySelectorAll(`#${listId} .key-input`);
      if (inputs.length) inputs[inputs.length - 1].focus();
    });
  });
}

// ══════════════════════════════════════════════════════════════════
// CHECK KEYS
// ══════════════════════════════════════════════════════════════════
async function checkCerebrasKeys() {
  chrome.storage.local.get(["cerebrasKeys", "cerebrasModel"], async (data) => {
    const keys  = (data.cerebrasKeys || []).filter(k => k && k.trim());
    const model = data.cerebrasModel || "gpt-oss-120b";
    const btn   = document.getElementById("checkCerebrasKeysBtn");
    const sumEl = document.getElementById("cerebrasKeySummary");
    if (!keys.length) { sumEl.innerHTML = '<span style="font-size:10px;color:#f59e0b">Add a key first</span>'; return; }
    btn.textContent = "Checking..."; btn.disabled = true; sumEl.innerHTML = '';
    try {
      const r    = await fetch(`${SERVER}/check-cerebras-keys`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys, model }), signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(`Server error ${r.status}`);
      const resp = await r.json();
      const sts  = resp.results.map(x => x.status);
      renderKeyList("cerebrasKeyList", keys, sts);
      const ok = sts.filter(s => s === "ok").length, lm = sts.filter(s => s === "rate_limited").length, iv = sts.filter(s => !["ok","rate_limited"].includes(s)).length;
      sumEl.innerHTML = (ok ? `<span class="ks-pill ok">${ok} OK</span>` : "") + (lm ? `<span class="ks-pill limited">${lm} Limited</span>` : "") + (iv ? `<span class="ks-pill invalid">${iv} Invalid</span>` : "");
    } catch(e) {
      sumEl.innerHTML = `<span style="font-size:10px;color:#f87171">${e.message !== "Failed to fetch" ? e.message : "Cannot reach server"}</span>`;
    }
    btn.textContent = "🔍 Check all keys"; btn.disabled = false;
  });
}

async function checkGroqKeys() {
  chrome.storage.local.get(["groqKeys", "groqModel"], async (data) => {
    const keys  = (data.groqKeys || []).filter(k => k && k.trim());
    const model = data.groqModel || "openai/gpt-oss-20b";
    const btn   = document.getElementById("checkGroqKeysBtn");
    const sumEl = document.getElementById("groqKeySummary");
    if (!keys.length) { sumEl.innerHTML = '<span style="font-size:10px;color:#f59e0b">Add a key first</span>'; return; }
    btn.textContent = "Checking..."; btn.disabled = true; sumEl.innerHTML = '';
    try {
      const r    = await fetch(`${SERVER}/check-groq-keys`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys, model }), signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(`Server error ${r.status}`);
      const resp = await r.json();
      const sts  = resp.results.map(x => x.status);
      renderKeyList("groqKeyList", keys, sts);
      const ok = sts.filter(s => s === "ok").length, lm = sts.filter(s => s === "rate_limited").length, rs = sts.filter(s => s === "restricted").length, iv = sts.filter(s => !["ok","rate_limited","restricted"].includes(s)).length;
      sumEl.innerHTML = (ok ? `<span class="ks-pill ok">${ok} OK</span>` : "") + (lm ? `<span class="ks-pill limited">${lm} Limited</span>` : "") + (rs ? `<span class="ks-pill invalid">${rs} Restricted</span>` : "") + (iv ? `<span class="ks-pill invalid">${iv} Invalid</span>` : "");
    } catch(e) {
      sumEl.innerHTML = `<span style="font-size:10px;color:#f87171">${e.message !== "Failed to fetch" ? e.message : "Cannot reach server"}</span>`;
    }
    btn.textContent = "🔍 Check all keys"; btn.disabled = false;
  });
}

async function checkGeminiKeys() {
  chrome.storage.local.get(["geminiKeys", "geminiModel"], async (data) => {
    const keys  = (data.geminiKeys || []).filter(k => k && k.trim());
    const model = data.geminiModel || "gemini-2.5-flash";
    const btn   = document.getElementById("checkGeminiKeysBtn");
    const sumEl = document.getElementById("geminiKeySummary");
    if (!keys.length) { sumEl.innerHTML = '<span style="font-size:10px;color:#f59e0b">Add a key first</span>'; return; }
    btn.textContent = "Checking..."; btn.disabled = true; sumEl.innerHTML = "";
    try {
      const r    = await fetch(`${SERVER}/check-gemini-keys`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys, model }), signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(`Server error ${r.status}`);
      const resp = await r.json();
      const sts  = resp.results.map(x => x.status);
      renderKeyList("geminiKeyList", keys, sts);
      const ok = sts.filter(s => s === "ok").length, lm = sts.filter(s => s === "rate_limited").length, iv = sts.filter(s => !["ok","rate_limited"].includes(s)).length;
      sumEl.innerHTML = (ok ? `<span class="ks-pill ok">${ok} OK</span>` : "") + (lm ? `<span class="ks-pill limited">${lm} Limited</span>` : "") + (iv ? `<span class="ks-pill invalid">${iv} Invalid</span>` : "");
    } catch(e) {
      sumEl.innerHTML = `<span style="font-size:10px;color:#f87171">${e.message !== "Failed to fetch" ? e.message : "Cannot reach server"}</span>`;
    }
    btn.textContent = "🔍 Check all keys"; btn.disabled = false;
  });
}

async function checkQwenKeys() {
  chrome.storage.local.get(["qwenKeys", "qwenModel"], async (data) => {
    const keys  = (data.qwenKeys || []).filter(k => k && k.trim());
    const model = data.qwenModel || "qwen-turbo";
    const btn   = document.getElementById("checkQwenKeysBtn");
    const sumEl = document.getElementById("qwenKeySummary");
    if (!keys.length) { sumEl.innerHTML = '<span style="font-size:10px;color:#f59e0b">Add a key first</span>'; return; }
    btn.textContent = "Checking..."; btn.disabled = true; sumEl.innerHTML = '';
    try {
      const r    = await fetch(`${SERVER}/check-qwen-keys`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keys, model }), signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error(`Server error ${r.status}`);
      const resp = await r.json();
      const sts  = resp.results.map(x => x.status);
      renderKeyList("qwenKeyList", keys, sts);
      const ok = sts.filter(s => s === "ok").length, lm = sts.filter(s => s === "rate_limited").length, iv = sts.filter(s => !["ok","rate_limited"].includes(s)).length;
      sumEl.innerHTML = (ok ? `<span class="ks-pill ok">${ok} OK</span>` : "") + (lm ? `<span class="ks-pill limited">${lm} Limited</span>` : "") + (iv ? `<span class="ks-pill invalid">${iv} Invalid</span>` : "");
    } catch(e) {
      sumEl.innerHTML = `<span style="font-size:10px;color:#f87171">${e.message !== "Failed to fetch" ? e.message : "Cannot reach server"}</span>`;
    }
    btn.textContent = "🔍 Check all keys"; btn.disabled = false;
  });
}

// Header indicator: green as soon as the backend answers /health (independent of Ollama).
async function checkServer(retries = 2) {
  const dot = document.getElementById("serverDot");
  const txt = document.getElementById("serverStatusText");
  const wrap = document.getElementById("serverStatus");
  if (!dot) return;
  dot.className = "dot chk"; txt.textContent = "Connecting";
  for (let i = 0; i <= retries; i++) {
    try {
      const r = await fetch(`${SERVER}/health`, { signal: AbortSignal.timeout(8000), cache: "no-store" });
      const d = await r.json();
      if (r.ok && d.status === "ok") {
        dot.className = "dot ok"; txt.textContent = "Server live";
        wrap.title = "Backend connected";
        return;
      }
    } catch {}
    if (i < retries) await new Promise(res => setTimeout(res, 2000));
  }
  dot.className = "dot err"; txt.textContent = "Server offline";
  wrap.title = "Cannot reach the backend";
}

async function checkOllama() {
  const dot = document.getElementById("ollamaDot");
  const txt = document.getElementById("ollamaStatusText");
  dot.className = "dot chk"; txt.textContent = "Checking...";
  try {
    const r    = await fetch(`${SERVER}/health`, { signal: AbortSignal.timeout(5000) });
    const data = await r.json();
    if (data.ollama === "ok") { dot.className = "dot ok"; txt.textContent = "Ollama connected"; }
    else                      { dot.className = "dot chk"; txt.textContent = "Server live - Ollama not running (only needed for the local model)"; }
  } catch {
    dot.className = "dot err"; txt.textContent = "Cannot reach server";
  }
}

// ══════════════════════════════════════════════════════════════════
// UI HELPERS
// ══════════════════════════════════════════════════════════════════
function setStatus(text, type) {
  const el = document.getElementById("statusMsg");
  el.textContent = text; el.className = type || "";
}
function setProgress(pct) {
  const wrap = document.getElementById("progressWrap");
  const bar  = document.getElementById("progressBar");
  if (pct <= 0) { wrap.style.display = "none"; bar.style.width = "0%"; return; }
  wrap.style.display = "block"; bar.style.width = pct + "%";
}
function setLoading(on) {
  document.getElementById("generateBtn").disabled  = on;
  document.getElementById("spinner").style.display = on ? "inline-block" : "none";
  document.getElementById("btnText").textContent   = on ? "Generating..." : "✨ Generate CV";
}
function showDownloadBtn(label) {
  const b = document.getElementById("downloadCVBtn");
  b.textContent = downloadLabel();   // "Download PDF" / "Download DOC"
  b.style.display = "block";
}
function hideDownloadBtn() {
  document.getElementById("downloadCVBtn").style.display = "none";
}
function showActiveKey(info) {
  const bar = document.getElementById("activeKeyBar");
  if (!bar) return;
  if (info) { bar.textContent = info; bar.style.display = "block"; }
  else       { bar.style.display = "none"; }
}
function escAttr(s) {
  return (s || "").replace(/&/g,"&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
}

// ══════════════════════════════════════════════════════════════════
// WAITING MESSAGES + ELAPSED TIMER
// ══════════════════════════════════════════════════════════════════
const WAITING_MSGS = [
  "Reading the job description...",
  "Identifying tech domain and stack...",
  "Tailoring experience bullets...",
  "Building skills section...",
  "Generating projects and keywords...",
  "Almost done — finalising CV...",
];
let waitMsgTimer = null, waitMsgIdx = 0;
let elapsedTimer = null, elapsedSec  = 0;
let pollTimer    = null;
let watchdogTimer = null;
const WATCHDOG_MS = 62000; // 62 s — free the button if no response

function startWaiting() {
  waitMsgIdx = 0; setStatus(WAITING_MSGS[0], "inf");
  waitMsgTimer = setInterval(() => {
    waitMsgIdx = (waitMsgIdx + 1) % WAITING_MSGS.length;
    setStatus(WAITING_MSGS[waitMsgIdx], "inf");
  }, 6000);
}
function stopWaiting() { clearInterval(waitMsgTimer); waitMsgTimer = null; }

function startElapsedTimer(from) {
  elapsedSec = from || 0;
  elapsedTimer = setInterval(() => {
    elapsedSec++;
    const m = Math.floor(elapsedSec / 60), s = elapsedSec % 60;
    const bt = document.getElementById("btnText");
    if (bt) bt.textContent = "Generating... " + (m > 0 ? m + "m " : "") + s + "s";
  }, 1000);
}
function stopElapsedTimer() { clearInterval(elapsedTimer); elapsedTimer = null; }

// ══════════════════════════════════════════════════════════════════
// POLLING
// ══════════════════════════════════════════════════════════════════

// Guard: prevents onDone / onError firing twice when both the
// storage-poll AND the runtime message arrive for the same generation.
let _genHandled = false;

function startPolling() {
  stopPolling();
  _genHandled = false;   // reset guard for every new generation
  pollTimer = setInterval(() => {
    chrome.storage.local.get(["genStatus", "genError"], (data) => {
      if      (data.genStatus === "done")  { stopPolling(); onDone(); }
      else if (data.genStatus === "error") { stopPolling(); onError(data.genError); }
    });
  }, 2000);
}
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
function stopWatchdog() { clearTimeout(watchdogTimer); watchdogTimer = null; }

function onDone() {
  // Deduplicate: both the poll and the runtime message can fire onDone.
  // Only the first call does anything; the second is silently ignored.
  if (_genHandled) return;
  _genHandled = true;

  stopWaiting(); stopElapsedTimer(); stopWatchdog();
  setLoading(false); setProgress(0);
  setStatus("CV ready — downloading…", "inf");
  chrome.storage.local.get("lastKeyUsed", (d) => {
    if (d.lastKeyUsed) showActiveKey("Used key: " + d.lastKeyUsed);
  });
  showDownloadBtn("⬇ Download again");
  // Auto-trigger the download — runs exactly once per generation.
  downloadCV();
}

function onError(msg) {
  if (_genHandled) return;
  _genHandled = true;

  stopWaiting(); stopElapsedTimer(); stopWatchdog();
  setLoading(false); setProgress(0);
  showActiveKey(null);
  const lines = (msg || "Unknown error").split("\n").map(l => l.trim()).filter(Boolean);
  const firstLine = lines[0] || "Unknown error";
  const fixLine = lines.find(l => l.startsWith("FIX:"));
  setStatus(fixLine ? `${firstLine}\n${fixLine}` : firstLine, "err");
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "genDone")  { stopPolling(); onDone(); }
  if (msg.type === "genError") { stopPolling(); onError(msg.error); }
});

// ══════════════════════════════════════════════════════════════════
// GENERATE
// ══════════════════════════════════════════════════════════════════
function generateCV() {
  const jobTitle    = document.getElementById("jobTitle").value.trim();
  const jobDesc     = document.getElementById("jobDesc").value.trim();
  const yearsExp    = document.getElementById("yearsExp").value.trim();
  const companyName = document.getElementById("companyName").value.trim();
  const companyUrl  = document.getElementById("companyUrl").value.trim();

  if (!jobTitle || !jobDesc) {
    setStatus("Please enter a job title and paste the job description.", "err");
    return;
  }

  chrome.storage.local.get(
    ["profiles", "activeProfileId",
     "cerebrasKeys", "groqKeys", "geminiKeys", "qwenKeys", "provider",
     "cerebrasModel", "groqModel", "geminiModel", "qwenModel", "ollamaModel"],
    (data) => {
      const profiles  = data.profiles || DEFAULT_PROFILES;
      const activeId  = data.activeProfileId || (profiles[0]?.id);
      const activeP   = getActiveProfile(profiles, activeId);
      const profileTxt = profileToText(activeP);

      const provider      = data.provider      || "cerebras";
      const cerebrasKeys  = data.cerebrasKeys  || [];
      const groqKeys      = data.groqKeys      || [];
      const qwenKeys      = data.qwenKeys      || [];
      const geminiKeys    = data.geminiKeys    || [];
      const cerebrasModel = data.cerebrasModel || "gpt-oss-120b";
      const groqModel     = data.groqModel     || "openai/gpt-oss-20b";
      const geminiModel   = data.geminiModel   || "gemini-2.5-flash";
      const qwenModel     = data.qwenModel     || "qwen-plus";
      const ollamaModel   = data.ollamaModel   || "qwen2.5:7b";

      if (provider === "cerebras" && !cerebrasKeys.filter(k => k.trim()).length) { setStatus("Add a Cerebras key in Keys & Model tab.", "err"); switchTab("settings"); return; }
      if (provider === "groq"     && !groqKeys.filter(k => k.trim()).length)     { setStatus("Add a Groq key in Keys & Model tab.", "err");     switchTab("settings"); return; }
      if (provider === "gemini"   && !geminiKeys.filter(k => k.trim()).length)   { setStatus("Add a Gemini key in Keys & Model tab.", "err");   switchTab("settings"); return; }
      if (provider === "qwen"     && !qwenKeys.filter(k => k.trim()).length)     { setStatus("Add a Qwen / DashScope key in Keys & Model tab.", "err"); switchTab("settings"); return; }

      const modelMap = { cerebras: cerebrasModel, groq: groqModel, gemini: geminiModel, qwen: qwenModel, ollama: ollamaModel };

      _genHandled = false;          // reset before every new attempt
      setLoading(true); setProgress(60);
      hideDownloadBtn(); showActiveKey(null);
      startWaiting(); startElapsedTimer(0);
      // Hard 62-second watchdog: free the button even if background goes silent
      stopWatchdog();
      watchdogTimer = setTimeout(() => {
        stopPolling(); stopWaiting(); stopElapsedTimer();
        _genHandled = true;
        setLoading(false); setProgress(0);
        showActiveKey(null);
        setStatus("⏱ Timed out after 1 minute. Please try again.", "err");
      }, WATCHDOG_MS);

      chrome.runtime.sendMessage({
        action:       "startGenerate",
        jobTitle, jobDesc, yearsExp, companyName, companyUrl,
        provider,
        model:        modelMap[provider] || cerebrasModel,
        cerebrasKeys: cerebrasKeys.filter(k => k.trim()),
        groqKeys:     groqKeys.filter(k => k.trim()),
        qwenKeys:     qwenKeys.filter(k => k.trim()),
        geminiKeys:   geminiKeys.filter(k => k.trim()),
        ollamaModel,
        profile:      profileTxt,
        profileData:  activeP,   // full profile object for CV rendering
        uiTemplate:   currentUITemplate,
        outputFormat: currentOutputFormat,
        pageLayout:   currentPageLayout,
      }, (resp) => {
        if (!resp || !resp.started) {
          stopWaiting(); stopElapsedTimer();
          setLoading(false); setProgress(0);
          setStatus(resp?.reason || "Could not start. Is the server running?", "err");
        } else {
          startPolling();
        }
      });
    }
  );
}

// ══════════════════════════════════════════════════════════════════
// RE-DOWNLOAD
// ══════════════════════════════════════════════════════════════════
async function downloadCV() {
  const btn = document.getElementById("downloadCVBtn");
  btn.textContent = "Downloading...";
  try {
    // Route through background service worker which uses chrome.downloads API.
    // This is the only reliable download mechanism in a Chrome extension popup
    // (popup context Blob URLs and a.click() can be blocked or silently ignored).
    const result = await new Promise((resolve, reject) => {
      chrome.runtime.sendMessage({ action: "downloadCV" }, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else if (response && response.ok) {
          resolve(response);
        } else {
          reject(new Error((response && response.error) || "Download failed"));
        }
      });
    });

    btn.textContent = "✓ Downloaded!";
    setStatus("✓ " + formatLabel() + " downloaded to your Downloads folder!", "ok");
    setTimeout(() => { btn.textContent = downloadLabel(); }, 2000);
  } catch (e) {
    btn.textContent = downloadLabel();
    setStatus("Download error: " + e.message, "err");
  }
}

// ══════════════════════════════════════════════════════════════════
// HISTORY
// ══════════════════════════════════════════════════════════════════
function loadHistory() {
  chrome.storage.local.get("cvHistory", (data) => {
    const list = document.getElementById("histList");
    const hist = data.cvHistory || [];
    if (!hist.length) {
      list.innerHTML = '<div class="no-hist">No CVs generated yet.</div>';
      return;
    }
    list.innerHTML = hist.map((item, i) =>
      `<div class="hist-item" data-index="${i}">
        <div class="hist-title">${escAttr(item.meta.jobTitle || "Untitled")}</div>
        <div class="hist-meta">${escAttr(item.meta.date || "")} ${escAttr(item.meta.time || "")} · ${escAttr(item.meta.provider || item.meta.model || "")}</div>
        <button class="hist-dl-btn" data-index="${i}">⬇ Download</button>
      </div>`
    ).join("");

    list.querySelectorAll(".hist-dl-btn").forEach(btn => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.dataset.index);
        try {
          const storage = await new Promise(r => chrome.storage.local.get("cvHistory", r));
          const item = (storage.cvHistory || [])[idx];
          if (!item) throw new Error("Not found");
          const filename = (item.meta && item.meta.filename) || "CV.pdf";
          chrome.runtime.sendMessage({ action: "downloadHistCV", index: idx }, (response) => {
            if (response && response.ok) {
              setStatus("✓ Downloaded!", "ok");
            } else {
              setStatus("Download error: " + ((response && response.error) || "Unknown error"), "err");
            }
          });
        } catch (err) {
          setStatus("Download error: " + err.message, "err");
        }
      });
    });
  });
}

// ══════════════════════════════════════════════════════════════════
// INIT
// ══════════════════════════════════════════════════════════════════
document.addEventListener("DOMContentLoaded", async () => {
  checkServer();

  // ── Auth gate ──────────────────────────────────────────────────
  const authed = await checkAuthOrRedirect();
  if (!authed) return;  // redirecting to login.html

  // Tabs
  document.querySelectorAll(".tab[data-tab]").forEach(btn => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });
  document.getElementById("settingsBtn").addEventListener("click", () => switchTab("settings"));
  document.getElementById("logoutBtn").addEventListener("click", () => {
    if (confirm("Sign out? You will need your access key to log back in.")) logOut();
  });

  // Provider buttons
  document.getElementById("provCerebras").addEventListener("click",  () => setProvider("cerebras"));
  document.getElementById("provGroq").addEventListener("click",      () => setProvider("groq"));
  document.getElementById("provGemini").addEventListener("click",    () => setProvider("gemini"));
  document.getElementById("provQwen").addEventListener("click",      () => setProvider("qwen"));
  document.getElementById("provOllama").addEventListener("click",    () => setProvider("ollama"));

  // Key controls
  document.getElementById("addCerebrasKeyBtn").addEventListener("click",    () => addKey("cerebrasKeyList", "cerebrasKeys"));
  document.getElementById("checkCerebrasKeysBtn").addEventListener("click", checkCerebrasKeys);
  document.getElementById("cerebrasModelSelect").addEventListener("change", () => { chrome.storage.local.set({ cerebrasModel: document.getElementById("cerebrasModelSelect").value }); });

  document.getElementById("addGeminiKeyBtn").addEventListener("click",    () => addKey("geminiKeyList", "geminiKeys"));
  document.getElementById("checkGeminiKeysBtn").addEventListener("click", checkGeminiKeys);
  document.getElementById("geminiModelSelect").addEventListener("change", () => { chrome.storage.local.set({ geminiModel: document.getElementById("geminiModelSelect").value }); });

  document.getElementById("addGroqKeyBtn").addEventListener("click",    () => addKey("groqKeyList", "groqKeys"));
  document.getElementById("checkGroqKeysBtn").addEventListener("click", checkGroqKeys);
  document.getElementById("groqModelSelect").addEventListener("change", () => { chrome.storage.local.set({ groqModel: document.getElementById("groqModelSelect").value }); });

  document.getElementById("addQwenKeyBtn").addEventListener("click",    () => addKey("qwenKeyList", "qwenKeys"));
  document.getElementById("checkQwenKeysBtn").addEventListener("click", checkQwenKeys);
  document.getElementById("qwenModelSelect").addEventListener("change", () => { chrome.storage.local.set({ qwenModel: document.getElementById("qwenModelSelect").value }); });

  document.getElementById("checkOllamaBtn").addEventListener("click", checkOllama);
  document.getElementById("ollamaModelSelect").addEventListener("change", () => { chrome.storage.local.set({ ollamaModel: document.getElementById("ollamaModelSelect").value }); });

  // Generate + download
  document.getElementById("generateBtn").addEventListener("click",   generateCV);
  document.getElementById("downloadCVBtn").addEventListener("click", downloadCV);

  // Form persistence
  ["jobTitle", "jobDesc", "yearsExp", "companyName", "companyUrl"].forEach(id => {
    document.getElementById(id).addEventListener("input", persistFields);
  });

  // ══ RESTORE ALL STATE ══════════════════════════════════════════
  restoreFields();
  wireFormatLayout();
  restoreFormatLayout();

  // Load profiles (init on first open)
  loadProfiles((profiles, activeId) => renderProfileList(profiles, activeId));

  // Restore provider, keys, models
  chrome.storage.local.get(
    ["provider", "uiTemplate", "cerebrasKeys", "groqKeys", "geminiKeys", "qwenKeys",
     "cerebrasModel", "groqModel", "geminiModel", "qwenModel", "ollamaModel"],
    (data) => {
      setProvider(data.provider || "cerebras");

      Object.keys(UI_TEMPLATE_META).forEach(id => {
        const btn = document.getElementById("uiTpl_" + id);
        if (btn) btn.addEventListener("click", () => setUITemplate(id));
      });
      setUITemplate(data.uiTemplate || "ui1");

      renderKeyList("cerebrasKeyList", data.cerebrasKeys || [], null);
      renderKeyList("groqKeyList",     data.groqKeys     || [], null);
      renderKeyList("geminiKeyList",   data.geminiKeys   || [], null);
      renderKeyList("qwenKeyList",     data.qwenKeys     || [], null);

      const cerebrasModel = data.cerebrasModel || "gpt-oss-120b";

      const modelSelects = [
        ["geminiModelSelect",   data.geminiModel],
        ["qwenModelSelect",     data.qwenModel],
        ["ollamaModelSelect",   data.ollamaModel],
      ];
      modelSelects.forEach(([selId, val]) => {
        if (!val) return;
        const sel = document.getElementById(selId);
        if (!sel) return;
        const opt = Array.from(sel.options).find(o => o.value === val);
        if (opt) sel.value = val;
      });

      // Groq/Cerebras dropdowns are populated dynamically (live from the
      // provider APIs, via backend /models) instead of hardcoded <option>s.
      loadDynamicModels(cerebrasModel, data.groqModel);
    }
  );

  // Restore generation state
  chrome.storage.local.get(["genStatus", "genError", "pendingCV", "genMeta", "lastKeyUsed"], (data) => {
    if (data.genStatus === "running") {
      const elapsed = data.genMeta?.startedAt ? Math.floor((Date.now() - data.genMeta.startedAt) / 1000) : 0;
      if (elapsed > 62) {
        chrome.storage.local.set({ genStatus: "error", genError: "Timed out. Please try again." });
        setStatus("Previous generation timed out. Try again.", "err");
        if (data.pendingCV) showDownloadBtn("⬇ Download previous CV");
        return;
      }
      setLoading(true); setProgress(60); hideDownloadBtn();
      startWaiting(); startElapsedTimer(elapsed);
      setStatus("Resuming — still generating...", "inf");
      startPolling();
    } else if (data.genStatus === "done" && data.pendingCV) {
      showDownloadBtn("⬇ Download CV");
      setStatus("CV ready — click to download, or generate a new one.", "ok");
      if (data.lastKeyUsed) showActiveKey("Used key: " + data.lastKeyUsed);
    } else if (data.genStatus === "error") {
      setStatus("Last attempt failed: " + (data.genError || "unknown"), "err");
      if (data.pendingCV) showDownloadBtn("⬇ Download previous CV");
    } else if (data.pendingCV) {
      showDownloadBtn("⬇ Download CV");
    }
  });

});