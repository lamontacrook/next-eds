// Spike adapter: records Next 16.2 Adapter API outputs so the compute build can bundle them.
const fs = require('node:fs');
const path = require('node:path');

/** @type {import('next').NextAdapter} */
module.exports = {
  name: 'fastly-spike',
  onBuildComplete(ctx) {
    const strip = (o) => ({ ...o, assets: Object.keys(o.assets || {}).length });
    const summary = {
      nextVersion: ctx.nextVersion,
      buildId: ctx.buildId,
      distDir: ctx.distDir,
      routing: ctx.routing,
      outputs: {
        middleware: ctx.outputs.middleware && strip(ctx.outputs.middleware),
        appPages: ctx.outputs.appPages.map(strip),
        appRoutes: ctx.outputs.appRoutes.map(strip),
        prerenders: ctx.outputs.prerenders.map((p) => ({ id: p.id, pathname: p.pathname })),
        staticFiles: ctx.outputs.staticFiles.map((s) => ({ pathname: s.pathname, filePath: s.filePath })),
      },
    };
    fs.mkdirSync(path.join(ctx.projectDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(ctx.projectDir, 'dist/adapter-outputs.json'), JSON.stringify(summary, null, 2));
  },
};
