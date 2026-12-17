import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { chatsaltMockApiPlugin } from './webui/mock-api.ts';

import { fileURLToPath, URL } from 'node:url';

export default defineConfig(({ mode }) => {
  const isMock = mode === 'mock';

  return {
    root: 'webui',
    base: '/webui/chatsalt/',
    plugins: [react(), tailwindcss(), ...(isMock ? [chatsaltMockApiPlugin()] : [])],
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./webui/src', import.meta.url)),
      },
    },
    build: {
      outDir: '../dist/webui',
      emptyOutDir: true,
    },
    server: isMock
      ? undefined
      : {
          proxy: {
            '/webui/chatsalt/api': 'http://127.0.0.1:4649',
          },
        },
  };
});
