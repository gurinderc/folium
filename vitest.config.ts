import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

const aliasPath = (subpath: string): string =>
  decodeURIComponent(new URL(`./src/${subpath}`, import.meta.url).pathname);

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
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
