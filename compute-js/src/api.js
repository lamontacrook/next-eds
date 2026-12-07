import { createCookieJar } from '../../lib/http/cookies.js';
import { getPlatform } from '../../lib/platform/index.js';
import { surrogateKeysForPublishedPath, slugFromPath, KEY_FLAGS } from '../../lib/platform/cache.js';
import { getPersonas, getUserById, getDb } from '../../lib/db.js';
import {
  createSession, destroySession, getCurrentUser, getSessionIdFromCookies, SESSION_COOKIE,
  SESSION_TTL_SECONDS,
} from '../../lib/session.js';
import { getCart, mergeGuestCartIntoUser, saveCart } from '../../lib/cart.js';
import { FLAGS_KEY, getFlags, parseFlags } from '../../lib/flags.js';

// The app's dynamic surface, ported from the former Next route handlers (app/api/**/route.js) to
// plain Request → Response handlers that run in the Fastly Compute entry (./index.js). Storage,
// config, secrets and purge come from lib/platform (registered by the entry). Pages are a static
// export, so per-request UI state (signed-in user, flags, personas, account) is served here and
// hydrated client-side (app/(site)/SessionProvider.jsx).

const json = (data, init = {}) => {
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(data), { ...init, headers });
};

const redirect = (request, location, status = 303) => new Response(null, {
  status,
  headers: { location: new URL(location, request.url).toString() },
});

const readJsonBody = (request) => request.json().catch(() => null);

// ---------------------------------------------------------------- session / me / personas

async function me({ jar }) {
  const [user, flags] = await Promise.all([getCurrentUser(jar).catch(() => null), getFlags()]);
  return json({ user, flags });
}

async function personas() {
  return json({ personas: await getPersonas() });
}

// One-click demo sign-in: POST { personaId } (JSON or form) → verify the persona, create a KV
// session, merge any guest cart into it, set the session cookie, redirect home.
async function signIn({ request, jar }) {
  let personaId;
  const contentType = request.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    ({ personaId } = (await readJsonBody(request)) || {});
  } else {
    const form = await request.formData().catch(() => null);
    personaId = form?.get('personaId');
  }

  const user = personaId ? await getUserById(String(personaId)) : null;
  if (!user || !user.is_demo) return json({ error: 'Unknown persona' }, { status: 400 });

  const sessionId = await createSession(user.id);
  await mergeGuestCartIntoUser(jar, user.id);
  jar.set(SESSION_COOKIE, sessionId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: jar.secure,
    maxAge: SESSION_TTL_SECONDS,
    path: '/',
  });
  return redirect(request, '/');
}

async function signOut({ request, jar }) {
  await destroySession(getSessionIdFromCookies(jar));
  jar.delete(SESSION_COOKIE);
  return redirect(request, '/');
}

async function account({ jar }) {
  const user = await getCurrentUser(jar);
  if (!user) return json({ error: 'Not signed in' }, { status: 401 });
  const db = await getDb();
  const [orders, saved] = await Promise.all([
    db.listOrders(user.id),
    db.listSavedSandwiches(user.id),
  ]);
  return json({ user, orders, saved });
}

// ---------------------------------------------------------------- cart

// Server/KV cart (lib/cart.js), keyed by the signed-in user or the guest cart cookie. Degrades
// to an empty cart on error — never 500s.
async function currentCart(jar) {
  const user = await getCurrentUser(jar);
  const items = await getCart(jar, user);
  return { user, items: Array.isArray(items) ? items : [] };
}

async function cart({ request, jar }) {
  try {
    const { user, items } = await currentCart(jar);
    if (request.method === 'GET') return json({ items });

    const body = await readJsonBody(request);
    let next;
    if (request.method === 'POST') {
      const name = body && typeof body.name === 'string' ? body.name : null;
      const unitPriceCents = Number.isFinite(body?.unitPriceCents) ? body.unitPriceCents : null;
      if (!name || unitPriceCents === null) {
        return json({ error: 'Expected { name, unitPriceCents }' }, { status: 400 });
      }
      next = [...items];
      const idx = next.findIndex((i) => i.name === name && i.unitPriceCents === unitPriceCents);
      if (idx >= 0) {
        next[idx] = { ...next[idx], qty: next[idx].qty + 1 };
      } else {
        next.push({
          id: `${Date.now()}-${next.length}`, name, unitPriceCents, qty: 1,
        });
      }
    } else if (request.method === 'PATCH') {
      const id = body && typeof body.id === 'string' ? body.id : null;
      const qty = body && Number.isFinite(body.qty) ? body.qty : null;
      if (!id || qty === null) return json({ error: 'Expected { id, qty }' }, { status: 400 });
      next = qty <= 0
        ? items.filter((i) => i.id !== id)
        : items.map((i) => (i.id === id ? { ...i, qty } : i));
    } else {
      const id = body && typeof body.id === 'string' ? body.id : null;
      next = id ? items.filter((i) => i.id !== id) : [];
    }
    await saveCart(jar, user, next);
    return json({ items: next });
  } catch {
    return json({ items: [] });
  }
}

// ---------------------------------------------------------------- order

