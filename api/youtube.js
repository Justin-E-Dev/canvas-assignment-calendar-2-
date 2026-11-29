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
