// Edge-cache model shared by every runtime (Fastly Compute, Cloudflare, plain Node). Pure
// functions only — no platform imports — so middleware (Edge runtime) and the Fastly compute
// entry can both use it. See docs/architecture/fastly-platform.md.
//
// Surrogate keys (space-separated in the `Surrogate-Key` header):
//   page-<slug>   one rendered page (slug = path without leading/trailing slashes, `index` for /)
//   catalog       pages rendered from menu items / ingredients (/, /menu, /menu/*, /build)
//   site-config   chrome shared by every page (nav, footer)
//   flags         every page whose render depends on feature flags (all HTML, via the layout)
// Publishing purges the matching keys (surrogateKeysForPublishedPath, app/api/revalidate);
// flipping a flag purges `flags` (app/api/flags).

export const SESSION_COOKIE = 'stacked_session';

export const KEY_CATALOG = 'catalog';
export const KEY_SITE_CONFIG = 'site-config';
export const KEY_FLAGS = 'flags';

// Edge TTL for anonymous HTML. Long because publishes purge by key; stale-* keep the site up
// (and bound origin load) while a purged object is refetched.
export const HTML_SURROGATE_CONTROL = 'max-age=86400, stale-while-revalidate=60, stale-if-error=86400';

/** @param {string} path a URL pathname, an EDS resource path (`/menu/x.md`) or a slug */
export function slugFromPath(path = '') {
  return String(path)
    .replace(/[?#].*$/, '')
    .replace(/\.(md|json|plain\.html|html)$/, '')
    .replace(/^\/+|\/+$/g, '') || 'index';
}

/** @param {string} slug */
export function pageSurrogateKey(slug) {
  return `page-${slug || 'index'}`;
}

function isCatalogPage(slug) {
  return slug === 'index' || slug === 'menu' || slug.startsWith('menu/') || slug === 'build';
}

/**
 * Keys to tag a rendered HTML page with.
 * @param {string} pathname
 * @returns {string[]}
 */
export function surrogateKeysForPath(pathname) {
  const slug = slugFromPath(pathname);
  const keys = [pageSurrogateKey(slug), KEY_SITE_CONFIG, KEY_FLAGS];
  if (isCatalogPage(slug)) keys.push(KEY_CATALOG);
  return keys;
}

/**
 * Keys to purge when an author publishes/unpublishes an EDS resource.
 * @param {string} path resource path or slug (`/menu/italian-stack.md`, `config/ingredients`)
 * @returns {string[]}
 */
export function surrogateKeysForPublishedPath(path) {
  const slug = slugFromPath(path);
  const keys = [pageSurrogateKey(slug)];
  if (slug === 'config/ingredients' || slug.startsWith('menu/')) keys.push(KEY_CATALOG);
  if (slug === 'nav' || slug === 'footer' || slug.startsWith('config/site')) keys.push(KEY_SITE_CONFIG);
  return keys;
}

/**
 * Caching headers per route class. The Fastly compute entry should apply these to every
 * response it caches; middleware.js applies them to rendered pages.
 *   /_next/static/*  immutable (content-hashed)
 *   /api/*           never cached (per-user state: cart, session, flags admin)
 *   HTML             Surrogate-Key always; edge-cacheable only for anonymous visitors
 * @param {string} pathname
 * @param {{ hasSession?: boolean }} [opts]
 * @returns {Record<string, string>}
 */
export function cacheHeadersFor(pathname, { hasSession = false } = {}) {
  if (pathname.startsWith('/_next/static/')) {
    return { 'Cache-Control': 'public, max-age=31536000, immutable' };
  }
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return { 'Cache-Control': 'private, no-store', 'Surrogate-Control': 'no-store' };
  }
  const headers = { 'Surrogate-Key': surrogateKeysForPath(pathname).join(' ') };
  if (hasSession) {
    headers['Surrogate-Control'] = 'no-store';
    headers['Cache-Control'] = 'private, no-store';
  } else {
    headers['Surrogate-Control'] = HTML_SURROGATE_CONTROL;
  }
  return headers;
}

/**
 * Whether the edge cache must be bypassed for this request (signed-in pages are personalized).
 * @param {{ headers: { get(name: string): string|null } }} request
 */
export function shouldBypassEdgeCache(request) {
  const cookie = request.headers.get('cookie') || '';
  return cookie.split(/;\s*/).some((c) => c.startsWith(`${SESSION_COOKIE}=`));
}
