/**
 * The sample company's 「きょう」 (`today` in `<id>.sample.json`): the day its records are stamped with and the day its
 * screens see, in the preview, the screen tests and the demo — so 「今月」 stays the month the sample was written for.
 * Absent: the real day. A test company's server has its own clock.
 */

/** Ten in the morning of that day, where the screens are opened (a screen's own 「きょう」 is that place's too). */
const openedAt = (today: string) => {
  const [y, m, d] = today.split('-').map(Number)
  return new Date(y, m - 1, d, 10)
}

export function todayProblem(today: unknown): string | null {
  if (today === undefined) return null
  const ok = typeof today === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(today) && new Date(`${today}T00:00:00Z`).toJSON()?.slice(0, 10) === today
  return ok ? null : `today「${String(today)}」は、ある日付を YYYY-MM-DD で書いてください（例: 2026-12-10）`
}

/** The clock of the sample company in memory: it stands still, so nothing it stamps is ever later than a screen's now. */
export const sampleNow = (today: string | undefined): string => (today ? openedAt(today) : new Date()).toISOString()

/**
 * Put before a screen's own scripts: its `Date` starts at that day and goes on. What is given a time (`new Date(x)`)
 * is as ever. `still`: it stays at that moment, so that the same screen is the same picture. `Intl` formatting with no date given still tells the real one.
 */
export const clockScript = (today: string, still = false): string => {
  const [y, m, d] = today.split('-').map(Number)
  return `(() => {
  const Real = Date
  const ahead = new Real(${y}, ${m - 1}, ${d}, 10).getTime() - Real.now()
  const now = () => ${still ? `new Real(${y}, ${m - 1}, ${d}, 10).getTime()` : 'Real.now() + ahead'}
  const Sample = new Proxy(Real, {
    construct: (t, args, target) => Reflect.construct(t, args.length ? args : [now()], target),
    apply: () => new Real(now()).toString(),
    get: (t, key) => (key === 'now' ? now : Reflect.get(t, key)),
  })
  Real.prototype.constructor = Sample
  globalThis.Date = Sample
})()`
}
