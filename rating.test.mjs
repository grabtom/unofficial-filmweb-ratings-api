import assert from 'node:assert/strict';
import test from 'node:test';
import { filmwebIdFromSearch, handle, limiter, memoryStore } from './rating.mjs';
import { listener } from './server.mjs';

const store = memoryStore();
const background = []; // every job handed to waitUntil; a job resolves with the record it stored
const get = async (path, limit) => {
  const res = await handle(new Request(`http://localhost${path}`), { store, limit, waitUntil: (job) => background.push(job) });
  return { status: res.status, headers: res.headers, body: await res.text() };
};
const getJson = async (path, limit) => {
  const { status, body } = await get(path, limit);
  return { status, body: JSON.parse(body) };
};
const urls = (fetch) => fetch.mock.calls.map(({ arguments: [url] }) => decodeURIComponent(url));
const flush = () => new Promise((r) => setImmediate(r));
const MIN = 60e3;
const HOUR = 3600e3;

const filmweb = ({ wikidata = [], cinemeta = { name: 'Matrix', year: '1999' }, hits = [{ id: 628, type: 'film' }], rate = 7.60309 } = {}) =>
  async (url) => ({
    ok: true,
    json: async () =>
      url.includes('cinemeta')
        ? { meta: cinemeta }
        : url.includes('wikidata')
          ? { results: { bindings: wikidata.map((value) => ({ f: { value } })) } }
          : url.includes('/search?')
            ? { searchHits: hits }
            : url.includes('/info')
              ? { year: 1999 }
              : { rate },
  });
const inWikidata = filmweb({ wikidata: ['628'] });
const hang = () => new Promise(() => {});

test('an expired rating is served at once, also while the refresh hangs', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] }); // the hanging refresh's 20 s deadline never runs for real
  const found = t.mock.method(globalThis, 'fetch', inWikidata);
  assert.equal((await getJson('/rating/movie/tt0000001')).body.value, 7.6);
  const calls = found.mock.callCount();
  t.mock.timers.tick(11 * HOUR);
  await get('/rating/movie/tt0000001');
  assert.equal(found.mock.callCount(), calls); // fresh for 12 h
  t.mock.timers.tick(2 * HOUR);
  const fetch = t.mock.method(globalThis, 'fetch', hang);
  assert.equal((await getJson('/rating/movie/tt0000001')).body.value, 7.6); // no timer ticks: no waiting
  assert.equal((await getJson('/rating/movie/tt0000001')).body.value, 7.6);
  assert.equal(fetch.mock.callCount(), 1); // one shared refresh (Wikidata)
});

test('a failing refresh keeps the old value and retries after 10 min', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', inWikidata);
  await get('/rating/movie/tt0000010');
  t.mock.timers.tick(13 * HOUR);
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('offline');
  });
  assert.equal((await getJson('/rating/movie/tt0000010')).body.value, 7.6);
  assert.deepEqual(await background.at(-1), { value: 7.6, expires: Date.now() + 10 * MIN });
});

test('an outage is retried after 10 min, and the search covers a Wikidata miss', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const logged = t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('offline');
  });
  assert.equal((await get('/rating/movie/tt0000002')).status, 404);
  assert.equal(logged.mock.callCount(), 1);
  t.mock.method(globalThis, 'fetch', filmweb());
  t.mock.timers.tick(9 * MIN);
  assert.equal((await get('/rating/movie/tt0000002')).status, 404); // still the error answer
  t.mock.timers.tick(2 * MIN);
  assert.deepEqual(await getJson('/rating/movie/tt0000002'), { status: 200, body: { value: 7.6, scale: 10 } });
});

test('a real answer holds 12 h, nothing to search with 10 min', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const cases = [
    ['not found by the search', filmweb({ hits: [] }), 12 * HOUR],
    ['a Filmweb id without a rating', filmweb({ wikidata: ['628'], rate: null }), 12 * HOUR],
    ['a Cinemeta title without a year', filmweb({ cinemeta: { name: 'Matrix' } }), 10 * MIN],
    ['no Cinemeta title', filmweb({ cinemeta: {} }), 10 * MIN],
  ];
  for (const [i, [name, fetch, ttl]] of cases.entries()) {
    t.mock.method(globalThis, 'fetch', fetch);
    assert.equal((await get(`/rating/movie/tt000003${i}`)).status, 404);
    assert.deepEqual(await background.at(-1), { value: null, expires: Date.now() + ttl }, name);
  }
});

test('the fallback search stops when Wikidata answers with an id after 1 s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let answer;
  const late = new Promise((r) => (answer = r));
  const fetch = t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    if (url.includes('cinemeta')) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    if (url.includes('wikidata')) await late;
    return inWikidata(url);
  });
  const response = getJson('/rating/movie/tt0000040');
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  const cinemeta = fetch.mock.calls.find(({ arguments: [url] }) => url.includes('cinemeta'));
  assert.equal(cinemeta?.arguments[1].signal.aborted, false); // the fallback started
  answer();
  assert.equal((await response).body.value, 7.6);
  assert.equal(cinemeta.arguments[1].signal.aborted, true);
  assert.ok(!urls(fetch).some((url) => url.includes('/search?')));
});

