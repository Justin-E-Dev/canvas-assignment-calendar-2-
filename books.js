// Book search and covers, used on course pages (course.js).
// Books are found by ISBN or by searching Open Library (with Google Books as a backup).

const BookSearch = (() => {
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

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

  return { esc, cleanIsbn, lookupIsbn, searchBooks, coverHtml, fixCovers, bookTile, sameBook, coverKeyOf };
})();

if (typeof module !== "undefined") module.exports = BookSearch;
