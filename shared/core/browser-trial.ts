/**
 * 事前テスト (design memo 「段14 事前テスト」 12-23): a company Skill's run driven like a real one — the real site, window,
 * operator AI and the person's own login — up to the first write that fits one of its frames, **and never sent**. The
 * server permits nothing in such a run (no permit, no press, no write row: its tables refuse them too); instead it judges
 * that write exactly as a permit would (the frame, the run's promise, the write ledger, the gate, the Skill's approval)
 * and keeps the verdict. One result per run, kept as given.
 *
 * Green (`browserTrialVerified`) means only: this person, on this PC, ran this version of the Skill (its declaration, its
 * folder and its approval) up to the first write that fits a frame, and the server would have permitted it. What a press
 * does next, a later write (one using what the first made), the site's answer and anything a read does are never tried —
 * the result's reader says so. Pure; no site, no value: a result holds codes, numbers and the card's headings only.
 */

/**
 * What a run under test came to:
 * - `would_permit`: the first write that fit a frame would have been permitted (nothing sent);
 * - `would_ask`: it would have been, after the person's 「書いてよい」 on the card (a value outside the run's promise);
 * - `refused`: the server would have refused it (`code` says why: the same codes as a permit's refusal);
 * - `stopped`: the run ended before such a write (`code`: the app's stop or the run's end reason);
 * - `unknown`: the window may have let a write leave (it lost its hold on the page): nothing can be said.
 */
export type BrowserTrialOutcome = 'would_permit' | 'would_ask' | 'refused' | 'stopped' | 'unknown'
export const BROWSER_TRIAL_OUTCOMES: readonly BrowserTrialOutcome[] = ['would_permit', 'would_ask', 'refused', 'stopped', 'unknown']

/**
 * Why the app ended a run under test before any write fit a frame (the end's body): a login it could not get past, no
 * write at all, the run's time, or the window losing its hold on the page (that one is `unknown`, never `stopped`).
 */
/**
 * A draft's test only: `page-not-shown` — kept from a page its author did not show; `other-site` — kept from another site;
 * `site-worker` — not run on a site whose service worker could send later on its own.
 */
export type BrowserTrialStop = 'need-login' | 'no-write' | 'time' | 'window-lost' | 'page-not-shown' | 'other-site' | 'site-worker'
export const BROWSER_TRIAL_STOPS: readonly BrowserTrialStop[] = ['need-login', 'no-write', 'time', 'window-lost', 'page-not-shown', 'other-site', 'site-worker']

/** A run under test's result (the server's row; the card's headings only, never a value). */
export interface BrowserTrialResult {
  runId: string
  /** The Skill by its path (two departments may each have one of a name). */
  skill: string
  declarationHash: string
  files: string
  approvalSeq: number
  userId: string
  deviceId: string | null
  outcome: BrowserTrialOutcome
  /** A refusal's code or the stop's kind; null when it would have been permitted. */
  code: string | null
  /** The frame the write fitted (1-based), null when none was reached. */
  frame: number | null
  /** A `confirm: person` frame's card: the headings it would show (never a value), null for any other frame. */
  card: string[] | null
  at: string
}

/** What a result must match to count for now: the Skill's version and approval in force, and who on which PC. */
export interface BrowserTrialNow {
  skill: string
  declarationHash: string
  files: string
  approvalSeq: number
  userId: string
  deviceId: string | null
}

/**
 * Whether a result is green for now: it would have been permitted, for exactly this Skill version (declaration, folder,
 * approval) and this person on this PC. A result for another version, approval, person or PC — or any other outcome — is not.
 */
export function browserTrialVerified(r: BrowserTrialResult, now: BrowserTrialNow): boolean {
  return r.outcome === 'would_permit' && r.skill === now.skill && r.declarationHash === now.declarationHash && r.files === now.files
    && r.approvalSeq === now.approvalSeq && r.userId === now.userId && r.deviceId === now.deviceId
}

/** The outcome of a stop the app reported (`window-lost`: a write may have left, so nothing can be said). */
export const browserTrialStopOutcome = (stop: BrowserTrialStop): 'stopped' | 'unknown' => (stop === 'window-lost' ? 'unknown' : 'stopped')

/**
 * 送らない試し of a Skill **draft** (design 「送らない試しと何サイトもまたぐ」 12-23 §2): the member's own draft — made from what
 * they showed — run like the real thing up to the first write that fits one of its frames, and never sent, before anyone is
 * asked to make it a company Skill. Its result is judged exactly as a Skill's (`BrowserTrialOutcome`), for that draft at
 * that version: a draft changed since has no result yet (its trial said nothing about the new text).
 */
export interface BrowserDraftTrialResult {
  runId: string
  draftId: string
  /** The draft's version the run read (its `version`: the hash of its name, declaration and steps). */
  draftVersion: string
  userId: string
  deviceId: string | null
  outcome: BrowserTrialOutcome
  /** A refusal's code or the stop's kind; null when it would have been permitted. */
  code: string | null
  /** The frame the write fitted (1-based), null when none was reached. */
  frame: number | null
  /** A `confirm: person` frame's card: the headings it would show (never a value), null for any other frame. */
  card: string[] | null
  at: string
}

/** Whether a draft trial's result speaks for this draft as it is now: the same draft at the same version. */
export const browserDraftTrialFits = (r: Pick<BrowserDraftTrialResult, 'draftId' | 'draftVersion'>, now: { draftId: string; draftVersion: string }): boolean =>
  r.draftId === now.draftId && r.draftVersion === now.draftVersion
