/// <reference types="@fastly/js-compute" />
import { KVStore } from 'fastly:kv-store';
import { ConfigStore } from 'fastly:config-store';
import { SecretStore } from 'fastly:secret-store';
import { env } from 'fastly:env';
import { createFastlyPlatform } from '../../../lib/platform/fastly/index.js';
import { getPlatform, registerPlatform } from '../../../lib/platform/index.js';
import { runPlatformContract } from '../../platform/contract.mjs';

// Same wiring the production compute entry uses: static `fastly:*` imports + registerPlatform().
async function handle() {
  registerPlatform(createFastlyPlatform({
    KVStore, ConfigStore, SecretStore, env: { FASTLY_SERVICE_ID: env('FASTLY_SERVICE_ID') },
  }));
  const platform = await getPlatform();
  const results = await runPlatformContract(platform);
  return new Response(JSON.stringify({ platform: platform.name, results }), {
    headers: { 'content-type': 'application/json' },
  });
}

addEventListener('fetch', (event) => event.respondWith(handle().catch((err) => new Response(
  JSON.stringify({ error: String(err?.stack || err) }),
  { status: 500, headers: { 'content-type': 'application/json' } },
))));
