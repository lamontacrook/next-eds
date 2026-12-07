import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPlatformContract } from './contract.mjs';
import { createFastlyPlatform } from '../../lib/platform/fastly/index.js';
import { createKvDocumentDb } from '../../lib/platform/kv-db.js';
import { buildSeedDocuments, buildSeedEntries } from '../../lib/platform/seed.js';
import { createFastlyPurger } from '../../lib/platform/purge.js';
import { getPlatform, registerPlatform } from '../../lib/platform/index.js';
import {
  cacheHeadersFor, shouldBypassEdgeCache, slugFromPath, surrogateKeysForPath,
  surrogateKeysForPublishedPath,
} from '../../lib/platform/cache.js';

// In-memory doubles with the `fastly:*` store APIs.
function fakeStores({ kv = {}, config = {}, secrets = {} } = {}) {
  const data = new Map(Object.entries(kv));
  const puts = [];
  class KVStore {
    async get(key) {
      if (!data.has(key)) return null;
      const value = data.get(key);
      return { text: async () => value };
    }

    async put(key, value, opts) {
      puts.push({ key, opts });
      data.set(key, String(value));
    }

    async delete(key) {
      data.delete(key);
    }
  }
  class ConfigStore {
    get(name) {
      return config[name] ?? null;
    }
  }
  class SecretStore {
    async get(name) {
      return name in secrets ? { plaintext: () => secrets[name] } : null;
    }
  }
  return {
    KVStore, ConfigStore, SecretStore, data, puts,
  };
}

function fakeFetch(status = 200) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status };
  };
  fn.calls = calls;
  return fn;
}

function seededFastly(overrides = {}) {
  const stores = fakeStores({
    kv: buildSeedEntries({ flags: { loyalty: true } }),
    config: { EDS_ORIGIN: 'https://main--next-eds--lamontacrook.aem.live', FASTLY_SERVICE_ID: 'svc123' },
    secrets: { FLAGS_ADMIN_KEY: 'local-test-admin-key', FASTLY_PURGE_TOKEN: 'purge-token' },
  });
  const fetchImpl = fakeFetch();
  const platform = createFastlyPlatform({ ...stores, fetchImpl, ...overrides });
  return { platform, stores, fetchImpl };
}

test('fastly platform satisfies the platform contract', async () => {
  const { platform } = seededFastly();
  const results = await runPlatformContract(platform);
  const failed = results.filter((r) => !r.ok);
  assert.deepEqual(failed, [], failed.map((f) => `${f.name}: ${f.error}`).join('\n'));
  assert.ok(results.length >= 12);
});

test('fastly kv maps ttlSeconds → { ttl }', async () => {
  const { platform, stores } = seededFastly();
  await platform.kv.put('a', '1', { ttlSeconds: 60 });
  await platform.kv.put('b', '2');
  assert.deepEqual(stores.puts.slice(-2), [{ key: 'a', opts: { ttl: 60 } }, { key: 'b', opts: undefined }]);
});

test('fastly config/secrets fall back to env when stores are missing', async () => {
  class Broken { constructor() { throw new Error('store not linked'); } }
  const platform = createFastlyPlatform({
    KVStore: Broken, ConfigStore: Broken, SecretStore: Broken, env: { FASTLY_SERVICE_ID: 'from-env', X: 'y' },
  });
  assert.equal(await platform.config.get('FASTLY_SERVICE_ID'), 'from-env');
  assert.equal(await platform.secrets.get('X'), 'y');
  assert.equal(await platform.secrets.get('NOPE'), undefined);
});

test('fastly purge sends a soft, batched purge-by-key through the fastly_api backend', async () => {
  const { platform, fetchImpl } = seededFastly();
  const res = await platform.purge(['page-menu/cubano', 'catalog', 'catalog', '']);
  assert.deepEqual(res, { ok: true, purged: ['page-menu/cubano', 'catalog'], soft: true });
  assert.equal(fetchImpl.calls.length, 1);
  const [{ url, init }] = fetchImpl.calls;
  assert.equal(url, 'https://api.fastly.com/service/svc123/purge');
  assert.equal(init.method, 'POST');
  assert.equal(init.backend, 'fastly_api');
  assert.deepEqual(init.headers, {
    'Fastly-Key': 'purge-token',
    'Surrogate-Key': 'page-menu/cubano catalog',
    Accept: 'application/json',
    'Fastly-Soft-Purge': '1',
  });
});

test('purge batches 256 keys per request and reports failures', async () => {
  const fetchImpl = fakeFetch();
  const purge = createFastlyPurger({
    getServiceId: async () => 's', getToken: async () => 't', fetchImpl, soft: false,
  });
  const keys = Array.from({ length: 300 }, (_, i) => `k${i}`);
  const res = await purge(keys);
  assert.equal(res.ok, true);
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(fetchImpl.calls[1].init.headers['Surrogate-Key'].split(' ').length, 44);
  assert.equal('Fastly-Soft-Purge' in fetchImpl.calls[0].init.headers, false);
  assert.equal('backend' in fetchImpl.calls[0].init, false);

  const failing = createFastlyPurger({
    getServiceId: async () => 's', getToken: async () => 't', fetchImpl: fakeFetch(403),
  });
  assert.deepEqual(await failing(['a']), {
    ok: false, status: 403, purged: [], soft: true,
  });
});

