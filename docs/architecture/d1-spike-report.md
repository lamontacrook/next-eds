# D1 spike report — how should Next 16 run on Fastly Compute?

Lane 3 (Fastly runtime), tasks T0.3 + T1. Branch `lamont-adobe-spike-fastly-adapter`.
Decision gate **D1** (plan §3): A = Next on js-compute via a custom adapter, B = `output: 'export'`
static site + small hand-written Compute handlers, C = Fastly in front of a Node origin.

## TL;DR

| | Verdict | Why |
|---|---|---|
| **A** (Next server on js-compute) | **No-go for the full app; "go" only for edge-runtime routes, with heavy caveats** | Edge-runtime RSC pages, route handlers and middleware *do* render under Viceroy after 7 polyfills. But the Node runtime (default; needed for SSG/ISR, `generateStaticParams`, `proxy.js`, incremental cache) cannot run on StarlingMonkey, heap grows ~13 MiB per route (68 MiB of 128 MiB with 5 routes), AOT breaks at 270 MB, no community adapter exists, and we'd own a fragile adapter that patches Next internals. |
| **B** (static export + Compute API handlers) | **Go — recommended** | The real app exports with **5 small source changes** (below); 22 HTML pages / 295 files / 3.8 MB. The only truly dynamic parts (user/flags in the shell, signin personas, 6 API routes, middleware) are ~300 LOC that map cleanly onto Lane 2's `lib/platform/` on Compute. |
| **C** (Fastly → Node origin) | Fallback | Zero app risk, but keeps a Node host (not "on Fastly"), adds origin hop; use only if B's client-side user/flags shift is unacceptable. |

**Recommendation: B**, shaped as "B+": Next static export served from Compute, a thin js-compute
router handling `/api/*`, the `/account` guard, `www` redirect and cache headers, with user/flags
fetched client-side. Estimate **~4–6 dev-days** for T4.B (details below).

---

## T0.3 — Fastly resources (nothing activated)

Service `next-eds` (`s9U68HxP0PUjixPJKtasxM`), domain `next-eds.edgecompute.app`, **draft version 1**
(never activated, no package uploaded).

| Resource | ID | Notes |
|---|---|---|
| Config Store `app_config` | `AbtsFMvm7qK8ntfOMSUAE1` | `EDS_ORG=lamontacrook`, `EDS_SITE=next-eds`, `EDS_REF=main`, `EDS_ENV=live`, `SITE_URL=https://next-eds.edgecompute.app`, plus Lane 2's `EDS_ORIGIN=https://main--next-eds--lamontacrook.aem.live`, `FASTLY_SERVICE_ID=s9U68HxP0PUjixPJKtasxM` |
| Secret Store `app_secrets` | `4rYMAmfuJREDGFDPjhHJYg` | `FASTLY_PURGE_TOKEN`. `FLAGS_ADMIN_KEY` / `REVALIDATE_SECRET` not added (empty in `.env`). |
| Resource link v1 → `app_config` | `JF8WvR5HW6NAvq8OAhMa00` | |
| Resource link v1 → `app_secrets` | `Iol52F0gnOymZWAHsh3XT6` | |
| Backend `eds` (v1) | — | `main--next-eds--lamontacrook.aem.live:443`, TLS, SNI/cert/override host = same |
| Backend `dasc` (v1) | — | `da-sc.adobeaem.workers.dev:443`, TLS, same pattern |
| Backend `fastly_api` (v1) | — | `api.fastly.com:443`, TLS, same pattern (Lane 2 purge) |
| KV Stores `app_kv`, `site_assets` | **not created** | `GET`/`POST /resources/stores/kv` → **403 Forbidden** with a global superuser token ⇒ KV Store is not entitled on this account. **User action needed.** |

**Acceptance (met):** `fastly/spike-hello/` under `fastly compute serve` fetched both backends:
`eds /query-index.json` → 200 (5150 B), `dasc /live/lamontacrook/next-eds/menu/italian-stack` → 200 (420 B).

