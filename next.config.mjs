import { PHASE_DEVELOPMENT_SERVER } from 'next/constants.js';

// D1 = B: the app is a static export (`out/`) served by Fastly Compute (compute-js/), which also
// owns the dynamic surface (/api/*, the /account guard, cache headers). See
// docs/architecture/fastly-compute.md.
//
// `next dev` has no /api of its own; it proxies /api/* to `npm run fastly:serve`
// (FASTLY_DEV_API, default http://127.0.0.1:7676) so sign-in/cart/order work locally.
export default function nextConfig(phase) {
  /** @type {import('next').NextConfig} */
  const config = {
    output: 'export',
    // The Next app is rooted at the repo root, so the colocated React blocks in /blocks are
    // naturally in compilation scope — no root overrides needed.
    // EDS optimizes images on its own delivery origin; the app renders the EDS <picture>
    // markup as-is, so no remote image config is required.
  };
  if (phase === PHASE_DEVELOPMENT_SERVER) {
    const api = (process.env.FASTLY_DEV_API || 'http://127.0.0.1:7676').replace(/\/+$/, '');
    delete config.output;
    config.rewrites = async () => [{ source: '/api/:path*', destination: `${api}/api/:path*` }];
  }
  return config;
}
