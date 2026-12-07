#!/usr/bin/env node
// Seed the Fastly KV Store (`app_kv`) with the demo personas — the KV port of
// migrations/0002_seed_personas.sql (lib/platform/seed.js).
//
//   node --experimental-detect-module scripts/seed-fastly-kv.mjs --out fastly/local/app_kv.json
//       write a [local_server] kv_stores JSON file for `fastly compute serve` (adds flags)
//   node --experimental-detect-module --env-file=.env scripts/seed-fastly-kv.mjs --apply \
//       [--store app_kv] [--with-flags]
//       upsert the documents into the remote store (needs FASTLY_API_TOKEN). Existing user
//       documents are overwritten (resets stamps/orders); `flags` only with --with-flags.

import { writeFile } from 'node:fs/promises';
import { buildSeedEntries } from '../lib/platform/seed.js';

const API = 'https://api.fastly.com';
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};

async function writeLocal(file) {
  const entries = buildSeedEntries({ flags: { loyalty: true } });
  await writeFile(file, `${JSON.stringify(entries, null, 2)}\n`);
  console.log(`wrote ${Object.keys(entries).length} keys to ${file}`);
}

async function api(path, init = {}) {
  const token = process.env.FASTLY_API_TOKEN;
  if (!token) throw new Error('FASTLY_API_TOKEN is not set (use --env-file=.env)');
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { 'Fastly-Key': token, Accept: 'application/json', ...init.headers },
  });
  if (!res.ok) throw new Error(`${init.method || 'GET'} ${path} → ${res.status} ${await res.text()}`);
  return res;
}

async function findStoreId(name) {
  let cursor = '';
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const body = await (await api(`/resources/stores/kv?limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)).json();
    const hit = (body.data || []).find((s) => s.name === name);
    if (hit) return hit.id || hit.store_id;
    cursor = body.meta?.next_cursor;
    if (!cursor) throw new Error(`KV store "${name}" not found (create it first: T0.3)`);
  }
}

async function applyRemote(storeName, withFlags) {
  const storeId = await findStoreId(storeName);
  const entries = buildSeedEntries({ flags: withFlags ? { loyalty: true } : null });
  for (const [key, value] of Object.entries(entries)) {
    // eslint-disable-next-line no-await-in-loop
    await api(`/resources/stores/kv/${storeId}/keys/${encodeURIComponent(key)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: value,
    });
    console.log(`put ${key}`);
  }
  console.log(`seeded ${Object.keys(entries).length} keys into ${storeName} (${storeId})`);
}

const out = opt('--out');
if (out) {
  await writeLocal(out);
} else if (args.includes('--apply')) {
  await applyRemote(opt('--store', 'app_kv'), args.includes('--with-flags'));
} else {
  console.error('usage: seed-fastly-kv.mjs --out <file> | --apply [--store app_kv] [--with-flags]');
  process.exit(2);
}