---

## Option A — Next 16.2 on `@fastly/js-compute` (StarlingMonkey)

Code: `spike/next-min/` (Next 16.2.9, React 19, Turbopack) + `spike/next-min/fastly/`.

### What was built
- Minimal app: Node-runtime page `/`; edge pages `/edge` (`cookies()` + `fetch` to EDS),
  `/edge-plain`, `/edge-cookies`; edge route handler `/api/hello`; `middleware.js`.
- `adapter.cjs` — a Next 16.2 **Adapter API** adapter (`adapterPath`) that dumps
  `outputs.{appPages,appRoutes,middleware}` (each with `runtime` and, for edge,
  `edgeRuntime.{modulePath,entryKey,handlerExport}`).
- `fastly/build.mjs` — reads `.next/server/middleware-manifest.json`, wraps each edge function's
  Turbopack chunks in an **isolated per-function global** (`Object.create(globalThis)`; Next's own
  edge sandbox does the same), bundles with esbuild, compiles with `js-compute-runtime`.
- `fastly/src/index.js` — router: middleware matchers + `x-middleware-next`/rewrite handling,
  route lookup (`.rsc` variant when `RSC: 1`), `fetch` wrapper that maps EDS/DA hostnames to
  named backends and strips `cache`/`next` init options, 501 for Node-runtime routes.

### Result under Viceroy (`fastly compute serve`)
| Route | Result |
|---|---|
| `middleware.js` | ✅ runs; headers/next work |
| `/api/hello` (edge route handler) | ✅ 200 |
| `/edge-plain`, `/edge-cookies` (edge RSC) | ✅ 200 HTML; ✅ 200 RSC flight payload with `RSC: 1`; ~20 ms wall |
| `/edge` (`cookies()` + `fetch` via backend `eds`) | ✅ 200, renders cookie value and `pages=16`; ~120–136 ms wall (network) |
| `/` (Node runtime, the Next default) | ❌ 501 — not runnable |

### Runtime gaps found (all polyfilled in `src/runtime.js` / `src/shims.js`)
1. **No `AsyncLocalStorage` / `node:async_hooks`.** A restore-on-settle polyfill fails
   (`cookies was called outside a request scope`, workUnitAsyncStorage invariant). A *sticky*
   store (never restored) works because Fastly gives each request a fresh Wasm instance — but it is
   unsound for interleaved nested `run()` calls.
2. **`ReadableStream.prototype.tee()` unimplemented for byte streams** — hard blocker for RSC
   (React Flight tees byte streams). Fixed with a manual tee that buffers **unboundedly**.
3. No `ReadableStream[Symbol.asyncIterator]`.
4. No `AbortController` / `AbortSignal` constructors.
5. No `setImmediate`, no `FinalizationRegistry`.
6. `require("node:buffer" | "node:util" | "node:async_hooks")` from edge chunks → shimmed
   (`buffer` npm; its `indexOf` rejects plain `Uint8Array`, patched).
7. Inherited global accessors (`self`) throw on non-global receivers → must `defineProperty`.
8. Next swallows render errors into a generic 500 (needed a debug patch — `SPIKE_DEBUG=1` in
   `build.mjs` — to see the real cause). Debuggability is poor.
9. `fetch` needs `{ backend }` (or dynamic backends enabled).
- No `eval` / `new Function` was found in edge chunks.

### Node runtime: no-go
The standalone Node server (38 MB) requires `path`×114, `fs`×69, `crypto`×41, `util`×39,
`stream`×39, `buffer`×23, `url`×22, `async_hooks`×19, `events`×18, `os`×15, `zlib`×12,
`child_process`×12, `http`×11, `fs/promises`×10, `module`×9, `worker_threads`×6, `net`×6,
`https`×6, `vm`×4 … StarlingMonkey has none of these. Consequence: on A, **every** route must be
`runtime = 'edge'`, and edge runtime **disables SSG/ISR, `generateStaticParams` prerendering and
the incremental/data cache** (no `revalidate`, `revalidateTag` needs a custom tag cache we'd
write). Next 16 `proxy.js` is Node-only; only the deprecated `middleware.js` is edge.

