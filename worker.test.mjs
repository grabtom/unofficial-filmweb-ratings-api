import assert from 'node:assert/strict';
import test from 'node:test';

// A Map-backed caches.default, shared by every worker instance below like one data center's cache.
const cached = new Map();
globalThis.caches = {
  default: {
    match: async (key) => cached.get(key)?.clone(),
    put: async (key, response) => void cached.set(key, response),
  },
};
// Each import is a new isolate: its own in-memory Map, the same Cache API.
let isolates = 0;
const isolate = async () => (await import(`./worker.mjs?isolate=${isolates++}`)).default;

let gate = Promise.resolve();
const filmweb = async (url) => {
  if (url.includes('/rating')) await gate;
  return {
    ok: true,
    json: async () => (url.includes('wikidata') ? { results: { bindings: [{ f: { value: '628' } }] } } : { rate: 7.6 }),
  };
};
const background = [];
const ctx = { waitUntil: (job) => background.push(job) };
const rating = async (worker, imdbId) =>
  (await (await worker.fetch(new Request(`https://x.workers.dev/rating/movie/${imdbId}`), {}, ctx)).json()).value;

test('a slow lookup goes on via waitUntil and its record survives in the Cache API', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let open;
  gate = new Promise((r) => (open = r));
  const fetch = t.mock.method(globalThis, 'fetch', filmweb);

  const first = rating(await isolate(), 'tt0000001');
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(3000); // Filmweb still has not answered
  assert.equal(await first, undefined); // 404 {}
  assert.equal(background.length, 1);
  open();
  assert.equal((await background[0]).value, 7.6);

  const calls = fetch.mock.callCount();
  // A new isolate: only the Cache API knows the title.
  assert.equal(await rating(await isolate(), 'tt0000001'), 7.6);
  assert.equal(fetch.mock.callCount(), calls);
  assert.equal(background.length, 1);
});

test('an isolate whose copy expired takes a fresher record from the Cache API', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const fetch = t.mock.method(globalThis, 'fetch', filmweb);
  const [a, b] = [await isolate(), await isolate()];
  await rating(a, 'tt0000002');
  t.mock.timers.tick(13 * 3600e3);
  await rating(b, 'tt0000002'); // stale: served, refreshed by b
  await background.at(-1);
  const [calls, jobs] = [fetch.mock.callCount(), background.length];
  assert.equal(await rating(a, 'tt0000002'), 7.6);
  assert.deepEqual([fetch.mock.callCount(), background.length], [calls, jobs]); // no second refresh
});

test('a failed Cache API write does not fail the request', async (t) => {
  t.mock.method(globalThis, 'fetch', filmweb);
  t.mock.method(globalThis.caches.default, 'put', async () => {
    throw new Error('413');
  });
  assert.equal(await rating(await isolate(), 'tt0000003'), 7.6);
});
