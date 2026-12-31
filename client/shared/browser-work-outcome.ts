/**
 * What became of a write task: the one place that says of a run whether a write was done, was not, or may have gone out
 * without anybody knowing. The result card, the consultation AI's words, the 催促, the card's buttons and a list's row read
 * the answer here; none of them looks at the writes' outcomes and concludes again. Pure, and it holds no words.
 *
 * **In doubt is never "not sent".** Every outcome gets its standing in a switch without a default, so a new one does not
 * compile until somebody says which of the three it is.
 *
 * The questions look at different writes, so each has its own answer: what the person pressed for (`request`) is not all
 * the run wrote, and whether anything may have reached the site (`reached`) is not whether it was kept there.
 *
 * Not here: whether a write may be sent (frame-writes.ts), how a test ended (`trialStopOf`), what a list does next (list-work.ts).
 */
import type { browserWriteTarget } from '../../shared/core/browser-frame-match'
import { browserValueText } from '../../shared/core/browser-run-promise'
import type { BrowserRunWriteOutcome } from '../../shared/core/browser-run-log'

// ── How a run ended ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Why a write run stopped, each a fixed word the card and the consultation AI both say (incident 2026-11-27: one word for
 * "closed, stopped, the login or a setting changed, the time ran out" left the person guessing). The operator's own stops
 * (`BrowserBrowseStop`), then the app's: a write outside the plan (`refused`), the card not approved, the server out of
 * reach (`network`), the member's stop or the consultation closed (`stop-button`: the app cannot tell the two apart — both
 * end the turn's request), the AI stop (`ai-stopped`), the run's time (`timeout`) or steps (`rounds`), the site's window
 * closed, the app's sign-in / company / setting changed (`context-changed`), the operator AI not answering in its form
 * (`operator`), and the server refusing to go on (`server-refused`: a setting, a level, this PC). The write ledger's two
 * (agent-browser.md "The write ledger across requests"): an earlier write in doubt the person answered 「済んでいた」
 * (`earlier-done`: this request may be that same write again, so nothing is written) or left unanswered (`earlier-unknown`);
 * and a write whose answer was lost — the work stopped there — that the app's read-back then found landed (`read-back`).
 * `site-window-login`: the site asks for a login in a window it opened, which goes with the run: no login card leads back to it.
 */
export const WORK_STOP_REASONS = [
  'not-found', 'need-login', 'need-person', 'blocked', 'refused', 'not-approved', 'network', 'stop-button', 'ai-stopped', 'timeout',
  'rounds', 'window-closed', 'context-changed', 'operator', 'server-refused', 'earlier-done', 'earlier-unknown', 'read-back',
  'steps-unsealed', 'steps-too-large', 'steps-missing', 'steps-changed', 'draft-steps-missing', 'draft-steps-changed', 'site-window-login', 'other-account', 'account-unread',
] as const
export type WorkStopReason = typeof WORK_STOP_REASONS[number]

/**
 * The site's account (a Skill's `account_marker`) kept a write from being sent: it is another than the work began with, or
 * it could not be read. Never one said for the other: nobody is told of another account because a page was not readable.
 */
export type AccountStop = Extract<WorkStopReason, 'other-account' | 'account-unread'>
/** Why a run's writer sends nothing more: something may have reached the site unknown (or is not on record), or the account. */
export type WriterHalt = 'in-doubt' | AccountStop
const isAccountStop = (end: WorkEnd): boolean => end.kind === 'stopped' && (end.why === 'other-account' || end.why === 'account-unread')

/**
 * The stops of a run from the member's own draft that the draft itself can mend (where its steps or writes did not fit the
 * site): its card offers ［AI に手順を直してもらう］. Not a login, a question, the time, the network or a stop by a person.
 */
