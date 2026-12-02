// Learning Center: a cover card for every Canvas course, and a Personal Studies tab
// with your own modules (folders). Each card opens its course page (course.html),
// where you add books and PDFs. Colors are picked from a grid (library.js).

const LearningCenter = (() => {
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const TAB_KEY = "cac.learnTab";
  let tab = Library.load(TAB_KEY, "courses") === "personal" ? "personal" : "courses";
  let feedCourses = [];

  const PALETTE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.7-.9 1.4-1.8-.3-.8.2-1.7 1.1-1.7H17a4 4 0 0 0 4-4c0-5-4-10.5-9-10.5z"/><circle cx="7.5" cy="11" r="1.2"/><circle cx="10.5" cy="7" r="1.2"/><circle cx="15" cy="7.5" r="1.2"/></svg>`;

  function counts(key) {
    const books = ((Library.load("cac.books", {}) || {})[key] || []).length;
    const pdfs = Library.pdfs(key).length;
    const parts = [];
    if (books) parts.push(`${books} book${books === 1 ? "" : "s"}`);
    if (pdfs) parts.push(`${pdfs} PDF${pdfs === 1 ? "" : "s"}`);
    const vids = Library.videos(key).length;
    if (vids) parts.push(`${vids} video${vids === 1 ? "" : "s"}`);
    return parts.join(" · ") || "Nothing added yet";
  }

  // One cover card. kind: "course" | "module"
  function coverCard(key, { title, code, color, kind, id }) {
    const text = Library.textOn(color);
    return `<article class="cover-card" style="--cc:${color};--cc2:${Library.shade(color, -0.38)};--ct:${text}">
      <div class="cover-art">
        <span class="cover-shape a"></span><span class="cover-shape b"></span>
        ${code ? `<span class="cover-code">${esc(code)}</span>` : `<span class="cover-code">${kind === "module" ? "Module" : "Course"}</span>`}
        <h3 class="cover-name" title="${esc(key)}">${esc(title)}</h3>
        <button class="cover-color" type="button" data-key="${esc(key)}" data-kind="${kind}" data-id="${esc(id || "")}" aria-label="Change color of ${esc(title)}" title="Change color">${PALETTE_ICON}</button>
      </div>
      <div class="cover-foot">
        <span class="cover-count">${esc(counts(key))}</span>
        <a class="btn btn-small" href="course.html?${new URLSearchParams({ key })}">Open ${kind === "module" ? "module" : "course"}</a>
      </div>
    </article>`;
  }

  function courseList() {
    // Canvas courses, plus any class that has books or PDFs but nothing in the feed right now.
    const books = Library.load("cac.books", {}) || {};
    const moduleKeys = new Set(Library.modules().map((m) => m.key));
    const extra = [...Object.keys(books).filter((k) => (books[k] || []).length), ...Library.pdfs().map((p) => p.key), ...Library.videos().map((v) => v.key)]
      .filter((k) => k && k !== "My Books" && !k.startsWith("module:") && !moduleKeys.has(k) && !feedCourses.includes(k));
    return [...feedCourses, ...[...new Set(extra)].sort()];
  }

  function draw() {
    const root = document.getElementById("classList");
    if (!root) return;
    document.querySelectorAll("#learnTabs button").forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-selected", String(on));
    });
    if (tab === "courses") {
      const list = courseList();
      root.innerHTML = list.length
        ? list.map((name) => {
          const { code, title } = Library.parseCourse(name);
          return coverCard(name, { title, code, color: Library.colorFor(name), kind: "course" });
        }).join("")
        : `<p class="learn-empty">Your Canvas courses show up here once your calendar is loaded.</p>`;
    } else {
      root.innerHTML = Library.modules().map((m) => coverCard(m.key, { title: m.name, color: m.color, kind: "module", id: m.id })).join("") +
        `<button class="cover-card cover-new" type="button" id="newModuleBtn">
          <span class="cover-new-plus" aria-hidden="true">+</span>
          <span><strong>New module</strong><span class="cover-new-sub">A folder for anything you're studying on your own</span></span>
        </button>`;
      document.getElementById("newModuleBtn").onclick = newModule;
    }
    root.querySelectorAll(".cover-color").forEach((btn) => {
      btn.onclick = (ev) => {
        ev.preventDefault();
        const { key, kind, id } = btn.dataset;
        Library.pickColor(btn, Library.colorFor(key), (hex) => {
          if (kind === "module") Library.updateModule(id, { color: hex });
          else Library.setCourseColor(key, hex);
          draw();
          if (window.onCourseColorsChanged) window.onCourseColorsChanged();
        });
      };
    });
  }

  // "New module": name it and pick a color.
  function newModule() {
    const modal = document.createElement("div");
    modal.className = "modal";
    let color = Library.PALETTE[(Library.modules().length * 5 + 3) % Library.PALETTE.length];
    modal.innerHTML = `<form class="modal-card new-module">
      <button type="button" class="close" aria-label="Close">&times;</button>
      <h3>New module</h3>
      <label for="moduleName">Name</label>
      <input id="moduleName" type="text" maxlength="80" placeholder="e.g. Spanish practice, LSAT prep, Coding" required>
      <p class="label">Color theme</p>
      <div class="color-grid">${Library.PALETTE.map((c) => `<button type="button" class="swatch${c === color ? " on" : ""}" style="--sw:${c}" data-c="${c}" aria-label="${c}" title="${c}"></button>`).join("")}</div>
      <div class="actions"><button class="btn" type="submit">Create module</button></div>
    </form>`;
    document.body.appendChild(modal);
    const close = () => modal.remove();
    modal.querySelector(".close").onclick = close;
    modal.onclick = (ev) => { if (ev.target === modal) close(); };
    modal.querySelector(".color-grid").onclick = (ev) => {
      const sw = ev.target.closest(".swatch");
      if (!sw) return;
      color = sw.dataset.c;
      modal.querySelectorAll(".swatch").forEach((s) => s.classList.toggle("on", s === sw));
    };
    modal.querySelector("form").onsubmit = (ev) => {
      ev.preventDefault();
      const name = modal.querySelector("#moduleName").value.trim();
      if (!name) return;
      const m = Library.addModule(name, color);
      close();
      location.href = `course.html?${new URLSearchParams({ key: m.key })}`;
    };
    modal.querySelector("#moduleName").focus();
  }

  function render(courses) {
    feedCourses = courses.filter((c) => c !== "My Books");
    const tabs = document.getElementById("learnTabs");
    if (tabs && !tabs.dataset.wired) {
      tabs.dataset.wired = "1";
      tabs.onclick = (ev) => {
        const b = ev.target.closest("button[data-tab]");
        if (!b) return;
        tab = b.dataset.tab;
        Library.save(TAB_KEY, tab);
        draw();
      };
    }
    draw();
  }

  return { render, draw };
})();

if (typeof module !== "undefined") module.exports = LearningCenter;
