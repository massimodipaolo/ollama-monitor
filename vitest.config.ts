import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      // The summary in the terminal, coverage/index.html to browse, coverage/lcov.info for other tools.
      reporter: ['text', 'html', 'lcov'],
      // Also the files no test loads.
      include: ['src/**/*.{ts,tsx}'],
    },
  },
});
