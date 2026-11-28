// CV Builder AI — "Save profile" and "Auto load" buttons (Profiles tab).
(() => {
  const $ = (id) => document.getElementById(id);
  let mode = null; // "save" | "load"
  const SETTING_KEYS = ["cerebrasKeys", "groqKeys", "geminiKeys", "qwenKeys", "provider", "uiTemplate",
    "cerebrasModel", "groqModel", "geminiModel", "qwenModel", "ollamaModel"];

  const say = (text, cls) => { $("syncMsg").textContent = text; $("syncMsg").className = cls || ""; };
  const send = (message) => new Promise((resolve) => {
    chrome.runtime.sendMessage({ action: "sync", ...message }, (r) =>
      resolve(r || { ok: false, error: chrome.runtime.lastError?.message || "Sync did not respond." }));
  });

  function render() {
    chrome.storage.local.get(["syncAccount", "syncStatus"], ({ syncAccount, syncStatus }) => {
      $("syncOff").hidden = !!syncAccount;
      $("syncOn").hidden = !syncAccount;
      if (!syncAccount) return;
      $("syncForm").hidden = true;
      $("syncUser").textContent = syncAccount.username;
      const when = syncStatus?.at ? new Date(syncStatus.at).toLocaleTimeString() : "";
      $("syncState").textContent = !syncStatus ? "" : syncStatus.ok ? "✓ In sync · " + when : "⚠ " + syncStatus.error;
      $("syncState").className = syncStatus && !syncStatus.ok ? "err" : "ok";
    });
  }

  function openForm(next) {
    mode = next;
    $("syncForm").hidden = false;
    $("syncSubmit").textContent = next === "save" ? "Save online" : "Load my profile";
    $("syncHint").textContent = next === "save"
      ? "Choose a unique username and a password. This saves your profiles, API keys, settings and history. A forgotten password cannot be recovered."
      : "Enter the username and password you saved with. This replaces the profiles, API keys and settings on this device.";
    $("syncPassword2").hidden = next !== "save";
    say("");
    $("syncUsername").focus();
  }

  async function submit() {
    const username = $("syncUsername").value;
    const password = $("syncPassword").value;
    if (mode === "save" && password !== $("syncPassword2").value) { say("The two passwords do not match.", "err"); return; }
    if (mode === "load" && !confirm("Replace the profiles, API keys and settings on this device with the saved ones?")) return;

    $("syncSubmit").disabled = true;
    say(mode === "save" ? "Saving…" : "Loading…");
    let result = await send({ op: mode, username, password });
    if (result.exists) {
      if (confirm("This username already has saved data. Replace it with the data on THIS device?\n\nTo get the saved data instead, press Cancel and use Auto load.")) {
        result = await send({ op: "save", username, password, replace: true });
      } else {
        $("syncSubmit").disabled = false;
        say("Nothing was changed.");
        return;
      }
    }
    $("syncSubmit").disabled = false;
    if (!result.ok) { say(result.error, "err"); return; }
    $("syncPassword").value = $("syncPassword2").value = "";
    say(mode === "save" ? "✓ Saved. Changes now save automatically." : "✓ Loaded. Changes now save automatically.", "ok");
    render();
  }

  // Redraw only what changed, using popup.js's own functions.
  function refresh(changed) {
    if (!changed.length) return;
    const has = (...keys) => keys.some((k) => changed.includes(k));

    if (has("profiles", "activeProfileId")) {
      // The open editor points at a list position that may have moved; saving it could overwrite the wrong profile.
      if ($("profileEditor").classList.contains("open")) {
        closeEditor();
        say("Profiles changed on another device, so the editor was closed. Open it again to edit.", "err");
      }
      loadProfiles(renderProfileList);
    }
    chrome.storage.local.get(SETTING_KEYS, (d) => {
      [["cerebrasKeys", "cerebrasKeyList"], ["groqKeys", "groqKeyList"], ["geminiKeys", "geminiKeyList"], ["qwenKeys", "qwenKeyList"]]
        .forEach(([key, list]) => { if (has(key)) renderKeyList(list, d[key] || [], null); });
      if (has("provider")) setProvider(d.provider || "cerebras");
      if (has("uiTemplate")) setUITemplate(d.uiTemplate || "ui1");
      [["geminiModel", "geminiModelSelect"], ["qwenModel", "qwenModelSelect"], ["ollamaModel", "ollamaModelSelect"]]
        .forEach(([key, id]) => { if (has(key) && d[key]) $(id).value = d[key]; });
      if (has("cerebrasModel", "groqModel", "cerebrasKeys", "groqKeys")) {
        loadDynamicModels(d.cerebrasModel || "gpt-oss-120b", d.groqModel);
      }
    });
    if (has("cv_output_format", "cv_page_layout")) restoreFormatLayout();
    if (has("formDraft")) restoreFields();
    if (has("cvHistory")) loadHistory();
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type !== "syncApplied") return;
    refresh(msg.changed);
    render();
  });

  $("syncSaveBtn").addEventListener("click", () => openForm("save"));
  $("syncLoadBtn").addEventListener("click", () => openForm("load"));
  $("syncSubmit").addEventListener("click", submit);
  $("syncForm").addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });

  $("syncNowBtn").addEventListener("click", async () => {
    say("Syncing…");
    const result = await send({ op: "now" });
    say(result.ok ? "✓ Up to date." : result.error, result.ok ? "ok" : "err");
    render();
  });

  $("syncOffBtn").addEventListener("click", async () => {
    if (!confirm("Stop syncing on this device? Your data stays here and the online copy is kept.")) return;
    await send({ op: "disconnect" });
    say("Sync is off on this device.");
    render();
  });

  // Get the latest data when the popup opens, or when you come back to the web page.
  const refreshFromCloud = () => send({ op: "now" }).then(render);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshFromCloud(); });
  render();
  refreshFromCloud();
})();
