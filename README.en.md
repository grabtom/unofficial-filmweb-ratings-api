# 🎬⭐ Unofficial Filmweb Ratings API for AIOStreams

[Polski](README.md) | **English**

> [!WARNING]
> **Unofficial project.** It is not affiliated with, endorsed, sponsored or approved by Filmweb.
> It uses internal Filmweb endpoints that are not publicly offered or documented as an API.
> Filmweb can change, limit or block them at any time and without notice; the ratings then stop working.
> Use it at your own risk; you are responsible for complying with Filmweb's terms of service.
> "Filmweb" is a trademark of its owner and is used here only to name the data source.

A Filmweb users' rating source for custom rating sources in AIOStreams:
`GET /rating/{movie|series}/{imdb_id}` returns `200 {"value": 7.6, "scale": 10}`, `404 {}` when there is no
rating, or `400 {}` for a bad path.

Only AIOStreams with the `customRatingSources` feature has custom rating sources; the feature is waiting to be
merged upstream: [Viren070/AIOStreams#2023](https://github.com/Viren070/AIOStreams/pull/2023).

## ➕ Add it in AIOStreams

Configure → App → Ratings, new source:

- name: `Filmweb`
- URL: the address of this service with AIOStreams placeholders, for example `https://filmweb.example.com/rating/{type}/{imdb_id}`

Extra parameters (for example `?title=&year=`) are ignored. A public AIOStreams instance does not connect to
addresses in a local network (for example `192.168.x.x`) unless it has `ALLOW_PRIVATE_URLS` set.

## ⚙️ How it works

The Filmweb id comes from Wikidata (IMDb → Filmweb). If Wikidata has none, the service takes the title and year
from Cinemeta and looks them up in the Filmweb search. Then it fetches the rating from Filmweb.

Cache: an answer (a rating, a title without a rating, or a title not found) is kept for 12 h; an error, or no
title and year to search with, for 10 min. An expired rating is served at once and refreshed in the background.
A new title waits up to 3 s for its rating; after that it gets `404` and the lookup goes on. AIOStreams keeps a
`404` for 10 min, so the rating of a new title shows in it after 10 min at the latest.

## ☁️ Deploy on Cloudflare Workers (free plan)

```sh
npx wrangler login
npx wrangler deploy
```

The Cloudflare Cache API does not work on `*.workers.dev`: only the in-memory cache of each Worker instance
works there (separate per instance), so ratings are fetched again often. A lasting cache (Cache API, separate per
data center) needs a custom domain that is a zone in the same Cloudflare account: in the dashboard Workers →
Settings → Domains & Routes, or in `wrangler.toml`:

```toml
routes = [{ pattern = "filmweb.example.com", custom_domain = true }]
```

## 🖥️ Deploy on a Node.js server

Any host with Node.js 22, for example a small VPS:

```sh
PORT=3233 npm start
```

## 🐳 Deploy with Docker

```sh
docker build -t unofficial-filmweb-ratings-api .
docker run -d --init --restart unless-stopped -p 3233:3233 --name filmweb-ratings unofficial-filmweb-ratings-api
```

Or in `docker-compose.yaml`:

```yaml
services:
  filmweb-ratings:
    build: https://github.com/grabtom/unofficial-filmweb-ratings-api.git
    init: true  # node as PID 1 does not stop on SIGTERM
    restart: unless-stopped
    ports:
      - "3233:3233"
```

## 🧪 Run locally

```sh
npm start   # http://localhost:3233, port from PORT
npm test
```

## 🙏 Credits

The idea and the way to fetch ratings from Filmweb come from the
[stremio-oceny-filmweb](https://github.com/kasper-pawlowski/stremio-oceny-filmweb) addon by
[@kasper-pawlowski](https://github.com/kasper-pawlowski). Thank you!
