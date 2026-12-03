// Filmweb users' rating for the AIOStreams custom rating source: GET /rating/{movie|series}/{tt..}.
// Web APIs only: the same code runs on Node 22 (server.mjs) and Cloudflare Workers (worker.mjs).
const HOUR = 3600e3;
// A new lookup gets this long; then the request gets 404 and the lookup goes on in the background.
const WAIT_MS = 3000;
// Workers keep a waitUntil job alive for ~30 s after the response: a lookup must settle before that.
const LOOKUP_DEADLINE_MS = 20_000;
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
// Wikimedia's User-Agent policy asks for contact info.
const WIKIDATA_UA = 'unofficial-filmweb-ratings-api/1.0 (+https://github.com/grabtom/unofficial-filmweb-ratings-api)';

async function getJson(url, signal, headers = { 'User-Agent': BROWSER_UA }, timeoutMs = 5000) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const res = await fetch(url, { headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

// Wikidata allows ~5 parallel queries per IP.
export function limiter(max, maxWaiting) {
  let running = 0;
  const waiting = [];
  return async (fn) => {
    if (running < max) running++;
    else if (waiting.length >= maxWaiting) throw new Error('too many lookups waiting');
    else await new Promise((r) => waiting.push(r));
    try {
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next(); // the slot goes straight to the next lookup
      else running--;
    }
  };
}

async function filmwebIdFromWikidata(imdbId) {
  const query = `SELECT ?f WHERE { ?i wdt:P345 "${imdbId}"; wdt:P5032 ?f }`;
  const data = await getJson(`https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`, null, {
    'User-Agent': WIKIDATA_UA,
    Accept: 'application/sparql-results+json',
  }, 2000); // the search covers a slower answer
  const id = data.results.bindings[0]?.f?.value;
  return /^\d+$/.test(id ?? '') ? id : null;
}

const yearOf = ({ year, releaseInfo }) => parseInt(String(year ?? releaseInfo ?? ''), 10); // "2019-2022" gives 2019

// Year within 1, first 3 hits of the right type.
export async function filmwebIdFromSearch(meta, signal) {
  const targetYear = yearOf(meta);
  if (!meta.name || !targetYear) return null;
  const { searchHits = [] } = await getJson(`https://www.filmweb.pl/api/v1/search?query=${encodeURIComponent(meta.name)}`, signal);
  const wanted = meta.type === 'movie' ? 'film' : 'serial';
  for (const hit of searchHits.filter((h) => h.type === wanted).slice(0, 3)) {
    const info = await getJson(`https://www.filmweb.pl/api/v1/title/${hit.id}/info`, signal);
    if (Math.abs(info.year - targetYear) <= 1) return String(hit.id);
  }
  return null;
}

async function lookup(imdbId, type) {
  // Wikidata SPARQL takes 0.5-5 s and is sometimes rate-limited: the search starts if it has no id after 1 s,
  // and stops if Wikidata gives an id after all.
  // A failure throws only when no fallback is left, so an outage gets the short error expiry, not 12 h.
  const fallback = new AbortController();
  let searchable = false; // a title and year to search with: a miss then holds for 12 h
  const wiki = filmwebIdFromWikidata(imdbId);
  wiki.then((id) => id && fallback.abort(), () => {});
  const search = Promise.race([wiki.catch(() => null), new Promise((r) => setTimeout(r, 1000, null))]).then(async (id) => {
    if (id) return null;
    // The title comes from Cinemeta, never from the caller.
    const url = `https://v3-cinemeta.strem.io/meta/${type}/${imdbId}.json`;
    const meta = { type, ...(await getJson(url, fallback.signal)).meta };
    searchable = Boolean(meta.name && yearOf(meta));
    return filmwebIdFromSearch(meta, fallback.signal);
  });
  search.catch(() => {}); // not awaited when Wikidata wins
  const filmwebId = (await wiki.catch(() => null)) ?? (await search) ?? (await wiki);
  if (!filmwebId) return { value: null, searchable };
  const { rate } = await getJson(`https://www.filmweb.pl/api/v1/film/${filmwebId}/rating`);
  return { value: rate ? Math.round(rate * 10) / 10 : null, searchable: true }; // an id without a rating is a real answer
}

// A failed or empty refresh keeps the last known rating. An error, or no title and year to search with, retries
// after 10 min; a real answer (no rating yet, or not found by the search) holds for 12 h.
async function refresh(imdbId, type, hit, { store, limit = (fn) => fn() }) {
  let found;
  let ttl = 12 * HOUR;
  try {
    // The deadline starts with the lookup, not in the queue, and frees the slot.
    found = await limit(async () => {
      let timer;
      const deadline = new Promise((_, reject) => (timer = setTimeout(reject, LOOKUP_DEADLINE_MS, new Error('lookup timed out'))));
      try {
        return await Promise.race([lookup(imdbId, type), deadline]);
      } finally {
        clearTimeout(timer);
      }
    });
    if (!found.searchable) ttl = HOUR / 6;
  } catch (err) {
    console.error(`[filmweb] ${imdbId}: ${err.message}`);
    ttl = HOUR / 6;
  }
  const record = { value: found?.value ?? hit?.value ?? null, expires: Date.now() + ttl };
  await store.put(imdbId, record);
  return record;
}

const inflight = new Map(); // imdbId -> Promise<record>: concurrent requests share one lookup

async function rating(imdbId, type, ctx) {
  const hit = await ctx.store.get(imdbId);
  if (hit && hit.expires > Date.now()) return hit;
  let job = inflight.get(imdbId);
  if (!job) {
    job = refresh(imdbId, type, hit, ctx).finally(() => inflight.delete(imdbId));
    inflight.set(imdbId, job);
    ctx.waitUntil(job);
  }
  if (hit?.value != null) return hit; // expired: served at once, refreshed in the background
  let timer;
  const late = new Promise((r) => (timer = setTimeout(r, WAIT_MS, { value: null })));
  return Promise.race([job, late]).finally(() => clearTimeout(timer));
}

// shortcut: in-memory, lost on restart, oldest titles dropped past MAX_TITLES (a few MB); use a shared store for more instances.
const MAX_TITLES = 50_000;
export function memoryStore() {
  const records = new Map(); // insertion order is age order
  return {
    get: (imdbId) => records.get(imdbId),
    put(imdbId, record) {
      records.delete(imdbId);
      records.set(imdbId, record);
      if (records.size > MAX_TITLES) records.delete(records.keys().next().value);
    },
  };
}

const RATING = /^\/rating\/(movie|series)\/(tt\d{1,10})$/;
const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

// ctx: { store, waitUntil(promise), limit? }.
// The query (title, year) is ignored: the cache is shared, so a caller's title must not decide which Filmweb
// title an IMDb id gets.
export async function handle(request, ctx) {
  const path = new URL(request.url).pathname;
  if (!path.startsWith('/rating/')) return new Response(null, { status: 404 });
  const [, type, imdbId] = path.match(RATING) ?? [];
  if (!imdbId) return json({}, 400);
  const { value } = await rating(imdbId, type, ctx);
  return value ? json({ value, scale: 10 }) : json({}, 404);
}