### Size, memory, CPU
| Metric | Value | Fastly limit |
|---|---|---|
| Bundled JS | 2.5 MB (3 fns) → **6.2 MB (5 fns)**; ~1.2 MB Next runtime duplicated per function | — |
| `main.wasm` | 71.5 MB raw / **22.9 MB gzip** | 100 MB compressed package ✅ |
| Heap after Wizer init | 33 MiB (3 fns) → **68 MiB (5 fns)** | **128 MiB** ❌ for the real app (~13 routes) without dedupe/lazy-init |
| AOT (`--enable-aot`, weval) | weval emits a **270 MB** core module; component wrapping then traps (`out of bounds memory access`, >256 MiB limit) | ❌ not usable |
| CPU | ~20 ms wall per RSC render under Viceroy (interpreted, laptop) | **50 ms CPU** per request — unmeasured on real POPs; tight for interpreted SpiderMonkey with no AOT |

### Ecosystem
- No Fastly adapter exists for Next 14/15/16. `@fastly/next-compute-js` is archived (Next 12–13.4,
  Pages Router only).
- OpenNext targets AWS/Cloudflare/Netlify (Node-compat runtimes); Cloudflare itself now steers
  toward vinext. Neither has a StarlingMonkey path.

**Verdict A:** technically demonstrated for the edge-runtime subset, but productionising means
(1) converting every route to edge and losing SSG/ISR, (2) owning ~7 runtime polyfills incl. an
unsound ALS and unbounded `tee`, (3) dedupe/lazy-init work to fit 128 MiB heap, (4) CPU risk vs
50 ms with no AOT, (5) re-validating on every Next minor. Estimated **3–5+ weeks** with
open-ended risk. Not recommended for this demo.

---

## Option B — `output: 'export'` on the real app

Experiment done in-place in the worktree and **fully reverted** (nothing committed to app code).
With the changes below, `next build` succeeded: 22 HTML pages (`/`, 16 EDS pages via
`generateStaticParams`, `/build`, `/menu`, 6 `/menu/[slug]`, `/order`, `/signin`, 404),
157 RSC `.txt` payloads, 295 files, **3.8 MB**.

