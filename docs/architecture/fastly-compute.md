# Fastly Compute app (D1 = B)

Stacked runs as a **Next.js static export served by a hand-written Fastly Compute router**.
Next renders every page at build time from EDS/DA content. Compute (`compute-js/`, JavaScript
on `@fastly/js-compute`) serves those files and owns everything per-request: `/api/*`, the
`/account` guard, and cache headers. The decision and its alternatives are in
[d1-spike-report.md](d1-spike-report.md). The storage, secrets and purge layer are described in
[fastly-platform.md](fastly-platform.md).

```mermaid
flowchart LR
  B[Browser] --> R[compute-js/src/app.js<br/>router]
  R -->|/api/*| A[compute-js/src/api.js]
  A --> P[lib/platform → app_kv · app_config · app_secrets · purge]
  R -->|everything else| S[embedded static export<br/>build/assets.js → includeBytes]
  subgraph build[npm run fastly:build]
    N[next build<br/>output: export] -->|out/| C[compute-js/build.mjs] --> W[bin/main.wasm]
  end
  EDS[(EDS .plain.html · query-index<br/>DA structured content)] -. build time .-> N
```

## Layout

| Path | Role |
| --- | --- |
| `next.config.mjs` | `output: 'export'`. In `next dev`, it proxies `/api/*` to `FASTLY_DEV_API`, which defaults to `http://127.0.0.1:7676` (`npm run fastly:serve`). |
| `compute-js/fastly.toml` | Service `next-eds` (`s9U68HxP0PUjixPJKtasxM`). Its `[local_server]` section defines the backends `eds`, `dasc` and `fastly_api`, plus the stores `app_kv`, `app_config` and `app_secrets`. |
| `compute-js/build.mjs` | Copies `out/` to `build/static`, writes `build/assets.js` (one `includeBytes()` per file), bundles with esbuild, and compiles `bin/main.wasm`. |
| `compute-js/src/index.js` | Entry point. Calls `registerPlatform(createFastlyPlatform({ KVStore, ConfigStore, SecretStore, env }))`, then `addEventListener('fetch')`. |
| `compute-js/src/app.js` | Router: API dispatch, method guard, trailing-slash 308, `/account` guard, static lookup (`path`, `path.html`, `path/index.html`, else `404.html`) and headers. |
| `compute-js/src/api.js` | The `/api/*` handlers. These were `app/api/**/route.js` and `middleware.js` before T4.B. |
| `lib/http/cookies.js` | Request cookie jar used by `lib/session.js` and `lib/cart.js`. These no longer depend on `next/headers`. |
| `test/compute/app.test.mjs` | Router and API tests against in-memory store fakes (`npm run test:compute`). |

## Routes

| Route | Behaviour |
| --- | --- |
| `GET /api/me` | `{ user, flags }`. `SessionProvider` (client) loads it once for the shell, the menu sign-in prompt and the account page. |
| `GET /api/auth/personas` | Demo personas for `/signin` (client `PersonaList`). |
| `POST /api/auth/persona` | Form post that creates a session and merges the guest cart, then returns 303 to `/`. |
| `POST /api/auth/signout` | Deletes the session, then returns 303 to `/`. |
| `GET/POST/PATCH/DELETE /api/cart` | Cart for the guest or the signed-in user (`OrderProvider`). |
| `POST /api/order/place` | Clears the cart. If the user is signed in and `loyalty` is on, it also records the order with its items and adds a stamp. |
| `GET /api/account` | `{ user, orders, saved }`, or 401. Used by `/account`. |
| `GET/POST/OPTIONS /api/flags` | Reading is public. Writing needs `Authorization: Bearer <FLAGS_ADMIN_KEY>`. CORS is allowed for `*--<EDS_SITE>--<EDS_ORG>.aem.(page\|live)` and `da.live`. |
| `POST /api/revalidate` | Takes `?slug=` or `{slug}` and soft-purges `surrogateKeysForPublishedPath(slug)`. |
| `/account*` | Without a `stacked_session` cookie it returns 302 to `/signin?from=…`. Otherwise it serves the static shell, which then loads `/api/account`. |
| everything else | Served from the embedded export. Only GET and HEAD are allowed. |

## Caching and freshness

Response headers come from `lib/platform/cache.js`:

- HTML pages and their RSC `.txt` payloads get `Surrogate-Key: page-<slug> site-config flags [catalog]` and a `Surrogate-Control` header.
  - Anonymous visitors also get `Cache-Control: public, max-age=0, must-revalidate`.
  - With a session cookie the response is `private, no-store`.
- `/_next/static/*` is immutable.
- `/api/*` is `private, no-store`.

**Content changes need a rebuild and a publish.** The pages are baked into the Wasm, so an EDS
publish is not visible until the next `npm run fastly:build` + `fastly:publish`. Automating that
on a publish event is T5.1. `/api/revalidate` still purges surrogate keys, but that only matters
for responses cached at the edge. Responses generated directly by Compute are not edge-cached
unless a caching layer is added in front.

This is the main behavioural difference from the Cloudflare/OpenNext deployment:

- There is no ISR window.
- Pages that are not in `query-index.json` at build time return 404 (`dynamicParams = false`).
- New menu items also need a rebuild.

## Why `includeBytes`, not `@fastly/compute-js-static-publish`

static-publish stores assets in a KV Store. The KV Store is not yet enabled on the account
(the API returns 403), so the export is embedded with `includeBytes`. Sizes:

| | Size |
| --- | --- |
| Export | about 300 files, 3.1 MiB |
| `bin/main.wasm` | about 14.6 MB |
| `pkg/next-eds.tar.gz` | about 4.9 MB |

These are well within the package limit. Once KV is enabled, switching to static-publish (or
copying `out/` into a KV store) lets content deploys skip a Wasm rebuild.

## Commands

```sh
npm run build:static     # next build → out/ (reads EDS at build time; EDS_* env, lib/eds/config.js)
npm run fastly:build     # build:static + fastly compute build → compute-js/pkg/next-eds.tar.gz
npm run fastly:serve     # seed fastly/local/app_kv.json, then Viceroy on http://127.0.0.1:7676
npm run fastly:publish   # fastly compute publish (manual; see DEPLOYMENT.md)
npm run test:compute     # router/API tests
```

To develop the UI with hot reload, run `npm run fastly:serve` in one terminal and `npm run dev`
in another. Next proxies `/api/*` to Viceroy. After changing `compute-js/src/**` or `lib/**`, run
`cd compute-js && fastly compute build` again.
