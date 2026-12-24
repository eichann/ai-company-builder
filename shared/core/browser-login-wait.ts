/**
 * When a member hears outside ACB that a 「ブラウザ操作」 run waits for their sign-in: the app counts the member's time away
 * by it, the server judges the same times again from its own record of the run (services/browser-runs.ts `loginWaits`).
 */
export const BROWSER_LOGIN_WAIT = {
  /** This long without the member before they are told. */
  tellAfterMs: 5 * 60_000,
  /** From the stop: past it the app's card no longer continues the work, so nobody is told. */
  goneAfterMs: 30 * 60_000,
} as const