const DRAFT_MENDABLE: readonly WorkStopReason[] = ['not-found', 'blocked', 'refused', 'operator', 'server-refused', 'rounds']
export const draftCanMend = (end: { kind: string; why?: WorkStopReason; refusedWrite?: true }): boolean => end.kind === 'stopped' && end.why !== undefined && (end.refusedWrite === true || DRAFT_MENDABLE.includes(end.why))

/**
 * What reading back says of a finished run (agent-browser.md "Sent is not done"): every write the site took read again and
 * holding what the run promised and sent (`matched`), something read otherwise (`differs`), or not every one could be read
 * and compared (`unconfirmed` — never a stop: the card says so). "The site answered success" alone is `unconfirmed`.
 * `nothing-sent`: the operator said it was done but no write of the run reached the site (trial 12/23: it stopped before the
 * send button a person was to press) — said as it is, never as "sent". `refused`: the site answered a write with an error and
 * no later write of the run put it right, so it is never said as taken, whatever the operator or the other writes say.
 * `still-before`: the site took it, and what was read back is still what was there before: slow to show, or not saved.
 */
export type WorkBusiness = 'matched' | 'differs' | 'still-before' | 'unconfirmed' | 'nothing-sent' | 'refused'

export type WorkEnd =
  /**
   * `notReached` (with `nothing-sent` only): the approved writes the person sends from a card, by their buttons, when the run
   * ended with no write of the page at all — so no such card came up (trial 12/24: the steps said "the person presses").
   */
  | { kind: 'done'; business?: WorkBusiness; notReached?: readonly string[] }
  /** `signedOut`: the site's sign-in page came right after the send. */
  | { kind: 'unknown'; signedOut?: true }
  /**
   * `refusedWrite`: the operator's own reason stands, and a write of the run was refused before that: both are told.
   * `nothingWritten`: the app knows nothing of the run went to the site. Set by `workEndOfRun` alone; the card and the
   * consultation AI both read it here, neither works it out.
   */
  /** `nothingReached`: the page made writes and the app stopped every one: nothing is at the site either. Never widens what may be asked again (`workMayAskAgain`). */
  | { kind: 'stopped'; why: WorkStopReason; refusedWrite?: true; nothingWritten?: true; nothingReached?: true }

/**
 * Whether anything of a run may have reached the site, decided here once. `held`: the writes the window handed to the app
 * (every one is recorded, sent or not). `mayHaveLeftUnseen`: the window lost its hold on the page, so a write may have gone
 * out with no record: the run is in doubt, however it ended and whatever is known of its other writes.
 */
export function workEndOfRun(end: WorkEnd, held: number, mayHaveLeftUnseen: boolean): WorkEnd {
  if (mayHaveLeftUnseen) return end.kind === 'unknown' ? end : { kind: 'unknown' }
  if (held > 0) return end
  return end.kind === 'stopped' ? { ...end, nothingWritten: true } : end
}

/** A stop that passes by itself, with nothing written: the same request may be made again at once, in the same reply. */
export const workMayAskAgain = (end: WorkEnd): boolean => end.kind === 'stopped' && end.why === 'network' && end.nothingWritten === true

/**
 * Why a write run stopped, as the AI and the card say it, when a held write was refused as outside the frames. The operator
 * could not go on (`blocked`): the refusal is the reason, so the person hears 「承認した範囲に合わなかった」 rather than
 * 「画面が先に進めませんでした」 (incident 2026-11-27). It asks the person or did not find something: its own reason and
 * question stand and the refusal is told beside it (a page that saves by itself is refused without that being why it
 * stopped). The app's own stops (a button, the time, the network…), `done` and `unknown` are kept as they are.
 * A write the person did not send at its card is not one the app found outside the approval (`theirNo`).
 */
/** The person's own answer at a card: ［やめる］ or ［書かない］, or the card's time ran out. */
const theirNo = (w: WorkWrite): boolean => w.why === 'not-pressed' || w.why === 'not-allowed'

