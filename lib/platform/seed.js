import {
  PERSONAS_KEY, ordersKey, savedKey, sqlDate, userKey,
} from './kv-db.js';

// KV port of migrations/0002_seed_personas.sql (same ids, values and relative order dates).
// Used by scripts/seed-fastly-kv.mjs (remote + local_server seeding) and the platform tests.

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * @param {{ now?: number, flags?: Record<string, boolean>|null }} [opts]
 * @returns {Record<string, unknown>} document per KV key
 */
export function buildSeedDocuments({ now = Date.now(), flags = null } = {}) {
  const created = sqlDate(new Date(now));
  const daysAgo = (n) => sqlDate(new Date(now - n * DAY_MS));

  const users = [
    {
      id: 'alex', name: 'Alex Rivera', email: 'alex@example.com', avatar_initials: 'AR', is_demo: 1, loyalty_stamps: 7, created_at: created,
    },
    {
      id: 'jordan', name: 'Jordan Lee', email: 'jordan@example.com', avatar_initials: 'JL', is_demo: 1, loyalty_stamps: 1, created_at: created,
    },
  ];

  const alexOrders = [
    {
      id: 'seed-order-3',
      user_id: 'alex',
      status: 'completed',
      pickup_time: '12:15',
      subtotal_cents: 2000,
      created_at: daysAgo(2),
      items: [{
        id: 'seed-item-4', kind: 'menu', label: 'Turkey Club Stack', unit_price_cents: 1000, qty: 2, build_json: null,
      }],
    },
    {
      id: 'seed-order-2',
      user_id: 'alex',
      status: 'completed',
      pickup_time: '12:45',
      subtotal_cents: 2500,
      created_at: daysAgo(7),
      items: [
        {
          id: 'seed-item-2', kind: 'custom', label: 'Green Machine', unit_price_cents: 1400, qty: 1, build_json: '{"bread":"Sourdough"}',
        },
        {
          id: 'seed-item-3', kind: 'menu', label: 'The Cubano', unit_price_cents: 1100, qty: 1, build_json: null,
        },
      ],
    },
    {
      id: 'seed-order-1',
      user_id: 'alex',
      status: 'completed',
      pickup_time: '12:30',
      subtotal_cents: 1100,
      created_at: daysAgo(14),
      items: [{
        id: 'seed-item-1', kind: 'menu', label: 'The Italian Stack', unit_price_cents: 1100, qty: 1, build_json: null,
      }],
    },
  ];

  const alexSaved = [{
    id: 'seed-saved-1', user_id: 'alex', name: 'The Italian Stack', build_json: '{"kind":"menu","slug":"italian-stack"}', created_at: created,
  }];

  const docs = {
    [PERSONAS_KEY]: users.filter((u) => u.is_demo).map((u) => u.id),
    [ordersKey('alex')]: alexOrders,
    [savedKey('alex')]: alexSaved,
  };
  users.forEach((u) => { docs[userKey(u.id)] = u; });
  if (flags) docs.flags = flags;
  return docs;
}

/** Same documents serialized as KV string values. */
export function buildSeedEntries(opts) {
  return Object.fromEntries(
    Object.entries(buildSeedDocuments(opts)).map(([k, v]) => [k, JSON.stringify(v)]),
  );
}
