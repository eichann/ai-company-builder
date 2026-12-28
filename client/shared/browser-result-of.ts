/**
 * What the app's own endings of site work are in the shared words (shared/core/browser-result.ts): one write task
 * (`writeResult`), one reading (`readResult`) and one list (`listResult`), for a step, a business plugin or a notice to go on from. One way only:
 * nothing of a run or a list reads these to decide what it does next — its own finer words stay, and stay in charge.
 *
 * What always holds, whatever ended how:
 * - never `done` while anything is not known, was not read back as promised, or was left unsent of what was decided for this
 *   time (what a procedure allows besides, another kind of write or more of one, is nothing left over);
 * - never `failed` or `absent` where anything may be at the site, by this work or before it: trying again would enter it twice.
 *
 * Removing it: this file, and the counts on the list's card (`listCounts`).
 */
import { BROWSER_WAITS, type BrowserResult, type BrowserWait, type ToBrowserResult } from '../../shared/core/browser-result'
import { listCounts, listTableView, type ListStop } from './browser-list'
import { mayBeIn, type ListRun } from './browser-list-run'
import type { SeenUnsure } from './browser-seen-state'
import type { WorkOutcome, WorkStopReason, WorkWrite } from './browser-work-outcome'

const FAILED: BrowserResult = { result: 'failed' }
const UNKNOWN: BrowserResult = { result: 'unknown', wait: 'unknown_write' }
const waitsFor = (wait: BrowserWait): BrowserResult => ({ result: 'person', wait })

/**
 * Each stop where it is sure that nothing was sent. Written out one by one: a new stop does not compile until somebody says
 * what it is. `account-unread`: the app could not tell who is signed in, which asks nobody to sign in. `need-person`: `writeResult` puts the AI's own reason in; `read-back` is only ever said of a write that is in.
 */
export const STOP_RESULTS = {
  'need-login': waitsFor('sign_in'), 'site-window-login': waitsFor('sign_in'), 'other-account': waitsFor('sign_in'), 'account-unread': FAILED,
  'need-person': waitsFor('missing_fact'),
  refused: waitsFor('permission'), 'server-refused': waitsFor('permission'), 'ai-stopped': waitsFor('permission'),
  'earlier-unknown': UNKNOWN, 'earlier-done': { result: 'already' }, 'not-found': { result: 'absent' }, 'read-back': { result: 'partial' },
  blocked: FAILED, 'not-approved': FAILED, 'stop-button': FAILED, network: FAILED, timeout: FAILED, rounds: FAILED, 'window-closed': FAILED, 'context-changed': FAILED, operator: FAILED,
  'steps-unsealed': FAILED, 'steps-too-large': FAILED, 'steps-missing': FAILED, 'steps-changed': FAILED, 'draft-steps-missing': FAILED, 'draft-steps-changed': FAILED,
} as const satisfies Record<WorkStopReason, BrowserResult>

/** What only a person can give, as the AI may name it. A login and a write in doubt are the app's to see. */
const ASKED: readonly BrowserWait[] = BROWSER_WAITS.filter(w => w !== 'sign_in' && w !== 'unknown_write')

const stopResult = (why: WorkStopReason, wait: unknown): BrowserResult => (why === 'need-person' ? waitsFor(ASKED.find(w => w === wait) ?? 'missing_fact') : STOP_RESULTS[why])

export interface WriteEnded {
  outcome: WorkOutcome<WorkWrite>
  /**
   * What was decided to go this time, by its line (`workWriteLine`) and frame: what stood on the card the person pressed, a list's rows.
   * Null: nobody said it in numbers. Then the AI's own word that it is through stands, with nothing it tried left over.
   */
  decided: ReadonlyArray<{ line: string; frame?: number; times: number }> | null
  /** What may go at most (the approved procedure's writes); null: not known. Used up, nothing can be left, whoever says so or not. */
  approved: ReadonlyArray<{ line: string; frame?: number; max: number }> | null
  /** The AI's word for why it needs a person, unread; another word than the four is `missing_fact`. */
  wait?: unknown
}