/**
 * The end of a run whose operator could not go on: when the person did not send a write at its card and nothing of the run
 * reached the site, that is why (never 「承認した範囲に合わなかった」). Else what the app itself refused decides.
 */
function workEndAfterWrites(end: WorkEnd, writes: readonly WorkWrite[]): WorkEnd {
  const theirs = end.kind === 'stopped' && end.why === 'blocked' && writes.some(theirNo)
  if (theirs && allKeptBack(writes.map(w => w.outcome))) return { kind: 'stopped', why: 'not-approved' }
  return workEndAfterRefusals(end, writes.filter(w => !theirNo(w)).map(w => w.outcome))
}

export function workEndAfterRefusals(end: WorkEnd, outcomes: readonly BrowserRunWriteOutcome[]): WorkEnd {
  if (end.kind !== 'stopped' || !outcomes.includes('refused')) return end
  if (end.why === 'need-person' || end.why === 'not-found') return { ...end, refusedWrite: true }
  return end.why === 'blocked' ? { kind: 'stopped', why: 'refused' } : end
}

/**
 * A write task surely finished: the operator ended as done, the run wrote something, the site took every write it held, and
 * reading back found nothing otherwise. The one rule that lets the same turn go on to another site. A write that was
 * refused, not sent or in doubt means no, whatever came after it. Not read back is still yes (the site took it): a plan
 * the member approves on the card has no after-read.
 */
export const workSettled = (end: WorkEnd, outcomes: readonly BrowserRunWriteOutcome[]): boolean =>
  end.kind === 'done' && end.business !== 'differs' && end.business !== 'still-before' && outcomes.length > 0 && outcomes.every(o => o === 'done')

// ── What reading back found ─────────────────────────────────────────────────────────────────────────────────────────

/** One after-read address on the card: what it was before (null: not read; 'created': new), what it is now (null: not read), what was sent. */
export interface AfterReadResult {
  pattern: string
  before: Array<[string, string]> | null | 'created'
  after: Array<[string, string]> | null
  sent: Record<string, string> | null
  /** The values the run promised for that write's bound fields (agent-browser.md "The run's promise"); null: none. */
  promised?: Record<string, string> | null
  /** False: the write carried more than `sent` can say (a list, a nested value). */
  sentWhole?: boolean
  /** Fields of `sent` the approved procedure sends the same every time: nobody gave them for this one. */
  fixed?: readonly string[]
  /** Which done write (its place among them) the address came from; null / absent: none. */
  from?: number | null
}

/** One field of an after-read: how it reads now, and what it should read (promised, else sent; null: nothing to compare). */
export interface AfterReadField { label: string; now: string; want: string | null; ok: boolean }

/**
 * How much of what was sent has to stand together at one place to say that it arrived, where no procedure of the company says
 * what counts (its promised fields are then all of it, `compareAfterRead`): two of its values, or the only one.
 * Not all: few sites show everything, and what was sent was compared with what the person approved before it left. The one
 * rule of it, for a record read again and for a row looked for on a list.
 */
export const seenEnough = (seen: number, sent: number): boolean => seen >= (sent > 1 ? 2 : 1)

/**
 * An after-read compared by the machine: each field against the value the run **promised** for it (a bound field) or else
 * the value the write sent. `differs`: fields read otherwise; `promisedDiffers`: of them, the promised ones;
 * `unconfirmed`: a promised field the read did not show; `compared`: how many could be compared; `notShown`: what was sent
 * for this one and stands nowhere in it; `arrived`: enough of it does (`seenEnough`). Not read: nothing of these.
 */