### Break list (in the order the build hit them)
| # | What breaks | Where | Minimal fix | Effort |
|---|---|---|---|---|
| 1 | Route handlers not allowed (`dynamic="force-static"/revalidate not configured`) | `app/api/{cart,flags,revalidate,order/place,auth/persona,auth/signout}/route.js` (293 LOC) | Move out of `app/` into a Compute handler (`fastly/src/api/*.js`) using Lane 2's `lib/platform` (KV DB, Config/Secret, purge). Logic is plain Request→Response already. | 1.5–2 d |
| 2 | `app/manifest.js` (metadata route) | `app/manifest.js` | `export const dynamic = 'force-static'` | 5 min |
| 3 | `cookies()` during prerender (`dynamic="error"`) via the shared shell | `app/(site)/layout.js` → `lib/session.js#getCurrentUser`, `lib/flags.js#getFlags` | Render shell with `user=null`, default flags; hydrate client-side from new `GET /api/me` (user + flags, `Cache-Control: private, no-store`). Touches `AppShell.jsx`/header loyalty state. | 1 d |
| 4 | `force-dynamic` page | `app/(site)/signin/page.js` (`getPersonas()` via Cloudflare D1/KV) | Remove `force-dynamic`; personas are `users WHERE is_demo=1` (D1 today, Lane 2 KV DB on Fastly) → fetch client-side from a new `/api/auth/personas`, or snapshot at build time. Forms already POST to `/api/auth/persona`. | 0.5 d |
| 5 | `force-dynamic` + dynamic params | `app/(site)/menu/[slug]/page.js` | `generateStaticParams` from `getMenu()` + `dynamicParams=false`; move `getCurrentUser()/getFlags()` sign-in prompt to client (reuse `/api/me`). | 0.5 d |
| 6 | Middleware disabled in export (warning) | `middleware.js` (www→apex 301, `/account` cookie guard, `Cache-Tag: page:<slug>`) | Reimplement in the Compute router (~30 LOC); emit `Surrogate-Key: page:<slug>` instead of `Cache-Tag`. | 0.25 d |
| 7 | ISR / `revalidateTag` / `unstable_cache` have no runtime | `lib/eds/fetch.js` (`next.revalidate`), `app/api/revalidate`, `app/api/flags`, `lib/flags.js` | Content freshness moves to **rebuild + redeploy on publish** (EDS/DA webhook → CI) or to **Compute-side KV pages**; edge cache purged by surrogate key (Lane 2 `purgeSurrogateKeys`). New EDS pages require a rebuild (no `dynamicParams`). | 0.5–1 d (+CI) |
| 8 | Cloudflare imports | `lib/{flags,session,cart,db}.js` (`getCloudflareContext`), `next.config.mjs` (`initOpenNextCloudflareForDev`) | Already abstracted by Lane 2 `lib/platform`; remove the OpenNext dev hook. | 0.25 d |
| — | Non-blocking warning | `scripts/aem.js:540` dynamic `import()` | none (pre-existing) | — |

Serving: `@fastly/compute-js-static-publish` stores files in **KV Store** → blocked by the KV 403
today. Alternatives until KV is enabled: embed `out/` in the Wasm (3.8 MB fits easily; via
`includeBytes`/static-publish "inline" mode) or serve `out/` from an object store backend.
Not attempted for that reason.

**Total T4.B estimate: ~4–6 dev-days** (incl. Compute router, `/api/me`, client hydration,
publish→rebuild pipeline, tests). Trade-offs: no per-request SSR (first paint shows signed-out
header until `/api/me` resolves), new EDS pages appear after a rebuild rather than on demand.

---

## What T4 looks like (B+)

```
Fastly Compute (js-compute)
 ├─ www.nxtjs.page → 301 apex                       (was middleware)
 ├─ /account* without stacked_session → 302 /signin  (was middleware)
 ├─ /api/*  → fastly/src/api/* handlers              (ported route handlers + /api/me)
 │     registerPlatform(createFastlyPlatform({ KVStore, ConfigStore, SecretStore, env }))
 │     with static `fastly:kv-store` / `fastly:config-store` / `fastly:secret-store` imports
 ├─ /_next/static/* → static asset, cacheHeadersFor() immutable
 └─ everything else → out/<path>.html | <path>/__next.*.txt (RSC)
       Surrogate-Key: page:<slug> (+ catalog), Surrogate-Control from cacheHeadersFor()
       bypass edge cache when stacked_session cookie present (shouldBypassEdgeCache)
Backends: eds, dasc (build/runtime content), fastly_api (purge)
Publish: EDS/DA webhook → /api/revalidate → purge surrogate key + trigger CI rebuild
```

Lane 2 hand-off requirements are all satisfied by this shape: `fastly_api` backend (created on v1),
the platform registration at the Compute entry, `stacked_session` cache bypass, and
Surrogate-Key/Surrogate-Control honoured on page responses.

## Needs the user
1. **D1 decision** (recommendation: **B**).
2. **Enable KV Store** on the Fastly account (API returns 403), then create `app_kv` +
   `site_assets` and link them to service v1 (or let Lane 3 do it).
3. Provide `FLAGS_ADMIN_KEY` / `REVALIDATE_SECRET` values for `app_secrets`.
4. Rotate the global `FASTLY_API_TOKEN` (planned) and prefer scoped tokens afterwards.
