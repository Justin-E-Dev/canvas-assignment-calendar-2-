// Vercel serverless function: writes study material for a book with Google's
// Gemini API (free tier). The key lives only in Vercel's environment settings
// (GEMINI_API_KEY), never in this code or the browser.
//
// POST /api/gemini  { action, book, chapter?, section?, allSections?, soFar?, prefer?, avoid? }
//   action: "chapters" | "chapter" | "outline" | "concepts" | "flashcards" | "quiz" | "section"
//   "chapter" writes a whole chapter (condensed notes + key concepts + flashcards
//   + quiz) in ONE request, to stay well inside Gemini's free daily limits.
//
// Everything is streamed back as it's written, one JSON object per line:
//   {"t":"text…"} … then {"done":true,"model":…} or {"more":true,"model":…}
//   or {"error":"…","retryAfter":seconds}
// Each request stops after 45 seconds. When it ends with "more", the page asks
// again with soFar (the text so far) and Gemini continues where it stopped, so
// nothing ever runs long enough to time out. The page turns the text into notes,
// key concepts, flashcards and quiz questions.
//
// GET /api/gemini shows which models the key can use (never the key itself).

const API = "https://generativelanguage.googleapis.com/v1beta/models";
const ROUND_MS = 45000; // each request answers within 45 s
const FIRST_TEXT_MS = 20000; // a model that hasn't started writing by then is skipped

const SYSTEM = `You write study material for a college student about one of their course textbooks.
You can't see the student's copy, so work from what you know about this book and its subject.
Write in clear, plain language, in your own words. Never copy text from the book.
If you aren't sure about something specific to this edition, write what it most likely covers rather than refusing.
Follow the requested output format exactly and output nothing else.`;

// For the chat box on a book's page: answers the student's questions.
const TUTOR = `You are a friendly, patient tutor helping a college student with one of their course textbooks.
You're told which book and chapter they're on, and you're given their study notes for that chapter.
Answer their question clearly and accurately, in plain language. Keep answers short (a few sentences or a short list) unless they ask for more detail.
Use the notes and the chapter as context, but you can also use your general knowledge of the subject. If the question isn't about the chapter, still help.
Use simple Markdown only: paragraphs, "- " bullets, "1. " numbered lists, **bold**, \`code\` for formulas. No headings, tables, images or links.`;

function askPrompt(book, chapter, notes, history, question) {
  const ch = chapter && (chapter.number || chapter.title) ? `Chapter ${chapter.number}${chapter.title ? `: ${chapter.title}` : ""}` : "";
  return [
    describe(book),
    ch && `The student is reading: ${ch}`,
    notes && `Their study notes for this chapter:\n<<<\n${notes}\n>>>`,
    history.length && `The conversation so far:\n${history.map((m) => `${m.role === "me" ? "Student" : "You"}: ${m.text}`).join("\n\n")}`,
    `The student asks: ${question}`,
  ].filter(Boolean).join("\n\n");
}

// Course pages: a title for an uploaded PDF, and sorting a course's books and PDFs into groups.
function pdfTitlePrompt(fileName, text, course) {
  return `A student uploaded a PDF${course ? ` to their folder "${course}"` : ""}. File name: ${fileName || "(none)"}
Here is the start of it:
<<<
${text || "(no readable text)"}
>>>
Give it a short, clear title (2-8 words) that says what it is, like "Week 3 Lecture: TCP Congestion Control" or "Homework 2: Probability" or "Syllabus".
Output exactly one line and nothing else:
TITLE: the title`;
}
function organizePrompt(course, items) {
  return `A student's study folder "${course || "Study folder"}" contains these items (short id | type | details):
${items.map((it) => `${it.ref} | ${it.type} | ${it.title}${it.detail ? ` (${it.detail})` : ""}`).join("\n")}

Sort them into a few clear groups a student would find useful, like "Textbooks", "Lecture slides", "Assignments", "Week 3", "Exam review" or "Readings".
Use 1-6 groups (fewer for fewer items); put every item in exactly one group; order groups in a sensible study order and items within a group sensibly (e.g. by week or chapter).
Output exactly this format and nothing else:
GROUP: group name
ITEM: short id
ITEM: short id
GROUP: group name
ITEM: short id`;
}

// PDF study pages: everything is based on the PDF's own text, sent along with the request.
const PDF_SYSTEM = `You write study material for a college student from a document they uploaded (lecture slides, a reading, an article, an assignment...).
Base everything on the document's text that you're given. You may add a little background where it helps understanding, but never contradict the document.
Write in clear, plain language, in your own words.
Follow the requested output format exactly and output nothing else.`;