test('purge is skipped (not thrown) without service id or token', async () => {
  const fetchImpl = fakeFetch();
  const purge = createFastlyPurger({ getServiceId: async () => 's', getToken: async () => undefined, fetchImpl });
  const res = await purge(['a']);
  assert.equal(res.ok, false);
  assert.match(res.skipped, /not configured/);
  assert.equal(fetchImpl.calls.length, 0);
  assert.deepEqual(await purge([]), { ok: true, purged: [], soft: true });
});

test('seed documents match migrations/0002_seed_personas.sql', () => {
  const now = Date.UTC(2026, 0, 31, 12, 0, 0);
  const docs = buildSeedDocuments({ now });
  assert.deepEqual(docs['users:personas'], ['alex', 'jordan']);
  assert.equal(docs['user:alex'].loyalty_stamps, 7);
  assert.equal(docs['user:jordan'].loyalty_stamps, 1);
  assert.deepEqual(docs['orders:alex'].map((o) => [o.id, o.subtotal_cents, o.created_at]), [
    ['seed-order-3', 2000, '2026-01-29 12:00:00'],
    ['seed-order-2', 2500, '2026-01-24 12:00:00'],
    ['seed-order-1', 1100, '2026-01-17 12:00:00'],
  ]);
  docs['orders:alex'].forEach((o) => {
    assert.equal(o.items.reduce((s, i) => s + i.unit_price_cents * i.qty, 0), o.subtotal_cents, o.id);
  });
  assert.equal(docs['saved:alex'][0].id, 'seed-saved-1');
  assert.equal('flags' in docs, false);
  assert.equal(typeof buildSeedEntries({ now })['user:alex'], 'string');
});

test('kv document db caps order history', async () => {
  const data = new Map();
  const db = createKvDocumentDb({
    get: async (k) => data.get(k) ?? null,
    put: async (k, v) => { data.set(k, v); },
    delete: async (k) => { data.delete(k); },
  });
  for (let i = 0; i < 55; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await db.placeOrder('u', { subtotalCents: i });
  }
  const orders = await db.listOrders('u');
  assert.equal(orders.length, 50);
  assert.equal(orders[0].subtotal_cents, 54);
  await assert.rejects(db.addLoyaltyStamps('ghost'), /Unknown user/);
});

test('getPlatform returns the registered platform', async () => {
  const { platform } = seededFastly();
  registerPlatform(platform);
  assert.equal(await getPlatform(), platform);
});

test('slugs and surrogate keys', () => {
  assert.equal(slugFromPath('/'), 'index');
  assert.equal(slugFromPath('/menu/italian-stack.md'), 'menu/italian-stack');
  assert.equal(slugFromPath('/config/ingredients.json'), 'config/ingredients');
  assert.equal(slugFromPath('/about/?x=1'), 'about');
  assert.deepEqual(surrogateKeysForPath('/'), ['page-index', 'site-config', 'flags', 'catalog']);
  assert.deepEqual(surrogateKeysForPath('/about'), ['page-about', 'site-config', 'flags']);
  assert.deepEqual(surrogateKeysForPath('/menu/cubano'), ['page-menu/cubano', 'site-config', 'flags', 'catalog']);
  assert.deepEqual(surrogateKeysForPublishedPath('/menu/cubano.md'), ['page-menu/cubano', 'catalog']);
  assert.deepEqual(surrogateKeysForPublishedPath('/config/ingredients.json'), ['page-config/ingredients', 'catalog']);
  assert.deepEqual(surrogateKeysForPublishedPath('/nav.md'), ['page-nav', 'site-config']);
  assert.deepEqual(surrogateKeysForPublishedPath('/about.md'), ['page-about']);
});

test('cache headers per route class', () => {
  assert.deepEqual(cacheHeadersFor('/_next/static/chunks/a.js'), { 'Cache-Control': 'public, max-age=31536000, immutable' });
  assert.deepEqual(cacheHeadersFor('/api/cart'), { 'Cache-Control': 'private, no-store', 'Surrogate-Control': 'no-store' });
  const anon = cacheHeadersFor('/menu');
  assert.equal(anon['Surrogate-Key'], 'page-menu site-config flags catalog');
  assert.match(anon['Surrogate-Control'], /^max-age=86400/);
  assert.equal('Cache-Control' in anon, false);
  const signedIn = cacheHeadersFor('/menu', { hasSession: true });
  assert.equal(signedIn['Surrogate-Control'], 'no-store');
  assert.equal(signedIn['Cache-Control'], 'private, no-store');
  assert.equal(signedIn['Surrogate-Key'], anon['Surrogate-Key']);
});

test('edge cache bypass only for the session cookie', () => {
  const req = (cookie) => ({ headers: { get: () => cookie } });
  assert.equal(shouldBypassEdgeCache(req('stacked_cart=1; stacked_session=abc')), true);
  assert.equal(shouldBypassEdgeCache(req('stacked_cart=1; xstacked_session=abc')), false);
  assert.equal(shouldBypassEdgeCache(req(null)), false);
});
