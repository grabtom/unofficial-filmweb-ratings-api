# 🎬⭐ Unofficial Filmweb Ratings API dla AIOStreams

**Polski** | [English](README.en.md)

> [!WARNING]
> **Projekt nieoficjalny.** Nie jest powiązany z Filmwebem ani przez niego popierany, sponsorowany czy zatwierdzony.
> Korzysta z wewnętrznych endpointów Filmwebu, które nie są publicznie udostępnione ani udokumentowane jako API.
> Filmweb może je zmienić, ograniczyć albo zablokować w każdej chwili i bez uprzedzenia - wtedy oceny przestaną działać.
> Używasz na własne ryzyko; za zgodność z regulaminem Filmwebu odpowiadasz sam.
> „Filmweb” jest znakiem towarowym jego właściciela i pojawia się tu tylko jako nazwa źródła danych.

Źródło ocen widzów Filmwebu dla własnych źródeł ocen (custom rating sources) w AIOStreams:
`GET /rating/{movie|series}/{imdb_id}` zwraca `200 {"value": 7.6, "scale": 10}`, `404 {}` gdy oceny brak albo
`400 {}` przy złym adresie.

Własne źródła ocen ma tylko AIOStreams z funkcją `customRatingSources`, która czeka na scalenie w upstreamie:
[Viren070/AIOStreams#2023](https://github.com/Viren070/AIOStreams/pull/2023).

## ➕ Dodanie w AIOStreams

Configure → App → Ratings, nowe źródło:

- nazwa: `Filmweb`
- URL: adres tej usługi z placeholderami AIOStreams, np. `https://filmweb.example.com/rating/{type}/{imdb_id}`

Dodatkowe parametry (np. `?title=&year=`) są ignorowane. Publiczna instancja AIOStreams nie łączy się z adresami
w sieci lokalnej (np. `192.168.x.x`), chyba że ma ustawione `ALLOW_PRIVATE_URLS`.

## ⚙️ Jak to działa

Id Filmwebu pochodzi z Wikidata (IMDb → Filmweb). Gdy Wikidata go nie ma, usługa bierze tytuł i rok z Cinemeta
i szuka ich w wyszukiwarce Filmwebu. Potem pobiera ocenę z Filmwebu.

Pamięć podręczna: odpowiedź (ocena, tytuł bez oceny albo tytuł nieznaleziony) jest ważna 12 h; błąd albo brak
tytułu i roku do wyszukania - 10 min. Przeterminowana ocena idzie od razu, a w tle jest odświeżana. Nowy tytuł
czeka na ocenę do 3 s; potem dostaje `404`, a pobieranie oceny trwa dalej. AIOStreams pamięta `404` przez 10 min,
więc ocena nowego tytułu pojawia się w nim najpóźniej po 10 min.

## ☁️ Wdrożenie na Cloudflare Workers (plan darmowy)

```sh
npx wrangler login
npx wrangler deploy
```

Na adresie `*.workers.dev` Cache API Cloudflare nie działa: działa tylko pamięć podręczna w pamięci instancji
Workera (osobna w każdej instancji), więc oceny są często pobierane od nowa. Trwała pamięć podręczna (Cache API,
osobna w każdym data center) wymaga własnej domeny, która jest strefą (zone) na tym samym koncie Cloudflare:
w panelu Workers → Settings → Domains & Routes albo w `wrangler.toml`:

```toml
routes = [{ pattern = "filmweb.example.com", custom_domain = true }]
```

## 🖥️ Wdrożenie na serwerze z Node.js

Dowolny host z Node.js 22, np. mały VPS:

```sh
PORT=3233 npm start
```

## 🐳 Wdrożenie w Dockerze

```sh
docker build -t unofficial-filmweb-ratings-api .
docker run -d --init --restart unless-stopped -p 3233:3233 --name filmweb-ratings unofficial-filmweb-ratings-api
```

Albo w `docker-compose.yaml`:

```yaml
services:
  filmweb-ratings:
    build: https://github.com/grabtom/unofficial-filmweb-ratings-api.git
    init: true  # node jako PID 1 nie kończy się na SIGTERM
    restart: unless-stopped
    ports:
      - "3233:3233"
```

## 🧪 Lokalnie

```sh
npm start   # http://localhost:3233, port z PORT
npm test
```

## 🙏 Podziękowania

Pomysł i sposób pobierania ocen z Filmwebu pochodzą z dodatku
[stremio-oceny-filmweb](https://github.com/kasper-pawlowski/stremio-oceny-filmweb) autorstwa
[@kasper-pawlowski](https://github.com/kasper-pawlowski). Dzięki!
