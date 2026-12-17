/**
 * `acb-kit test-ui`: the kit's smoke test of every screen, plus the plugin repository's own specs when
 * `--specs <dir>` is given (ACB_KIT_SPECS). Chromium only: the app's frame is Chromium (Electron).
 */
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, devices } from '@playwright/test'

const here = dirname(fileURLToPath(import.meta.url))

const specs = process.env.ACB_KIT_SPECS

export default defineConfig({
  timeout: 30_000,
  retries: 0,
  // Results outside the kit and the plugin repository (a failure's page snapshot may hold sample data).
  outputDir: join(tmpdir(), 'acb-kit-test-results'),
  workers: 1,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: { ...devices['Desktop Chrome'], trace: 'off' },
  projects: [
    { name: 'smoke', testDir: here, testMatch: 'smoke.spec.ts' },
    ...(specs ? [{ name: 'plugin', testDir: specs, testMatch: '**/*.spec.ts' }] : []),
  ],
})
