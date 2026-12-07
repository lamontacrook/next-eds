/// <reference types="@fastly/js-compute" />
import { ConfigStore } from 'fastly:config-store';

addEventListener('fetch', (event) => event.respondWith(handle(event.request)));

async function probe(backend, path) {
  const started = Date.now();
  try {
    const res = await fetch(`https://${backend}.invalid${path}`, { backend });
    const body = await res.text();
    return { backend, path, status: res.status, bytes: body.length, ms: Date.now() - started };
  } catch (err) {
    return { backend, path, error: String(err), ms: Date.now() - started };
  }
}

async function handle(request) {
  const url = new URL(request.url);
  if (url.pathname !== '/') return new Response('not found', { status: 404 });
  const config = new ConfigStore('app_config');
  const org = config.get('EDS_ORG');
  const site = config.get('EDS_SITE');
  const env = config.get('EDS_ENV');
  const results = await Promise.all([
    probe('eds', '/query-index.json'),
    probe('dasc', `/${env}/${org}/${site}/menu/italian-stack`),
  ]);
  const ok = results.every((r) => r.status && r.status < 500);
  return new Response(JSON.stringify({ hello: 'next-eds on Fastly Compute', ok, results }, null, 2), {
    status: ok ? 200 : 502,
    headers: { 'content-type': 'application/json' },
  });
}
