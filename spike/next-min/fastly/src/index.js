/// <reference types="@fastly/js-compute" />
import '../gen/functions.js';
import routes from '../gen/routes.json';
import { getEntry } from './runtime.js';

const BACKEND_BY_HOST = {
  'main--next-eds--lamontacrook.aem.live': 'eds',
  'da-sc.adobeaem.workers.dev': 'dasc',
};

// Next's code calls plain fetch(url); Fastly needs a named backend for each origin.
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
  const backend = BACKEND_BY_HOST[url.hostname];
  const { cache, next, ...rest } = init;
  const p = realFetch(input, backend ? { ...rest, backend } : rest);
  if (globalThis.__SPIKE_DEBUG) p.then((r) => console.log(`[spike] fetch ${url} -> ${r.status}`), (e) => console.log(`[spike] fetch ${url} failed: ${e}`));
  return p;
};
globalThis.__SPIKE_DEBUG = true;

const middlewareRegexes = routes.middleware.map((m) => new RegExp(m.regexp ?? m.sourceRegex));

addEventListener('fetch', (event) => event.respondWith(handle(event)));

async function handle(event) {
  const t0 = Date.now();
  const request = event.request;
  const url = new URL(request.url);
  const ctx = { waitUntil: (p) => event.waitUntil(Promise.resolve(p)) };
  try {
    let extraHeaders = new Headers();
    if (routes.middlewareEntry && middlewareRegexes.some((r) => r.test(url.pathname))) {
      const mw = await getEntry(routes.middlewareEntry).handler(request, ctx);
      if (!mw.headers.has('x-middleware-next')) return mw;
      for (const [k, v] of mw.headers) if (!k.startsWith('x-middleware-')) extraHeaders.set(k, v);
    }
    const wantsRsc = request.headers.get('rsc') === '1';
    const route = routes.routes.find((r) => r.pathname === (wantsRsc ? `${url.pathname}.rsc` : url.pathname))
      ?? routes.routes.find((r) => r.pathname === url.pathname);
    if (!route) {
      const nodeOnly = routes.nodeOnly.includes(url.pathname === '/' ? '/' : url.pathname);
      return new Response(nodeOnly ? `node-runtime route ${url.pathname} is not runnable on Fastly in this spike\n` : 'not found\n', { status: nodeOnly ? 501 : 404 });
    }
    const res = await getEntry(route.entryKey).handler(request, ctx);
    const out = new Response(res.body, res);
    for (const [k, v] of extraHeaders) out.headers.set(k, v);
    out.headers.set('x-spike-ms', String(Date.now() - t0));
    return out;
  } catch (err) {
    console.error(err?.stack ?? String(err));
    return new Response(`spike error: ${err?.name}: ${err?.message}\n${err?.stack}\ncause: ${err?.cause}\n`, { status: 500 });
  }
}