function pdfOverviewPrompt(book, text, pages) {
  return `${describe(book)}
This is a PDF with ${pages || "several"} pages. Here is its full text; page breaks are marked [Page N]:
<<<
${text}
>>>

Explain what this document is about, so a student understands its overall point before studying the details.
Output exactly these lines and nothing else:
PURPOSE: 1-2 sentences: the main point or message this document is trying to get across, and why it matters
TYPE: what kind of document it is, in a few words (e.g. Lecture slides, Research article, Assignment, Textbook reading, Study guide)
OVERVIEW: one paragraph (4-6 sentences, on a single line) explaining what it covers, in what order, and how the ideas connect
TAKEAWAY: one key takeaway (4-7 TAKEAWAY lines, most important first)
PART: first page-last page | short title of that part
(1-8 PART lines that split the document by topic, in order, covering every page with no gaps or overlaps. Use a single PART for a short document about one topic.)`;
}

function pdfChapterPrompt(book, chapter, text) {
  return `Here is the text of part ${chapter.number} ("${chapter.title}") of a PDF the student is studying; page breaks are marked [Page N]:
<<<
${text}
>>>
In the instructions below, "the chapter" means this part of the PDF and "sections" means the main topics in it, in the order they appear. Cover everything in this text. Ignore any minimum length below: match the length to how much material this part has.

${prompt("chapter", book, chapter)}`;
}

// Video study pages: Gemini watches the YouTube video itself (sent as a video part).
const VIDEO_SYSTEM = `You write study material for a college student from a video they're studying (a lecture, tutorial, explainer...).
Base everything on what is said and shown in the video. You may add a little background where it helps understanding, but never contradict the video.
Write in clear, plain language, in your own words.
Follow the requested output format exactly and output nothing else.`;

function videoOverviewPrompt(book) {
  return `${describe(book)}
Watch this whole video and explain what it is about, so a student understands its overall point before studying the details.
Output exactly these lines and nothing else:
PURPOSE: 1-2 sentences: the main point or message this video is trying to get across, and why it matters
TYPE: what kind of video it is, in a few words (e.g. Lecture, Tutorial, Explainer, Worked example, Documentary)
DURATION: the video's length as h:mm:ss or m:ss
OVERVIEW: one paragraph (4-6 sentences, on a single line) explaining what it covers, in what order, and how the ideas connect
TAKEAWAY: one key takeaway (4-7 TAKEAWAY lines, most important first)
PART: start-end | short title of that part
(Times as m:ss or h:mm:ss. 1-8 PART lines that split the video by topic, in order, from 0:00 to the end with no gaps. Use a single PART for a short video about one topic.)`;
}

