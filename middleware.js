import { NextResponse } from 'next/server';
import { SESSION_COOKIE, cacheHeadersFor, slugFromPath } from './lib/platform/cache.js';

// Tag each rendered page response for the edge cache (lib/platform/cache.js):
//   Surrogate-Key: page-<slug> site-config flags [catalog]   — Fastly purge-by-key
//   Surrogate-Control: edge TTL for anonymous visitors; no-store when signed in
//   Cache-Tag: page:<slug>   — legacy Cloudflare tag for EDS push invalidation (until T4.2)
// /api/revalidate purges the same keys on publish. These mirror the Next data-cache tags set in
// lib/eds/fetch.js.
//
// Also guards /account: a request with no session cookie is redirected to /signin. This checks
// cookie PRESENCE only (Middleware runs in the Edge runtime, where a KV lookup per request would
// add latency to every navigation) — the guarded routes themselves call getCurrentUser() for full
// validation. /order is intentionally NOT guarded: in the redesign the order is a client-side
// local cart (see lib/order/OrderProvider.jsx) viewable without signing in. See
// docs/superpowers/specs/2026-08-13-stacked-demo-design.md §3.2.
//
// SESSION_COOKIE comes from lib/platform/cache.js, which is pure (no platform / next/headers
// imports) and therefore safe in Middleware's Edge runtime.
const GUARDED_PREFIXES = ['/account'];

export function middleware(request) {
  // Canonicalize www → apex (301), preserving path and query.
  if (request.nextUrl.hostname === 'www.nxtjs.page') {
    const url = request.nextUrl.clone();
    url.hostname = 'nxtjs.page';
    return NextResponse.redirect(url, 301);
  }

  const { pathname } = request.nextUrl;
  const hasSession = Boolean(request.cookies.get(SESSION_COOKIE));
  const isGuarded = GUARDED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  if (isGuarded && !hasSession) {
    const url = request.nextUrl.clone();
    url.pathname = '/signin';
    url.searchParams.set('from', pathname);
    return NextResponse.redirect(url);
  }

  const res = NextResponse.next();
  Object.entries(cacheHeadersFor(pathname, { hasSession }))
    .forEach(([name, value]) => res.headers.set(name, value));
  res.headers.set('Cache-Tag', `page:${slugFromPath(pathname)}`);
  return res;
}

export const config = {
  // Run on page routes only; skip Next internals, the revalidate API, and assets.
  matcher: ['/((?!_next/|api/|.*\\.[^/]+$).*)'],
};
