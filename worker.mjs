// Cloudflare Workers entry. Records go to the Cache API (per data center, shared by isolates there),
// with a per-isolate Map in front: the Cache API is a no-op on *.workers.dev and works on a custom domain only.
// No lookup limit: a per-isolate limit means little, and a slot held by a cancelled request would never come back.
import { handle, memoryStore } from './rating.mjs';

const memory = memoryStore();

const cacheStore = (origin) => {
  const key = (imdbId) => `${origin}/__records/${imdbId}`;
  return {
    async get(imdbId) {
      const known = memory.get(imdbId);
      if (known?.expires > Date.now()) return known;
      // Another isolate may have refreshed it already.
      const stored = await caches.default.match(key(imdbId)).then((r) => r?.json()).catch(() => null); // fall back to memory
      if (!stored || stored.expires <= (known?.expires ?? 0)) return known;
      memory.put(imdbId, stored);
      return stored;
    },
    async put(imdbId, record) {
      memory.put(imdbId, record);
      // 30 days, so an expired record can still be served while it is refreshed; a failed write only costs a lookup.
      const response = Response.json(record, { headers: { 'cache-control': 'max-age=2592000' } });
      await caches.default.put(key(imdbId), response).catch(() => {});
    },
  };
};

export default {
  fetch(request, env, ctx) {
    const store = cacheStore(new URL(request.url).origin);
    return handle(request, { store, waitUntil: ctx.waitUntil.bind(ctx) });
  },
};