// Simulated order placement. Clears the cart; when signed in and the loyalty flag is on, earns
// one stamp and records the order. A persistence error still clears the cart and returns ok.
async function placeOrder({ request, jar }) {
  const user = await getCurrentUser(jar);
  const body = (await readJsonBody(request)) || {};
  const pickupTime = typeof body.pickupTime === 'string' ? body.pickupTime : '';

  const items = await getCart(jar, user);
  const lines = Array.isArray(items) ? items : [];
  const totalCents = lines.reduce((s, i) => s + i.unitPriceCents * i.qty, 0);

  let stampEarned = false;
  const flags = await getFlags();
  if (user && flags.loyalty) {
    try {
      const db = await getDb();
      await db.addLoyaltyStamps(user.id, 1);
      await db.placeOrder(user.id, { pickupTime, subtotalCents: totalCents, items: lines });
      stampEarned = true;
    } catch {
      stampEarned = false;
    }
  }

  await saveCart(jar, user, []);
  return json({
    ok: true, totalCents, pickupTime, stampEarned,
  });
}

// ---------------------------------------------------------------- flags (admin)

// GET is public (the DA flags tool + the site read it). POST is gated by a bearer admin key
// (FLAGS_ADMIN_KEY secret), flips one flag and soft-purges the `flags` surrogate key. The DA
// tool is served from the site's aem.live/aem.page hosts or a `*.da.live` proxy origin, so CORS
// allows those (site-scoped: `--<site>--<org>`, from config) plus da.live.
const ALLOWED_ORIGINS = new Set(['https://da.live', 'http://localhost:3000']);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function flagsCors(request, platform) {
  const origin = request.headers.get('origin');
  if (!origin) return {};
  const [org, site] = await Promise.all([
    platform.config.get('EDS_ORG'), platform.config.get('EDS_SITE'),
  ]);
  const siteRe = new RegExp(`^https://[a-z0-9-]+--${escapeRe(site || 'next-eds')}--${escapeRe(org || 'lamontacrook')}\\.(?:aem\\.(?:live|page)|[a-z0-9-]+\\.da\\.live)$`, 'i');
  if (!ALLOWED_ORIGINS.has(origin) && !siteRe.test(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

async function flagsRoute({ request }) {
  const platform = await getPlatform();
  const cors = await flagsCors(request, platform);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (request.method === 'GET') {
    return json(parseFlags(await platform.kv.get(FLAGS_KEY)), { headers: cors });
  }

  const auth = request.headers.get('authorization') || '';
  const key = await platform.secrets.get('FLAGS_ADMIN_KEY');
  if (!key || auth !== `Bearer ${key}`) {
    return json({ error: 'Unauthorized' }, { status: 401, headers: cors });
  }
  const body = await readJsonBody(request);
  const name = body && typeof body.name === 'string' ? body.name : null;
  const enabled = body && typeof body.enabled === 'boolean' ? body.enabled : null;
  if (!name || enabled === null) {
    return json({ error: 'Expected { name: string, enabled: boolean }' }, { status: 400, headers: cors });
  }
  const next = parseFlags(await platform.kv.get(FLAGS_KEY));
  next[name] = enabled;
  await platform.kv.put(FLAGS_KEY, JSON.stringify(next));
  try {
    await platform.purge([KEY_FLAGS]);
  } catch {
    // edge purge is best-effort; the flag is saved
  }
  return json(next, { headers: cors });
}

// ---------------------------------------------------------------- revalidate (publish hook)

// Called on publish (Sidekick from the browser, and .github/workflows/revalidate.yaml).
// Soft-purges the page's surrogate keys (`page-<slug>`, + `catalog` / `site-config` — see
// surrogateKeysForPublishedPath). Unauthenticated by design (the Sidekick can't hold a secret);
// soft purges can only cause revalidation. Pages themselves are a static export, so new content
// reaches HTML through a rebuild + publish (CI, T5.1); this keeps the edge cache honest.
const REVALIDATE_CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type',
};

async function revalidate({ request, url }) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: REVALIDATE_CORS });
  let slug = url.searchParams.get('slug') ?? '';
  if (!slug) ({ slug = '' } = (await readJsonBody(request)) || {});
  const normalized = slugFromPath(String(slug));
  const keys = surrogateKeysForPublishedPath(normalized);
  let purge;
  try {
    purge = await (await getPlatform()).purge(keys);
  } catch (err) {
    purge = { ok: false, error: String(err?.message || err) };
  }
  return json({
    ok: true, slug: normalized, purged: keys, purge, now: Date.now(),
  }, { headers: REVALIDATE_CORS });
}

// ---------------------------------------------------------------- routing

export const API_ROUTES = {
  '/api/me': { GET: me },
  '/api/account': { GET: account },
  '/api/auth/personas': { GET: personas },
  '/api/auth/persona': { POST: signIn },
  '/api/auth/signout': { POST: signOut },
  '/api/cart': {
    GET: cart, POST: cart, PATCH: cart, DELETE: cart,
  },
  '/api/order/place': { POST: placeOrder },
  '/api/flags': { GET: flagsRoute, POST: flagsRoute, OPTIONS: flagsRoute },
  '/api/revalidate': { POST: revalidate, OPTIONS: revalidate },
};

/**
 * @param {Request} request
 * @param {URL} url
 * @returns {Promise<Response>}
 */
export async function handleApi(request, url) {
  const route = API_ROUTES[url.pathname.replace(/\/+$/, '')];
  if (!route) return json({ error: 'Not found' }, { status: 404 });
  const handler = route[request.method];
  if (!handler) {
    return json({ error: 'Method not allowed' }, {
      status: 405, headers: { allow: Object.keys(route).join(', ') },
    });
  }
  const jar = createCookieJar(request);
  try {
    return jar.applyTo(await handler({ request, url, jar }));
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`api ${request.method} ${url.pathname} failed: ${err?.stack || err}`);
    return json({ error: 'Internal error' }, { status: 500 });
  }
}
