// Web-only features: apply from the phone, and profile import/export.
(() => {
  const $ = (id) => document.getElementById(id);
  let cvFile = null;

  window.addEventListener("cvfile", (e) => {
    cvFile = e.detail;
    $("applyFile").textContent = cvFile.name;
    $("applyHint").textContent = "";
    $("applyBox").hidden = false;
    // History downloads happen on another tab, so jump to where the Apply box is.
    $("tab-generate").click();
    $("applyBox").scrollIntoView({ behavior: "smooth", block: "nearest" });
  });

  // Opens the phone's share sheet with the CV attached (Gmail, WhatsApp, LinkedIn, ...).
  $("shareBtn").addEventListener("click", async () => {
    const data = { files: [cvFile], title: cvFile.name };
    if (!navigator.canShare || !navigator.canShare(data)) {
      window.cvSave(cvFile);
      $("applyHint").textContent = "This browser can't share this file. It was saved instead: attach it from your Downloads.";
      return;
    }
    try { await navigator.share(data); }
    catch (err) {
      if (err.name !== "AbortError") $("applyHint").textContent = "Share failed: " + err.message;
    }
  });

  $("saveBtn").addEventListener("click", () => window.cvSave(cvFile));

  $("openJobBtn").addEventListener("click", () => {
    const value = $("jobLink").value.trim();
    if (!value) { $("applyHint").textContent = "Paste the job link or recruiter email first."; return; }
    if (/^[^\s@\/:]+@[^\s@\/]+\.[^\s@\/]+$/.test(value)) {
      const subject = "Application for " + ($("jobTitle").value.trim() || "the role");
      window.location.href = "mailto:" + value + "?subject=" + encodeURIComponent(subject);
      $("applyHint").textContent = "Email links can't attach files. Attach the CV from your Downloads, or use Share / send CV.";
      return;
    }
    const url = /^https?:\/\//i.test(value) ? value : "https://" + value;
    window.open(url, "_blank", "noopener");
    $("applyHint").textContent = "Upload the saved CV on the application page.";
  });

  // Stop generation from an empty profile, so the AI doesn't invent a work history.
  // (Registered before popup.js attaches its own click handler, so it runs first.)
  $("generateBtn").addEventListener("click", (e) => {
    const profiles = JSON.parse(localStorage.getItem("cvai:profiles") || "[]");
    const activeId = JSON.parse(localStorage.getItem("cvai:activeProfileId") || "null");
    const p = profiles.find((x) => x.id === activeId) || profiles[0];
    if (p && ((p.work || []).length || (p.edu || []).length || p.skills)) return;
    e.stopImmediatePropagation();
    setStatus("Fill in your profile first (Profiles tab): work, education or skills.", "err");
  });

  // ── Profile backup ──
  const say = (text) => { $("backupMsg").textContent = text; };

  $("exportBtn").addEventListener("click", () => {
    chrome.storage.local.get(["profiles", "activeProfileId"], async (data) => {
      const text = JSON.stringify(data);
      $("backupBox").value = text;
      try { await navigator.clipboard.writeText(text); say("Copied."); }
      catch { $("backupBox").select(); say("Select the text above and copy it."); }
    });
  });

  $("importBtn").addEventListener("click", () => {
    let data;
    try { data = JSON.parse($("backupBox").value); } catch { say("That is not a valid backup."); return; }
    const list = data && data.profiles;
    if (!Array.isArray(list) || !list.length || !list.every((p) => p && p.id && p.name)) {
      say("No profiles found in that text.");
      return;
    }
    if (!confirm("Replace the profiles on this device with the imported ones?")) return;
    const activeProfileId = list.some((p) => p.id === data.activeProfileId) ? data.activeProfileId : list[0].id;
    chrome.storage.local.set({ profiles: list, activeProfileId }, () => {
      loadProfiles(renderProfileList);
      $("backupBox").value = "";
      say("Imported " + list.length + " profile(s).");
    });
  });
})();
