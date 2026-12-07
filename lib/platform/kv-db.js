// Document-modeled app data on a key/value store (D2: Fastly KV Store). Replaces the D1 tables
// in migrations/0001_schema.sql with JSON documents; row shapes are kept identical to D1 so
// callers (AppShell's user.loyalty_stamps, persona.is_demo, ...) don't change.
//
//   user:<id>          { id, name, email, avatar_initials, is_demo, loyalty_stamps, created_at }
//   users:personas     ["alex", "jordan"]                 (index of demo users)
//   orders:<userId>    [{ ...order row, items: [order_item rows] }]   newest first, capped
//   saved:<userId>     [saved_sandwiches rows]                        newest first, capped
//
// Writes are read-modify-write without compare-and-swap: fine for a demo (one user acts on
// their own documents); concurrent writes to the same document are last-writer-wins.

export const PERSONAS_KEY = 'users:personas';
export const userKey = (id) => `user:${id}`;
export const ordersKey = (userId) => `orders:${userId}`;
export const savedKey = (userId) => `saved:${userId}`;

export const MAX_ORDERS_PER_USER = 50;
export const MAX_SAVED_PER_USER = 50;

/** SQLite `datetime('now')` format, for parity with D1 rows. @param {Date} [d] */
export function sqlDate(d = new Date()) {
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

async function readJson(kv, key, fallback) {
  const raw = await kv.get(key);
  if (raw == null) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(kv, key, value) {
  return kv.put(key, JSON.stringify(value));
}

/** Normalize a cart line ({ name, unitPriceCents, qty, build? }) or an order_items row. */
export function toOrderItem(item) {
  const build = item.build ?? null;
  return {
    id: item.id ? String(item.id) : crypto.randomUUID(),
    kind: item.kind === 'custom' || build ? 'custom' : 'menu',
    label: String(item.label ?? item.name ?? ''),
    unit_price_cents: Number(item.unit_price_cents ?? item.unitPriceCents ?? 0),
    qty: Number(item.qty ?? 1),
    build_json: build ? JSON.stringify(build) : (item.build_json ?? null),
  };
}

/**
 * @param {import('./index.js').PlatformKv} kv
 * @returns {import('./index.js').PlatformDb}
 */
export function createKvDocumentDb(kv) {
  return {
    async getUserById(id) {
      if (!id) return null;
      return readJson(kv, userKey(id), null);
    },

    async getPersonas() {
      const ids = await readJson(kv, PERSONAS_KEY, []);
      const users = await Promise.all([...ids].sort().map((id) => readJson(kv, userKey(id), null)));
      return users
        .filter((u) => u && u.is_demo)
        .map(({
          id, name, avatar_initials: avatarInitials, loyalty_stamps: loyaltyStamps,
        }) => ({
          id, name, avatar_initials: avatarInitials, loyalty_stamps: loyaltyStamps,
        }));
    },

    async addLoyaltyStamps(userId, count = 1) {
      const user = await readJson(kv, userKey(userId), null);
      if (!user) throw new Error(`Unknown user: ${userId}`);
      user.loyalty_stamps = (Number(user.loyalty_stamps) || 0) + count;
      await writeJson(kv, userKey(userId), user);
      return user.loyalty_stamps;
    },

    async placeOrder(userId, {
      pickupTime = '', subtotalCents = 0, items = [], status = 'placed',
    } = {}) {
      const order = {
        id: crypto.randomUUID(),
        user_id: userId,
        status,
        pickup_time: pickupTime,
        subtotal_cents: subtotalCents,
        created_at: sqlDate(),
        items: items.map(toOrderItem),
      };
      const orders = await readJson(kv, ordersKey(userId), []);
      await writeJson(kv, ordersKey(userId), [order, ...orders].slice(0, MAX_ORDERS_PER_USER));
      return order;
    },

    async listOrders(userId) {
      return readJson(kv, ordersKey(userId), []);
    },

    async saveSandwich(userId, { name, build }) {
      const saved = {
        id: crypto.randomUUID(),
        user_id: userId,
        name: String(name),
        build_json: JSON.stringify(build ?? {}),
        created_at: sqlDate(),
      };
      const list = await readJson(kv, savedKey(userId), []);
      await writeJson(kv, savedKey(userId), [saved, ...list].slice(0, MAX_SAVED_PER_USER));
      return saved;
    },

    async listSavedSandwiches(userId) {
      return readJson(kv, savedKey(userId), []);
    },
  };
}
