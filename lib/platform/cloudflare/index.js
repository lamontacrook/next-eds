import { getCloudflareContext } from '@opennextjs/cloudflare';
import { createD1Db } from './d1-db.js';

// Cloudflare Workers platform (current prod on nxtjs.page). Kept until the Fastly cutover
// removes it (T4.2). Bindings come from wrangler.jsonc: APP_KV (KV), DB (D1), vars + secrets.
// getCloudflareContext() only resolves inside a request, so every access is lazy.

const env = () => getCloudflareContext().env;

const stringBinding = (name) => {
  const value = env()[name];
  return typeof value === 'string' ? value : undefined;
};

/** @returns {import('../index.js').Platform} */
export function createCloudflarePlatform() {
  return {
    name: 'cloudflare',
    kv: {
      async get(key) {
        return env().APP_KV.get(key);
      },
      async put(key, value, { ttlSeconds } = {}) {
        await env().APP_KV.put(key, value, ttlSeconds ? { expirationTtl: ttlSeconds } : undefined);
      },
      async delete(key) {
        await env().APP_KV.delete(key);
      },
    },
    db: createD1Db(() => env().DB),
    config: { async get(name) { return stringBinding(name); } },
    secrets: { async get(name) { return stringBinding(name); } },
    // Edge purge on Cloudflare is EDS push invalidation by Cache-Tag; the app itself only clears
    // Next's data cache (revalidateTag), as before.
    async purge() {
      return { ok: true, purged: [], skipped: 'cloudflare' };
    },
  };
}
