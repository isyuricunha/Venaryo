import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Compiled copies of the tests ship inside dist/; running both copies
    // forks the fixture twice against shared Mailpit state and flakes.
    exclude: ['**/node_modules/**', 'dist/**'],
  },
});
