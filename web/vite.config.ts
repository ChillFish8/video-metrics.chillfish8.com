/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [svelte(), tailwindcss()],
  resolve: {
    // Required so Vitest resolves Svelte 5 to its client runtime instead of index-server.js.
    conditions: process.env.VITEST ? ['browser'] : undefined,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 30_000,
  },
});
