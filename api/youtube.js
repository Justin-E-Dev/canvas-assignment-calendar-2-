// Optional: finds real YouTube videos for the book page's "Videos" panel.
// Needs a free YOUTUBE_API_KEY in Vercel (Google Cloud → enable "YouTube Data API v3"
// → Credentials → API key). Without it the page shows YouTube search links instead.
//
// POST /api/youtube  { queries: ["UDP connectionless transport", ...] }  (up to 10)
//   → { results: { "<query>": [ { id, title, channel, thumb } ] } }

const sameSite = (req) => {
  try {
    return !req.headers.origin || new URL(req.headers.origin).host === req.headers.host;
  } catch {
    return false;
  }
};

const decode = (s) =>
  String(s || "").replace(/&(amp|lt|gt|quot|#39);/g, (m, k) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" }[k]));

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Use POST" });
  }
  if (!sameSite(req)) return res.status(403).json({ error: "Not allowed." });

  // { op: "info", videoId }: title, channel and thumbnail of one video (YouTube's
  // public oEmbed, no key needed). Used when you add a video to a course or module.
  if ((req.body || {}).op === "info") {
    const videoId = String(req.body.videoId || "");
    if (!/^[\w-]{11}$/.test(videoId)) return res.status(400).json({ error: "That isn't a YouTube video link." });
    try {
      const r = await fetch(`https://www.youtube.com/oembed?${new URLSearchParams({ url: `https://www.youtube.com/watch?v=${videoId}`, format: "json" })}`, { signal: AbortSignal.timeout(8000) });
      if (r.status === 401 || r.status === 403) return res.status(400).json({ error: "That video is private or can't be shared, so Gemini can't watch it." });
      if (!r.ok) return res.status(404).json({ error: "Couldn't find that video. Check the link." });
      const d = await r.json();
      return res.status(200).json({ title: decode(d.title), channel: decode(d.author_name), thumb: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` });
    } catch {
      return res.status(502).json({ error: "Couldn't reach YouTube. Try again." });
    }
  }

  const key = process.env.YOUTUBE_API_KEY;
  if (!key) return res.status(503).json({ error: "No YouTube key set up.", setup: true });

  const queries = (Array.isArray((req.body || {}).queries) ? req.body.queries : [])
    .map((q) => String(q || "").trim().slice(0, 150)).filter(Boolean).slice(0, 10);
  const results = {};
  let problem = null;
  await Promise.all(queries.map(async (q) => {
    const url = "https://www.googleapis.com/youtube/v3/search?" + new URLSearchParams({
      part: "snippet", type: "video", maxResults: "3", videoEmbeddable: "true",
      safeSearch: "strict", relevanceLanguage: "en", q, key,
    });
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) {
        problem = r.status === 403 ? "The YouTube key isn't working or its daily limit is used up." : `YouTube answered ${r.status}.`;
        return;
      }
      results[q] = ((await r.json()).items || []).map((it) => ({
        id: it.id && it.id.videoId,
        title: decode(it.snippet.title),
        channel: decode(it.snippet.channelTitle),
        thumb: ((it.snippet.thumbnails || {}).medium || (it.snippet.thumbnails || {}).default || {}).url || "",
      })).filter((v) => v.id);
    } catch {
      problem = "Couldn't reach YouTube.";
    }
  }));
  if (!Object.keys(results).length && problem) return res.status(502).json({ error: problem });
  return res.status(200).json({ results });
};