type WentCount = 'exact' | 'short' | 'over' | 'unclear'

/**
 * The decided sends counted against what went: `short` of one, `over` one anywhere (a frame this time did not name
 * counts as none allowed), `exact` only when neither is so. Where one line is declared apart only by frame, none without
 * a frame is told apart. Entries said twice of one line and frame are one count together.
 */
const wentCount = (done: readonly WorkWrite[], said: ReadonlyArray<{ line: string; frame?: number; times: number }>, declared: ReadonlyArray<{ line: string; frame?: number }> = said): WentCount => {
  if (said.length === 0) return 'unclear'
  const unclear = said.some(s => {
    const same = declared.filter(o => o.line === s.line)
    return same.length > 1 && (s.frame === undefined || same.some(o => o.frame === undefined))
  })
  if (unclear) return 'unclear'
  const groups: Array<{ line: string; frame?: number; times: number; went: number }> = []
  for (const s of said) {
    const group = groups.find(g => g.line === s.line && g.frame === s.frame)
    if (group) group.times += s.times
    else groups.push({ line: s.line, ...(s.frame !== undefined ? { frame: s.frame } : {}), times: s.times, went: 0 })
  }
  let over = false
  for (const w of done) {
    const exact = groups.filter(g => g.line === w.line && g.frame !== undefined && g.frame === w.frame)
    const wholeLine = groups.filter(g => g.line === w.line && g.frame === undefined)
    const group = exact[0] ?? (exact.length === 0 && wholeLine.length === 1 ? wholeLine[0] : null)
    if (group) group.went++
    else over = true
  }
  over ||= groups.some(g => g.went > g.times)
  if (over) return 'over'
  return groups.some(g => g.went < g.times) ? 'short' : 'exact'
}

/** What the count of this time is measured against: what was decided for it, else the procedure's own upper bounds. */
const countWent = (o: WriteEnded['outcome'], decided: WriteEnded['decided'], approved: WriteEnded['approved']): WentCount | null =>
  decided ? wentCount(o.done, decided, approved ?? decided) : approved !== null ? wentCount(o.done, approved.map(a => ({ line: a.line, frame: a.frame, times: a.max }))) : null

/** Nothing of this time's work is missing. Ended without the AI's word (an answer lost, read back as in), only what can be counted says so. */
const allWent = (o: WriteEnded['outcome'], decided: WriteEnded['decided'], approved: WriteEnded['approved']): boolean =>
  (decided ? countWent(o, decided, approved) === 'exact' : o.end.kind === 'done' || countWent(o, decided, approved) === 'exact')

export const writeResult: ToBrowserResult<WriteEnded> = ({ outcome: o, decided, approved, wait }) => {
  const stop = o.end.kind === 'stopped' ? stopResult(o.end.why, wait) : null
  // A write nobody recorded is in doubt there already.
  if (o.standing === 'in-doubt' || stop?.result === 'unknown') return UNKNOWN
  if (o.done.length > 0) {
    // More went than this time approved: never a part that can simply go on — somebody first sees what the extra write did.
    if (countWent(o, decided, approved) === 'over') return waitsFor('unknown_write')
    if (o.readBack === 'differs') return waitsFor('unknown_write')
    if (o.readBack !== 'matched') return UNKNOWN
    if (o.left.length === 0 && allWent(o, decided, approved) && (o.end.kind === 'done' || (o.end.kind === 'stopped' && o.end.why === 'read-back'))) return { result: 'done' }
    const why = stop?.wait ?? (o.left.some(w => w.outcome === 'refused') ? 'permission' : undefined)
    return { result: 'partial', ...(why ? { wait: why } : {}) }
  }
  if (o.left.some(w => w.outcome === 'site-refused')) return { result: 'refused' }
  return stop ?? FAILED
}

/**
 * Why a value was not read. A person's turn where the page was seen whole and a person can say what is meant; `unknown`
 * where it could not be seen whole, or not told to be this thing's own: another look may show it. `altered`: something beside
 * a number changes how it is read (a scale).
 */
