import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const aliasPath = (subpath: string): string =>
  decodeURIComponent(new URL(`./src/${subpath}`, import.meta.url).pathname);

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  resolve: {
    alias: {
      '@core': aliasPath('core'),
      '@storage': aliasPath('storage'),
      '@auth': aliasPath('auth'),
      '@editor': aliasPath('editor'),
      '@library': aliasPath('library'),
      '@settings': aliasPath('settings'),
      '@ui': aliasPath('ui'),
    },
  },
});