export function compareAfterRead(r: AfterReadResult): { fields: AfterReadField[]; differs: string[]; promisedDiffers: string[]; unconfirmed: string[]; compared: number; notShown: string[]; arrived: boolean } {
  if (!r.after) return { fields: [], differs: [], promisedDiffers: [], unconfirmed: [], compared: 0, notShown: [], arrived: false }
  const has = (o: Record<string, string> | null | undefined, k: string): o is Record<string, string> => !!o && Object.prototype.hasOwnProperty.call(o, k)
  const fields = r.after.map(([label, now]): AfterReadField => {
    const want = has(r.promised, label) ? r.promised[label] : has(r.sent, label) ? r.sent[label] : null
    return { label, now, want, ok: want !== null && browserValueText(want) === browserValueText(now) }
  })
  const compared = fields.filter(f => f.want !== null)
  const differs = compared.filter(f => !f.ok).map(f => f.label)
  const shown = new Set(fields.map(f => f.label))
  const sent = { ...r.sent, ...r.promised }
  // One fixed by the procedure, or an empty one, says little of this very write: they count only where nothing else was sent.
  const own = Object.keys(sent).filter(k => !r.fixed?.includes(k) && browserValueText(sent[k]).trim() !== '')
  const asked = own.length > 0 ? own : Object.keys(sent)
  const promised = Object.keys(r.promised ?? {})
  return {
    notShown: asked.filter(k => !shown.has(k)),
    // What counts as done is the procedure's to say: its promised fields, every one of them and no more.
    arrived: promised.length > 0 ? promised.every(k => fields.some(f => f.label === k && f.ok)) : seenEnough(compared.filter(f => f.ok && asked.includes(f.label)).length, asked.length + (r.sentWhole === false ? 1 : 0)),
    fields, differs, promisedDiffers: differs.filter(k => has(r.promised, k)),
    unconfirmed: Object.keys(r.promised ?? {}).filter(k => !shown.has(k)), compared: compared.length,
  }
}

/**
 * Whether what was sent may only not show yet: some of it reads otherwise, and every field sent reads as it did before the
 * write — once one of them turned into what was sent, the write shows, and the rest is written another way
 * (a date, an amount) or was not taken. By the fields sent, never the whole text: a page's own time of day moves.
 */
export function stillBefore(r: AfterReadResult): boolean {
  const { fields, differs } = compareAfterRead(r)
  if (differs.length === 0 || r.before === null || r.before === 'created') return false
  const was = new Map(r.before)
  const asBefore = (f: AfterReadField) => was.has(f.label) && browserValueText(was.get(f.label)!) === browserValueText(f.now)
  return fields.every(f => f.want === null || asBefore(f))
}

/**
 * What reading back says of the run (agent-browser.md "Sent is not done"): `matched` only when every done write (`done`:
 * how many) was read again at an address that came from it, every value compared there — promised, else sent — reads as
 * it should, and nothing promised was missing; `differs` when anything compared reads otherwise (`still-before` when all
 * of that is as it was before the write); else `unconfirmed`
 * (nothing written, nothing read, a write no address came from, a promised field not shown, nothing to compare).
 * `sent`: the run's writes that reached the site whatever its answer (`done`, `unknown`, `site-refused`); none →
 * `nothing-sent`.
 */
export function workBusinessOf(done: number, reads: readonly AfterReadResult[], sent: number = done, stillRefused = 0): WorkBusiness {
  if (sent === 0) return 'nothing-sent'
  if (stillRefused > 0) return 'refused'
  let differs = false
  let before = false
  let short = done === 0
  for (let i = 0; i < done; i++) {
    const mine = reads.filter(r => r.from === i && r.after)
    if (mine.length === 0) { short = true; continue }
    for (const r of mine) {
      const s = compareAfterRead(r)
      if (stillBefore(r)) before = true
      else if (s.differs.length > 0) differs = true
      if (s.unconfirmed.length > 0 || s.compared === 0) short = true
    }
  }
  return differs ? 'differs' : before ? 'still-before' : short ? 'unconfirmed' : 'matched'
}

/**
 * The same for whoever goes on by it: `matched` only when every done write also `arrived` at some address that came from it.
 * The card's own `matched` says that nothing compared was otherwise, however little could be.
 */
