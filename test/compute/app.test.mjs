import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../compute-js/src/app.js';
import { registerPlatform } from '../../lib/platform/index.js';
import { createFastlyPlatform } from '../../lib/platform/fastly/index.js';
import { buildSeedEntries } from '../../lib/platform/seed.js';

// Compute router + API against in-memory `fastly:*` store doubles and a fake static export.

function fakeStores(kv) {
  const data = new Map(Object.entries(kv));
  class KVStore {
    async get(key) {
      return data.has(key) ? { text: async () => data.get(key) } : null;
    }

    async put(key, value) { data.set(key, String(value)); }

    async delete(key) { data.delete(key); }
  }
  const config = { EDS_ORG: 'lamontacrook', EDS_SITE: 'next-eds', FASTLY_SERVICE_ID: 'svc' };
  const secrets = { FLAGS_ADMIN_KEY: 'admin', FASTLY_PURGE_TOKEN: 'tok' };
  class ConfigStore { get(n) { return config[n] ?? null; } }
  class SecretStore {
    async get(n) { return n in secrets ? { plaintext: () => secrets[n] } : null; }
  }
  return { KVStore, ConfigStore, SecretStore };
}

registerPlatform(createFastlyPlatform({
  ...fakeStores(buildSeedEntries({ flags: { loyalty: true } })),
  fetchImpl: async () => ({ ok: true, status: 200 }),
}));

const bytes = (s) => new TextEncoder().encode(s);
const html = (s) => ({ type: 'text/html; charset=utf-8', bytes: bytes(s) });
const app = createApp({
  assets: new Map([
    ['/index.html', html('home')],
    ['/menu.html', html('menu')],
    ['/menu/italian-stack.html', html('italian')],
    ['/account.html', html('account')],
    ['/404.html', html('missing')],
    ['/_next/static/chunks/a.js', { type: 'application/javascript', bytes: bytes('1') }],
  ]),
});

// Minimal browser: carries cookies between requests.
function client() {
  const jar = new Map();
  return async (path, init = {}) => {
    const headers = new Headers(init.headers);
    if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const res = await app(new Request(`https://example.test${path}`, { ...init, headers }));
    res.headers.getSetCookie().forEach((c) => {
      const [pair, ...attrs] = c.split(';');
      const [k, v] = pair.split('=');
      if (attrs.some((a) => /max-age=0\b/i.test(a.trim()))) jar.delete(k.trim());
      else jar.set(k.trim(), v);
    });
    return res;
  };
}

test('static pages: lookup, 404, trailing slash, method guard', async () => {
  const get = client();
  assert.equal(await (await get('/')).text(), 'home');
  assert.equal(await (await get('/menu/italian-stack')).text(), 'italian');
  const missing = await get('/menu/nope');
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), 'missing');
  const slash = await get('/menu/');
  assert.equal(slash.status, 308);
  assert.equal(slash.headers.get('location'), 'https://example.test/menu');
  assert.equal((await get('/menu', { method: 'POST' })).status, 405);
});

test('cache headers: surrogate keys on HTML, immutable chunks, private with a session', async () => {
  const get = client();
  const page = await get('/menu/italian-stack');
  assert.match(page.headers.get('surrogate-key'), /\bpage-menu\/italian-stack\b.*\bcatalog\b/);
  assert.match(page.headers.get('surrogate-control'), /max-age=/);
  assert.match((await get('/_next/static/chunks/a.js')).headers.get('cache-control'), /immutable/);
  const signedIn = await get('/menu', { headers: { cookie: 'stacked_session=x' } });
  assert.equal(signedIn.headers.get('cache-control'), 'private, no-store');
  assert.equal((await get('/api/me')).headers.get('cache-control'), 'private, no-store');
});

test('/account requires a session cookie', async () => {
  const res = await client()('/account');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'https://example.test/signin?from=%2Faccount');
});

test('persona sign-in → cart → order → account shows the order', async () => {
  const req = client();
  const form = new URLSearchParams({ personaId: 'jordan' });
  const signin = await req('/api/auth/persona', { method: 'POST', body: form });
  assert.equal(signin.status, 303);
  assert.equal((await (await req('/api/me')).json()).user.id, 'jordan');
  assert.equal((await req('/account')).status, 200);

  const line = { name: 'Turkey Club Stack', unitPriceCents: 1000 };
  const post = (path, body) => req(path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  await post('/api/cart', line);
  assert.equal((await (await post('/api/cart', line)).json()).items[0].qty, 2);
  const order = await (await post('/api/order/place', { pickupTime: '12:30' })).json();
  assert.deepEqual([order.totalCents, order.stampEarned], [2000, true]);
  assert.deepEqual((await (await req('/api/cart')).json()).items, []);

  const account = await (await req('/api/account')).json();
  assert.equal(account.user.loyalty_stamps, 2);
  assert.equal(account.orders[0].pickup_time, '12:30');
  assert.deepEqual(account.orders[0].items.map((i) => [i.label, i.qty]), [['Turkey Club Stack', 2]]);

  await req('/api/auth/signout', { method: 'POST' });
  assert.equal((await (await req('/api/me')).json()).user, null);
  assert.equal((await req('/api/account')).status, 401);
});

test('flags: CORS for the configured EDS site, admin key for writes', async () => {
  const req = client();
  const origin = 'https://main--next-eds--lamontacrook.aem.page';
  const ok = await req('/api/flags', { method: 'OPTIONS', headers: { origin } });
  assert.equal(ok.headers.get('access-control-allow-origin'), origin);
  const other = await req('/api/flags', {
    method: 'OPTIONS', headers: { origin: 'https://main--next-eds--adobedevxsc.aem.page' },
  });
  assert.equal(other.headers.get('access-control-allow-origin'), null);

  const body = JSON.stringify({ name: 'loyalty', enabled: false });
  assert.equal((await req('/api/flags', { method: 'POST', body })).status, 401);
  const set = await req('/api/flags', { method: 'POST', body, headers: { authorization: 'Bearer admin' } });
  assert.deepEqual(await set.json(), { loyalty: false });
  assert.deepEqual(await (await req('/api/flags')).json(), { loyalty: false });
  await req('/api/flags', {
    method: 'POST', body: JSON.stringify({ name: 'loyalty', enabled: true }), headers: { authorization: 'Bearer admin' },
  });
});

test('revalidate purges page + site-config keys for footer/config publishes', async () => {
  const req = client();
  const footer = await (await req('/api/revalidate?slug=footer', { method: 'POST' })).json();
  assert.deepEqual(footer.purged, ['page-footer', 'site-config']);
  const menu = await (await req('/api/revalidate', {
    method: 'POST', body: JSON.stringify({ slug: '/menu/italian-stack' }),
  })).json();
  assert.deepEqual(menu.purged, ['page-menu/italian-stack', 'catalog']);
  assert.equal((await req('/api/nope')).status, 404);
});
