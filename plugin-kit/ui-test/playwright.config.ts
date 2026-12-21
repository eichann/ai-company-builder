/**
 * `acb-kit test-ui`: the kit's smoke test of every screen, plus the plugin repository's own specs when
 * `--specs <dir>` is given (ACB_KIT_SPECS), and the demo's script when there is one (ACB_KIT_DEMO). Chromium only: the app's frame is Chromium (Electron).
 */
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, devices } from '@playwright/test'
import { enterRun } from './run-depth'

enterRun(process.env, process.pid, process.ppid)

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
    // Never self/: a test there runs this project, and would run itself without end.
    ...(process.env.ACB_KIT_SHOTS ? [{ name: 'shots', testDir: here, testMatch: 'shots.spec.ts', testIgnore: '**/self/**' }] : []),
    // The demo's script (acb-kit test-ui finds demo/script.yaml), played in the exported HTML.
    ...(process.env.ACB_KIT_DEMO ? [{ name: 'demo', testDir: here, testMatch: 'demo.spec.ts' }] : []),
  ],
})
