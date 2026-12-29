// Connects the coach dashboard to Supabase. Exposes window.coachBackend.
(function () {
  "use strict";
  const cfg = window.APP_CONFIG || {};
  const configured = cfg.supabaseUrl && !/YOUR-PROJECT/.test(cfg.supabaseUrl);
  const sb = configured ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;
  let listeners = [], rows = [];
  const err = (e) => ({ code: "unavailable", message: (e && e.message) || String(e) });

  async function load() {
    const { data, error } = await sb.from("players").select("id,data");
    if (error) throw err(error);
    rows = data || [];
    emit();
  }
  function emit() {
    const snap = {
      metadata: { fromCache: false, hasPendingWrites: false },
      docs: rows.map((r) => ({ id: r.id, exists: true, data: () => r.data }))
    };
    listeners.forEach((l) => l.next(snap));
  }
  const db = {
    collection() {
      return {
        onSnapshot(next, onErr) {
          const l = { next, onErr };
          listeners.push(l);
          load().catch((e) => onErr && onErr(e));
          return () => { listeners = listeners.filter((x) => x !== l); };
        },
        doc(id) {
          return {
            async set(body) {
              const { error } = await sb.from("players").upsert({
                id, data: body, invite_code: body.inviteCode || null, report_code: body.reportCode || null, updated_at: new Date().toISOString()
              });
              if (error) throw err(error);
              const i = rows.findIndex((r) => r.id === id);
              if (i >= 0) rows[i] = { id, data: body }; else rows.push({ id, data: body });
            },
            async delete() {
              const { error } = await sb.from("players").delete().eq("id", id);
              if (error) throw err(error);
              rows = rows.filter((r) => r.id !== id);
            }
          };
        }
      };
    }
  };
  // Pick up changes made on another device.
  window.addEventListener("focus", () => { if (listeners.length) load().catch(() => {}); });
  setInterval(() => { if (listeners.length && document.visibilityState === "visible") load().catch(() => {}); }, 120000);

  function showLogin(msg) {
    const el = document.getElementById("login");
    el.hidden = false;
    document.getElementById("loginMsg").textContent = msg || "";
  }
  async function ready() {
    if (!sb) { showLogin("This app isn't connected to its database yet. Add the Supabase details to js/config.js."); return null; }
    const { data } = await sb.auth.getSession();
    const session = data && data.session;
    if (!session) { showLogin(); return null; }
    // Player accounts belong on the player page, not the coach dashboard.
    const isC = await sb.rpc("is_coach");
    if (!isC.error && isC.data === false) { location.replace("player"); return null; }
    const who = document.getElementById("whoami");
    if (who) who.textContent = session.user.email;
    return db;
  }
  document.addEventListener("submit", async (e) => {
    if (e.target.id !== "loginForm") return;
    e.preventDefault();
    const email = document.getElementById("loginEmail").value.trim();
    const pw = (document.getElementById("loginPw") || {}).value || "";
    if (!email) return;
    const btn = e.target.querySelector("button");
    btn.disabled = true;
    if (pw) {
      const r = await sb.auth.signInWithPassword({ email, password: pw });
      btn.disabled = false;
      if (r.error) { document.getElementById("loginMsg").textContent = "That didn't work: " + r.error.message + ". Leave the password empty to get an email link instead."; return; }
      location.reload(); return;
    }
    const { error } = await sb.auth.signInWithOtp({
      email, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname }
    });
    btn.disabled = false;
    document.getElementById("loginMsg").textContent = error
      ? "That didn't work: " + error.message + ". Only coaches added in Supabase can sign in."
      : "Check your email for a sign-in link. You can close this tab once you've used it.";
  });
  async function signOut() { if (sb) await sb.auth.signOut(); location.reload(); }
  async function fetchResponses() {
    if (!sb) return [];
    const { data, error } = await sb.from("responses").select("*").is("imported_at", null).order("submitted_at");
    if (error) return [];
    return data || [];
  }
  async function markImported(id) {
    const { error } = await sb.from("responses").update({ imported_at: new Date().toISOString() }).eq("id", id);
    if (error) throw err(error);
  }
  async function deleteResponse(id) {
    const { error } = await sb.from("responses").delete().eq("id", id);
    if (error) throw err(error);
  }
  async function setPassword(pw) {
    const { error } = await sb.auth.updateUser({ password: pw });
    if (error) throw err(error);
  }
  async function listLogins(pid) {
    const { data, error } = await sb.from("player_logins").select("email,added_at").eq("player_id", pid).order("added_at");
    if (error) throw err(error);
    return data || [];
  }
  async function addLogin(pid, email) {
    const { error } = await sb.from("player_logins").insert({ player_id: pid, email: email.trim().toLowerCase() });
    if (error && !/duplicate/i.test(error.message)) throw err(error);
  }
  async function removeLogin(pid, email) {
    const { error } = await sb.from("player_logins").delete().eq("player_id", pid).eq("email", email);
    if (error) throw err(error);
  }
  /* ---------- photos and videos: private bucket, one folder per player ---------- */
  const BUCKET = "player-media";
  function mediaErr(status, msg) {
    if (/bucket not found/i.test(msg)) return err("Photo and video storage hasn't been set up yet. Run the photos and videos part of supabase/schema.sql.");
    if (status === 413 || /exceeded the maximum/i.test(msg)) return err("The file is too big for the storage limit.");
    if (/row-level security|unauthorized|jwt/i.test(msg)) return err("Storage refused it. Sign out, sign in again and retry.");
    return err(msg || "Storage error " + status);
  }
  // Sent directly rather than through supabase-js so we can show progress on slow club Wi-Fi.
  async function uploadMedia(path, blob, type, onProgress, signal) {
    const { data } = await sb.auth.getSession();
    if (!data || !data.session) throw err("You've been signed out. Sign in again.");
    await new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open("POST", cfg.supabaseUrl + "/storage/v1/object/" + BUCKET + "/" + path.split("/").map(encodeURIComponent).join("/"));
      x.setRequestHeader("apikey", cfg.supabaseAnonKey);
      x.setRequestHeader("Authorization", "Bearer " + data.session.access_token);
      x.setRequestHeader("Content-Type", type);
      x.setRequestHeader("Cache-Control", "max-age=3600");
      x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
      x.onload = () => {
        if (x.status >= 200 && x.status < 300) return resolve();
        let m = ""; try { m = JSON.parse(x.responseText).message || ""; } catch (_) {}
        reject(mediaErr(x.status, m));
      };
      x.onerror = () => reject(err("The connection dropped. Try again when the signal is better."));
      x.onabort = () => reject(err("cancelled"));
      if (signal) { if (signal.aborted) return reject(err("cancelled")); signal.addEventListener("abort", () => x.abort()); }
      x.send(blob);
    });
  }
  // Links that stop working after an hour. The files have no public address.
  async function mediaUrls(paths) {
    const { data, error } = await sb.storage.from(BUCKET).createSignedUrls(paths, 3600);
    if (error) throw mediaErr(0, error.message);
    return (data || []).map((d) => ({ path: d.path, url: d.error ? null : d.signedUrl }));
  }
  async function listMedia(pid) {
    const { data, error } = await sb.storage.from(BUCKET).list(pid, { limit: 100 });
    if (error) throw mediaErr(0, error.message);
    return (data || []).map((f) => pid + "/" + f.name);
  }
  // Storage doesn't report an error when it declines a delete, so check the file has really gone.
  async function removeMedia(path) {
    const { error } = await sb.storage.from(BUCKET).remove([path]);
    if (error) throw mediaErr(0, error.message);
    if ((await listMedia(path.split("/")[0])).includes(path)) throw err("the file is still there");
  }
  async function removeAllMedia(pid) {
    let left = await listMedia(pid);
    while (left.length) {
      const { error } = await sb.storage.from(BUCKET).remove(left);
      if (error) throw mediaErr(0, error.message);
      const now = await listMedia(pid);
      if (now.some((p) => left.includes(p))) throw err("some files are still there");
      left = now;
    }
  }
  window.coachBackend = { uploadMedia, mediaUrls, removeMedia, removeAllMedia, ready, signOut, fetchResponses, markImported, deleteResponse, setPassword, listLogins, addLogin, removeLogin };
})();
