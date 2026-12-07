import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { getPlatform } from '../../../lib/platform/index.js';
import { slugFromPath, surrogateKeysForPublishedPath } from '../../../lib/platform/cache.js';

// On-demand revalidation endpoint, called on publish. Two layers are cleared:
//   1. Next's data cache, by `page:<slug>` tag (+ `catalog`), so the next render is fresh;
//   2. the edge cache, by Fastly surrogate key (`page-<slug>`, + `catalog` / `site-config`),
//      via the platform's purge (soft purge; see lib/platform/purge.js). No-op on Cloudflare.
//
// Intentionally unauthenticated so the AEM Sidekick can call it from the browser on Preview
// (a client-side caller can't hold a secret). This only forces a cache refresh — no data is
// exposed — and purges are soft (serve-stale while refetching), so the worst case is extra
// origin fetches. CORS is open for the same reason. The purge token never leaves the server: it
// is read from the platform's secret store (FASTLY_PURGE_TOKEN).
//
//   POST /api/revalidate?slug=getting-started      (query param — used by the Sidekick hook)
//   POST /api/revalidate  { "slug": "getting-started" }   (JSON body — used by the workflow)

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type',
};

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

export async function POST(request) {
  // Prefer the slug from the query string (simple cross-origin POST, no preflight); fall back
  // to a JSON body for server callers.
  let slug = new URL(request.url).searchParams.get('slug') ?? '';
  if (!slug) {
    try {
      ({ slug = '' } = await request.json());
    } catch {
      // no/invalid body — treat as the index
    }
  }

  const normalized = slugFromPath(String(slug));
  const tag = `page:${normalized}`;
  revalidateTag(tag);

  // The catalog (menu items + the ingredients block) is cached under its own tag so both
  // /menu and the builder pick up a publish without waiting for their own ISR window.
  const tags = [tag];
  if (normalized === 'config/ingredients' || normalized.startsWith('menu/')) {
    revalidateTag('catalog');
    tags.push('catalog');
  }

  const keys = surrogateKeysForPublishedPath(normalized);
  let purge;
  try {
    purge = await (await getPlatform()).purge(keys);
  } catch (err) {
    purge = { ok: false, error: String(err?.message || err) };
  }

  return NextResponse.json({
    ok: true, revalidated: tags, purged: keys, purge, now: Date.now(),
  }, { headers: CORS });
}
