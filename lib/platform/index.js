// Platform abstraction: the only place that knows which runtime the app is on. Everything else
// (lib/session.js, lib/cart.js, lib/flags.js, lib/db.js, app/api/**) goes through getPlatform().
// See docs/architecture/fastly-platform.md.
//
// Resolution order:
//   1. a platform registered with registerPlatform() — the Fastly compute entry should do this
//      with createFastlyPlatform() from ./fastly/index.js and its own `fastly:*` imports;
//   2. Fastly runtime detected (global `fastly`, or NEXT_EDS_PLATFORM=fastly) → ./fastly/runtime.js;
//   3. otherwise Cloudflare via @opennextjs/cloudflare (removed with T4.2).

/**
 * @typedef {object} PlatformKv
 * @property {(key: string) => Promise<string|null>} get
 * @property {(key: string, value: string, opts?: { ttlSeconds?: number }) => Promise<void>} put
 * @property {(key: string) => Promise<void>} delete
 */

/**
 * @typedef {object} PlatformDb
 * @property {(id: string) => Promise<object|null>} getUserById
 * @property {() => Promise<object[]>} getPersonas
 * @property {(userId: string, count?: number) => Promise<number>} addLoyaltyStamps
 * @property {(userId: string, order: { pickupTime?: string, subtotalCents?: number,
 *   items?: object[], status?: string }) => Promise<object>} placeOrder
 * @property {(userId: string) => Promise<object[]>} listOrders newest first, items embedded
 * @property {(userId: string, s: { name: string, build: object }) => Promise<object>} saveSandwich
 * @property {(userId: string) => Promise<object[]>} listSavedSandwiches newest first
 */

/**
 * @typedef {object} Platform
 * @property {string} name
 * @property {PlatformKv} kv
 * @property {PlatformDb} db
 * @property {{ get(name: string): Promise<string|undefined> }} config
 * @property {{ get(name: string): Promise<string|undefined> }} secrets
 * @property {(keys: string[]) => Promise<object>} purge edge purge by surrogate key
 */

const PLATFORM = Symbol.for('next-eds.platform');
let pending;

/** @param {Platform} platform */
export function registerPlatform(platform) {
  globalThis[PLATFORM] = platform;
}

export function isFastlyRuntime() {
  if (typeof globalThis.fastly === 'object' && globalThis.fastly) return true;
  return typeof process !== 'undefined' && process.env?.NEXT_EDS_PLATFORM === 'fastly';
}

/** @returns {Promise<Platform>} */
export async function getPlatform() {
  if (globalThis[PLATFORM]) return globalThis[PLATFORM];
  if (!pending) {
    pending = (async () => {
      const platform = isFastlyRuntime()
        ? await (await import('./fastly/runtime.js')).loadFastlyPlatform()
        : (await import('./cloudflare/index.js')).createCloudflarePlatform();
      globalThis[PLATFORM] = platform;
      return platform;
    })().catch((err) => {
      pending = undefined;
      throw err;
    });
  }
  return pending;
}
