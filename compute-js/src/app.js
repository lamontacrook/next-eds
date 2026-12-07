import { cacheHeadersFor, shouldBypassEdgeCache } from '../../lib/platform/cache.js';
import { handleApi } from './api.js';

// Fastly Compute router for the static-export build of the app (D1 = B):
//
//   /api/*                 → ./api.js (ported route handlers), `private, no-store`
//   /account* w/o session  → 302 /signin?from=…   (was middleware.js; cookie presence only —
//                            /api/account validates the session for real)
//   everything else        → the Next static export (`out/`, embedded in the Wasm by build.mjs)
//                            HTML/RSC: Surrogate-Key page-<slug> site-config flags [catalog],
//                            Surrogate-Control for anonymous visitors, no-store when signed in
//                            /_next/static/*: immutable
//
// Pure (no `fastly:*` imports) so it runs under node:test with a fake asset map; ./index.js
// wires it to the runtime.

const GUARDED_PREFIXES = ['/account'];
const TEXT_TYPE = /^(?:text\/|application\/(?:json|javascript|manifest\+json|xml)|image\/svg)/;

/**
 * @typedef {{ type: string, bytes: Uint8Array }} Asset
 * @typedef {Map<string, Asset>} AssetMap  keyed by URL path (`/index.html`, `/_next/static/…`)
 */

/** Page path an RSC payload belongs to: `/menu.txt`, `/menu/__next.menu.txt` → `/menu`. */
export function pagePathForAsset(assetPath) {
  if (assetPath.endsWith('.html')) {
    const p = assetPath.replace(/(?:\/index)?\.html$/, '');
    return p || '/';
  }
  if (assetPath.endsWith('.txt')) {
    const p = assetPath.replace(/\/__next\.[^/]*\.txt$/, '').replace(/\.txt$/, '').replace(/\/index$/, '');
    return p || '/';
  }
  return null;
}

/** @param {AssetMap} assets @param {string} pathname */
export function resolveAsset(assets, pathname) {
  const candidates = pathname === '/'
    ? ['/index.html']
    : [pathname, `${pathname}.html`, `${pathname}/index.html`];
  const key = candidates.find((k) => assets.has(k));
  return key ? { key, asset: assets.get(key) } : null;
}

function staticHeaders(key, asset, pathname, { hasSession }) {
  const headers = new Headers({ 'content-type': asset.type });
  if (TEXT_TYPE.test(asset.type)) headers.set('x-compress-hint', 'on');
  const pagePath = pagePathForAsset(key);
  if (pathname.startsWith('/_next/static/')) {
    Object.entries(cacheHeadersFor(pathname)).forEach(([k, v]) => headers.set(k, v));
  } else if (pagePath && !key.startsWith('/_next/')) {
    Object.entries(cacheHeadersFor(pagePath, { hasSession }))
      .forEach(([k, v]) => headers.set(k, v));
    if (!headers.has('cache-control')) {
      headers.set('cache-control', 'public, max-age=0, must-revalidate');
    }
  } else if (key === '/sw.js') {
    headers.set('cache-control', 'no-cache');
  } else {
    headers.set('cache-control', 'public, max-age=3600');
  }
  return headers;
}

/**
 * @param {{ assets: AssetMap }} deps
 * @returns {(request: Request) => Promise<Response>}
 */
export function createApp({ assets }) {
  return async function handleRequest(request) {
    const url = new URL(request.url);
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return new Response('Bad Request', { status: 400 });
    }

    if (pathname === '/api' || pathname.startsWith('/api/')) {
      const res = await handleApi(request, url);
      Object.entries(cacheHeadersFor(pathname)).forEach(([k, v]) => res.headers.set(k, v));
      return res;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    }

    if (pathname.length > 1 && pathname.endsWith('/')) {
      const target = new URL(url);
      target.pathname = url.pathname.replace(/\/+$/, '') || '/';
      return new Response(null, { status: 308, headers: { location: target.toString() } });
    }

    const hasSession = shouldBypassEdgeCache(request);
    const guarded = GUARDED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
    if (guarded && !hasSession) {
      const target = new URL('/signin', url);
      target.searchParams.set('from', pathname);
      return new Response(null, {
        status: 302,
        headers: { location: target.toString(), 'cache-control': 'private, no-store' },
      });
    }

    const found = resolveAsset(assets, pathname);
    const status = found ? 200 : 404;
    const { key, asset } = found || { key: '/404.html', asset: assets.get('/404.html') };
    if (!asset) return new Response('Not Found', { status: 404, headers: { 'content-type': 'text/plain' } });
    const headers = staticHeaders(key, asset, pathname, { hasSession });
    if (status === 404) headers.set('cache-control', 'public, max-age=60');
    return new Response(request.method === 'HEAD' ? null : asset.bytes, { status, headers });
  };
}