function videoChapterPrompt(book, chapter, start, end) {
  const when = start != null && end != null ? ` (from ${clock(start)} to ${clock(end)} in the video; you're given just that clip)` : "";
  return `You're studying part ${chapter.number} ("${chapter.title}") of a video${when}.
In the instructions below, "the chapter" means this part of the video and "sections" means the main topics in it, in the order they come up. Cover everything said and shown in it. Ignore any minimum length below: match the length to how much material this part has.

${prompt("chapter", book, chapter)}`;
}
function clock(sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

// ---------- Input checks ----------
const clip = (v, n) => String(v ?? "").trim().slice(0, n);

function readBook(raw) {
  if (!raw || typeof raw !== "object") return null;
  const book = {
    title: clip(raw.title, 300),
    authors: (Array.isArray(raw.authors) ? raw.authors : []).slice(0, 6).map((a) => clip(a, 100)).filter(Boolean),
    year: clip(raw.year, 10),
    isbn: clip(raw.isbn, 20),
    course: clip(raw.course, 150),
  };
  return book.title ? book : null;
}

const describe = (b) => [
  `Title: ${b.title}`,
  b.authors.length && `Author(s): ${b.authors.join(", ")}`,
  b.year && `Year: ${b.year}`,
  b.isbn && `ISBN: ${b.isbn}`,
  b.course && `The student's course: ${b.course}`,
].filter(Boolean).join("\n");

// ---------- What to ask for (simple line formats the page can read as they arrive) ----------
function prompt(action, book, chapter, section, allSections) {
  const ch = chapter && `Chapter ${chapter.number}${chapter.title ? `: ${chapter.title}` : ""}`;
  const head = describe(book);
  switch (action) {
    case "chapters":
      return `${head}

List this book's chapters in order (main chapters only, not sections), using the edition that matches the year/ISBN.
Output exactly this format, one item per line:
EDITION: short label, e.g. Computer Networking, 8th edition (2020)
KNOWN: yes (if you actually know this book's table of contents) or no (if this is your best guess)
NOTE: one sentence for the student about how reliable this list is
CHAPTER: 1 | Chapter title
CHAPTER: 2 | Chapter title
(one CHAPTER line per chapter)`;
    case "outline":
      return `${head}

Outline ${ch}. Output exactly this format:
INTRO: one paragraph (3-5 sentences, on a single line) about what the chapter covers and why it matters
SECTION: ${chapter.number}.1 | Section title | one sentence listing the topics it covers
SECTION: ${chapter.number}.2 | Section title | one sentence listing the topics it covers
(usually 5-9 SECTION lines; use the book's real section titles if you know them)`;
    case "concepts":
      return `${head}

List the 8-12 most important ideas in ${ch}, one per line, most important first, in exactly this format:
CONCEPT: Short title | 1-3 sentences explaining it (you may use **bold**)`;
    case "flashcards":
      return `${head}

Write 20-25 flashcards for ${ch}, one per line, in exactly this format:
CARD: question or term | short answer or definition`;
    case "quiz":
      return `${head}

Write 12 multiple-choice questions for ${ch}. Use exactly this format for each, with a blank line between questions:
Q: the question
A) option
B) option
C) option
D) option
ANSWER: the letter of the correct option
WHY: one sentence explaining the answer
All 4 options must be different and plausible.`;
    case "chapter":
      return `${head}

Write study notes for ${ch}. A student will use them instead of rereading the chapter, so they must be COMPLETE: cover every new concept the chapter introduces, and explain each one, not just name it.

Before writing, work through the chapter in order, section by section and subsection by subsection, and make sure nothing is left out: every new term, concept, definition, model, theory, law, formula/equation, process or cycle, classification, named example or experiment, and comparison the chapter introduces must appear in the notes. If the chapter introduces it, the notes explain it. Don't stop early or summarize to save space.

Output exactly these parts, in this order, and nothing else:

INTRO: one paragraph (3-4 sentences, on a single line) about what the chapter covers and why it matters.

Then the notes: one "## " heading per main section of the chapter, in the book's order, starting with the section number (e.g. "## ${chapter.number}.1 Section title"; use the book's real section titles if you know them). Include EVERY section of the chapter. For each section:
- Start with 1-2 sentences saying what the section is about.
- Then "- " bullets for every important idea. Each bullet: the **key term or idea in bold**, followed by 1-3 sentences explaining what it means, how it works and why it matters. Never write a bullet that only names a topic.
- Include concrete examples, definitions, formulas (in \`code\`), numbers, and step-by-step processes (as "1. " numbered lists) wherever the topic has them.
- Use "### " sub-headings for the section's subsections (cover every subsection), and one level of nested "  - " bullets for details.
- Give every new term its own explained bullet.
After the last section, add "## Key terms" with one "- **Term:** one-line definition" bullet for EVERY new term in the chapter. Every term in this list must also be explained in the sections above.
Write at least 2,500 words of notes, and longer if the chapter needs it to cover everything.

===CONCEPTS===
One line for EVERY new concept, term, process, model, theory or formula the chapter introduces, in the order they appear in the chapter. Don't pick just the most important ones: a typical textbook chapter has 25-50. Format:
CONCEPT: Short title | 2-3 sentences explaining it, with an example if it helps

===CARDS===
One card for every key term and concept in the chapter (usually 30-60), plus cards for important processes, formulas and comparisons. Format:
CARD: question or term | clear answer or definition (one or two sentences)

===QUIZ===
15 questions covering the whole chapter (every section), that test understanding (not just recall), each in this format, with a blank line between questions:
Q: the question
A) option
B) option
C) option
D) option
ANSWER: the letter of the correct option
WHY: one sentence explaining the answer`;
    case "section":
      return `${head}

You're writing study notes for ${ch}, one section at a time. The chapter's sections are:
${allSections.map((x) => `- ${x.number} ${x.title}`).join("\n")}

Write the notes for section ${section.number} ${section.title} only${section.focus ? ` (it covers: ${section.focus})` : ""}.
About 400-700 words, explaining everything a student needs to understand this section, with examples, formulas or step-by-step processes where the topic has them.
Write plain Markdown using ONLY this format:
- First line exactly: "## ${section.number} ${section.title}"
- Then paragraphs, bullet lists ("- "), numbered lists ("1. "), one level of nested bullets (indent 2 spaces), **bold** for key terms, \`code\` for formulas. "### " for sub-headings.
- No "# " heading, no other "## " headings, no tables, images, links or HTML. Blank line between paragraphs.
- Don't repeat material that belongs to the other sections.`;
    default:
      return null;
  }
}

const continuation = (soFar) => `

You already started this answer. Here is everything written so far:
<<<
${soFar}
>>>
Continue EXACTLY where it stops (even mid-sentence or mid-line). Don't repeat anything above and don't start over. If the answer is already complete, reply with nothing.`;

// ---------- Video transcriber (transcribe.html) ----------
const TRANSCRIBE_SYSTEM = `You are a careful transcriptionist. You write down exactly what is said in a recording, word for word.
Never summarize, shorten, translate or add commentary. Output only the transcript text.`;

function transcribePrompt(start, end, timestamps, speakers) {
  const where = start != null
    ? `This piece starts ${clock(start)} into the video${end != null ? ` and ends at ${clock(end)}` : ""}.`
    : "";
  return [
    "Transcribe all speech in this recording, word for word, in the language it is spoken in.",
    where,
    "- Write it as readable paragraphs: start a new paragraph when the speaker changes or the topic shifts, roughly every 30-60 seconds.",
    timestamps
      ? `- Begin every paragraph with its start time in the whole video as [m:ss] or [h:mm:ss]${start ? ` (add ${clock(start)} to times inside this piece)` : ""}.`
      : "- No timestamps.",
    speakers ? "- When more than one person speaks, begin their paragraphs with a label like \"Speaker 1:\" (or their name if it's said)." : "",
    "- Leave out filler sounds (um, uh) but keep every real word. Mark unclear words as [inaudible].",
    "- If there's no speech at all, output exactly: [no speech]",
    "- The recording may start or end mid-sentence: transcribe exactly the words you hear, without completing them.",
    "- Output only the transcript, with no heading or notes.",
  ].filter(Boolean).join("\n");
}

function clock(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

// ---------- Teleprompter (teleprompter.html): rewriting a speech ----------
const SPEECH_SYSTEM = `You are a speechwriting coach who edits scripts that will be read aloud from a teleprompter.
Make exactly the change the speaker asks for and keep everything else as close to the original as you can.
Write for the ear: natural spoken sentences, nothing that only works on paper.
Output only the script text: no title, no notes, no Markdown, no quotation marks around it.`;

function rewritePrompt(script, instruction, selection) {
  if (selection) {
    return `Here is the speaker's whole script, for context:
<<<
${script}
>>>
They selected this part of it:
<<<
${selection}
>>>
Their request: ${instruction}
Rewrite ONLY the selected part as requested, so that it still fits smoothly into the script. Output only the new version of the selected part.`;
  }
  return `Here is the speaker's script:
<<<
${script || "(empty)"}
>>>
Their request: ${instruction}
${script ? "Apply the request and output the whole updated script." : "Write the script they asked for."} Keep the paragraph breaks (blank lines between paragraphs).`;
}

// ---------- Choosing a model ----------
// Flash-Lite first: fastest, and usually the most generous free daily limit.
// Each model has its OWN free limit, so when one is used up we move to the next.
const MODELS = [
  process.env.GEMINI_MODEL,
  "gemini-flash-lite-latest",
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash-lite",
  "gemini-flash-latest",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash",
  "gemini-2.5-flash",
].filter(Boolean);

let keyModels = null; // models this key can use (asked once per server instance)
let lastGood = null; // the model that answered most recently
const slowUntil = new Map(); // model -> time until which we skip it

async function modelsForKey() {
  if (keyModels) return keyModels;
  try {
    const res = await fetch(`${API}?pageSize=200`, { headers: { "x-goog-api-key": process.env.GEMINI_API_KEY }, signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const names = ((await res.json()).models || [])
      .filter((m) => /flash/i.test(m.name) && (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => m.name.replace(/^models\//, ""));
    if (names.length) keyModels = names;
  } catch {
    /* fall back to the built-in list */
  }
  return keyModels;
}

async function modelOrder(prefer, avoid) {
  const available = await modelsForKey();
  const version = (n) => parseFloat((n.match(/(\d+(?:\.\d+)?)/) || [0, 0])[1]);
  let order;
  if (!available) order = MODELS;
  else {
    const preferred = MODELS.filter((m) => m === process.env.GEMINI_MODEL || available.includes(m));
    const other = available.filter((n) => !preferred.includes(n) && !/image|tts|audio|live|exp|preview|thinking|embed/i.test(n));
    const full = other.filter((n) => !/lite/i.test(n)).sort((a, b) => version(b) - version(a));
    const lite = other.filter((n) => /lite/i.test(n)).sort((a, b) => version(b) - version(a));
    order = [...preferred, ...lite, ...full];
  }
  const now = Date.now();
  const first = [prefer, lastGood].filter((m) => m && (!available || available.includes(m) || m === process.env.GEMINI_MODEL));
  const avoidSet = new Set((avoid || []).filter(Boolean));
  const ranked = [...new Set([...first, ...order])];
  const fresh = ranked.filter((m) => !avoidSet.has(m) && !(slowUntil.get(m) > now));
  // If everything has been slow lately, try them all anyway.
  return fresh.length ? fresh : ranked;
}

// Thinking slows the first words down a lot; ask for as little as each model allows.
// Gemini 2.5 takes a budget; newer models take a level. Try the lightest first.
const thinkingOptions = (model) => (/2\.5/.test(model)
  ? [{ thinkingBudget: 0 }, null]
  : [{ thinkingLevel: "minimal" }, { thinkingLevel: "low" }, null]);

const acceptedThinking = new Map(); // model -> which thinking option it accepted

class GeminiError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // "model" (try another), "slow", "quota", "key", "busy", "other"
  }
}

// Starts a streaming request to one model, trying lighter-to-heavier thinking settings
// until the model accepts one. Returns the open response.
// media: optional { fileUri, start, end } for a YouTube video Gemini watches (seconds).
async function openStream(model, text, signal, system = SYSTEM, media = null) {
  const url = `${API}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  const headers = { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY };
  let lastMsg = "";
  const options = thinkingOptions(model);
  const known = acceptedThinking.get(model);
  for (const thinking of known === undefined ? options : options.slice(known)) {
    const generationConfig = { temperature: 0.4, maxOutputTokens: 8192 };
    if (thinking) generationConfig.thinkingConfig = thinking;
    const parts = [{ text }];
    if (media && media.inline) {
      // Audio sent along with the request (a piece of an uploaded video's soundtrack).
      parts.unshift({ inlineData: { mimeType: media.inline.mimeType, data: media.inline.data } });
    } else if (media) {
      // Low resolution: far fewer tokens per second of video, plenty for slides and speech.
      generationConfig.mediaResolution = "MEDIA_RESOLUTION_LOW";
      const video = { fileData: { fileUri: media.fileUri } }; // a YouTube link, as in Google's examples
      if (media.start != null || media.end != null) {
        video.videoMetadata = {};
        if (media.start != null) video.videoMetadata.startOffset = `${Math.floor(media.start)}s`;
        if (media.end != null) video.videoMetadata.endOffset = `${Math.ceil(media.end)}s`;
      }
      parts.unshift(video);
    }
    const res = await fetch(url, {
      method: "POST",
      headers,
      signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts }],
        generationConfig,
      }),
    });
    if (res.ok) {
      acceptedThinking.set(model, options.indexOf(thinking));
      return res;
    }
    lastMsg = (await res.text()).slice(0, 400);
    if (res.status === 400 && /thinking/i.test(lastMsg)) continue; // try the next setting
    if (res.status === 404 || (res.status === 400 && /model|not supported|not found/i.test(lastMsg)) ||
        (res.status === 429 && /limit:\s*0\b/i.test(lastMsg))) throw new GeminiError("model", lastMsg);
    if (res.status === 429) throw new GeminiError("quota", lastMsg);
    if (res.status === 403 || (res.status === 400 && /api key/i.test(lastMsg))) throw new GeminiError("key", lastMsg);
    if (res.status >= 500) throw new GeminiError("busy", lastMsg);
    if (res.status === 400 && /token/i.test(lastMsg) && /exceed|limit|maximum|too (long|large)/i.test(lastMsg)) throw new GeminiError("toolong", lastMsg);
    if (media && res.status === 400) throw new GeminiError("video", lastMsg);
    throw new GeminiError("other", lastMsg);
  }
  throw new GeminiError("model", lastMsg || "No thinking setting accepted");
}

// ---------- Streaming one round (up to 45 s) ----------
async function streamRound(res, text, prefer, avoid, system, media = null) {
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Accel-Buffering", "no");
  const send = (obj) => res.write(JSON.stringify(obj) + "\n");
  const stopAt = Date.now() + ROUND_MS;
  let lastErr = null;
  const quotaHits = []; // one entry per model whose free limit was used up (true = daily)

  for (const model of await modelOrder(prefer, avoid)) {
    const left = stopAt - Date.now();
    if (left < 6000) break;
    const controller = new AbortController();
    let why = null; // "first" = no text in time, "round" = 45 s up
    const roundTimer = setTimeout(() => { why = why || "round"; controller.abort(); }, left);
    // Watching a video takes longer before the first words come.
    const firstTimer = setTimeout(() => { why = "first"; controller.abort(); }, Math.min(media ? 40000 : FIRST_TEXT_MS, left));
    let wrote = false;
    try {
      const r = await openStream(model, text, controller.signal, system, media);
      const reader = r.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let finish = null;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith("data:")) continue;
          let ev;
          try {
            ev = JSON.parse(line.slice(5));
          } catch {
            continue;
          }
          const cand = (ev.candidates || [])[0] || {};
          const t = ((cand.content || {}).parts || []).filter((p) => !p.thought).map((p) => p.text || "").join("");
          if (t) {
            if (!wrote) clearTimeout(firstTimer);
            wrote = true;
            send({ t });
          }
          if (cand.finishReason) finish = cand.finishReason;
        }
      }
      clearTimeout(roundTimer);
      clearTimeout(firstTimer);
      lastGood = model;
      if (finish === "MAX_TOKENS") send({ more: true, model });
      else if (finish && !["STOP", "FINISH_REASON_UNSPECIFIED"].includes(finish)) send({ error: `Gemini stopped early (${finish}).`, retryAfter: 3, model });
      else send({ done: true, model });
      return res.end();
    } catch (e) {
      clearTimeout(roundTimer);
      clearTimeout(firstTimer);
      if (wrote) {
        // Time's up (or the connection broke) partway: keep what was written; the page continues.
        lastGood = model;
        send({ more: true, model });
        return res.end();
      }
      if (e && e.name === "AbortError") {
        // Didn't start writing in time: skip this model for a while and try the next one.
        slowUntil.set(model, Date.now() + 10 * 60 * 1000);
        lastErr = new GeminiError("slow", `${model} didn't start answering in time`);
        if (why === "round") break;
        continue;
      }
      lastErr = e instanceof GeminiError ? e : new GeminiError("other", String(e && e.message));
      if (lastErr.kind === "quota") {
        // This model's free limit is used up. Daily limits reset at midnight Pacific
        // (about 08:00 UTC); per-minute limits after a minute. Try another model.
        const daily = /per.?day|PerDay|daily/i.test(lastErr.message);
        lastErr.daily = daily;
        const until = new Date();
        if (daily) {
          until.setUTCHours(8, 0, 0, 0);
          if (until <= new Date()) until.setUTCDate(until.getUTCDate() + 1);
        } else until.setTime(Date.now() + 60 * 1000);
        slowUntil.set(model, until.getTime());
        quotaHits.push(daily);
        continue;
      }
      if (!["model", "busy"].includes(lastErr.kind)) break;
    }
  }

  const err = lastErr || new GeminiError("slow", "No model answered in time");
  if (quotaHits.length && quotaHits.every(Boolean)) {
    send({ error: "Gemini's free daily limit is used up on every model. It resets at midnight Pacific time; try again then.", retryAfter: null, daily: true });
    return res.end();
  }
  const wait = Number((String(err.message).match(/retry in ([\d.]+)s/i) || [])[1]);
  if (err.kind !== "key" && err.kind !== "quota") console.error("gemini", err.kind, err.message);
  send({
    error: {
      quota: "Gemini's free per-minute limit is used up for now.",
      key: "The Gemini key in Vercel isn't working. Check GEMINI_API_KEY in the project's settings.",
      slow: "Gemini was slow to start.",
      busy: "Gemini is busy right now.",
      model: "None of the Gemini models are available to this key.",
      toolong: "This is too long for Gemini to take in at once on the free plan.",
      video: "Gemini couldn't open this video. It may be private, age-restricted, members-only or unavailable.",
    }[err.kind] || "Gemini had a problem.",
    retryAfter: { quota: Math.min(60, Math.ceil(wait || 20)), slow: 2, busy: 10, other: 5 }[err.kind] || null,
    setup: err.kind === "key",
    avoid: err.kind === "slow" ? [...slowUntil.keys()] : undefined,
  });
  return res.end();
}

// ---------- Diagnostics: open /api/gemini in a browser ----------
async function diagnose() {
  const report = { keySet: !!process.env.GEMINI_API_KEY, checkedAt: new Date().toISOString() };
  if (!report.keySet) return { ...report, advice: "GEMINI_API_KEY isn't set in Vercel (or the site wasn't redeployed after adding it)." };
  report.flashModelsForThisKey = await modelsForKey();
  report.tryOrder = await modelOrder();
  report.tests = [];
  for (const model of report.tryOrder.slice(0, 4)) {
    const t0 = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const r = await openStream(model, "Reply with the single word OK.", controller.signal);
      const reader = r.body.getReader();
      const { value } = await reader.read();
      report.tests.push({ model, ok: true, firstTextAfterMs: Date.now() - t0, sample: new TextDecoder().decode(value || new Uint8Array()).slice(0, 80) });
      controller.abort();
      break;
    } catch (e) {
      report.tests.push({ model, ok: false, ms: Date.now() - t0, problem: e.kind || (e.name === "AbortError" ? "no answer in 20 s" : "error"), detail: String(e.message).slice(0, 160) });
    } finally {
      clearTimeout(timer);
    }
  }
  return report;
}

module.exports = async function handler(req, res) {
  if (req.method === "GET") {
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json(await diagnose());
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Use POST" });
  }
  // Only this website's own pages may use it.
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) return res.status(403).json({ error: "Not allowed." });
    } catch {
      return res.status(403).json({ error: "Not allowed." });
    }
  }
  if (!process.env.GEMINI_API_KEY) {
    return res.status(503).json({
      error: "Automatic notes aren't set up yet. Add a free GEMINI_API_KEY in the Vercel project's Environment Variables, then redeploy.",
      setup: true,
    });
  }

  const body = req.body || {};
  const action = body.action;
  if (action === "rewrite") {
    const instruction = clip(body.instruction, 2000);
    if (!instruction) return res.status(400).json({ error: "Say what you'd like changed." });
    const soFar = clip(body.soFar, 40000);
    const text = rewritePrompt(clip(body.script, 40000), instruction, clip(body.selection, 20000)) + (soFar ? continuation(soFar) : "");
    const avoid = (Array.isArray(body.avoid) ? body.avoid : []).slice(0, 10).map((m) => clip(m, 80));
    try {
      return await streamRound(res, text, clip(body.prefer, 80), avoid, SPEECH_SYSTEM);
    } catch (err) {
      console.error("gemini rewrite", err);
      if (!res.headersSent) return res.status(502).json({ error: "Gemini had a problem.", retryAfter: 5 });
      return res.end();
    }
  }
  if (action === "transcribe") {
    // Either { videoId, start, end } for a YouTube video, or { audio: { mimeType, data } }
    // for a piece of an uploaded video's soundtrack (base64, kept under Vercel's 4.5 MB limit).
    const start = Number.isFinite(Number(body.start)) ? Math.max(0, Number(body.start)) : null;
    const end = Number.isFinite(Number(body.end)) && Number(body.end) > (start || 0) ? Number(body.end) : null;
    let media;
    if (body.audio && typeof body.audio.data === "string") {
      const mimeType = clip(body.audio.mimeType, 40);
      if (!/^audio\/[\w.+-]+$/.test(mimeType)) return res.status(400).json({ error: "That isn't audio." });
      media = { inline: { mimeType, data: body.audio.data } };
    } else {
      const videoId = clip(body.videoId, 20);
      if (!/^[\w-]{11}$/.test(videoId)) return res.status(400).json({ error: "That isn't a YouTube video." });
      media = { fileUri: `https://www.youtube.com/watch?v=${videoId}` };
      if (start != null) media.start = start;
      if (end != null) media.end = end;
    }
    const soFar = clip(body.soFar, 24000);
    const text = transcribePrompt(start, end, body.timestamps !== false, !!body.speakers) + (soFar ? continuation(soFar) : "");
    const avoid = (Array.isArray(body.avoid) ? body.avoid : []).slice(0, 10).map((m) => clip(m, 80));
    try {
      return await streamRound(res, text, clip(body.prefer, 80), avoid, TRANSCRIBE_SYSTEM, media);
    } catch (err) {
      console.error("gemini transcribe", err);
      if (!res.headersSent) return res.status(502).json({ error: "Gemini had a problem.", retryAfter: 5 });
      return res.end();
    }
  }
  if (!["chapters", "chapter", "outline", "concepts", "flashcards", "quiz", "section", "ask", "pdftitle", "organize", "pdfoverview", "pdfchapter", "videooverview", "videochapter"].includes(action)) {
    return res.status(400).json({ error: "Unknown action." });
  }
  if (action === "pdftitle" || action === "organize") {
    let text;
    if (action === "pdftitle") {
      text = pdfTitlePrompt(clip(body.fileName, 200), clip(body.text, 3000), clip(body.course, 150));
    } else {
      const items = (Array.isArray(body.items) ? body.items : []).slice(0, 150).map((it) => ({
        ref: clip(it && it.ref, 10), type: clip(it && it.type, 10), title: clip(it && it.title, 200), detail: clip(it && it.detail, 200),
      })).filter((it) => it.ref && it.title);
      if (!items.length) return res.status(400).json({ error: "Nothing to organize." });
      text = organizePrompt(clip(body.course, 150), items);
    }
    const soFar = clip(body.soFar, 24000);
    try {
      return await streamRound(res, text + (soFar ? continuation(soFar) : ""), clip(body.prefer, 80), []);
    } catch (err) {
      console.error("gemini", action, err);
      if (!res.headersSent) return res.status(502).json({ error: "Gemini had a problem.", retryAfter: 5 });
      return res.end();
    }
  }
  const book = readBook(body.book);
  if (!book) return res.status(400).json({ error: "Missing book details." });
  if (action === "videooverview" || action === "videochapter") {
    const videoId = clip(body.videoId, 20);
    if (!/^[\w-]{11}$/.test(videoId)) return res.status(400).json({ error: "That isn't a YouTube video." });
    const media = { fileUri: `https://www.youtube.com/watch?v=${videoId}` };
    let text;
    if (action === "videooverview") text = videoOverviewPrompt(book);
    else {
      const chapter = { number: clip(body.chapter && body.chapter.number, 20) || "1", title: clip(body.chapter && body.chapter.title, 200) };
      const start = Number.isFinite(Number(body.start)) ? Number(body.start) : null;
      const end = Number.isFinite(Number(body.end)) && Number(body.end) > (start || 0) ? Number(body.end) : null;
      if (start != null) media.start = start;
      if (end != null) media.end = end;
      text = videoChapterPrompt(book, chapter, start, end);
    }
    const soFar = clip(body.soFar, 24000);
    const avoid = (Array.isArray(body.avoid) ? body.avoid : []).slice(0, 10).map((m) => clip(m, 80));
    try {
      return await streamRound(res, text + (soFar ? continuation(soFar) : ""), clip(body.prefer, 80), avoid, VIDEO_SYSTEM, media);
    } catch (err) {
      console.error("gemini", action, err);
      if (!res.headersSent) return res.status(502).json({ error: "Gemini had a problem.", retryAfter: 5 });
      return res.end();
    }
  }
  if (action === "pdfoverview" || action === "pdfchapter") {
    const docText = clip(body.text, action === "pdfoverview" ? 150000 : 90000);
    if (!docText) return res.status(400).json({ error: "This PDF has no readable text." });
    let text;
    if (action === "pdfoverview") text = pdfOverviewPrompt(book, docText, Number(body.pages) || 0);
    else {
      const chapter = { number: clip(body.chapter && body.chapter.number, 20) || "1", title: clip(body.chapter && body.chapter.title, 200) };
      text = pdfChapterPrompt(book, chapter, docText);
    }
    const soFar = clip(body.soFar, 24000);
    const avoid = (Array.isArray(body.avoid) ? body.avoid : []).slice(0, 10).map((m) => clip(m, 80));
    try {
      return await streamRound(res, text + (soFar ? continuation(soFar) : ""), clip(body.prefer, 80), avoid, PDF_SYSTEM);
    } catch (err) {
      console.error("gemini", action, err);
      if (!res.headersSent) return res.status(502).json({ error: "Gemini had a problem.", retryAfter: 5 });
      return res.end();
    }
  }
  if (action === "ask") {
    const question = clip(body.question, 2000);
    if (!question) return res.status(400).json({ error: "Type a question first." });
    const chapter = { number: clip(body.chapter && body.chapter.number, 20), title: clip(body.chapter && body.chapter.title, 200) };
    const history = (Array.isArray(body.history) ? body.history : []).slice(-10)
      .map((m) => ({ role: m && m.role === "me" ? "me" : "ai", text: clip(m && m.text, 3000) })).filter((m) => m.text);
    const soFar = clip(body.soFar, 24000);
    const text = askPrompt(book, chapter, clip(body.notes, 30000), history, question) + (soFar ? continuation(soFar) : "");
    const prefer = clip(body.prefer, 80);
    const avoid = (Array.isArray(body.avoid) ? body.avoid : []).slice(0, 10).map((m) => clip(m, 80));
    try {
      return await streamRound(res, text, prefer, avoid, TUTOR);
    } catch (err) {
      console.error("gemini ask error", err);
      if (!res.headersSent) return res.status(502).json({ error: "Gemini had a problem.", retryAfter: 5 });
      res.write(JSON.stringify({ error: "Gemini had a problem.", retryAfter: 5 }) + "\n");
      return res.end();
    }
  }
  let chapter = null;
  if (action !== "chapters") {
    chapter = { number: clip(body.chapter && body.chapter.number, 20), title: clip(body.chapter && body.chapter.title, 200) };
    if (!chapter.number && !chapter.title) return res.status(400).json({ error: "Missing chapter." });
  }
  let section = null;
  let allSections = [];
  if (action === "section") {
    const sec = body.section || {};
    section = { number: clip(sec.number, 20), title: clip(sec.title, 200), focus: clip(sec.focus, 400) };
    if (!section.title) return res.status(400).json({ error: "Missing section." });
    allSections = (Array.isArray(body.allSections) ? body.allSections : []).slice(0, 20)
      .map((x) => ({ number: clip(x && x.number, 20), title: clip(x && x.title, 200) })).filter((x) => x.title);
    if (!allSections.length) allSections = [section];
  }

  const soFar = clip(body.soFar, 24000);
  const text = prompt(action, book, chapter, section, allSections) + (soFar ? continuation(soFar) : "");
  const prefer = clip(body.prefer, 80);
  const avoid = (Array.isArray(body.avoid) ? body.avoid : []).slice(0, 10).map((m) => clip(m, 80));
  try {
    return await streamRound(res, text, prefer, avoid);
  } catch (err) {
    console.error("gemini handler error", err);
    if (!res.headersSent) return res.status(502).json({ error: "Gemini had a problem.", retryAfter: 5 });
    res.write(JSON.stringify({ error: "Gemini had a problem.", retryAfter: 5 }) + "\n");
    return res.end();
  }
};

// Every request finishes within about 45 s, so 60 s is plenty on any Vercel plan.
module.exports.config = { maxDuration: 60 };
