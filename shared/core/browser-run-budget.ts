/**
 * How far and how long the operator AI may go in one run of 「ブラウザ操作」, and how long a write run's frames live
 * (agent-browser.md "Room for a Skill run"; knows no site). **The one copy of these times**: the server holds its lock and
 * ends its rows by them, the app's operator loop stops by them, and `browser-run-budget.test.ts` checks that they agree.
 *
 * - **Past `free`, only while the screen goes on** (owner 2027-01-01: long lists and forms were cut off): `free` is what a run
 *   has whatever the page does; past either of it the app goes on, up to `steps` and `operateMs`, only while a look shows a
 *   screen not seen before (`browserRunStalled`). So a run that stands still or goes round ends, and the ceilings end one
 *   whose page changes without end. The server holds the ceilings; only the app sees the page.
 * - **A budget** is per operator run (one `POST /browser-runs`): at most `steps` of the operator's answers (each one
 *   `continue` on the server), the app stops operating `operateMs` after the run started, and the server holds the
 *   domain's lock for at most `runMs` from the start (the lease still ends a silent run sooner). `runMs` leaves the app
 *   room after `operateMs` for a write on its way (≤ 45 s), giving the window back and its `finish`.
 * - **Which budget** (`browserRunBudgetFor`, asked by the server only, at the start, from its own rows — never the app's
 *   word): `skill` only for a run naming its member's frames run that was built from an approved company Skill's
 *   declaration and is already `open` (approved on the card, or a pre-approved version) — the work of a Skill run — or
 *   from the member's own Skill draft (`draft`: a real run, approved on the card; owner decision 2026-12-23), the same work.
 *   Its preview (a write run naming that frames run while it still waits for approval) gets `skill_preview` — an
 *   allowance of its own, so the preview never takes the work's. Everything else — reading (`browser_browse`), an ad-hoc
 *   plan's preview and work — is `standard`, as before.
 *   **Once per frames run**: a later write run naming the same open Skill frames run is refused (the server's check and a
 *   partial unique index): a frames run's work is one operator run (`skill_preview` is not counted as it).
 * - **Never past the frames run** (`browserRunWindow`): a run naming a frames run ends no later than that frames run does
 *   (a waiting one at its card's time, an open one at its hour), and the app operates only until `runMs - operateMs`
 *   before that end. With less than `BROWSER_RUN_MIN_OPERATE_MS` left the server refuses to start it
 *   (`BROWSER_RUN_TOO_LATE`; the consultation AI hears 時間切れ, nothing is written).
 * - **A frames run's times**: a run waiting for the card ends `approve` after it was made (`approveSkill` for a Skill's,
 *   made before its preview: the preview's `skill_preview` budget, then the card's 10 minutes); any run ends `run` after
 *   it was made. A Skill run whose work starts at once after an approval at the card's last moment still has its whole
 *   budget (`approveSkill` + the skill budget's `runMs` < `run`); one that starts later gets what is left (above).
 */

export interface BrowserRunBudget {
  /** The operator's answers (one `continue` each) in one run. */
  steps: number
  /** The app operates this long after the run started, at most. */
  operateMs: number
  /** The server holds the domain this long after the run started, at most, renewed or not. */
  runMs: number
  /** Up to these the app goes on whether or not the screen moved. */
  free: Readonly<{ steps: number; operateMs: number }>
}

/** Looks in a row, each of a screen already seen in the run, that end one past its `free` part. */
export const BROWSER_RUN_STALE_LOOKS = 6

/** Whether a run past its `free` part has stopped getting anywhere: `step` is the one about to be asked, `ranMs` since its start. */
export const browserRunStalled = (budget: Readonly<BrowserRunBudget>, at: { step: number; ranMs: number; staleLooks: number }): boolean =>
  (at.step > budget.free.steps || at.ranMs > budget.free.operateMs) && at.staleLooks >= BROWSER_RUN_STALE_LOOKS

export const BROWSER_RUN_BUDGETS: Readonly<Record<'standard' | 'skill' | 'skill_preview', Readonly<BrowserRunBudget>>> = Object.freeze({
  standard: Object.freeze({ steps: 60, operateMs: 12 * 60_000, runMs: 13 * 60_000, free: Object.freeze({ steps: 20, operateMs: 5 * 60_000 }) }),
  /** No longer than this: it must end within its frames run (`BROWSER_FRAME_RUN_TIMES`). */
  skill: Object.freeze({ steps: 60, operateMs: 15 * 60_000, runMs: 17 * 60_000, free: Object.freeze({ steps: 60, operateMs: 15 * 60_000 }) }),
  /** The preview of an approved company Skill's run (owner 2026-11-27: a heavy site's preview ran out of 20 steps). */
  skill_preview: Object.freeze({ steps: 60, operateMs: 10 * 60_000, runMs: 11 * 60_000, free: Object.freeze({ steps: 40, operateMs: 10 * 60_000 }) }),
})
export type BrowserRunBudgetName = keyof typeof BROWSER_RUN_BUDGETS
export const BROWSER_RUN_BUDGET_NAMES: readonly BrowserRunBudgetName[] = ['standard', 'skill', 'skill_preview']
export const isBrowserRunBudgetName = (v: unknown): v is BrowserRunBudgetName => (BROWSER_RUN_BUDGET_NAMES as readonly unknown[]).includes(v)

