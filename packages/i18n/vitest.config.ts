import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // vitest 3 on a shared CI runner, with every package testing at once, runs CPU-heavy
    // cases past the 5 s default (2026-12-06); 20 s as in apps/operator and apps/web.
    testTimeout: 20_000,
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
