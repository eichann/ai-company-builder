// What the app does when the person signs out, or another one signs in over a sign-in that ended: every part made in main.ts
// says there what it stops, closes or forgets, and `run` does it all. A part that could and does not is found by
// tests/sign-out-parts.test.ts.

import { logError } from '../app-log'

/**
 * Where the order means something, it is one of these, in this order: what still works for the person stops before anything
 * it uses goes; then no company folder is reachable and nobody is the one signed in here; then each part forgets what it
 * kept of them, in the order the parts were made (they do not wait on each other).
 */
const STAGES = ['stopWork', 'closeFolders', 'forget'] as const
type Stage = (typeof STAGES)[number]

export type OnSignOut = Readonly<Record<Stage, (clean: () => void) => void>>

export function createSignOut(): { on: OnSignOut; run: () => void } {
  const cleanUps: Record<Stage, Array<() => void>> = { stopWork: [], closeFolders: [], forget: [] }
  return {
    on: {
      stopWork: clean => { cleanUps.stopWork.push(clean) },
      closeFolders: clean => { cleanUps.closeFolders.push(clean) },
      forget: clean => { cleanUps.forget.push(clean) },
    },
    /** One that fails never leaves the others' things to the next person. */
    run() {
      for (const stage of STAGES) {
        for (const clean of cleanUps[stage]) {
          try { clean() } catch (error) { logError('sign-out', 'a clean-up failed', error) }
        }
      }
    },
  }
}