function readBackOf(done: number, reads: readonly AfterReadResult[]): WorkBusiness {
  const found = workBusinessOf(done, reads)
  return found === 'matched' && Array.from({ length: done }, (_, i) => i).some(i => !reads.some(r => r.from === i && compareAfterRead(r).arrived)) ? 'unconfirmed' : found
}

// ── What became of its writes ───────────────────────────────────────────────────────────────────────────────────────

/** A held write as its outcome is judged (`FrameWriteRecord` of frame-writes.ts holds more). */
export interface WorkWrite {
  line: string
  frame?: number | null
  outcome: BrowserRunWriteOutcome
  path: string | null
  /** What it changed, as the server's ledger keys it (`browserWriteTarget`); absent: the site gave no answer to it. One the app kept back for its values: what it would have changed. */
  target?: ReturnType<typeof browserWriteTarget>
  /** The server's number of it, once permitted: only such a write can be asked about on the card. */
  write?: number | null
  /** Why it was not sent (`WorkWriteWhy`). */
  why?: string | null
  /** A refused write read again and found unchanged, or not. */
  refusal?: 'unchanged' | 'unconfirmed'
  /** The button the person pressed for it on ACB's card. */
  pressed?: string
  signedOut?: true
}

/** `done`: the site took it. `in-doubt`: it may be saved, nobody knows. `not-done`: it was surely not. */
export type WriteStanding = 'done' | 'in-doubt' | 'not-done'

/**
 * Whether the `i`-th write, refused by the site or kept back by the app, still stands so: no later done write of the run to
 * the very same target (the server's rule, never the card's words) put it right (its corrected try settles it).
 */
const stillRefused = (writes: readonly WorkWrite[], i: number): boolean => !putRight(writes, i)
const putRight = (writes: readonly WorkWrite[], i: number): boolean => writes[i].target !== undefined && writes.slice(i + 1).some(o => o.outcome === 'done' && o.target !== undefined && JSON.stringify(o.target) === JSON.stringify(writes[i].target))

/** The standing of the `i`-th write among the run's writes, in the order the page made them. */
function standingOf(writes: readonly WorkWrite[], i: number): WriteStanding {
  const w = writes[i]
  switch (w.outcome) {
    case 'done': return 'done'
    case 'unknown': return 'in-doubt'
    // An error answered is no proof that nothing was saved: only reading it again and finding it unchanged is.
    case 'site-refused': return stillRefused(writes, i) && w.refusal !== 'unchanged' ? 'in-doubt' : 'not-done'
    case 'refused':
    case 'not-sent': return 'not-done'
  }
}

/** Whether a write with this outcome may have reached the site, whatever the site did with it. */
const MAY_HAVE_REACHED: Readonly<Record<BrowserRunWriteOutcome, boolean>> = { done: true, unknown: true, 'site-refused': true, refused: false, 'not-sent': false }
/** Proof that nothing left: writes on record, and every one kept back before it was sent. No record is no proof. */
export const allKeptBack = (outcomes: readonly BrowserRunWriteOutcome[]): boolean => outcomes.length > 0 && !outcomes.some(o => MAY_HAVE_REACHED[o])

export interface WorkOutcomeInput<W extends WorkWrite> {
  /** Every write the page made and the app held, in order, each kept once. */
  writes: readonly W[]
  /** How the operator's run ended by itself. */
  ran: { kind: 'refused'; why: WorkStopReason } | { kind: 'end'; end: WorkEnd } | { kind: 'answer'; answer: { do: 'plan' | 'done' } | { do: 'stop'; why: WorkStopReason } }
  /** The writer stopped with something in doubt (`FrameWriter.halted`). */
  inDoubt: boolean
  /** The window lost the page, and a write of it may have gone out that is not among `writes` (`FrameWriter.leftUnrecorded`). */
  leftUnrecorded: boolean
  /** A write of `writes` whose answer was lost was read back and found saved, and the server took that (it is `done` there). */
  landed: boolean
  reads: readonly AfterReadResult[]
  /** The buttons of the approved writes the person sends from a card (told when the page made no write at all). */
  personButtons: readonly string[]
}

