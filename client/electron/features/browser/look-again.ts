// A site may show a write only some moments after it took it. What was not seen is looked for again at these times, and then
// it is not known: reading only — nothing here can send, and whoever looks hands in no more than a way to read.

/** When it is looked for again, counted from the first look. */
export const LOOK_AGAIN_AT_MS: readonly number[] = Object.freeze([1_000, 3_000, 10_000, 30_000])
/** A stop, a sign-out or a closed window is noticed this soon while waiting. */
const NOTICE_MS = 250

/**
 * One clock for a run's looks: however many things are looked for, the last look is 30 seconds after the first one. `look`
 * answers whether there is nothing more to wait for; it looks at once, then at each time still to come while `going`.
 */
export function createLookAgain(going: () => boolean, at: readonly number[] = LOOK_AGAIN_AT_MS) {
  let first: number | null = null
  let next = 0
  return async (look: () => Promise<boolean>): Promise<void> => {
    first ??= performance.now()
    if (await look()) return
    while (next < at.length) {
      const due = first + at[next]
      for (let left = due - performance.now(); left > 0; left = due - performance.now()) {
        if (!going()) return
        await new Promise(resolve => setTimeout(resolve, Math.min(left, NOTICE_MS)))
      }
      if (!going()) return
      // Taken before the look: what is looked for next has the times still to come, never this one again.
      next++
      if (await look()) return
    }
  }
}
