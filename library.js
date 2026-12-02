// Shared by the Learning Center (learn.js), course pages (course.js) and book pages (book.js).
// Everything here is saved in this browser; sync.js copies it to your other devices,
// except PDF files themselves, which stay on the device they were uploaded on (IndexedDB).
//
//   cac.modules       { "<id>": { name, color, key, at } }        Personal Studies modules
//   cac.courseColors  { "<course name>": "#hex" }                  colors you picked for courses
//   cac.pdfs          { "<id>": { key, title, fileName, size, pages, edited, at } }
//   cac.organize      { "<key>": { groups: [{ name, items: [itemId] }], sig, at } }
// A "key" names a shelf: a Canvas course name, "module:<id>", or "My Books" (the old personal shelf).

const Library = (() => {
  const load = (k, d) => {
    try {
      const v = localStorage.getItem(k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  };
  const save = (k, v) => {
    try {
      localStorage.setItem(k, JSON.stringify(v));
      return true;
    } catch {
      return false;
    }
  };
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // ---------- Colors ----------
  const PALETTE = [
    "#1e3a8a", "#2d3b8e", "#4f46e5", "#4a63d9", "#2563eb", "#0284c7",
    "#0891b2", "#0d9488", "#0f766e", "#059669", "#16a34a", "#4d7c0f",
    "#a16207", "#d97706", "#ea580c", "#dc2626", "#be123c", "#db2777",
    "#c026d3", "#9333ea", "#7c3aed", "#6d28d9", "#475569", "#57534e",
  ];
  function hashColor(text) {
    let h = 0;
    for (const c of String(text)) h = (h * 31 + c.charCodeAt(0)) | 0;
    return PALETTE[Math.abs(h) % PALETTE.length];
  }
  function rgb(hex) {
    const m = String(hex).replace("#", "").match(/^([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
    return m ? m.slice(1).map((x) => parseInt(x, 16)) : [80, 100, 200];
  }
  // Darker (amt < 0) or lighter (amt > 0) version of a color.
  function shade(hex, amt) {
    return "#" + rgb(hex).map((c) => Math.round(amt < 0 ? c * (1 + amt) : c + (255 - c) * amt).toString(16).padStart(2, "0")).join("");
  }
  // Readable text color on top of a color.
  function textOn(hex) {
    const [r, g, b] = rgb(hex).map((c) => {
      c /= 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? "#1d1d1f" : "#ffffff";
  }

  // A small popover with a grid of colors next to `anchor`. onPick(hex) when one is chosen.
  function pickColor(anchor, current, onPick) {
    document.querySelectorAll(".color-pop").forEach((p) => p.remove());
    const pop = document.createElement("div");
    pop.className = "color-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Pick a color");
    pop.innerHTML = `<p class="color-pop-title">Color theme</p><div class="color-grid">${PALETTE.map((c) =>
      `<button type="button" class="swatch${c.toLowerCase() === String(current).toLowerCase() ? " on" : ""}" style="--sw:${c}" data-c="${c}" aria-label="${c}" title="${c}"></button>`).join("")}</div>`;
    document.body.appendChild(pop);
    const r = anchor.getBoundingClientRect();
    const w = pop.offsetWidth, h = pop.offsetHeight;
    let left = Math.min(Math.max(8, r.right - w), window.innerWidth - w - 8);
    let top = r.bottom + 8;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    const close = () => {
      pop.remove();
      document.removeEventListener("mousedown", outside, true);
      document.removeEventListener("keydown", esc);
    };
    const outside = (ev) => { if (!pop.contains(ev.target) && ev.target !== anchor) close(); };
    const esc = (ev) => { if (ev.key === "Escape") close(); };
    setTimeout(() => {
      document.addEventListener("mousedown", outside, true);
      document.addEventListener("keydown", esc);
    });
    pop.onclick = (ev) => {
      const sw = ev.target.closest(".swatch");
      if (!sw) return;
      onPick(sw.dataset.c);
      close();
    };
    const first = pop.querySelector(".swatch.on") || pop.querySelector(".swatch");
    if (first) first.focus();
  }

  // ---------- Courses ----------
  // "IST 220, Section 003: Netwk and Telecom (22681--WC---RAIST...)" → { code: "IST 220", title: "Netwk and Telecom" }
  function parseCourse(name) {
    const full = String(name || "").trim();
    const code = (full.match(/^([A-Z]{2,6}\s?\d{1,4}[A-Z]?)/) || [])[1] || "";
    let title = full.includes(":") ? full.slice(full.indexOf(":") + 1) : full.slice(code.length);
    title = title.replace(/\([^)]*\)/g, "").split(",")[0].replace(/^[\s,\-–]+|[\s,\-–]+$/g, "").trim();
    if (!title) title = full;
    return { code: code && title !== full ? code : "", title };
  }
  const courseColors = () => load("cac.courseColors", {}) || {};
  function setCourseColor(name, hex) {
    const all = courseColors();
    all[name] = hex;
    save("cac.courseColors", all);
  }

  // ---------- Personal Studies modules ----------
  function modules() {
    const all = load("cac.modules", {}) || {};
    // The old "My Books" shelf becomes a module, keeping its books and notes.
    const books = load("cac.books", {}) || {};
    if ((books["My Books"] || []).length && !Object.values(all).some((m) => m && m.key === "My Books")) {
      all.mybooks = { name: "My Books", color: "#475569", key: "My Books", at: 1 };
      save("cac.modules", all);
    }
    return Object.entries(all)
      .filter(([, m]) => m && !m.deleted)
      .map(([id, m]) => ({ id, ...m, key: m.key || `module:${id}` }))
      .sort((a, b) => (a.created || a.at) - (b.created || b.at));
  }
  function addModule(name, color) {
    const all = load("cac.modules", {}) || {};
    const id = newId();
    all[id] = { name: String(name).trim().slice(0, 80) || "New module", color, key: `module:${id}`, created: Date.now(), at: Date.now() };
    save("cac.modules", all);
    return all[id];
  }
  function updateModule(id, patch) {
    const all = load("cac.modules", {}) || {};
    if (!all[id] || all[id].deleted) return;
    all[id] = { ...all[id], ...patch, at: Date.now() };
    save("cac.modules", all);
  }
  function deleteModule(id) {
    const all = load("cac.modules", {}) || {};
    all[id] = { deleted: true, at: Date.now() };
    save("cac.modules", all);
  }
  const moduleFor = (key) => modules().find((m) => m.key === key) || null;

  // Display name and color for any shelf key.
  function nameFor(key) {
    const m = moduleFor(key);
    return m ? m.name : parseCourse(key).title;
  }
  function colorFor(key) {
    const m = moduleFor(key);
    if (m) return m.color || hashColor(key);
    return courseColors()[key] || hashColor(key);
  }

  // ---------- PDFs ----------
  function pdfs(key) {
    return Object.entries(load("cac.pdfs", {}) || {})
      .filter(([, p]) => p && !p.deleted && (key === undefined || p.key === key))
      .map(([id, p]) => ({ id, ...p }))
      .sort((a, b) => (a.created || a.at) - (b.created || b.at));
  }
  function addPdf(meta) {
    const all = load("cac.pdfs", {}) || {};
    const id = newId();
    all[id] = { ...meta, created: Date.now(), at: Date.now() };
    return save("cac.pdfs", all) ? id : null;
  }
  function updatePdf(id, patch) {
    const all = load("cac.pdfs", {}) || {};
    if (!all[id] || all[id].deleted) return;
    all[id] = { ...all[id], ...patch, at: Date.now() };
    save("cac.pdfs", all);
  }
  function deletePdf(id) {
    const all = load("cac.pdfs", {}) || {};
    all[id] = { deleted: true, at: Date.now() };
    save("cac.pdfs", all);
    files.remove(id).catch(() => {});
  }

  // PDF files themselves: IndexedDB on this device (too big for browser storage or sync).
  const files = (() => {
    let dbp = null;
    const db = () => (dbp ||= new Promise((resolve, reject) => {
      const req = indexedDB.open("cac-files", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("pdfs");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
    const run = async (mode, fn) => {
      const d = await db();
      return new Promise((resolve, reject) => {
        const tx = d.transaction("pdfs", mode);
        const req = fn(tx.objectStore("pdfs"));
        tx.oncomplete = () => resolve(req && req.result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error("Couldn't save the file."));
      });
    };
    return {
      put: (id, blob) => run("readwrite", (s) => s.put(blob, id)),
      get: (id) => run("readonly", (s) => s.get(id)),
      remove: (id) => run("readwrite", (s) => s.delete(id)),
    };
  })();

  // ---------- YouTube videos ----------
  //   cac.ytItems { "<id>": { key, videoId, title, channel, thumb, at } }
  function youtubeId(url) {
    const s = String(url || "").trim();
    if (/^[\w-]{11}$/.test(s)) return s;
    try {
      const u = new URL(/^https?:/i.test(s) ? s : `https://${s}`);
      const host = u.hostname.replace(/^(www|m|music)\./, "");
      let id = "";
      if (host === "youtu.be") id = u.pathname.slice(1);
      else if (host === "youtube.com" || host === "youtube-nocookie.com") {
        id = u.searchParams.get("v") || (u.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]{11})/) || [])[1] || "";
      }
      id = id.slice(0, 11);
      return /^[\w-]{11}$/.test(id) ? id : null;
    } catch {
      return null;
    }
  }
  const watchUrl = (videoId, seconds) => `https://www.youtube.com/watch?v=${videoId}${seconds ? `&t=${Math.floor(seconds)}s` : ""}`;
  // 75 -> "1:15", 3725 -> "1:02:05"
  function clock(sec) {
    sec = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
  }
  // "1:02:05" / "3:20" / "200" -> seconds
  function seconds(text) {
    const parts = String(text || "").trim().split(":").map(Number);
    if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null;
    return parts.reduce((a, n) => a * 60 + n, 0);
  }
  function videos(key) {
    return Object.entries(load("cac.ytItems", {}) || {})
      .filter(([, v]) => v && !v.deleted && (key === undefined || v.key === key))
      .map(([id, v]) => ({ id, ...v }))
      .sort((a, b) => (a.created || a.at) - (b.created || b.at));
  }
  function addVideo(meta) {
    const all = load("cac.ytItems", {}) || {};
    const id = newId();
    all[id] = { ...meta, created: Date.now(), at: Date.now() };
    return save("cac.ytItems", all) ? id : null;
  }
  function updateVideo(id, patch) {
    const all = load("cac.ytItems", {}) || {};
    if (!all[id] || all[id].deleted) return;
    all[id] = { ...all[id], ...patch, at: Date.now() };
    save("cac.ytItems", all);
  }
  function deleteVideo(id) {
    const all = load("cac.ytItems", {}) || {};
    all[id] = { deleted: true, at: Date.now() };
    save("cac.ytItems", all);
  }

  // ---------- Reading a PDF's text (pdf.js, loaded only when needed) ----------
  let pdfjs = null;
  function loadPdfJs() {
    return (pdfjs ||= new Promise((resolve, reject) => {
      if (window.pdfjsLib) return resolve(window.pdfjsLib);
      const s = document.createElement("script");
      s.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
      s.onload = () => {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
        resolve(window.pdfjsLib);
      };
      s.onerror = () => {
        pdfjs = null;
        reject(new Error("Couldn't load the PDF reader. Check your connection."));
      };
      document.head.appendChild(s);
    }));
  }
  // The text of every page, in order.
  async function pdfPageTexts(blob) {
    const lib = await loadPdfJs();
    const doc = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      let line = "";
      for (const it of content.items) line += (it.str || "") + (it.hasEOL ? "\n" : " ");
      pages.push(line.replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim());
    }
    return pages;
  }

  // ---------- Gemini organization ----------
  const organized = (key) => (load("cac.organize", {}) || {})[key] || null;
  function setOrganized(key, value) {
    const all = load("cac.organize", {}) || {};
    if (value) all[key] = { ...value, at: Date.now() };
    else delete all[key];
    save("cac.organize", all);
  }

  // ---------- Asking Gemini (short answers: titles, organizing) ----------
  // Returns the full text. Retries temporary problems a few times.
  async function gemini(payload) {
    let text = "";
    for (let round = 0, retries = 0; round < 6; round++) {
      let res;
      try {
        res = await fetch("/api/gemini", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...payload, soFar: text }),
          signal: AbortSignal.timeout(65000),
        });
      } catch {
        throw new Error("Couldn't reach Gemini.");
      }
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        if (data.retryAfter && retries++ < 3) {
          await new Promise((r) => setTimeout(r, data.retryAfter * 1000));
          continue;
        }
        throw new Error(data.error || `Gemini isn't available (${res.status}).`);
      }
      let status = "more";
      let error = null;
      const body = await res.text();
      for (const line of body.split("\n")) {
        if (!line.trim()) continue;
        let ev;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        if (ev.t) text += ev.t;
        if (ev.done) status = "done";
        if (ev.error) error = ev;
      }
      if (error) {
        if (error.retryAfter && retries++ < 3) {
          await new Promise((r) => setTimeout(r, error.retryAfter * 1000));
          continue;
        }
        throw new Error(error.error);
      }
      if (status === "done") return text;
    }
    return text;
  }

  return {
    load, save, newId,
    PALETTE, hashColor, shade, textOn, pickColor,
    parseCourse, courseColors, setCourseColor,
    modules, addModule, updateModule, deleteModule, moduleFor, nameFor, colorFor,
    pdfs, addPdf, updatePdf, deletePdf, files, loadPdfJs, pdfPageTexts,
    youtubeId, watchUrl, clock, seconds, videos, addVideo, updateVideo, deleteVideo,
    organized, setOrganized, gemini,
  };
})();

if (typeof module !== "undefined") module.exports = Library;
