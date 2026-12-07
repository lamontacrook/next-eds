# Platform layer & edge caching (Fastly)

The app's storage, configuration, secrets and edge purge sit behind one runtime-agnostic
interface in `lib/platform/`. Nothing outside `lib/platform/cloudflare/` imports
`@opennextjs/cloudflare`, and nothing outside `lib/platform/fastly/` (plus the compute entry)
touches `fastly:*`.

```mermaid
flowchart LR
  subgraph app[app/ + lib/]
    session[lib/session.js] & cart[lib/cart.js] & flags[lib/flags.js] & db[lib/db.js]
    api[app/api/flags, revalidate, order]
  end
  app --> P[getPlatform&#40;&#41;<br/>lib/platform/index.js]
  P -->|registered / fastly runtime| F[lib/platform/fastly<br/>KV Store · Config Store · Secret Store · purge API]
  P -->|fallback until T4.2| C[lib/platform/cloudflare<br/>APP_KV · D1 · env]
```

## Interface (`lib/platform/index.js`)

| Member | Shape | Fastly | Cloudflare |
| --- | --- | --- | --- |
| `kv` | `get(key) → string\|null`, `put(key, value, { ttlSeconds })`, `delete(key)` | KV Store `app_kv` | KV `APP_KV` |
| `db` | `getUserById`, `getPersonas`, `addLoyaltyStamps`, `placeOrder`, `listOrders`, `saveSandwich`, `listSavedSandwiches` | JSON documents in `app_kv` (`lib/platform/kv-db.js`) | D1 `DB` (`cloudflare/d1-db.js`) |
| `config.get(name)` | `string \| undefined` | Config Store `app_config` (falls back to `fastly:env`) | `env` vars |
| `secrets.get(name)` | `string \| undefined` | Secret Store `app_secrets` | `env` secrets |
| `purge(keys)` | purge by surrogate key | `POST api.fastly.com/service/<id>/purge` via backend `fastly_api` (soft) | no-op (EDS push-invalidates Cloudflare) |

`getPlatform()` resolves: a platform registered with `registerPlatform()` → Fastly when running
on Compute (`globalThis.fastly`, or `NEXT_EDS_PLATFORM=fastly`) → Cloudflare. **The Fastly compute
entry should register explicitly** (static `fastly:*` imports; see the header of
`lib/platform/fastly/index.js`); `lib/platform/fastly/runtime.js` is only a bundler-ignored fallback.

## Data model (D2: KV documents)

D1's tables become per-user documents; row shapes are unchanged so UI code is untouched.

| Key | Value |
| --- | --- |
| `user:<id>` | users row `{ id, name, email, avatar_initials, is_demo, loyalty_stamps, created_at }` |
| `users:personas` | `["alex", "jordan"]` — index for the sign-in list |
| `orders:<userId>` | orders rows, newest first, `items` (order_items rows) embedded, capped at 50 |
| `saved:<userId>` | saved_sandwiches rows, newest first, capped at 50 |
| `session:<id>` | `{ userId, expiresAt }`, TTL 30 days |
| `cart:user:<id>` / `cart:guest:<id>` | cart line items |
| `flags` | `{ loyalty: true, … }` |

Writes are read-modify-write (no compare-and-swap); concurrent writes to one document are
last-writer-wins, which is acceptable for the demo. Seed data is the KV port of
`migrations/0002_seed_personas.sql` in `lib/platform/seed.js`:

```sh
npm run fastly:seed:local          # fastly/local/app_kv.json for `fastly compute serve`
npm run fastly:seed                # upsert into the remote `app_kv` store (FASTLY_API_TOKEN in .env)
npm run fastly:seed -- --with-flags   # also write flags = { loyalty: true }
```

## Service resources

| Name | Kind | Contents |
| --- | --- | --- |
| `app_kv` | KV Store | documents above |
| `app_config` | Config Store | `EDS_ORIGIN`, `FASTLY_SERVICE_ID` |
| `app_secrets` | Secret Store | `FLAGS_ADMIN_KEY`, `FASTLY_PURGE_TOKEN` (purge-scoped API token) |
| `fastly_api` | Backend | `https://api.fastly.com` (TLS, SNI/cert host `api.fastly.com`) — used by `purge()` |

`fastly_api` is in addition to the content backends (`eds`, `dasc`). Local equivalents are in
`test/fastly-platform/fastly.toml` (`[local_server]`) and `fastly/local/*.json` (fake values).

## Edge caching (T2.3)

`lib/platform/cache.js` is the single source of truth (pure, Edge-safe):

| Route class | Headers |
| --- | --- |
| `/_next/static/*` | `Cache-Control: public, max-age=31536000, immutable` |
| `/api/*` | `Cache-Control: private, no-store`, `Surrogate-Control: no-store` |
| HTML, anonymous | `Surrogate-Key: page-<slug> site-config flags [catalog]`, `Surrogate-Control: max-age=86400, stale-while-revalidate=60, stale-if-error=86400` |
| HTML, signed in (`stacked_session` cookie) | same `Surrogate-Key`, `Surrogate-Control: no-store`, `Cache-Control: private, no-store` |

`middleware.js` sets the HTML headers (and the legacy `Cache-Tag: page:<slug>` until T4.2).
The compute entry (Lane 3) must:

1. bypass the edge cache when `shouldBypassEdgeCache(request)` (session cookie) — signed-in HTML is personalized;
2. honor `Surrogate-Control` / `Surrogate-Key` from the app's responses (Fastly strips `Surrogate-Control` before delivery);
3. apply `cacheHeadersFor()` to `/_next/static/*` and `/api/*`, which middleware doesn't see.

### Purge

| Trigger | Keys purged |
| --- | --- |
| Publish `/<slug>` (`POST /api/revalidate`) | `page-<slug>` |
| Publish `menu/*`, `config/ingredients` | + `catalog` |
| Publish `nav`, `footer`, `config/site*` | + `site-config` |
| Flag change (`POST /api/flags`) | `flags` |

`/api/revalidate` stays unauthenticated (the Sidekick calls it from the browser); it reads the
purge token from the Secret Store server-side, and purges are **soft** (`Fastly-Soft-Purge: 1`)
so abuse can only cause revalidation, never an origin stampede.

### EDS push invalidation (BYO CDN) — pending

The `.github/workflows/revalidate.yaml` publish hook → `/api/revalidate` path above is the
reliable invalidation path for Next-rendered pages. EDS can additionally push-invalidate a Fastly
BYO CDN; apply this to the site's admin config once access is granted (currently 403):

```json
"cdn": {
  "prod": {
    "type": "fastly",
    "host": "next-eds.edgecompute.app",
    "serviceId": "s9U68HxP0PUjixPJKtasxM",
    "authToken": "<FASTLY_PURGE_TOKEN>"
  }
}
```

EDS push invalidation purges by its own keys (derived from the content path), not by
`page-<slug>`, so it may not hit pages rendered by Next; keep the workflow hook either way.

## Tests

```sh
npm run test:platform              # node:test — fakes for fastly:* stores, contract + cache/purge mapping
(cd test/fastly-platform && npm install)
npm run test:platform:fastly       # same contract inside `fastly compute serve` (Viceroy) with local stores + mock purge API
```
