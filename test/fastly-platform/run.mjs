#!/usr/bin/env node
// Fastly platform acceptance test (T2.2): runs test/platform/contract.mjs inside Fastly Compute
// (`fastly compute serve` / Viceroy) against real KV / Config / Secret [local_server] stores,
// and checks the purge request against a mock api.fastly.com.
//
//   (cd test/fastly-platform && npm install)   # once
//   npm run test:platform:fastly

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSeedEntries } from '../../lib/platform/seed.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const SERVE = 'http://127.0.0.1:7676/';
const TIMEOUT_MS = Number(process.env.FASTLY_SERVE_TIMEOUT_MS || 300_000);

const fail = (msg) => {
  console.error(`FAIL ${msg}`);
  process.exitCode = 1;
};

// 1. Fresh seed for the local KV store.
await writeFile(
  join(root, 'fastly/local/app_kv.json'),
  `${JSON.stringify(buildSeedEntries({ flags: { loyalty: true } }), null, 2)}\n`,
);

// 2. Mock purge API (the `fastly_api` backend in fastly.toml).
const purges = [];
const mock = createServer((req, res) => {
  purges.push({ method: req.method, url: req.url, headers: req.headers });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{"status":"ok"}');
});
await new Promise((resolve) => { mock.listen(7677, '127.0.0.1', resolve); });

// 3. Build + serve under Viceroy.
const serve = spawn('fastly', ['compute', 'serve', '--addr', '127.0.0.1:7676', '--non-interactive'], {
  cwd: here, stdio: ['ignore', 'inherit', 'inherit'], detached: true,
});
let exited = false;
serve.on('exit', () => { exited = true; });

const stop = () => {
  try { process.kill(-serve.pid, 'SIGTERM'); } catch { /* already gone */ }
  mock.close();
};

try {
  const deadline = Date.now() + TIMEOUT_MS;
  let body;
  while (!body) {
    if (exited) throw new Error('fastly compute serve exited before becoming ready');
    if (Date.now() > deadline) throw new Error(`timed out after ${TIMEOUT_MS}ms waiting for ${SERVE}`);
    try {
      // eslint-disable-next-line no-await-in-loop
      const res = await fetch(SERVE);
      // eslint-disable-next-line no-await-in-loop
      body = await res.json();
    } catch {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => { setTimeout(r, 1000); });
    }
  }

  if (body.error) throw new Error(`compute handler error: ${body.error}`);
  console.log(`\nplatform: ${body.platform}`);
  body.results.forEach((r) => {
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok ? '' : `\n     ${r.error}`}`);
    if (!r.ok) process.exitCode = 1;
  });
  if (body.platform !== 'fastly') fail(`expected platform "fastly", got "${body.platform}"`);

  const purge = purges.find((p) => p.url === '/service/local-test-service/purge');
  if (!purge) fail(`no purge request reached the mock (saw ${JSON.stringify(purges.map((p) => p.url))})`);
  else {
    if (purge.method !== 'POST') fail(`purge method ${purge.method}`);
    if (purge.headers['surrogate-key'] !== 'page-index catalog') fail(`Surrogate-Key "${purge.headers['surrogate-key']}"`);
    if (purge.headers['fastly-key'] !== 'local-test-purge-token') fail('Fastly-Key not taken from the secret store');
    if (purge.headers['fastly-soft-purge'] !== '1') fail('expected a soft purge');
    if (!process.exitCode) console.log('ok   purge request shape (mock api.fastly.com)');
  }
} catch (err) {
  fail(err.message);
} finally {
  stop();
}

console.log(process.exitCode ? '\nFastly platform test FAILED' : '\nFastly platform test passed');
