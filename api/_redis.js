// Shared helper for the site's free Upstash Redis database (Vercel → Storage).
// Files starting with "_" in api/ are not web endpoints on Vercel.

// Finds the database however Vercel named its settings: KV_REST_API_URL,
// UPSTASH_REDIS_REST_URL, either with a custom prefix (e.g. STORAGE_KV_REST_API_URL),
// or only a redis(s):// link (Upstash's REDIS_URL / KV_URL), from which the
// web address and token are worked out.
function store() {
  const env = process.env;
  const names = Object.keys(env);
  for (const [urlEnd, tokenEnd] of [
    ["KV_REST_API_URL", "KV_REST_API_TOKEN"],
    ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"],
  ]) {
    for (const name of names.filter((n) => n.endsWith(urlEnd)).sort((a, b) => a.length - b.length)) {
      const token = env[name.slice(0, -urlEnd.length) + tokenEnd];
      if (env[name] && token) return { url: env[name].replace(/\/$/, ""), token };
    }
  }
  for (const name of names.filter((n) => /(REDIS_URL|KV_URL)$/.test(n))) {
    try {
      const link = new URL(env[name]);
      if (/^rediss?:$/.test(link.protocol) && /upstash\.io$/.test(link.hostname) && link.password) {
        return { url: `https://${link.hostname}`, token: decodeURIComponent(link.password) };
      }
    } catch {
      /* not a link */
    }
  }
  return null;
}

// Names (never values) of database-looking settings, to explain a setup problem.
function storeHint() {
  const found = Object.keys(process.env).filter((n) => /REDIS|KV_|UPSTASH/.test(n));
  if (!found.length) return "No database settings found on this deployment. Connect the database to this project in Vercel, then redeploy.";
  const nonUpstash = Object.keys(process.env).some((n) => /REDIS_URL$/.test(n));
  return `Found ${found.join(", ")}, but no Upstash Redis web (REST) access${nonUpstash ? ". This may be a non-Upstash Redis; use Upstash for Redis instead" : ""}.`;
}

async function redis(db, commands) {
  const res = await fetch(`${db.url}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${db.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(commands),
  });
  if (!res.ok) throw new Error(`Database answered ${res.status}`);
  const out = await res.json();
  const bad = out.find((r) => r.error);
  if (bad) throw new Error(bad.error);
  return out.map((r) => r.result);
}

// True when the request comes from this website's own pages.
function sameSite(req) {
  try {
    const origin = req.headers.origin;
    return !!origin && new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

module.exports = { store, storeHint, redis, sameSite };
