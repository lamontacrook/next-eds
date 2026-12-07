import { NextResponse } from 'next/server';
import { revalidateTag } from 'next/cache';
import { getPlatform } from '../../../lib/platform/index.js';
import { FLAGS_KEY, FLAGS_TAG, parseFlags } from '../../../lib/flags.js';

// Feature-flag admin API. GET is public (the DA app + the site read current state). POST is gated
// by a bearer admin key (FLAGS_ADMIN_KEY secret) and flips one flag in the KV `flags` doc, then
// revalidates the 'flags' cache tag and purges the `flags` surrogate key at the edge. The DA admin
// app is served from the AEM origin (/tools/feat-flags), a different origin than this app, so
// CORS is allowed for the site's aem.live/aem.page hosts (and da.live). POST stays key-gated, so
// cross-origin access is not a security hole — the admin key is the real gate.

// Exact-match allowlist plus the site's hosts. The DA app loads this tool in an iframe served
// from a DA proxy origin — `<ref>--next-eds--adobedevxsc.preview.da.live` — NOT the aem.live
// origin, so the regex must cover the site's `*.da.live` proxy subdomains as well as its
// aem.live/aem.page preview/live hosts. It stays site-scoped (must contain
// `--next-eds--adobedevxsc`), so it is not open to arbitrary origins.
const ALLOWED_ORIGINS = new Set([
  'https://da.live',
  'http://localhost:3000',
]);
const ALLOWED_ORIGIN_RE = /^https:\/\/[a-z0-9-]+--next-eds--adobedevxsc\.(?:aem\.(?:live|page)|[a-z0-9-]+\.da\.live)$/i;

function corsHeaders(request) {
  const origin = request.headers.get('origin');
  if (origin && (ALLOWED_ORIGINS.has(origin) || ALLOWED_ORIGIN_RE.test(origin))) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, content-type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
  }
  return {};
}

async function readFlags(kv) {
  return parseFlags(await kv.get(FLAGS_KEY));
}

export async function OPTIONS(request) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(request) });
}

export async function GET(request) {
  const { kv } = await getPlatform();
  return NextResponse.json(await readFlags(kv), { headers: corsHeaders(request) });
}

export async function POST(request) {
  const cors = corsHeaders(request);
  const platform = await getPlatform();
  const auth = request.headers.get('authorization') || '';
  const key = await platform.secrets.get('FLAGS_ADMIN_KEY');
  if (!key || auth !== `Bearer ${key}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: cors });
  }

  let body;
  try { body = await request.json(); } catch { body = null; }
  const name = body && typeof body.name === 'string' ? body.name : null;
  const enabled = body && typeof body.enabled === 'boolean' ? body.enabled : null;
  if (!name || enabled === null) {
    return NextResponse.json({ error: 'Expected { name: string, enabled: boolean }' }, { status: 400, headers: cors });
  }

  const flags = await readFlags(platform.kv);
  flags[name] = enabled;
  await platform.kv.put(FLAGS_KEY, JSON.stringify(flags));
  revalidateTag(FLAGS_TAG);
  try {
    await platform.purge([FLAGS_TAG]);
  } catch {
    // edge purge is best-effort; the flag is saved and Next's cache is already cleared
  }
  return NextResponse.json(flags, { headers: cors });
}
