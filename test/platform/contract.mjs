// Platform contract shared by the Node unit tests (fakes) and the Fastly local-server harness
// (real `fastly:*` stores under Viceroy). No node:* imports, so it runs inside Compute too.
//
// Expects the store to be seeded with lib/platform/seed.js (flags: { loyalty: true }), config
// EDS_ORIGIN + FASTLY_SERVICE_ID, and secret FLAGS_ADMIN_KEY.

function check(cond, message) {
  if (!cond) throw new Error(message);
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(a === e, `${label}: expected ${e}, got ${a}`);
}

/**
 * @param {import('../../lib/platform/index.js').Platform} platform
 * @param {{ adminKey?: string, edsOrigin?: string }} [expect]
 * @returns {Promise<{ name: string, ok: boolean, error?: string }[]>}
 */
export async function runPlatformContract(platform, expect = {}) {
  const results = [];
  const run = async (name, fn) => {
    try {
      await fn();
      results.push({ name, ok: true });
    } catch (err) {
      results.push({ name, ok: false, error: String(err?.stack || err) });
    }
  };
  const { kv, db } = platform;
  const tmp = `contract:${crypto.randomUUID()}`;

  await run('kv round-trip (put/get/delete)', async () => {
    await kv.put(tmp, 'hello');
    eq(await kv.get(tmp), 'hello', 'get after put');
    await kv.delete(tmp);
    eq(await kv.get(tmp), null, 'get after delete');
  });

  await run('kv put with ttl', async () => {
    await kv.put(`${tmp}:ttl`, '{"a":1}', { ttlSeconds: 3600 });
    eq(await kv.get(`${tmp}:ttl`), '{"a":1}', 'get ttl value');
    await kv.delete(`${tmp}:ttl`);
  });

  await run('kv missing key → null', async () => {
    eq(await kv.get(`${tmp}:missing`), null, 'missing key');
  });

  await run('flags document', async () => {
    eq(JSON.parse(await kv.get('flags')), { loyalty: true }, 'flags');
  });

  await run('config store', async () => {
    eq(await platform.config.get('EDS_ORIGIN'), expect.edsOrigin ?? 'https://main--next-eds--lamontacrook.aem.live', 'EDS_ORIGIN');
    eq(await platform.config.get('DOES_NOT_EXIST'), undefined, 'missing config');
  });

  await run('secret store', async () => {
    eq(await platform.secrets.get('FLAGS_ADMIN_KEY'), expect.adminKey ?? 'local-test-admin-key', 'FLAGS_ADMIN_KEY');
  });

  await run('db.getPersonas', async () => {
    const personas = await db.getPersonas();
    eq(personas.map((p) => [p.id, p.name, p.avatar_initials]), [['alex', 'Alex Rivera', 'AR'], ['jordan', 'Jordan Lee', 'JL']], 'personas');
    check(personas[0].loyalty_stamps >= 7, 'alex has ≥7 stamps');
  });

  await run('db.getUserById', async () => {
    const alex = await db.getUserById('alex');
    eq([alex.id, alex.email, alex.is_demo], ['alex', 'alex@example.com', 1], 'alex');
    eq(await db.getUserById('nobody'), null, 'unknown user');
  });

  await run('db.listOrders (seed, newest first)', async () => {
    const orders = await db.listOrders('alex');
    const seed = orders.filter((o) => o.id.startsWith('seed-order-'));
    eq(seed.map((o) => o.id), ['seed-order-3', 'seed-order-2', 'seed-order-1'], 'seed order ids');
    eq(seed[1].items.map((i) => i.label), ['Green Machine', 'The Cubano'], 'order-2 items');
    eq(await db.listOrders('jordan'), [], 'jordan has no orders');
  });

  await run('db.addLoyaltyStamps', async () => {
    const before = (await db.getUserById('jordan')).loyalty_stamps;
    eq(await db.addLoyaltyStamps('jordan', 1), before + 1, 'returned stamps');
    eq((await db.getUserById('jordan')).loyalty_stamps, before + 1, 'stored stamps');
  });

  await run('db.placeOrder + listOrders', async () => {
    const order = await db.placeOrder('jordan', {
      pickupTime: '13:00',
      subtotalCents: 1100,
      items: [{ name: 'The Cubano', unitPriceCents: 1100, qty: 1 }],
    });
    eq([order.user_id, order.status, order.pickup_time, order.subtotal_cents], ['jordan', 'placed', '13:00', 1100], 'order');
    const [latest] = await db.listOrders('jordan');
    eq(latest.id, order.id, 'newest order first');
    eq(latest.items.map((i) => [i.kind, i.label, i.unit_price_cents, i.qty]), [['menu', 'The Cubano', 1100, 1]], 'items');
  });

  await run('db.saveSandwich + listSavedSandwiches', async () => {
    const saved = await db.saveSandwich('jordan', { name: 'My Stack', build: { bread: 'Rye' } });
    const [latest] = await db.listSavedSandwiches('jordan');
    eq([latest.id, latest.name, JSON.parse(latest.build_json)], [saved.id, 'My Stack', { bread: 'Rye' }], 'saved');
    eq((await db.listSavedSandwiches('alex')).some((s) => s.id === 'seed-saved-1'), true, 'alex seed saved');
  });

  await run('purge by surrogate key', async () => {
    const res = await platform.purge(['page-index', 'catalog']);
    check(res.ok, `purge not ok: ${JSON.stringify(res)}`);
    eq(res.purged, ['page-index', 'catalog'], 'purged keys');
  });

  return results;
}
