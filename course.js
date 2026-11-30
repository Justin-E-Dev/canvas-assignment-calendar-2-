// Course / module page: the books and PDFs for one course (from Canvas) or one
// Personal Studies module, grouped by Gemini ("Textbooks", "Lecture slides", ...).
// Books: cac.books[key]. PDFs: details in cac.pdfs (synced), files in IndexedDB (this device).

(function () {
  const $ = (id) => document.getElementById(id);
  const esc = BookSearch.esc;
  const key = new URLSearchParams(location.search).get("key") || "";
  const isModule = () => !!Library.moduleFor(key);
  const moduleId = () => (Library.moduleFor(key) || {}).id;

  if (!key || (key.startsWith("module:") && !isModule())) {
    $("hero").classList.add("hidden");
    document.querySelector(".course-actions").classList.add("hidden");
    $("missingCourse").classList.remove("hidden");
    return;
  }

  // ---------- Books ----------
  const loadBooks = () => Library.load("cac.books", {}) || {};
  const bookId = (b) => b.isbn || b.title;
  const books = () => loadBooks()[key] || [];
  function saveBooks(all) {
    if (!Library.save("cac.books", all)) alert("Your browser's storage is full, so that couldn't be saved.");
  }
  function addBook(b) {
    const all = loadBooks();
    const list = (all[key] ||= []);
    if (list.some((x) => BookSearch.sameBook(x, b))) return;
    list.push({ ...b, addedAt: Date.now() });
    saveBooks(all);
    changed();
  }
  function removeBook(id) {
    const all = loadBooks();
    const list = all[key] || [];
    const at = list.findIndex((x) => bookId(x) === id);
    if (at < 0) return;
    const [b] = list.splice(at, 1);
    if (!list.length) delete all[key];
    // Remember the removal so other devices drop it too (see sync.js).
    const removed = Library.load("cac.booksRemoved", {}) || {};
    removed[`${key}|${bookId(b)}`] = Date.now();
    Library.save("cac.booksRemoved", removed);
    saveBooks(all);
    draw();
  }

  // ---------- Header ----------
  function drawHero() {
    const color = Library.colorFor(key);
    const hero = $("hero");
    hero.style.setProperty("--cc", color);
    hero.style.setProperty("--cc2", Library.shade(color, -0.38));
    hero.style.setProperty("--ct", Library.textOn(color));
    const m = Library.moduleFor(key);
    const parsed = Library.parseCourse(key);
    $("heroCode").textContent = m ? "Personal Studies" : parsed.code || "Course";
    $("heroTitle").textContent = m ? m.name : parsed.title;
    $("heroTitle").title = m ? m.name : key;
    document.title = `${m ? m.name : parsed.title} · Efficient Learning`;
    const nb = books().length, np = Library.pdfs(key).length;
    $("heroCount").textContent = [nb && `${nb} book${nb === 1 ? "" : "s"}`, np && `${np} PDF${np === 1 ? "" : "s"}`].filter(Boolean).join(" · ") || "Nothing added yet";
    $("renameBtn").classList.toggle("hidden", !m);
    $("deleteModuleBtn").classList.toggle("hidden", !m);
  }
  $("colorBtn").onclick = () => {
    Library.pickColor($("colorBtn"), Library.colorFor(key), (hex) => {
      if (isModule()) Library.updateModule(moduleId(), { color: hex });
      else Library.setCourseColor(key, hex);
      draw();
    });
  };
  $("renameBtn").onclick = () => {
    const input = $("heroTitleInput");
    input.value = $("heroTitle").textContent;
    $("heroTitle").classList.add("hidden");
    input.classList.remove("hidden");
    input.focus();
    input.select();
  };
  function finishRename(saveIt) {
    const input = $("heroTitleInput");
    if (input.classList.contains("hidden")) return;
    const name = input.value.trim();
    if (saveIt && name) Library.updateModule(moduleId(), { name });
    input.classList.add("hidden");
    $("heroTitle").classList.remove("hidden");
    drawHero();
  }
  $("heroTitleInput").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") finishRename(true);
    if (ev.key === "Escape") finishRename(false);
  });
  $("heroTitleInput").addEventListener("blur", () => finishRename(true));
  $("deleteModuleBtn").onclick = () => {
    const n = books().length + Library.pdfs(key).length;
    if (!confirm(`Delete the module "${$("heroTitle").textContent}"?${n ? ` Its ${n} book${n === 1 ? "" : "s"}/PDF${n === 1 ? "" : "s"} will be removed from it.` : ""}`)) return;
    for (const p of Library.pdfs(key)) Library.deletePdf(p.id);
    Library.deleteModule(moduleId());
    location.href = "index.html#learn";
  };

  // ---------- Status line ----------
  let statusTimer;
  function status(text, { error, sticky } = {}) {
    const el = $("courseStatus");
    el.textContent = text;
    el.classList.toggle("error", !!error);
    clearTimeout(statusTimer);
    if (text && !sticky) statusTimer = setTimeout(() => (el.textContent = ""), 6000);
  }

  // ---------- Items and groups ----------
  // Every item has an id: "book:<isbn or title>" or "pdf:<id>".
  function items() {
    return [
      ...books().map((b) => ({ id: `book:${bookId(b)}`, type: "book", book: b })),
      ...Library.pdfs(key).map((p) => ({ id: `pdf:${p.id}`, type: "pdf", pdf: p })),
    ];
  }
  const titleOf = (it) => (it.type === "book" ? it.book.title : it.pdf.title);

  function groups() {
    const all = items();
    const byId = new Map(all.map((it) => [it.id, it]));
    const org = Library.organized(key);
    if (org && Array.isArray(org.groups)) {
      const used = new Set();
      const out = org.groups.map((g) => ({
        name: g.name,
        items: (g.items || []).filter((id) => byId.has(id) && !used.has(id) && used.add(id)).map((id) => byId.get(id)),
      })).filter((g) => g.items.length);
      const fresh = all.filter((it) => !used.has(it.id));
      if (fresh.length) out.unshift({ name: "Just added", items: fresh, fresh: true });
      return out;
    }
    return [
      { name: "Books", items: all.filter((it) => it.type === "book") },
      { name: "PDFs", items: all.filter((it) => it.type === "pdf") },
    ].filter((g) => g.items.length);
  }

  const PDF_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"/><path d="M14 2v5h5"/></svg>`;
  const EDIT_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/></svg>`;
  const fmtSize = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
  const here = new Set(); // PDFs whose file is on this device

  function itemHtml(it) {
    if (it.type === "book") {
      const b = it.book;
      const by = (b.authors || []).slice(0, 2).join(", ");
      const href = `book.html?${new URLSearchParams({ course: key, book: bookId(b), c: Library.colorFor(key) })}`;
      return `<article class="item" data-id="${esc(it.id)}">
        ${BookSearch.coverHtml(b)}
        <div class="item-info">
          <span class="item-kind">Book</span>
          <a class="item-title" href="${href}">${esc(b.title)}</a>
          <span class="item-meta">${esc([by, b.year].filter(Boolean).join(" · "))}</span>
        </div>
        <div class="item-actions">
          <a class="btn btn-small" href="${href}">Open</a>
          <button class="btn btn-small btn-ghost" type="button" data-act="remove">Remove</button>
        </div>
      </article>`;
    }
    const p = it.pdf;
    const onDevice = here.has(p.id);
    return `<article class="item" data-id="${esc(it.id)}">
      <div class="pdf-cover">${PDF_ICON}<span>PDF</span></div>
      <div class="item-info">
        <span class="item-kind">PDF${p.analyzing ? " · reading…" : ""}</span>
        <div class="item-title-row">
          <button class="item-title as-btn" type="button" data-act="open" ${onDevice ? "" : "disabled"}>${esc(p.title)}</button>
          <button class="icon-btn" type="button" data-act="rename" aria-label="Edit title" title="Edit title">${EDIT_ICON}</button>
        </div>
        <span class="item-meta">${esc([p.pages && `${p.pages} page${p.pages === 1 ? "" : "s"}`, p.size && fmtSize(p.size), p.fileName].filter(Boolean).join(" · "))}</span>
        ${onDevice ? "" : `<span class="item-meta warn">The file is on the device you uploaded it from.</span>`}
      </div>
      <div class="item-actions">
        ${onDevice
          ? `<button class="btn btn-small" type="button" data-act="open">Open</button>`
          : `<label class="btn btn-small btn-ghost file-btn">Add file here<input type="file" accept="application/pdf,.pdf" data-act="attach" hidden></label>`}
        <button class="btn btn-small btn-ghost" type="button" data-act="remove">Remove</button>
      </div>
    </article>`;
  }

  function draw() {
    drawHero();
    const gs = groups();
    $("groups").innerHTML = gs.length
      ? gs.map((g) => `<section class="glass course-group${g.fresh ? " fresh" : ""}">
          <h2>${esc(g.name)} <span class="group-count">${g.items.length}</span></h2>
          <div class="item-grid">${g.items.map(itemHtml).join("")}</div>
        </section>`).join("")
      : `<section class="glass course-empty">
          <h2>Nothing here yet</h2>
          <p>Add this ${isModule() ? "module" : "course"}'s textbooks with <strong>+ Add book</strong>, or upload lecture slides, readings and handouts with <strong>Upload PDF</strong>. Gemini will sort everything into groups for you.</p>
        </section>`;
    // Real covers for the books (in the order they're drawn).
    BookSearch.fixCovers($("groups"), gs.flatMap((g) => g.items.filter((it) => it.type === "book").map((it) => it.book)));
    $("organizeBtn").disabled = items().length < 2 || organizing;
  }

  // Which PDFs are on this device (checked once, then kept up to date).
  async function checkFiles() {
    for (const p of Library.pdfs(key)) {
      try {
        if (await Library.files.get(p.id)) here.add(p.id);
      } catch {
        /* IndexedDB unavailable */
      }
    }
    draw();
  }

  // ---------- Clicks on items ----------
  $("groups").addEventListener("click", async (ev) => {
    const btn = ev.target.closest("[data-act]");
    const card = ev.target.closest(".item");
    if (!btn || !card || btn.dataset.act === "attach") return;
    const id = card.dataset.id;
    const act = btn.dataset.act;
    if (id.startsWith("book:")) {
      if (act === "remove") removeBook(id.slice(5));
      return;
    }
    const pid = id.slice(4);
    const p = Library.pdfs(key).find((x) => x.id === pid);
    if (!p) return;
    if (act === "open") {
      // Open in a new tab right away (a tab opened after waiting can be blocked).
      const win = window.open("", "_blank");
      try {
        const blob = await Library.files.get(pid);
        if (!blob) throw new Error();
        const url = URL.createObjectURL(blob);
        if (win) win.location.href = url;
        else location.href = url;
      } catch {
        if (win) win.close();
        status("That file isn't on this device.", { error: true });
      }
    } else if (act === "rename") {
      const titleEl = card.querySelector(".item-title");
      const input = Object.assign(document.createElement("input"), { type: "text", value: p.title, className: "item-title-input", maxLength: 150 });
      titleEl.replaceWith(input);
      btn.classList.add("hidden");
      input.focus();
      input.select();
      let done = false;
      const finish = (keep) => {
        if (done) return;
        done = true;
        const t = input.value.trim();
        if (keep && t && t !== p.title) {
          Library.updatePdf(pid, { title: t, edited: true });
          scheduleOrganize();
        }
        draw();
      };
      input.onkeydown = (e) => {
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      };
      input.onblur = () => finish(true);
    } else if (act === "remove") {
      if (!confirm(`Remove "${p.title}"?`)) return;
      Library.deletePdf(pid);
      here.delete(pid);
      draw();
    }
  });
  // A PDF uploaded on another device: add the file on this one too.
  $("groups").addEventListener("change", async (ev) => {
    if (ev.target.dataset.act !== "attach") return;
    const file = ev.target.files[0];
    const pid = ev.target.closest(".item").dataset.id.slice(4);
    if (!file) return;
    try {
      await Library.files.put(pid, file);
      here.add(pid);
      draw();
    } catch {
      status("Couldn't save the file on this device.", { error: true });
    }
  });

  // ---------- Book search (moved here from the Learning Center) ----------
  $("addBookBtn").onclick = () => {
    const box = $("bookSearch");
    box.classList.toggle("hidden");
    if (!box.classList.contains("hidden")) $("bookQuery").focus();
  };
  $("bookForm").onsubmit = async (ev) => {
    ev.preventDefault();
    const query = $("bookQuery").value.trim();
    const box = $("bookResults");
    if (!query) return;
    const isbn = BookSearch.cleanIsbn(query);
    box.innerHTML = `<p class="results-msg">${isbn ? "Looking up that ISBN…" : "Searching…"}</p>`;
    try {
      const results = isbn ? await BookSearch.lookupIsbn(isbn) : await BookSearch.searchBooks(query);
      if (!results.length) {
        box.innerHTML = `<p class="results-msg">${isbn ? "No book found with that ISBN. Check the number, or search by title instead." : "No books found. Try different words."}</p>`;
        return;
      }
      const draw = () => {
        box.innerHTML = `<div class="results-head"><span>${esc(isbn ? "Found this book:" : `${results.length} results for “${query}”`)}</span><button class="link-btn" type="button">Close</button></div>` +
          `<div class="result-grid${results.length === 1 ? " single" : ""}">${results.map((b) => {
            const added = books().some((x) => BookSearch.sameBook(x, b));
            return BookSearch.bookTile(b, added ? "Added" : "Add", added ? "btn-ghost" : "");
          }).join("")}</div>`;
        box.querySelector(".link-btn").onclick = () => {
          box.innerHTML = "";
          $("bookSearch").classList.add("hidden");
        };
        box.querySelectorAll(".result-grid .book").forEach((el, i) => {
          const btn = el.querySelector("button");
          if (btn.textContent === "Added") btn.disabled = true;
          btn.onclick = () => {
            addBook(results[i]);
            draw();
          };
        });
        BookSearch.fixCovers(box.querySelector(".result-grid"), results);
      };
      draw();
    } catch {
      box.innerHTML = `<p class="results-msg error">Couldn't reach the book search. Check your connection and try again.</p>`;
    }
  };

  // ---------- PDFs: upload, read the title, let Gemini improve it ----------
  let pdfjs = null;
  function loadPdfJs() {
    return (pdfjs ||= new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js";
      s.onload = () => {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
        resolve(window.pdfjsLib);
      };
      s.onerror = () => {
        pdfjs = null;
        reject(new Error("Couldn't load the PDF reader."));
      };
      document.head.appendChild(s);
    }));
  }
  const nameTitle = (fileName) => String(fileName || "PDF").replace(/\.pdf$/i, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim() || "PDF";
  const goodMetaTitle = (t) => t && t.length > 3 && t.length < 150 && !/^(untitled|microsoft|powerpoint|slide ?\d|document\d*)\b/i.test(t) && !/\.(pdf|docx?|pptx?)$/i.test(t);

  // Reads page count, the PDF's own title, and the start of its text.
  async function readPdf(file) {
    const lib = await loadPdfJs();
    const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    let meta = "";
    try {
      meta = String(((await doc.getMetadata()).info || {}).Title || "").trim();
    } catch {
      /* no metadata */
    }
    let text = "", heading = "";
    for (let n = 1; n <= Math.min(2, doc.numPages); n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      const parts = content.items.filter((x) => x.str && x.str.trim());
      text += parts.map((x) => x.str).join(" ") + "\n";
      if (n === 1 && parts.length) {
        // The biggest text on the first page is usually its title.
        const size = (x) => Math.abs(x.transform ? Math.hypot(x.transform[2], x.transform[3]) : x.height || 0);
        const biggest = Math.max(...parts.map(size));
        heading = parts.filter((x) => size(x) >= biggest - 0.5).map((x) => x.str.trim()).join(" ").replace(/\s+/g, " ").trim().slice(0, 120);
      }
    }
    return { pages: doc.numPages, meta, heading, text: text.replace(/\s+/g, " ").trim().slice(0, 2500) };
  }

  async function analyze(pid, file) {
    let found = null;
    try {
      found = await readPdf(file);
      const guess = goodMetaTitle(found.meta) ? found.meta : found.heading.length > 3 ? found.heading : null;
      const p = Library.pdfs(key).find((x) => x.id === pid);
      if (p) Library.updatePdf(pid, { pages: found.pages, ...(guess && !p.edited ? { title: guess } : {}) });
    } catch {
      /* keep the file name as the title */
    }
    draw();
    // Gemini picks a clearer title from the first page (unless you've already edited it).
    try {
      const text = await Library.gemini({ action: "pdftitle", fileName: file.name, text: found ? found.text : "", course: Library.nameFor(key) });
      const title = ((text.match(/TITLE:\s*(.+)/i) || [])[1] || "").replace(/^["“]|["”]$/g, "").trim();
      const p = Library.pdfs(key).find((x) => x.id === pid);
      if (title && p && !p.edited) Library.updatePdf(pid, { title: title.slice(0, 150) });
    } catch {
      /* Gemini not available: keep the title we have */
    }
    const p = Library.pdfs(key).find((x) => x.id === pid);
    if (p) Library.updatePdf(pid, { analyzing: false });
    draw();
  }

  $("pdfInput").onchange = async (ev) => {
    const list = [...ev.target.files];
    ev.target.value = "";
    const jobs = [];
    for (const file of list) {
      if (!/pdf$/i.test(file.type) && !/\.pdf$/i.test(file.name)) {
        status(`${file.name} isn't a PDF.`, { error: true });
        continue;
      }
      const pid = Library.addPdf({ key, title: nameTitle(file.name), fileName: file.name, size: file.size, pages: 0, edited: false, analyzing: true });
      if (!pid) {
        status("Your browser's storage is full.", { error: true });
        break;
      }
      try {
        await Library.files.put(pid, file);
        here.add(pid);
      } catch {
        status(`Couldn't save ${file.name} on this device (it may be too big).`, { error: true });
      }
      jobs.push(analyze(pid, file));
    }
    draw();
    if (jobs.length) status(`Reading ${jobs.length} PDF${jobs.length === 1 ? "" : "s"}…`, { sticky: true });
    await Promise.all(jobs);
    if (jobs.length) {
      status("");
      changed();
    }
  };

  // ---------- Organizing with Gemini ----------
  let organizing = false;
  let orgTimer = null;
  const signature = (list) => list.map((it) => `${it.id}=${titleOf(it)}`).sort().join("\n");
  function scheduleOrganize() {
    clearTimeout(orgTimer);
    orgTimer = setTimeout(() => organize(false), 1500);
  }
  function changed() {
    draw();
    if (items().length >= 2) scheduleOrganize();
  }

  async function organize(force) {
    const list = items();
    if (list.length < 2 || organizing) return;
    const sig = signature(list);
    const org = Library.organized(key);
    if (!force && org && org.sig === sig) return;
    organizing = true;
    $("organizeBtn").disabled = true;
    status("Gemini is organizing…", { sticky: true });
    const refs = new Map();
    const payload = list.map((it, i) => {
      const ref = `${it.type === "book" ? "B" : "P"}${i + 1}`;
      refs.set(ref, it.id);
      return it.type === "book"
        ? { ref, type: "Book", title: it.book.title, detail: [(it.book.authors || []).slice(0, 2).join(", "), it.book.year].filter(Boolean).join(", ") }
        : { ref, type: "PDF", title: it.pdf.title, detail: [it.pdf.pages && `${it.pdf.pages} pages`, it.pdf.fileName].filter(Boolean).join(", ") };
    });
    try {
      const text = await Library.gemini({ action: "organize", course: Library.nameFor(key), items: payload });
      const groupsOut = [];
      for (const line of text.split("\n")) {
        const g = line.match(/^\s*\**GROUP:\**\s*(.+)$/i);
        const it = line.match(/^\s*[-*]?\s*\**ITEM:\**\s*([A-Z]\d+)/i);
        if (g) groupsOut.push({ name: g[1].replace(/\*+/g, "").trim().slice(0, 60), items: [] });
        else if (it && groupsOut.length && refs.has(it[1].toUpperCase())) groupsOut[groupsOut.length - 1].items.push(refs.get(it[1].toUpperCase()));
      }
      const placed = new Set(groupsOut.flatMap((g) => g.items));
      const left = list.filter((x) => !placed.has(x.id)).map((x) => x.id);
      if (left.length) groupsOut.push({ name: "Other", items: left });
      if (!groupsOut.some((g) => g.items.length)) throw new Error("Gemini's answer couldn't be read. Try again.");
      Library.setOrganized(key, { groups: groupsOut.filter((g) => g.items.length), sig });
      status("Organized.");
    } catch (err) {
      status(`Couldn't organize right now: ${err.message}`, { error: true });
    }
    organizing = false;
    draw();
  }
  $("organizeBtn").onclick = () => organize(true);

  draw();
  checkFiles();
})();
