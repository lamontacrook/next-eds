import { sqlDate, toOrderItem } from '../kv-db.js';

// D1 implementation of PlatformDb over migrations/0001_schema.sql. Same return shapes as the KV
// document store (lib/platform/kv-db.js).

/**
 * @param {() => import('@cloudflare/workers-types').D1Database} getDb
 * @returns {import('../index.js').PlatformDb}
 */
export function createD1Db(getDb) {
  return {
    async getUserById(id) {
      return getDb().prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
    },

    async getPersonas() {
      const { results } = await getDb()
        .prepare('SELECT id, name, avatar_initials, loyalty_stamps FROM users WHERE is_demo = 1 ORDER BY id')
        .all();
      return results;
    },

    async addLoyaltyStamps(userId, count = 1) {
      const row = await getDb()
        .prepare('UPDATE users SET loyalty_stamps = loyalty_stamps + ? WHERE id = ? RETURNING loyalty_stamps')
        .bind(count, userId)
        .first();
      if (!row) throw new Error(`Unknown user: ${userId}`);
      return row.loyalty_stamps;
    },

    async placeOrder(userId, {
      pickupTime = '', subtotalCents = 0, items = [], status = 'placed',
    } = {}) {
      const db = getDb();
      const order = {
        id: crypto.randomUUID(),
        user_id: userId,
        status,
        pickup_time: pickupTime,
        subtotal_cents: subtotalCents,
        created_at: sqlDate(),
        items: items.map(toOrderItem),
      };
      await db.batch([
        db.prepare('INSERT INTO orders (id, user_id, status, pickup_time, subtotal_cents, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(order.id, userId, status, pickupTime, subtotalCents, order.created_at),
        ...order.items.map((i) => db
          .prepare('INSERT INTO order_items (id, order_id, kind, label, unit_price_cents, qty, build_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .bind(i.id, order.id, i.kind, i.label, i.unit_price_cents, i.qty, i.build_json)),
      ]);
      return order;
    },

    async listOrders(userId) {
      const db = getDb();
      const { results: orders } = await db
        .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC')
        .bind(userId)
        .all();
      if (!orders.length) return [];
      const { results: items } = await db
        .prepare(`SELECT * FROM order_items WHERE order_id IN (${orders.map(() => '?').join(', ')})`)
        .bind(...orders.map((o) => o.id))
        .all();
      return orders.map((o) => ({
        ...o,
        items: items
          .filter((i) => i.order_id === o.id)
          .map(({ order_id: orderId, ...item }) => item),
      }));
    },

    async saveSandwich(userId, { name, build }) {
      const saved = {
        id: crypto.randomUUID(),
        user_id: userId,
        name: String(name),
        build_json: JSON.stringify(build ?? {}),
        created_at: sqlDate(),
      };
      await getDb()
        .prepare('INSERT INTO saved_sandwiches (id, user_id, name, build_json, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(saved.id, userId, saved.name, saved.build_json, saved.created_at)
        .run();
      return saved;
    },

    async listSavedSandwiches(userId) {
      const { results } = await getDb()
        .prepare('SELECT * FROM saved_sandwiches WHERE user_id = ? ORDER BY created_at DESC')
        .bind(userId)
        .all();
      return results;
    },
  };
}