export interface WorkOutcome<W extends WorkWrite> {
  end: WorkEnd
  /** The writes by their standing: every one is in exactly one of the three. */
  done: W[]
  inDoubt: W[]
  notDone: W[]
  /** Of `notDone`, what no later write of the run put right: refused, or never sent. */
  left: W[]
  /** What reading back says of the writes the site took alone, however the run ended, for whoever goes on by it (`readBackOf`; `end.business` is the card's, of a run that ended by itself). */
  readBack: WorkBusiness
  /**
   * The run as one thing, for whoever goes on after it (a list's next row): in doubt while anything of it is — a write, or
   * one that may have left unrecorded —, whatever else of it is known to be done; `done`: the site took a write of it.
   */
  standing: WriteStanding
  /** The run as a whole, as the card's result says it. */
  result: 'succeeded' | 'partial' | 'unknown' | 'stopped'
  /** A held write may have reached the site (taken, refused by it, or in doubt). A window lost with no write held is told by `end`. */
  reached: boolean
  /** The write in doubt the person may answer about on the card: one without an answer first, then one the site refused. */
  ask: W | null
  /**
   * What the person asked for (the writes they pressed for, else all): one of them was `taken`; `not-taken`: surely none;
   * else `in-doubt`, with the numbers it hangs on (null: one has no number or was never recorded, so nobody can be asked).
   */
  request: { is: 'taken' | 'not-taken' } | { is: 'in-doubt'; writes: number[] | null }
  /** A write may have gone out that nobody recorded: what is known of the recorded ones says nothing of it, now or later. */
  unrecorded: boolean
  /** Every write that may have gone out has its number at the server, so its record there can settle the run; else only a person can. */
  onRecord: boolean
  /** `workSettled`. */
  settled: boolean
}

