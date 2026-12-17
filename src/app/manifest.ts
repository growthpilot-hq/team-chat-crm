import type { MetadataRoute } from 'next';

// Team Chat on a phone's home screen.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Team Chat',
    short_name: 'Team Chat',
    description: 'Team inbox for customer chats',
    id: '/inbox',
    start_url: '/inbox',
    display: 'standalone',
    background_color: '#020617',
    theme_color: '#020617',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
