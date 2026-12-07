import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/** @type {import('next').NextConfig} */
export default {
  adapterPath: require.resolve('./adapter.cjs'),
  output: 'standalone',
};
