// Emitted as a static file by the export build.
export const dynamic = 'force-static';

export default function manifest() {
  return {
    name: 'Stacked',
    short_name: 'Stacked',
    description: 'Build your lunch, brick by brick.',
    start_url: '/',
    display: 'standalone',
    background_color: '#ece8e0',
    theme_color: '#ff7a00',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
