/**
 * The one door from a test to a real Electron. A real Electron opens real windows, which take the keyboard and the
 * screen from the person at this computer (2026-12-25: a glob over the browser tests did, on a Mac in use), so it starts
 * only on GitHub Actions or when asked for by name. `real-windows.test.ts` keeps every other test file from starting one.
 *
 * A test file that needs one is named `*-electron.test.ts`, passes `{ skip }` to its tests and, in its `before`, returns
 * when `skip` says why. Forgetting that opens no window: `electronPath()` refuses.
 */
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const ASK = 'ACB_REAL_WINDOWS'

/** Why a test must not start a real Electron here; false = it may. */
export function whyNoRealWindow(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | false {
  if (env.GITHUB_ACTIONS !== 'true' && env[ASK] !== '1') {
    return `飛ばしました：本物の窓を開く試験です。動かすには ${ASK}=1 を付けてください（この PC に窓が出ます）`
  }
  if (platform === 'darwin' || platform === 'win32' || (platform === 'linux' && !!env.DISPLAY)) return false
  return 'needs a window (macOS, Windows, or Linux with a display)'
}

export const skip = whyNoRealWindow(process.env, process.platform)

/** The path of Electron's binary, for a test about to start it; refuses where no window may open. */
export function electronPath(): string {
  if (skip) throw new Error(skip)
  // client-tests.mjs reads this: a file of its Mac list that never came here guarded nothing.
  if (process.env.REAL_ELECTRON_STARTS) fs.appendFileSync(process.env.REAL_ELECTRON_STARTS, `${path.basename(process.argv[1])}\n`)
  return createRequire(import.meta.url)('electron') as string
}
