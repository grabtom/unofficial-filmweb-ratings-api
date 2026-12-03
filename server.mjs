// Node entry (any Node host): node:http in front of the platform-neutral handler.
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { handle, limiter, memoryStore } from './rating.mjs';

const PORT = Number(process.env.PORT ?? 3233);
const store = memoryStore();
// shortcut: per process, a flood past 100 waiting titles gets the 10 min error expiry; add per-client limits if that happens.
const limit = limiter(4, 100);

export async function listener(req, res) {
  try {
    // The method and body are ignored; background lookups just keep running.
    const response = await handle(new Request(`http://localhost${req.url}`), { store, limit, waitUntil() {} });
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
  } catch {
    res.writeHead(400).end(); // a request target that is not a valid URL path, e.g. "a:b"
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  http.createServer(listener).listen(PORT, () => console.log(`unofficial-filmweb-ratings-api on :${PORT}`));
}
