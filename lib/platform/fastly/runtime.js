import { createFastlyPlatform } from './index.js';

// Fallback auto-wiring used by getPlatform() when it detects the Fastly runtime but nothing was
// registered. `fastly:*` are runtime builtins: the specifier is passed through a variable and
// marked ignored so Next's bundlers (webpack/Turbopack) never try to resolve them. Preferred
// wiring is static imports + registerPlatform() in the compute entry (see ./index.js).

const importRuntime = (specifier) => import(/* webpackIgnore: true */ /* turbopackIgnore: true */ specifier);

export async function loadFastlyPlatform(options = {}) {
  const [kvMod, configMod, secretMod, envMod] = await Promise.all(
    ['fastly:kv-store', 'fastly:config-store', 'fastly:secret-store', 'fastly:env'].map(importRuntime),
  );
  return createFastlyPlatform({
    KVStore: kvMod.KVStore,
    ConfigStore: configMod.ConfigStore,
    SecretStore: secretMod.SecretStore,
    env: { FASTLY_SERVICE_ID: envMod.env('FASTLY_SERVICE_ID') },
    ...options,
  });
}