const UNREAD: Readonly<Record<SeenUnsure | 'altered', BrowserResult>> = {
  'not-there': { result: 'absent' }, 'cut-short': { result: 'unknown' }, 'not-its-own': { result: 'unknown' },
  several: waitsFor('ambiguous_target'), 'not-pointed': waitsFor('missing_fact'), 'other-words': waitsFor('missing_fact'), altered: waitsFor('missing_fact'),
}
/** Of several unread for different reasons, the one the whole is told by: what is least known first. */
const UNREAD_FIRST: readonly (keyof typeof UNREAD)[] = ['cut-short', 'not-its-own', 'several', 'not-pointed', 'other-words', 'altered', 'not-there']

export interface ReadEnded {
  /** Why it stopped before it could answer; absent: it came to its end. */
  stopped?: Exclude<WorkStopReason, 'earlier-unknown' | 'earlier-done' | 'read-back'>
  /** Every declared value, with why it was not read (null: read); null: the AI's answer was not in its form. */
  values: ReadonlyArray<{ required: boolean; why: keyof typeof UNREAD | null }> | null
  /** As `WriteEnded.wait`. */
  wait?: unknown
}

/** `done` only when every required value was read (of a reading that requires none: all of them). */
export const readResult: ToBrowserResult<ReadEnded> = ({ stopped, values, wait }) => {
  if (stopped) return stopResult(stopped, wait)
  const asked = values?.some(v => v.required) ? values.filter(v => v.required) : values ?? []
  if (asked.length === 0) return FAILED
  const missing = UNREAD_FIRST.find(why => asked.some(v => v.why === why))
  if (missing === undefined) return { result: 'done' }
  if (asked.every(v => v.why !== null)) return UNREAD[missing]
  const why = UNREAD[missing].wait
  return { result: 'partial', ...(why ? { wait: why } : {}) }
}

/** Why a list stands still, where that is a person's to settle. */
function waitOfStop(stop: ListStop | null): BrowserWait | undefined {
  switch (stop?.kind) {
    case 'login': return 'sign_in'
    case 'unknown': return 'unknown_write'
    case 'each': return 'permission'
    case 'could-not': return stop.account ? 'sign_in' : stop.wait
    default: return undefined
  }
}

/** Null while it goes, waits for the member's press on its own card, or was handed over (the list that took its rows tells of them). Its counts are of every row, the ones left out too. */
export const listResult: ToBrowserResult<ListRun> = (run) => {
  const { rows } = listTableView(run.table, run.edits, run.states, run.person)
  if (run.ended || (run.phase !== 'stopped' && run.phase !== 'finished') || rows.some(r => r.state === 'sending')) return null
  const counts = listCounts(rows)
  const stopped = waitOfStop(run.stop)
  const wait = stopped ?? rows.find(r => r.wait)?.wait
  const more = { ...(wait ? { wait } : {}), counts }
  // An earlier write of the member's is in doubt: whether the row it stopped at is in is not known, though no row says so.
  if (counts.unknown > 0 || stopped === 'unknown_write') return { result: 'unknown', ...more, wait: wait ?? 'unknown_write' }
  // Not by this list, but there already or sent by an earlier one, and chosen again: still no row to send anew without a look.
  const maybeIn = rows.some(r => r.state !== 'done' && mayBeIn(run, r.row))
  // Every row surely not sent: only here may it be said that trying again is safe.
  if (rows.every(r => r.is === 'left_out' || r.is === 'not_yet' || r.is === 'failed' || (r.is === 'person' && r.wait !== 'unknown_write'))) return maybeIn ? { result: 'unknown', ...more, wait: wait ?? 'unknown_write' } : wait ? { result: 'person', wait, counts } : { result: 'failed', counts }
  if (counts.done === counts.total) return { result: 'done', counts }
  if (counts.done + counts.already === counts.total) return { result: 'already', counts }
  if (counts.refused === counts.total) return { result: 'refused', counts }
  if (counts.person === counts.total && wait) return { result: 'person', wait, counts }
  return { result: 'partial', ...more }
}
