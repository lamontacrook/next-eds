import { createKvDocumentDb } from '../kv-db.js';
import { createFastlyPurger } from '../purge.js';

// Fastly Compute platform. Pure: takes the `fastly:*` store classes as arguments so it can be
// bundled anywhere and unit-tested with fakes. The compute entry wires it up:
//
//   import { KVStore } from 'fastly:kv-store';
//   import { ConfigStore } from 'fastly:config-store';
//   import { SecretStore } from 'fastly:secret-store';
//   import { env } from 'fastly:env';
//   import { registerPlatform } from '<repo>/lib/platform/index.js';
//   import { createFastlyPlatform } from '<repo>/lib/platform/fastly/index.js';
//   registerPlatform(createFastlyPlatform({
//     KVStore, ConfigStore, SecretStore, env: { FASTLY_SERVICE_ID: env('FASTLY_SERVICE_ID') },
//   }));
//
// Store and backend names are shared with the service config (T0.3) and fastly.toml
// [local_server] — see docs/architecture/fastly-platform.md.

export const FASTLY_STORE_NAMES = Object.freeze({
  kv: 'app_kv',
  config: 'app_config',
  secrets: 'app_secrets',
});

// Named backend for https://api.fastly.com (purge API). Must exist on the service.
export const FASTLY_API_BACKEND = 'fastly_api';

/**
 * @param {{
 *   KVStore: new (name: string) => any,
 *   ConfigStore: new (name: string) => any,
 *   SecretStore: new (name: string) => any,
 *   env?: Record<string, string|undefined>,   // fallback for config/secrets
 *   fetchImpl?: typeof fetch,
 *   names?: { kv: string, config: string, secrets: string },
 *   purgeBackend?: string|null,
 * }} deps
 * @returns {import('../index.js').Platform}
 */
export function createFastlyPlatform({
  KVStore, ConfigStore, SecretStore, env = {}, fetchImpl,
  names = FASTLY_STORE_NAMES, purgeBackend = FASTLY_API_BACKEND,
}) {
  // Opened lazily: store handles can only be created while handling a request.
  let kvStore;
  let configStore;
  let secretStore;
  const kvHandle = () => {
    kvStore = kvStore || new KVStore(names.kv);
    return kvStore;
  };

  const kv = {
    async get(key) {
      const entry = await kvHandle().get(key);
      return entry ? entry.text() : null;
    },
    async put(key, value, { ttlSeconds } = {}) {
      if (ttlSeconds) await kvHandle().put(key, value, { ttl: ttlSeconds });
      else await kvHandle().put(key, value);
    },
    async delete(key) {
      await kvHandle().delete(key);
    },
  };

  const config = {
    async get(name) {
      try {
        configStore = configStore || new ConfigStore(names.config);
        const value = configStore.get(name);
        if (value != null) return value;
      } catch {
        // store not linked / invalid key → fall back to env
      }
      return env[name] ?? undefined;
    },
  };

  const secrets = {
    async get(name) {
      try {
        secretStore = secretStore || new SecretStore(names.secrets);
        const entry = await secretStore.get(name);
        if (entry) return entry.plaintext();
      } catch {
        // store not linked / invalid key → fall back to env
      }
      return env[name] ?? undefined;
    },
  };

  return {
    name: 'fastly',
    kv,
    db: createKvDocumentDb(kv),
    config,
    secrets,
    purge: createFastlyPurger({
      getServiceId: () => config.get('FASTLY_SERVICE_ID'),
      getToken: () => secrets.get('FASTLY_PURGE_TOKEN'),
      fetchImpl,
      backend: purgeBackend || undefined,
    }),
  };
}
