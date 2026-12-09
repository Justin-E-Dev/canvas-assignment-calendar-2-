# Canvas Assignment Calendar

A bold, colorful assignment board built from your Canvas calendar feed. It shows:

- A week board with one column per day and each assignment as a colored card
- Each course in its own color
- A "Due in the next…" list you can set to 1 week, 2 weeks, or a month
- A time estimate on every assignment (guessed from its title and description; click a card to change it), plus totals per day, per week and for the "Due in the next…" list
- A **Learning Center** with two tabs: **Courses** (a cover card for every Canvas course) and **Personal Studies** (your own modules/folders; **+ New module**). Pick each card's color from a color grid (the board uses it too). **Open course** shows that course's page.
- A **course page** for each course or module: **+ Add book** (search by ISBN, title or author, with covers from Open Library / Google Books), **Upload PDF** (the title is read from the PDF and improved by Gemini; click the pencil to edit it), and **Organize with Gemini**, which sorts the books and PDFs into groups like "Textbooks" or "Lecture slides" (it runs by itself when you add things). **Open** on a PDF gives it a study page like a book's: an **Overview** (the main point it's trying to get across, what kind of document it is, a summary and key takeaways), then the PDF split into topic **parts** by page range, each with Gemini notes, key concepts, flashcards and a quiz written from the PDF's own text, plus the chat, highlighting, My Notes and videos. **View PDF** opens the file itself. PDF files are kept on the device you uploaded them on; their titles, groups, overviews and notes sync. **+ Add video**: paste a YouTube link and it gets the same kind of study page. Gemini watches the video itself (public videos) and writes the Overview (with the video playing in it), splits it into parts by timestamp (▶ plays from that point), and writes notes, key concepts, flashcards and a quiz for each part. Works on every device.
- A **book dashboard** for each book (click **Open**), with **Book Notes**: pick a chapter number to read detailed notes for every section
- Check-offs for finished work (tap the circle on a card; saved in your browser)
- A **Teleprompter** (`teleprompter.html`, in the sidebar) for practicing speeches: type or paste your script, have Gemini change it (whole script or just the part you select; **Undo AI change** puts it back), then press **Start prompter**. **Follow my voice** listens through the microphone (Chrome, Edge, Safari) and moves along as you speak, highlighting the sentence you're on; **Steady speed** scrolls at a set pace. An estimated time left (it learns your pace) can be hidden or shown with **Hide timer** or the T key. Space starts/pauses, ↑/↓ move a sentence, click any word to jump there. Your script is saved in your browser.
- A **Video Transcriber** (`transcribe.html`, in the sidebar): choose a video file, or paste a YouTube link or a direct link to a video file, and press **Transcribe**. Gemini writes the transcript (optional timestamps and speaker labels) and it downloads as a `.txt` file when it's finished (**Download again** / **Copy text** afterwards). YouTube videos are watched by Gemini 10 minutes at a time; uploaded files are decoded in the browser and only their sound is sent, in ~75-second pieces. Uses the same `GEMINI_API_KEY`.

No accounts or API tokens needed.

## Use it

1. In Canvas, open **Calendar** (far-left menu) and click **Calendar Feed** (right side, near the bottom).
2. Copy the whole link. It's long and ends in `.ics`.
3. Open the website, paste the link and click **Load**. You only do this once.

The site then keeps itself up to date: it reloads your assignments every time you open it or come back to the tab (for example after checking Canvas), and every 15 minutes while it's open. **Refresh** still works any time.

Keep the feed link private. Anyone who has it can see your calendar. The website remembers it in your browser and, if the sync database below is set up, in that database too, so every device and browser loads your calendar without pasting it again (even if the browser clears its storage). It's only used on the server to download the feed; it's never sent back to a page and never stored in this code.

You can also download the `.ics` file from Canvas and use **Load .ics file** instead.

## Book Notes

Book covers are real cover images looked up on Google Books (then Open Library) by ISBN. Book notes are part of the website itself, so there's nothing to copy, paste or pay for. Open a book in the Learning Center and its chapter numbers are listed; pick one to read detailed notes for every section of that chapter.

