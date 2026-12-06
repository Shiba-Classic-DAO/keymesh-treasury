import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: [],
    exclude: ['node_modules/', 'src_backup/', '**/*.config.*', '**/*.d.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      exclude: ['node_modules/', 'src_backup/', '**/*.config.*', '**/*.d.ts'],
    },
  },
});
