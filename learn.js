// Learning Center: a card for every class where you can add its books.
// Books are found by ISBN or by searching Open Library (with Google Books as a
// backup). Your book list is saved in this browser and synced to your other
// devices by sync.js (removed books are remembered in cac.booksRemoved so the
// sync knows a missing book was removed, not just never seen).

const LearningCenter = (() => {
  const BOOKS_KEY = "cac.books";

  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function loadBooks() {
    try {
      return JSON.parse(localStorage.getItem(BOOKS_KEY)) || {};
    } catch {
      return {};
    }
  }
  // Saves to browser storage. If it's full (Gemini notes can fill it), make room
  // by dropping things that are easy to get back, then try again.
  function store(key, value) {
    const text = JSON.stringify(value);
    try {
      localStorage.setItem(key, text);
      return true;
    } catch {
      for (const spare of ["cac.coverCache", "cac.lastIcs"]) {
        try {
          localStorage.removeItem(spare);
          localStorage.setItem(key, text);
          return true;
        } catch {
          /* still full */
        }
      }
      return false;
    }
  }
  function saveBooks() {
    if (!store(BOOKS_KEY, books)) {
      alert("Your browser's storage is full, so that book couldn't be saved. Removing some generated book notes will free up space.");
    }
  }
  const bookId = (b) => b.isbn || b.title;
  // Remember a removal (by class and book) so other devices drop it too.
  function noteRemoved(course, b) {
    let removed = {};
    try {
      removed = JSON.parse(localStorage.getItem("cac.booksRemoved")) || {};
    } catch {
      /* start fresh */
    }
    removed[`${course}|${bookId(b)}`] = Date.now();
    store("cac.booksRemoved", removed);
  }
  // Always start from what's saved, so a change synced in from another device
  // (or another tab) isn't overwritten by an old copy.
  let books = loadBooks(); // { "BIO 101": [ {title, authors, year, isbn, cover, addedAt} ] }

  // ---------- ISBN ----------
  function cleanIsbn(text) {
    const s = String(text).replace(/[\s-]/g, "").toUpperCase();
    return /^\d{9}[\dX]$/.test(s) || /^97[89]\d{10}$/.test(s) ? s : null;
  }

  // ---------- Book lookups ----------
  async function getJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  const httpsUrl = (u) => (u ? u.replace(/^http:\/\//, "https://") : "");

  function fromGoogle(item) {
    const v = item.volumeInfo || {};
    const ids = v.industryIdentifiers || [];
    const isbn = (ids.find((i) => i.type === "ISBN_13") || ids.find((i) => i.type === "ISBN_10") || {}).identifier || "";
    const img = v.imageLinks || {};
    return {
      title: v.title + (v.subtitle ? `: ${v.subtitle}` : ""),
      authors: v.authors || [],
      year: (v.publishedDate || "").slice(0, 4),
      isbn,
      cover: httpsUrl(img.thumbnail || img.smallThumbnail).replace("&edge=curl", ""),
    };
  }

  async function lookupIsbn(isbn) {
    try {
      const data = await getJson(
        `https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`
      );
      const b = data[`ISBN:${isbn}`];
      if (b) {
        return [{
          title: b.title + (b.subtitle ? `: ${b.subtitle}` : ""),
          authors: (b.authors || []).map((a) => a.name),
          year: (String(b.publish_date || "").match(/\d{4}/) || [""])[0],
          isbn,
          cover: (b.cover && (b.cover.large || b.cover.medium)) || `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`,
        }];
      }
    } catch {
      /* try Google Books next */
    }
    const g = await getJson(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}`);
    return (g.items || []).slice(0, 1).map(fromGoogle).map((b) => ({ ...b, isbn }));
  }

  async function searchBooks(query) {
    const q = encodeURIComponent(query);
    try {
      const data = await getJson(
        `https://openlibrary.org/search.json?q=${q}&limit=12&fields=key,title,subtitle,author_name,first_publish_year,isbn,cover_i`
      );
      const found = (data.docs || []).map((d) => {
        const isbns = d.isbn || [];
        return {
          title: d.title + (d.subtitle ? `: ${d.subtitle}` : ""),
          authors: d.author_name || [],
          year: d.first_publish_year ? String(d.first_publish_year) : "",
          isbn: isbns.find((i) => i.length === 13) || isbns[0] || "",
          cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : "",
        };
      });
      if (found.length) return found;
    } catch {
      /* try Google Books next */
    }
    const g = await getJson(`https://www.googleapis.com/books/v1/volumes?q=${q}&maxResults=12&printType=books`);
    return (g.items || []).map(fromGoogle);
  }

  // ---------- Rendering ----------
  // ---------- Real cover images ----------
  // A cover found once (here or on the book page) is remembered in cac.coverCache.
  // Books without a working cover get a lookup on Google Books; if that finds
  // nothing, a plain book icon is shown instead of a made-up cover.
  const BOOK_ICON = `<svg class="cover-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2V5Z"/><path d="M6 19h12v2H6a2 2 0 0 1 0-4"/></svg>`;
  const coverKeyOf = (b) => b.isbn || `${b.title}|${(b.authors || [])[0] || ""}`;
  function coverCache() {
    try {
      return JSON.parse(localStorage.getItem("cac.coverCache")) || {};
    } catch {
      return {};
    }
  }
  function rememberCover(b, src) {
    const cache = coverCache();
    cache[coverKeyOf(b)] = src;
    try {
      localStorage.setItem("cac.coverCache", JSON.stringify(cache));
    } catch {
      /* storage full or unavailable */
    }
  }

  function coverHtml(b) {
    const src = coverCache()[coverKeyOf(b)] || b.cover;
    if (!src) return `<div class="cover no-cover" data-key="${esc(coverKeyOf(b))}">${BOOK_ICON}</div>`;
    return `<div class="cover" data-key="${esc(coverKeyOf(b))}"><img src="${esc(src)}" alt="Cover of ${esc(b.title)}" loading="lazy"></div>`;
  }

  async function googleCover(b) {
    const clean = b.title.replace(/\[[^\]]*\]|\([^)]*\)/g, "").trim();
    const q = b.isbn ? `isbn:${b.isbn}` : `intitle:${clean}${(b.authors || [])[0] ? `+inauthor:${b.authors[0].split(" ").pop()}` : ""}`;
    try {
      const res = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=3`);
      if (!res.ok) return null;
      for (const it of (await res.json()).items || []) {
        const l = (it.volumeInfo || {}).imageLinks || {};
        const raw = l.thumbnail || l.smallThumbnail;
        if (raw) return raw.replace(/^http:/, "https:").replace("&edge=curl", "");
      }
    } catch {
      /* no cover */
    }
    return null;
  }

  // After a list of books is drawn: swap broken or missing covers for real ones.
  function fixCovers(container, list) {
    container.querySelectorAll(".cover").forEach((box, i) => {
      const b = list[i];
      if (!b) return;
      const lookUp = async () => {
        const src = await googleCover(b);
        if (src) {
          box.classList.remove("no-cover");
          box.innerHTML = `<img src="${esc(src)}" alt="Cover of ${esc(b.title)}">`;
          box.querySelector("img").onerror = () => (box.innerHTML = BOOK_ICON);
          rememberCover(b, src);
        } else {
          box.innerHTML = BOOK_ICON;
        }
      };
      const img = box.querySelector("img");
      if (!img) lookUp();
      else img.onerror = () => {
        box.innerHTML = BOOK_ICON;
        lookUp();
      };
    });
  }

  function bookTile(b, buttonLabel, buttonClass) {
    const by = b.authors && b.authors.length ? b.authors.slice(0, 2).join(", ") : "";
    return `<div class="book">
      ${coverHtml(b)}
      <div class="book-info">
        <div class="book-title">${esc(b.title)}</div>
        ${by ? `<div class="book-meta">${esc(by)}</div>` : ""}
        <div class="book-meta">${[b.year, b.isbn && `ISBN ${b.isbn}`].filter(Boolean).map(esc).join(" · ")}</div>
      </div>
      <button class="btn btn-small ${buttonClass}">${buttonLabel}</button>
    </div>`;
  }

  const sameBook = (a, b) => (a.isbn && a.isbn === b.isbn) || (a.title === b.title && a.year === b.year);

  function renderShelf(card, course) {
    books = loadBooks();
    const shelf = card.querySelector(".shelf");
    const list = books[course] || [];
    if (!list.length) {
      shelf.innerHTML = `<p class="shelf-empty">No books yet.</p>`;
      return;
    }
    shelf.innerHTML = list.map((b) => bookTile(b, "Remove", "btn-ghost")).join("");
    fixCovers(shelf, list);
    shelf.querySelectorAll(".book").forEach((el, i) => {
      // "Open" goes to the book's dashboard page.
      const b = list[i];
      const url = `book.html?${new URLSearchParams({ course, book: b.isbn || b.title, c: courseColors[course] || "" })}`;
      const open = Object.assign(document.createElement("a"), { className: "btn btn-small book-open", href: url, textContent: "Open" });
      const actions = document.createElement("div");
      actions.className = "book-actions";
      const remove = el.querySelector("button");
      remove.replaceWith(actions);
      actions.append(open, remove);
      remove.onclick = () => {
        books = loadBooks();
        const list = books[course] || [];
        const at = list.findIndex((x) => bookId(x) === bookId(b));
        if (at >= 0) list.splice(at, 1);
        if (!list.length) delete books[course];
        noteRemoved(course, b);
        saveBooks();
        renderShelf(card, course);
      };
    });
  }

  function showResults(card, course, results, note) {
    const box = card.querySelector(".results");
    box.innerHTML =
      `<div class="results-head"><span>${esc(note)}</span><button class="link-btn">Close</button></div>` +
      `<div class="result-grid${results.length === 1 ? " single" : ""}">${results
        .map((b) => {
          const added = (books[course] || []).some((x) => sameBook(x, b));
          return bookTile(b, added ? "Added" : "Add", added ? "btn-ghost" : "");
        })
        .join("")}</div>`;
    box.querySelector(".link-btn").onclick = () => (box.innerHTML = "");
    box.querySelectorAll(".result-grid .book").forEach((el, i) => {
      const btn = el.querySelector("button");
      if (btn.textContent === "Added") btn.disabled = true;
      btn.onclick = () => {
        books = loadBooks();
        const list = (books[course] ||= []);
        if (!list.some((x) => sameBook(x, results[i]))) list.push({ ...results[i], addedAt: Date.now() });
        saveBooks();
        btn.textContent = "Added";
        btn.classList.add("btn-ghost");
        btn.disabled = true;
        renderShelf(card, course);
      };
    });
  }

  async function find(card, course, query) {
    const box = card.querySelector(".results");
    query = query.trim();
    if (!query) return;
    const isbn = cleanIsbn(query);
    box.innerHTML = `<p class="results-msg">${isbn ? "Looking up that ISBN…" : "Searching…"}</p>`;
    try {
      const results = isbn ? await lookupIsbn(isbn) : await searchBooks(query);
      if (!results.length) {
        box.innerHTML = `<p class="results-msg">${
          isbn ? "No book found with that ISBN. Check the number, or search by title instead." : "No books found. Try different words."
        }</p>`;
        return;
      }
      showResults(card, course, results, isbn ? "Found this book:" : `${results.length} results for “${query}”`);
    } catch {
      box.innerHTML = `<p class="results-msg error">Couldn't reach the book search. Check your connection and try again.</p>`;
    }
  }

  let courseColors = {};
  // A shelf for books that aren't for any class. It works like a class card.
  const PERSONAL = "My Books";
  const PERSONAL_COLOR = "#8a94a6";

  function render(courses, colors) {
    courseColors = { ...colors, [PERSONAL]: PERSONAL_COLOR };
    const list = document.getElementById("classList");
    list.innerHTML = "";
    cards = [];
    // Also show classes that have books but nothing in the Canvas feed right now
    // (no assignments due, or a past class), so those books never disappear.
    books = loadBooks();
    const extra = Object.keys(books).filter((c) => c !== PERSONAL && !courses.includes(c) && (books[c] || []).length);
    for (const c of extra) courseColors[c] ||= "#8a94a6";
    const all = [...courses.filter((c) => c !== PERSONAL), ...extra.sort(), PERSONAL];
    for (const course of all) {
      const personal = course === PERSONAL;
      const card = document.createElement("section");
      card.className = "class-card" + (personal ? " personal" : "");
      card.style.setProperty("--c", courseColors[course]);
      card.innerHTML = `
        <div class="class-band"><h3>${esc(course)}</h3>${personal ? `<span class="class-note">Any book, not tied to a class</span>` : ""}</div>
        <div class="class-body">
          <h4>Books</h4>
          <div class="shelf"></div>
          <form class="book-form">
            <input type="search" placeholder="ISBN, or search by title or author" aria-label="ISBN or book search for ${esc(course)}">
            <button class="btn" type="submit">Find</button>
          </form>
          <div class="results"></div>
        </div>`;
      card.querySelector("form").onsubmit = (ev) => {
        ev.preventDefault();
        find(card, course, card.querySelector("input").value);
      };
      renderShelf(card, course);
      cards.push(card);
    }
    columns = 0;
    layout();
  }

  // ----- Card layout: columns with no gaps -----
  // Each card goes into the column that's shortest so far, keeping left-to-right order.
  let cards = [];
  let columns = 0;
  const MIN_CARD = 400, GAP = 18;
  function layout() {
    const list = document.getElementById("classList");
    if (!list || !cards.length) return;
    const width = list.clientWidth;
    const n = width ? Math.max(1, Math.floor((width + GAP) / (MIN_CARD + GAP))) : 1;
    if (n === columns && list.children.length) return;
    columns = n;
    const cols = Array.from({ length: n }, () => Object.assign(document.createElement("div"), { className: "class-col" }));
    list.replaceChildren(...cols);
    for (const card of cards) {
      const shortest = cols.reduce((a, b) => (b.offsetHeight < a.offsetHeight ? b : a));
      shortest.appendChild(card);
    }
  }
  if (typeof ResizeObserver !== "undefined" && typeof document !== "undefined") {
    const watch = () => {
      const list = document.getElementById("classList");
      if (list) new ResizeObserver(() => layout()).observe(list);
    };
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", watch) : watch();
  } else if (typeof window !== "undefined") {
    window.addEventListener("resize", layout);
  }

  return { render, cleanIsbn, PERSONAL };
})();

if (typeof module !== "undefined") module.exports = LearningCenter;
