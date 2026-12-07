// Spike: turn Next 16 edge-runtime outputs (.next/server/middleware-manifest.json) into one
// @fastly/js-compute entry. Each edge function gets its own global (TURBOPACK/_ENTRIES are
// per-function in Next's own sandbox), chained to the real global via the prototype.
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const next = path.join(root, '.next');
const manifest = JSON.parse(fs.readFileSync(path.join(next, 'server/middleware-manifest.json'), 'utf8'));
const outputs = JSON.parse(fs.readFileSync(path.join(root, 'dist/adapter-outputs.json'), 'utf8'));

// SPIKE_DEBUG=1 patches Next's swallowed app-render 500 path to log the real error.
const DEBUG_RENDER_ERRORS = process.env.SPIKE_DEBUG === '1';
const fns = [];
const add = (kind, name, def, entryKey) => {
  const body = def.files
    .map((f) => `// ${f}\n${fs.readFileSync(path.join(next, f), 'utf8').replace(/\/\/# sourceMappingURL=.*$/gm, '').replace('else m||(d.statusCode=500', DEBUG_RENDER_ERRORS ? "else (console.log('[spike-render-err]', String(r), r && r.stack), m)||(d.statusCode=500" : 'else m||(d.statusCode=500')}`)
    .join('\n;\n');
  fns.push({ kind, name, entryKey, env: def.env, matchers: def.matchers, body });
};
for (const [name, def] of Object.entries(manifest.middleware)) add('middleware', name, def, outputs.outputs.middleware.edgeRuntime.entryKey);
for (const [name, def] of Object.entries(manifest.functions)) add('function', name, def, `middleware_${def.name}`);

const routes = [...outputs.outputs.appPages, ...outputs.outputs.appRoutes]
  .filter((o) => o.runtime === 'edge')
  .map((o) => ({ pathname: o.pathname, entryKey: o.edgeRuntime.entryKey }));
const nodeOnly = [...outputs.outputs.appPages, ...outputs.outputs.appRoutes]
  .filter((o) => o.runtime !== 'edge')
  .map((o) => o.pathname);

const fnSource = fns.map((fn) => `
registerFunction(${JSON.stringify(fn.entryKey)}, ${JSON.stringify(fn.env)}, function (globalThis, self, require, process, _ENTRIES) {
${fn.body}
});`).join('\n');

fs.mkdirSync(path.join(root, 'fastly/gen'), { recursive: true });
fs.writeFileSync(path.join(root, 'fastly/gen/functions.js'), `import { registerFunction } from '../src/runtime.js';\n${fnSource}\n`);
fs.writeFileSync(path.join(root, 'fastly/gen/routes.json'), JSON.stringify({
  middleware: fns.find((f) => f.kind === 'middleware')?.matchers ?? [],
  middlewareEntry: fns.find((f) => f.kind === 'middleware')?.entryKey,
  routes,
  nodeOnly,
}, null, 2));

await build({
  entryPoints: [path.join(root, 'fastly/src/index.js')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  external: ['fastly:*'],
  outfile: path.join(root, 'fastly/dist/index.js'),
  logLevel: 'warning',
});
const size = fs.statSync(path.join(root, 'fastly/dist/index.js')).size;
console.log(`bundled ${fns.length} edge functions, ${routes.length} routes, JS ${(size / 1024).toFixed(0)} KiB; node-runtime outputs skipped: ${nodeOnly.join(', ')}`);