export function workOutcomeOf<W extends WorkWrite>(input: WorkOutcomeInput<W>): WorkOutcome<W> {
  const { writes, ran } = input
  const told = writes.map((w, i) => ({ w, is: standingOf(writes, i) }))
  const by = (is: WriteStanding) => told.filter(t => t.is === is).map(t => t.w)
  const inDoubt = by('in-doubt')
  const outcomes = writes.map(w => w.outcome)
  const reached = writes.filter(w => MAY_HAVE_REACHED[w.outcome]).length
  const refusals = writes.filter((w, i) => w.outcome === 'site-refused' && stillRefused(writes, i)).length
  // Stopped for the site's account: told so only where nothing can have left; anything short of that proof stays in doubt.
  const forAccount = ran.kind === 'end' && isAccountStop(ran.end)
  const own = (): WorkEnd => {
    if (outcomes.includes('unknown')) return { kind: 'unknown', ...(writes.some(w => w.signedOut) ? { signedOut: true as const } : {}) }
    if (forAccount && (input.inDoubt || !allKeptBack(outcomes))) return { kind: 'unknown' }
    if (ran.kind === 'refused') return { kind: 'stopped', why: ran.why }
    // The work stopped at the lost answer; the read-back found that write landed.
    if (input.landed && ran.kind === 'end' && ran.end.kind === 'unknown') return { kind: 'stopped', why: 'read-back' }
    if (ran.kind === 'end') return workEndAfterWrites(ran.end, writes)
    if (ran.answer.do !== 'done') return workEndAfterWrites({ kind: 'stopped', why: ran.answer.do === 'stop' ? ran.answer.why : 'blocked' }, writes)
    // The page made no write at all, so no card the person sends from came up: which ones the approved frames have.
    const notReached = writes.length === 0 ? input.personButtons : []
    return { kind: 'done', business: workBusinessOf(writes.filter(w => w.outcome === 'done' && w.path !== null).length, input.reads, reached, refusals), ...(notReached.length > 0 ? { notReached } : {}) }
  }
  // A write may have gone out with nobody told: it hides behind no other write's record, and nobody can be asked about it.
  const unseen = input.leftUnrecorded || (input.inDoubt && writes.length === 0)
  const ended = workEndOfRun(own(), forAccount ? 0 : writes.length, unseen)
  const end: WorkEnd = ended.kind === 'stopped' && !ended.nothingWritten && !unseen && reached === 0 ? { ...ended, nothingReached: true } : ended
  const pressed = told.filter(t => t.w.pressed)
  const asked = pressed.length > 0 ? pressed : told
  const askedInDoubt = asked.filter(t => t.is === 'in-doubt').map(t => t.w)
  const numbers = askedInDoubt.flatMap(w => w.write ?? [])
  const numbered = inDoubt.filter(w => typeof w.write === 'number')
  return {
    end, done: by('done'), inDoubt, notDone: by('not-done'),
    left: writes.filter((_, i) => told[i].is === 'not-done' && stillRefused(writes, i)),
    // One the site took whose place nobody could tell was never read again.
    readBack: by('done').some(w => w.path === null) ? 'unconfirmed' : readBackOf(by('done').length, input.reads),
    standing: end.kind === 'unknown' || inDoubt.length > 0 ? 'in-doubt' : outcomes.includes('done') ? 'done' : 'not-done',
    // A done run with a write still refused is no success: not known while that write is open, else by what was done.
    result: end.kind === 'done' && end.business !== 'refused' ? (end.business === 'nothing-sent' ? 'stopped' : 'succeeded')
      : end.kind === 'unknown' || (end.kind === 'done' && inDoubt.length > 0) ? 'unknown' : outcomes.includes('done') ? 'partial' : 'stopped',
    reached: reached > 0,
    ask: numbered.find(w => w.outcome === 'unknown') ?? numbered[0] ?? null,
    request: asked.some(t => t.is === 'done') ? { is: 'taken' } : unseen ? { is: 'in-doubt', writes: null } : askedInDoubt.length === 0 ? { is: 'not-taken' } : { is: 'in-doubt', writes: numbers.length === askedInDoubt.length ? numbers : null },
    unrecorded: unseen, onRecord: !unseen && numbered.length === inDoubt.length, settled: workSettled(end, outcomes),
  }
}

/**
 * What the server's own copy of a write in doubt says now (`writes[]` of `GET /browser-frame-runs/:runId`): settled by the
 * person's answer (nothing the server hears later changes it), by the site (a late sure answer, or a refusal read again
 * and found unchanged), by the app's reading it back there, or by the app's word that it never left; or still open until
 * `from`. Null: it says nothing, so the write stays in doubt as it was. The one reader: a single request's card and a list
 * both take it from here.
 */
export type DoubtNow = { is: 'done'; by: 'person' | 'site' | 'read-back' } | { is: 'not_done'; by: 'person' | 'site' | 'app' } | { is: 'open'; from: string }

export function doubtNow(write: Readonly<Record<string, unknown>>): DoubtNow | null {
  const answer = (write.confirmed as { answer?: unknown } | null | undefined)?.answer
  if (answer === 'done' || answer === 'not_done') return { is: answer, by: 'person' }
  if (write.state === 'done') return { is: 'done', by: 'site' }
  if (write.state === 'verified') return { is: 'done', by: 'read-back' }
  if (write.state === 'not_sent') return { is: 'not_done', by: 'app' }
  // Read again and found unchanged. A refusal without that word (an older server says nothing of it) is no proof: in doubt.
  if (write.state === 'refused' && write.checked === true) return { is: 'not_done', by: 'site' }
  if ((write.state === 'unknown' || write.state === 'refused') && typeof write.confirmableAt === 'string' && Number.isFinite(Date.parse(write.confirmableAt))) return { is: 'open', from: write.confirmableAt }
  return null
}
