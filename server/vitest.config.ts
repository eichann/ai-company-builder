import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    // Many cases build a whole company in SQLite first; on a busy CI runner that alone passed vitest's 5s default
    // (12/20-21: type-migration, record-audiences — unrelated PRs blocked). A real hang still fails, at 30s.
    testTimeout: 30_000,
  },
})
