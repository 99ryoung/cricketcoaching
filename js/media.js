// Photos and videos on a player's file. index.html calls createMedia() once and passes in what it needs.
// The files live in the private Supabase bucket "player-media", one folder per player.
// The list (caption, date, what it shows) is saved in the player's own record as `media`.
(function () {
  "use strict";
  const MB = 1024 * 1024;
  const BOWLING_VIEWS = ["Lateral flexion (side-bend)", "Front knee at landing", "Back-foot contact", "Hip and shoulder alignment", "Front arm", "Release and wrist", "Follow-through", "Run-up", "Whole action"];
  const OTHER_VIEWS = ["Batting", "Fielding", "Wicket-keeping", "Fitness", "Other"];
  const VIDEO_TYPES = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", "3gp": "video/3gpp" };
  const MAX_EDGE = 2000; // pixels: sharp enough to see joint angles, small enough to store plenty

  window.createMedia = function (ctx) {
    const { esc, inp } = ctx;
    const backend = () => window.coachBackend;
    const maxMB = (window.APP_CONFIG || {}).mediaMaxMB || 50;
    const totalMB = (window.APP_CONFIG || {}).mediaTotalMB || 1024;
    const urls = {};        // path -> {url, until}
    const jobs = [];        // uploads waiting or running
    const notes = {};       // player id -> messages about files that didn't upload
    let running = false, askDelete = null;

    const size = (b) => (!b ? "0 MB" : b >= 1024 * MB ? +(b / 1024 / MB).toFixed(1) + " GB" : b >= MB ? (b / MB).toFixed(b >= 10 * MB ? 0 : 1) + " MB" : Math.max(1, Math.round(b / 1024)) + " KB");
    const usedBytes = () => Object.values(ctx.players()).reduce((n, p) => n + (p.media || []).reduce((a, m) => a + (+m.size || 0), 0), 0);
    const allowed = (p) => !ctx.isJunior(p) || !!p.consent.photoVideo;

    /* ---------- drawing ---------- */
    function card(area) {
      const p = ctx.local(), pid = ctx.cur(), bowling = area === "bowling";
      const list = p.media.map((m, i) => ({ m, i })).filter((x) => (x.m.area === "bowling") === bowling)
        .sort((a, b) => (b.m.date || "").localeCompare(a.m.date || "") || b.i - a.i);
      const mine = jobs.filter((j) => j.pid === pid && j.area === area);
      const msgs = (notes[pid] || []).filter((n) => n.area === area);
      const ok = allowed(p);
      return `<section class="card" data-media-card="${area}"><h3>${bowling ? "Photos and videos of the action" : "Photos and videos"}</h3>
       <p class="hint">${bowling ? "Show what you're seeing, such as lateral flexion of the spine or an open front knee." : "Batting, fielding, keeping or fitness. Bowling clips go in the Bowling action tab."} Only you can see these. They aren't on the player's own page.</p>
       ${ok ? `<div class="row"><label class="btn small primary media-add">+ Add photos or videos<input type="file" accept="image/*,video/*" multiple data-media-add="${area}"></label><span class="note">Videos up to ${maxMB} MB each. Trim to a few deliveries. Using ${size(usedBytes())} of ${size(totalMB * MB)}.</span></div>`
        : `<div class="callout warn"><div class="row"><span>${list.length ? "There's no longer photo and video consent for this player, so delete what's here." : "A parent or guardian needs to agree to photos and video first."} Consent is recorded in Player profile.</span>${bowling ? `<button class="btn small" type="button" data-media-act="consent">Go to consent</button>` : ""}</div></div>`}
       ${msgs.map((n) => `<div class="callout bad"><div class="row"><span>${esc(n.text)}</span><span class="spacer"></span><button class="btn small" type="button" data-media-act="dismiss" data-nid="${n.id}">OK</button></div></div>`).join("")}
       ${mine.map((j) => `<div class="media-job"><span>${esc(j.file.name)}</span><progress id="mp-${j.id}" max="100" value="${j.pct}"></progress><span class="note" id="mt-${j.id}">${jobText(j)}</span></div>`).join("")}
       ${list.length ? `<div class="media-grid">${list.map((x) => tile(x.m, x.i, bowling)).join("")}</div>` : ok && !mine.length ? `<div class="callout">Nothing added yet.</div>` : ""}
      </section>`;
    }
    function tile(m, i, bowling) {
      const b = "media." + i, label = [m.shows, m.caption].filter(Boolean).join(": ") || (m.kind === "video" ? "Video" : "Photo");
      const asking = askDelete === m.id;
      return `<figure class="media-item">
        <div class="media-view">${m.kind === "video" ? `<video controls playsinline preload="metadata" data-mpath="${esc(m.path)}" aria-label="${esc(label)}"></video>` : `<button type="button" data-media-act="view" data-mid="${esc(m.id)}" aria-label="Open larger: ${esc(label)}"><img data-mpath="${esc(m.path)}" alt="${esc(label)}"></button>`}<p class="note media-err" hidden></p></div>
        ${inp(b + ".shows", "Shows", { select: bowling ? BOWLING_VIEWS : OTHER_VIEWS })}
        ${inp(b + ".caption", "Coaching point", { area: 1 })}
        ${inp(b + ".date", "Date", { type: "date" })}
        <div class="row">${asking ? `<span class="note">Delete for good?</span><span class="spacer"></span><button class="btn small danger" type="button" data-media-act="deleteYes" data-mid="${esc(m.id)}">Delete</button><button class="btn small" type="button" data-media-act="deleteNo">Keep</button>` : `<span class="note">${m.kind === "video" ? "Video" : "Photo"} · ${size(+m.size || 0)}</span><span class="spacer"></span><button class="btn small danger" type="button" data-media-act="delete" data-mid="${esc(m.id)}">Delete</button>`}</div>
      </figure>`;
    }
    const jobText = (j) => (j.state === "waiting" ? "Waiting" : j.state === "preparing" ? "Preparing" : j.pct >= 100 ? "Saving" : j.pct + "%");
    function progress(j) {
      const bar = document.getElementById("mp-" + j.id), t = document.getElementById("mt-" + j.id);
      if (bar) bar.value = j.pct;
      if (t) t.textContent = jobText(j);
    }
    // Redraw just our cards, keeping the cursor where it was if the coach is typing in one.
    function refresh() {
      if (!ctx.local()) return;
      const cards = document.querySelectorAll("[data-media-card]");
      if (!cards.length) return;
      const a = document.activeElement, id = a && a.id, sel = a && a.tagName === "TEXTAREA" ? [a.selectionStart, a.selectionEnd] : null;
      cards.forEach((c) => { c.outerHTML = card(c.dataset.mediaCard); });
      const back = id && document.getElementById(id);
      if (back && back !== document.activeElement) { back.focus({ preventScroll: true }); if (sel) back.setSelectionRange(sel[0], sel[1]); }
      hydrate();
    }

    /* ---------- showing files: short-lived private links ---------- */
    async function hydrate(force) {
      const els = [...document.querySelectorAll("[data-mpath]")].filter((e) => force || !e.src);
      if (!els.length) return;
      const now = Date.now(), need = [...new Set(els.map((e) => e.dataset.mpath))].filter((p) => force || !urls[p] || urls[p].until < now);
      try {
        if (need.length) (await backend().mediaUrls(need)).forEach((r) => { if (r.url) urls[r.path] = { url: r.url, until: now + 50 * 60000 }; });
      } catch (e) { /* the message below covers it */ }
      els.forEach((e) => {
        const u = urls[e.dataset.mpath];
        // #t shows the first frame on iPhones, which otherwise leave the video blank until it's played.
        if (u) e.src = u.url + (e.tagName === "VIDEO" ? "#t=0.01" : ""); else mediaError(e, "Couldn't load this file. Reload the page to try again.");
      });
    }
    function mediaError(el, text) { const m = el.closest(".media-view"), n = m && m.querySelector(".media-err"); if (n) { n.textContent = text; n.hidden = false; } }
    document.addEventListener("error", (e) => {
      const el = e.target;
      if (!el.dataset || !el.dataset.mpath || !el.src) return;
      const u = urls[el.dataset.mpath];
      if (u && u.until < Date.now() && !el.dataset.retried) { el.dataset.retried = "1"; el.removeAttribute("src"); hydrate(); return; }
      mediaError(el, el.tagName === "VIDEO" ? "This browser can't play this video. iPhone clips sometimes only play in Safari." : "Couldn't show this photo.");
    }, true);
    function view(m) {
      const u = urls[m.path];
      if (!u) return;
      const d = document.createElement("dialog");
      d.className = "media-dialog";
      d.innerHTML = `<img alt=""><div class="row"><span></span><span class="spacer"></span><button class="btn small" type="button">Close</button></div>`;
      d.querySelector("img").src = u.url;
      d.querySelector("img").alt = d.querySelector("span").textContent = [m.shows, m.caption].filter(Boolean).join(": ");
      d.addEventListener("click", (e) => { if (e.target === d || e.target.tagName === "BUTTON") d.close(); });
      d.addEventListener("close", () => d.remove());
      document.body.appendChild(d);
      d.showModal();
    }

    /* ---------- adding files ---------- */
    const ext = (n) => (/\.([a-z0-9]+)$/i.exec(n) || ["", ""])[1].toLowerCase();
    // Redrawing the photo shrinks it and drops hidden details such as the GPS location it was taken at.
    async function shrink(file) {
      const url = URL.createObjectURL(file);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        const k = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
        const g = c.getContext("2d");
        g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, 0, c.width, c.height);
        const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.86));
        if (!blob) throw new Error("no image");
        return blob;
      } catch (e) {
        throw new Error("This browser can't read that photo. Save it as a JPEG and try again.");
      } finally { URL.revokeObjectURL(url); }
    }
    async function prepare(file) {
      const x = ext(file.name);
      if (file.type.startsWith("video/") || VIDEO_TYPES[x]) {
        const type = Object.values(VIDEO_TYPES).includes(file.type) ? file.type : VIDEO_TYPES[x];
        if (!type) throw new Error("That kind of video isn't supported. Use MP4 or MOV.");
        if (file.size > maxMB * MB) throw new Error("It's " + size(file.size) + " and the limit is " + maxMB + " MB. Trim it to a few deliveries, or film in 1080p rather than 4K.");
        return { blob: file, type, kind: "video", ext: Object.keys(VIDEO_TYPES).find((k) => VIDEO_TYPES[k] === type) };
      }
      if (file.type.startsWith("image/") || /^(jpe?g|png|webp|gif|heic|heif)$/.test(x)) return { blob: await shrink(file), type: "image/jpeg", kind: "image", ext: "jpg" };
      throw new Error("Only photos and videos can be added here.");
    }
    function add(area, files) {
      const pid = ctx.cur();
      if (!pid || !allowed(ctx.local())) return;
      [...files].forEach((file) => jobs.push({ id: ctx.uid(), pid, area, file, pct: 0, state: "waiting", abort: new AbortController() }));
      refresh();
      run();
    }
    async function run() {
      if (running) return;
      running = true;
      while (jobs.length) {
        const j = jobs[0];
        let path = null;
        try {
          j.state = "preparing"; progress(j);
          const f = await prepare(j.file);
          if (j.abort.signal.aborted) throw new Error("cancelled");
          if (usedBytes() + f.blob.size > totalMB * MB) throw new Error("There isn't enough storage left. Delete some older videos first.");
          const to = j.pid + "/" + j.id + "." + f.ext;
          j.state = "sending"; progress(j);
          await backend().uploadMedia(to, f.blob, f.type, (pct) => { j.pct = pct; progress(j); }, j.abort.signal);
          path = to;
          const taken = j.file.lastModified ? new Date(j.file.lastModified).toISOString().slice(0, 10) : ctx.today();
          await ctx.saveTo(j.pid, (p) => p.media.push({ id: j.id, area: j.area, kind: f.kind, path, size: f.blob.size, shows: "", caption: "", date: taken }));
        } catch (e) {
          if (path) backend().removeMedia(path).catch(() => {});
          if (!j.abort.signal.aborted) (notes[j.pid] = notes[j.pid] || []).push({ id: j.id, area: j.area, text: j.file.name + " wasn't added. " + ((e && e.message) || "Something went wrong.") });
        }
        jobs.splice(jobs.indexOf(j), 1);
        refresh();
      }
      running = false;
    }

    /* ---------- deleting ---------- */
    async function remove(mid) {
      const pid = ctx.cur(), m = ctx.local().media.find((x) => x.id === mid);
      askDelete = null;
      if (!m) return refresh();
      try {
        await backend().removeMedia(m.path);
        await ctx.saveTo(pid, (p) => { p.media = p.media.filter((x) => x.id !== mid); });
      } catch (e) {
        (notes[pid] = notes[pid] || []).push({ id: ctx.uid(), area: m.area === "bowling" ? "bowling" : "other", text: "Couldn't delete that file (" + ((e && e.message) || "error") + "). Try again." });
      }
      refresh();
    }
    // Used when a player is deleted: stop their uploads, then remove every file in their folder.
    async function removeAll(pid, p) {
      jobs.filter((j) => j.pid === pid).forEach((j) => j.abort.abort());
      try { await backend().removeAllMedia(pid); }
      catch (e) { if (((p && p.media) || []).length) throw e; }
    }

    document.addEventListener("change", (e) => {
      const el = e.target;
      if (el.dataset.mediaAdd) { const files = [...el.files]; el.value = ""; if (files.length) add(el.dataset.mediaAdd, files); }
      else if (el.dataset.k === "consent.photoVideo") refresh();
    });
    document.addEventListener("click", (e) => {
      const t = e.target.closest("[data-media-act]");
      if (!t || !ctx.local()) return;
      const a = t.dataset.mediaAct, mid = t.dataset.mid;
      if (a === "view") { const m = ctx.local().media.find((x) => x.id === mid); if (m) view(m); }
      else if (a === "delete") { askDelete = mid; refresh(); }
      else if (a === "deleteNo") { askDelete = null; refresh(); }
      else if (a === "deleteYes") { t.disabled = true; remove(mid); }
      else if (a === "dismiss") { const pid = ctx.cur(); notes[pid] = (notes[pid] || []).filter((n) => n.id !== t.dataset.nid); refresh(); }
      else if (a === "consent") { ctx.goToConsent(); }
    });
    window.addEventListener("beforeunload", (e) => { if (jobs.length) e.preventDefault(); });

    return { card, hydrate, removeAll };
  };
})();