/** A budget by the name the server answered; anything else (an older server sends none) is `standard`. */
export const browserRunBudget = (name: unknown): Readonly<BrowserRunBudget> => BROWSER_RUN_BUDGETS[isBrowserRunBudgetName(name) ? name : 'standard']

/**
 * What the app may use of a run the server started: its budget's ceilings, never past what the server said. A server that
 * says no `steps` is one from before budgets grew past their free part, and holds the run to that part's steps (and, saying
 * no `operateMs`, to its time): the operator is never told of room the server would refuse.
 */
export function browserRunAllowance(answer: unknown): { budget: Readonly<BrowserRunBudget>; steps: number; operateMs: number } {
  const said = (answer ?? {}) as { budget?: unknown; steps?: unknown; operateMs?: unknown }
  const number = (v: unknown, absent: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : absent)
  const budget = browserRunBudget(said.budget)
  return { budget, steps: Math.min(budget.steps, number(said.steps, budget.free.steps)), operateMs: Math.min(budget.operateMs, number(said.operateMs, budget.free.operateMs)) }
}

/**
 * The one rule: which budget an operator run gets — from whether it is a write task's run and the frames run it names as
 * the server holds it (null: it names none, or none holds the domain for it). Only a write task's run naming an approved
 * company Skill's frames run gets more: `skill` when that frames run is open (its work), `skill_preview` while it still
 * waits for the person's approval (its preview: the frames run is made before it). Everything else is `standard`.
 */
export function browserRunBudgetFor(run: { write: boolean; frameRun: { source: string; state: string; draft?: boolean } | null }): BrowserRunBudgetName {
  // A run of the member's own draft (`draft`) has a Skill's budgets: the same work, made from their own example.
  if (!run.write || run.frameRun === null || (run.frameRun.source !== 'skill' && run.frameRun.draft !== true)) return 'standard'
  return run.frameRun.state === 'open' ? 'skill' : run.frameRun.state === 'waiting' ? 'skill_preview' : 'standard'
}

/** The least operating time a run must have at its start: less → refused (`BROWSER_RUN_TOO_LATE`), never a run of seconds. */
export const BROWSER_RUN_MIN_OPERATE_MS = 60_000

/**
 * At a run's start (`now`): its hard end — the budget's `runMs` from now, never past the end of the frames run it names
 * (`frameEndsAt`, null: none) — and how long the app may operate in it (its budget's `operateMs`, ending the same margin
 * `runMs - operateMs` before that end). Null when less than `BROWSER_RUN_MIN_OPERATE_MS` would be left.
 */
export function browserRunWindow(budget: Readonly<BrowserRunBudget>, now: number, frameEndsAt: number | null): { endsAt: number; operateMs: number } | null {
  const endsAt = Math.min(now + budget.runMs, frameEndsAt ?? Number.POSITIVE_INFINITY)
  const operateMs = Math.min(budget.operateMs, endsAt - now - (budget.runMs - budget.operateMs))
  return operateMs >= BROWSER_RUN_MIN_OPERATE_MS ? { endsAt, operateMs } : null
}

export const BROWSER_FRAME_RUN_TIMES = Object.freeze({
  /** A frames run waiting for the person's approval of its plan ends this long after it was made (an ad-hoc plan's: made after its preview). */
  approve: 10 * 60_000,
  /**
   * A Skill's frames run waiting for approval: made **before** its preview, so its wait holds the preview's whole
   * `skill_preview` budget and then the card's own 10 minutes (`browserFrameApproveMs`).
   */
  approveSkill: 21 * 60_000,
  /** A frames run ends this long after it was made, whatever its state (its unused frames are gone). */
  run: 40 * 60_000,
})

/**
 * How long a frames run of this source waits for the person's approval, from when it was made (the server and the app's
 * card). A Skill's or a draft's run is made before its preview (`fromDraft`: an `adhoc` run from the member's own draft).
 */
export const browserFrameApproveMs = (source: string, fromDraft = false): number =>
  (source === 'skill' || fromDraft ? BROWSER_FRAME_RUN_TIMES.approveSkill : BROWSER_FRAME_RUN_TIMES.approve)