- `notes/index.json` lists the books that have notes (matched by ISBN, or by title and author) and their chapters.
- Each chapter's notes are a Markdown file, for example `notes/kurose-ross-8e/ch3.md`.
- Each chapter also has study tools in a matching `.study.json` file (for example `notes/kurose-ross-8e/ch3.study.json`): **Key Concepts**, **Flashcards** (flip, shuffle) and a **Practice Quiz** (multiple choice with explanations and a score). They appear at the top of the chapter, above the full notes.
- **Other books: press "Generate this chapter".** Opening a book loads its chapter list; on each chapter, the button has Google's free Gemini write condensed notes, key concepts, flashcards and a quiz in one request (usually 20–60 seconds). Results are saved in your browser; **Regenerate chapter** (top right) writes it again. Needs a free `GEMINI_API_KEY` in Vercel (Settings → Environment Variables; get one at [Google AI Studio](https://aistudio.google.com/apikey)), then redeploy. Free limits reset daily at midnight Pacific time; each Gemini model has its own limit and the site switches models when one runs out.
- **Ask Gemini** (bottom of every book page): a chat box that knows the book and chapter you're on and sends that chapter's notes along, so you can just ask a question. Each chapter keeps its own conversation while the page is open. Uses the same `GEMINI_API_KEY`.
- **Videos** (book page, under the notes): YouTube suggestions for the chapter on screen, one for the chapter and one per section. They open YouTube searches for that exact topic. Optional: add a free `YOUTUBE_API_KEY` in Vercel (Google Cloud → enable *YouTube Data API v3* → Credentials → API key) to show real videos that play on the page (each topic is looked up once and remembered for 30 days).
- **Highlight anything** on a book page and a small bar appears beside it: **Search on YouTube** (searches what you highlighted) or **Explain simply** (Gemini explains it in plain language, plus any other terms in it, in the chat box).
- **My Notes** (book page): your own notes for each chapter. Type a note, highlight text and press **Add to My Notes**, or save a Gemini answer with **+ Add to My Notes**. Every Gemini answer also has **Summarize**, which shortens it to 2-3 sentences (and that can be saved too). Switch between *This chapter* and *Whole book*. Synced between devices and included in backups.
- Notes can also be added to the site itself by asking Claude in a chat ("Add notes for <book title>"), following `notes/HOW-TO-WRITE-NOTES.md`.

## Use it on any device (phone, other computers)

With the sync database set up (see below), the link you paste once is remembered for every device. Or save it in Vercel yourself:
Vercel → your project → **Settings → Environment Variables** → add `CANVAS_FEED_URL` with your feed link (tick Production) → **Redeploy**.
The link stays private: it lives only in Vercel, not in this code. (Anyone who opens your site can see your assignments, so keep the site's address to yourself.)

## Hosting

The site is hosted on [Vercel](https://vercel.com) and connected to this GitHub repository, so every change pushed to `main` goes live automatically.

## Files

| File | What it does |
| --- | --- |
| `index.html` | The page layout |
| `style.css` | How it looks (also supports dark mode) |
| `app.js` | Reads the feed and draws the calendar |
| `book.html`, `book.js`, `book.css` | The book dashboard: chapters in a sidebar, and notes, key concepts, flashcards and quiz in panels that each scroll on their own |
| `api/gemini.js` | Runs on Vercel and asks Gemini to write a chapter list or a chapter (streamed) |
| `notes/` | The book notes: an index plus one Markdown file per chapter |
| `learn.js` | The Learning Center (course covers, Personal Studies modules) |
| `course.html`, `course.js` | A course or module page: books, PDFs, Gemini groups |
| `library.js` | Shared: modules, colors and color grid, PDF storage, small Gemini helper |
| `books.js` | Book search (ISBN / title / author) and covers |
| `api/feed.js` | Runs on Vercel and downloads the Canvas feed for the page |
| `server.py` | Optional: runs the site on your own computer for testing (`python server.py`) |

## Sync between devices

Books, Gemini notes, check-offs, time estimates and quiz scores sync between your
computer and phone through a free Upstash Redis database (`api/sync.js`, `sync.js`).
Set it up once in Vercel: **Storage → Create Database → Upstash for Redis (free)**,
connect it to this project, then redeploy. Vercel adds the database's URL and token
as environment variables automatically. Without it, everything still works, but
each device keeps its own copy.

**Settings → Sync & backup** shows whether this device is syncing (and why not, if it isn't), has a **Sync now** button, and can **Back up to file** / **Restore from file** to move everything between devices by hand. Restoring only adds; it never deletes. The Canvas feed link is kept in the same database (never sent back to a page), so you only paste it once.