test('a hanging lookup gives up after 20 s, and the next one starts after 10 min', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const logged = t.mock.method(console, 'error', () => {});
  const fetch = t.mock.method(globalThis, 'fetch', hang);
  const response = get('/rating/movie/tt0000050');
  await flush();
  t.mock.timers.tick(3000);
  assert.equal((await response).status, 404);
  t.mock.timers.tick(17_000);
  assert.deepEqual(await background.at(-1), { value: null, expires: Date.now() + 10 * MIN });
  assert.match(logged.mock.calls.at(-1).arguments[0], /timed out/);
  t.mock.timers.tick(10 * MIN + 1);
  const calls = fetch.mock.callCount();
  get('/rating/movie/tt0000050');
  await flush();
  assert.equal(fetch.mock.callCount(), calls + 1); // a new lookup: the old one no longer holds the title
});

test('time in the limiter queue does not count against the 20 s deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', (url) => (decodeURIComponent(url).includes('tt0000060') ? hang() : inWikidata(url)));
  const limit = limiter(1, 100);
  get('/rating/movie/tt0000060', limit); // holds the only slot until its deadline
  get('/rating/movie/tt0000061', limit); // waits 20 s for the slot
  await flush();
  const [first, second] = background.slice(-2);
  t.mock.timers.tick(20_000);
  assert.equal((await first).value, null);
  assert.equal((await second).value, 7.6);
});

test('search skips other types and titles more than a year off', async (t) => {
  const years = { 1: 1970, 2: 2000, 3: 1999 };
  t.mock.method(globalThis, 'fetch', async (url) => ({
    ok: true,
    json: async () =>
      url.includes('/search?')
        ? { searchHits: [{ id: 9, type: 'serial' }, { id: 1, type: 'film' }, { id: 2, type: 'film' }, { id: 3, type: 'film' }] }
        : { year: years[url.match(/title\/(\d+)\//)[1]] },
  }));
  assert.equal(await filmwebIdFromSearch({ name: 'Matrix', year: '1999', type: 'movie' }), '2');
  assert.equal(await filmwebIdFromSearch({ name: 'Matrix', year: '1960', type: 'movie' }), null);
});

test('/rating answers a cached title from the cache, with no-store, without Cinemeta', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', inWikidata);
  await get('/rating/series/tt0000003');
  assert.ok(urls(fetch).some((url) => url.includes('"tt0000003"')));
  assert.ok(!urls(fetch).some((url) => url.includes('cinemeta')));
  assert.equal(fetch.mock.calls[0].arguments[1].headers['User-Agent'],
    'unofficial-filmweb-ratings-api/1.0 (+https://github.com/grabtom/unofficial-filmweb-ratings-api)');
  const calls = fetch.mock.callCount();
  const { status, headers, body } = await get('/rating/series/tt0000003');
  assert.deepEqual([status, JSON.parse(body)], [200, { value: 7.6, scale: 10 }]);
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.equal(fetch.mock.callCount(), calls);
});

test('/rating takes the title from Cinemeta and ignores one in the query', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', filmweb());
  assert.equal((await get('/rating/movie/tt0000004?title=Shrek&year=2001')).status, 200);
  assert.deepEqual(urls(fetch).filter((url) => url.includes('cinemeta')), ['https://v3-cinemeta.strem.io/meta/movie/tt0000004.json']);
  assert.ok(urls(fetch).some((url) => url.includes('search?query=Matrix')));
  assert.ok(!urls(fetch).some((url) => url.includes('Shrek')));
});

test('/rating gives 404 when Filmweb has no rating', async (t) => {
  t.mock.method(globalThis, 'fetch', filmweb({ hits: [] }));
  assert.deepEqual(await getJson('/rating/series/tt0000005'), { status: 404, body: {} });
});

test('/rating rejects a bad type or id with 400 and fetches nothing', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', inWikidata);
  for (const url of ['/rating/anime/tt0000005', '/rating/movie/0000005', '/rating/movie/tt0000005/x', '/rating/movie/', `/rating/movie/tt${'1'.repeat(11)}`])
    assert.deepEqual(await getJson(url), { status: 400, body: {} }, url);
  assert.equal(fetch.mock.callCount(), 0);
});

test('any other path is 404 and nothing is fetched', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', inWikidata);
  for (const url of ['/', '/manifest.json', '/stream/movie/tt0133093.json', '/ratings/movie/tt0133093'])
    assert.equal((await get(url)).status, 404, url);
  assert.equal(fetch.mock.callCount(), 0);
});

test('the Node listener answers 400 to a request target that is not a URL path', async () => {
  const status = await new Promise((resolve) =>
    listener({ url: 'a:b', headers: {} }, { writeHead: (code) => ({ end: () => resolve(code) }) }));
  assert.equal(status, 400);
});

test('past 50 000 titles the oldest one is dropped from the memory store', () => {
  const titles = memoryStore();
  for (let i = 0; i <= 50_000; i++) titles.put(`tt${i}`, { value: i });
  assert.equal(titles.get('tt0'), undefined);
  assert.deepEqual(titles.get('tt1'), { value: 1 });
});

test('limiter: 4 lookups at a time, past 100 waiting the next one fails fast', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] }); // the hanging lookups never reach their waits and deadlines
  const logged = t.mock.method(console, 'error', () => {});
  const fetch = t.mock.method(globalThis, 'fetch', hang);
  const limit = limiter(4, 100);
  for (let i = 0; i < 104; i++) get(`/rating/movie/tt5${String(i).padStart(6, '0')}`, limit);
  await flush();
  assert.equal(fetch.mock.callCount(), 4); // 1 Wikidata query per running lookup; 100 wait
  assert.equal((await get('/rating/movie/tt5999999', limit)).status, 404); // queue full: no lookup, no wait
  assert.match(logged.mock.calls.at(-1).arguments[0], /too many lookups waiting/);
});
