/**
 * とまり hands a bigger request to an ordinary consultation (とまり design 2026-11-30 §3-4, §5-4, §6-3, N6, piece T7):
 * the queue's rules and the one translation of today's consultation status into the handoff's words. Pure; main's
 * `electron/features/tomari/handoff.ts` carries them out.
 *
 * Invariants:
 * - The status of a handed consultation comes from today's rule only: the tab (or its own window) derives its
 *   `ConsultationState` as every consultation does (`src/features/chat/consultationStatus.ts`), and
 *   `tomariHandoffAfter` is the one place that says what that means for the handoff. No second "your turn" rule.
 * - 「見た」 is today's event: a result the member opened is the tab's `unseen` → `idle`, and that same change sets the
 *   handoff's `resultSeen` here. There is no second "seen" mark to keep in step.
 * - At most `TOMARI_HANDOFF_LIMITS.running` consultations work at once; the rest wait, a day at most (「始めませんでした」).
 *   Two whose folders overlap never work at the same time (`tomariFoldersOverlap`). Why one waits is the app's
 *   (`TomariHandoffWait`), said in fixed words.
 * - One turn takes at most `TOMARI_HANDOFF_LIMITS.perTurn` jobs, and the same job (`tomariHandoffJobKey`: folder, 件,
 *   title and first message) only once (orchestrator design 2026-12-04 §4 I2, I3): `tomariTurnIntake` counts it at the
 *   call's first synchronous step; a job that was not handed on (not written, not checkable) gives its place back.
 * - What とまり's AI is told comes from the queue's outcome through one table of fixed Japanese
 *   (`TOMARI_HANDOFF_ANSWER_WORDS`, I7): 「受け付けました」, never 「始めました」 (a start is the window's, not seen yet).
 * - A handoff cut off (its tab or window closed while the AI worked or waited for an answer) is 「止まりました」, and
 *   nothing here ever turns a stopped one back into a waiting or a working one: it never resumes by itself.
 * - The app's lines name no consultation or record (records by id only): fixed words, ids in the line's id. The screen
 *   reads the line's id (`tomariLineRef`) and shows, next to the fixed words, what it reads now with the member's view
 *   (the handed consultation's title, its question, ［答える］) — nothing of it is kept in the line.
 * - One turn's hand-offs are one group (`groupId` = the member's message of that turn; orchestrator design 2026-12-04
 *   §6, stage 1). A group is closed once that turn is over (a later turn is another message, so another group), and its
 *   「全部終わった」 line has a fixed id without a time (`tomariGroupLineId`): it is put in once, also when the app stopped
 *   between the last write and the line (`tomariGroupsDue` is asked again when とまり is read).
 */
import { isSameOrAncestorPath, normalizeRepoPath, pathKey } from '../../shared/core/paths'
import { closeStopsTheAI, type ChatWindowStatus } from './chat-windows'
import type { ChatSession } from './chat-history'
import { readReviewRecord } from './review-request'
import { TOMARI_ID_RE, type TomariRequestEntry } from './tomari-file'
import type { TomariHandoffFacts, TomariHandoffStatus } from './tomari-requests'

export const TOMARI_HANDOFF_LIMITS = Object.freeze({
  /** Handed consultations working at once (orchestrator design 2026-12-04 D-O2; was 3). */
  running: 4,
  /** Jobs one turn of the member's words may hand on (orchestrator design D-O1; was 1). */
  perTurn: 8,
  /** A handoff waits this long at most, then it is 「始めませんでした」 (design §5-4). */
  waitMs: 24 * 60 * 60_000,
  /** A started tab whose AI never began working within this time did not start (as 「AI の番」's `START_TIMEOUT_MS`). */
  startMs: 2 * 60_000,
  titleChars: 120,
  messageChars: 20_000,
  folderChars: 1_000,
})

/** Today's status of a consultation as its tab or window derives it (`ConsultationStatus`, `ChatWindowStatus`). */
export type ConsultationStateNow = Pick<ChatWindowStatus, 'state' | 'kind'>

/** What main knows of one handed consultation while it is open in this run. */
export interface TomariHandoffLive {
  facts: TomariHandoffFacts
  /** Its AI has worked since it was started (an `idle` before that is the fresh tab, not a finish). */
  sawWorking: boolean
  /** The last status it reported (whether closing it stopped the AI). */
  last: ConsultationStateNow | null
}

/**
 * The one translation (design §3-4 「様子は今の相談の様子をそのまま使う」): today's status of the consultation → the
 * handoff's facts. `closed`: its tab or window is gone. A handoff that ended badly (stopped, not started, gone) stays.
 */
export function tomariHandoffAfter(live: TomariHandoffLive, now: ConsultationStateNow | 'closed'): TomariHandoffLive {
  const prev = live.facts
  if (prev.status === 'interrupted' || prev.status === 'notStarted' || prev.status === 'gone' || prev.status === 'queued') return live
  if (now === 'closed') {
    const stops = prev.status === 'working' || closeStopsTheAI(live.last ?? undefined)
    return stops ? { ...live, facts: { status: 'interrupted', resultSeen: prev.resultSeen } } : live
  }
  const next = (status: TomariHandoffStatus, resultSeen = prev.resultSeen): TomariHandoffLive =>
    ({ facts: { status, resultSeen }, sawWorking: live.sawWorking || status === 'working' || status === 'needsYou', last: now })
  switch (now.state) {
    case 'working': return next('working')
    case 'needs-you': return next('needsYou')
    case 'failed': return next('failed')
    // A result arrived while the member looked elsewhere: a new finish, not seen yet.
    case 'unseen': return next('finished', false)
    // Idle after it worked: finished, and seen — the member looked (the same event that clears 「新着」).
    case 'idle': return live.sawWorking ? next('finished', true) : { ...live, last: now }
  }
}

/**
 * The member pressed to hand new words to a consultation (③ 「AI に直してもらう」, T13): what its handoff's status becomes.
 * Under way (`working`, `needsYou`, `queued`): unchanged — its own tab moves it. Otherwise (finished, stopped, gone) it is
 * 「見た」 finished again, so what that consultation's tab reports next (the words' turn) moves it through
 * `tomariHandoffAfter`. Only a press does this: nothing restarts a stopped one by itself.
 */
export function tomariHandoffPressedAgain(status: TomariHandoffStatus): TomariHandoffFacts | null {
  return status === 'working' || status === 'needsYou' || status === 'queued' ? null : { status: 'finished', resultSeen: true }
}

/** What the app's line in とまり's conversation says (design §3-4); null = no line. */
export type TomariHandoffLineKind = 'finished' | 'yourTurn' | 'stopped'

export const TOMARI_HANDOFF_LINE_WORDS: Readonly<Record<TomariHandoffLineKind, string>> = Object.freeze({
  finished: '渡した相談が終わりました。結果は「AIへの相談」から開けます。',
  yourTurn: '渡した相談が、あなたの番になりました。',
  stopped: '渡した相談が止まりました。続けるときは、その相談を開いてください。',
})

/** A request's line id: the request, what happened and when (one line per change). */
export function tomariHandoffLineId(requestId: string, kind: TomariHandoffLineKind, at: number): string {
  return `tl-${requestId}-${kind}-${at}`
}

/** The 「全部終わった」 line of a group: no time in it, so it is put in once whenever it is decided. Null: the id would not be a file id. */
export function tomariGroupLineId(groupId: string): string | null {
  const id = `tl-${groupId}-done`
  return TOMARI_ID_RE.test(id) ? id : null
}

/** What an app line's id says it is about (the screen shows the matching row's name, question and ［答える］). */
export type TomariLineRef = { kind: 'request'; requestId: string; line: TomariHandoffLineKind } | { kind: 'group'; groupId: string }

const REQUEST_LINE_RE = /^tl-([A-Za-z0-9_-]+)-(finished|yourTurn|stopped)-\d+$/
const GROUP_LINE_RE = /^tl-([A-Za-z0-9_-]+)-done$/

export function tomariLineRef(messageId: string): TomariLineRef | null {
  const request = REQUEST_LINE_RE.exec(messageId)
  if (request) return { kind: 'request', requestId: request[1], line: request[2] as TomariHandoffLineKind }
  const group = GROUP_LINE_RE.exec(messageId)
  return group ? { kind: 'group', groupId: group[1] } : null
}

/** A group needs at least this many hand-offs (one alone has its own 「終わりました」 line). */
export const TOMARI_GROUP_MIN = 2

/** A hand-off that will not move by itself any more: finished, stopped, not started, gone. */
const SETTLED: ReadonlySet<TomariHandoffStatus> = new Set(['finished', 'failed', 'interrupted', 'notStarted', 'gone'])

export interface TomariGroupDone {
  groupId: string
  lineId: string
  count: number
  finished: number
}

/** The group's 「全部終わった」 line (fixed words; how many finished, never a title). */
export function tomariGroupDoneWords(done: Pick<TomariGroupDone, 'count' | 'finished'>): string {
  if (done.finished === done.count) return `頼んだ${done.count}件が終わりました。`
  if (done.finished === 0) return `頼んだ${done.count}件は、どれも終わりませんでした（止まったか、見つかりません）。`
  return `頼んだ${done.count}件のうち${done.finished}件が終わりました（ほかは止まったか、見つかりません）。`
}

/**
 * The groups whose 「全部終わった」 line is due now: one turn's hand-offs (by the member's message, `messageId`), at least
 * `TOMARI_GROUP_MIN`, every one settled, the line not in the conversation yet. Only for a closed group — the caller asks
 * when no turn of とまり runs (a turn may still add to its group). A request dropped past the file's limit is just not
 * counted (the group is what is still recorded).
 */
export function tomariGroupsDue(requests: readonly Pick<TomariRequestEntry, 'messageId' | 'handoff'>[], messageIds: ReadonlySet<string>): TomariGroupDone[] {
  const groups = new Map<string, TomariHandoffStatus[]>()
  for (const r of requests) {
    if (!r.handoff || !r.messageId) continue
    groups.set(r.messageId, [...(groups.get(r.messageId) ?? []), r.handoff.status])
  }
  const due: TomariGroupDone[] = []
  for (const [groupId, statuses] of groups) {
    const lineId = tomariGroupLineId(groupId)
    if (!lineId || statuses.length < TOMARI_GROUP_MIN || messageIds.has(lineId) || !statuses.every(s => SETTLED.has(s))) continue
    due.push({ groupId, lineId, count: statuses.length, finished: statuses.filter(s => s === 'finished').length })
  }
  return due
}

/**
 * ［まとめを聞く］ (orchestrator design stage 1b, D-O6): the app's message that asks とまり to sum a group up. Its id names
 * the group (`ts-<group>`), so the turn it starts is known as a summing-up one — read only: nothing is handed on, passed
 * on or written there (the narrowed turn's `readOnlyFor`, refused where each tool runs). An id of this shape only ever
 * narrows a turn, so nothing is gained by forging one.
 */
export function tomariSummaryMessageId(groupId: string): string | null {
  const id = `ts-${groupId}`
  return TOMARI_ID_RE.test(id) ? id : null
}

const SUMMARY_ID_RE = /^ts-([A-Za-z0-9_-]+)$/

/** The group a summing-up message is for (null: not one). */
export function tomariSummaryGroupOf(messageId: string | null | undefined): string | null {
  return typeof messageId === 'string' ? SUMMARY_ID_RE.exec(messageId)?.[1] ?? null : null
}

/** The app's words of ［まとめを聞く］ (sent in the member's place, never their own words). */
export function tomariSummaryText(count: number, groupId: string): string {
  return `頼んだ${count}件（まとまり ${groupId}）の結果を読んで、1つの報告にまとめてください。`
}

/**
 * The groups whose ［まとめを聞く］ is offered now: their 「全部終わった」 line is in, at least one finished, and their summing
 * up was not asked yet (its message is not in the conversation): once per group. Count by group.
 */
export function tomariSummariesOffered(requests: readonly Pick<TomariRequestEntry, 'messageId' | 'handoff'>[], messageIds: ReadonlySet<string>): Record<string, number> {
  const groups = new Map<string, TomariHandoffStatus[]>()
  for (const r of requests) if (r.handoff && r.messageId) groups.set(r.messageId, [...(groups.get(r.messageId) ?? []), r.handoff.status])
  const out: Record<string, number> = {}
  for (const [groupId, statuses] of groups) {
    const line = tomariGroupLineId(groupId)
    const ask = tomariSummaryMessageId(groupId)
    if (!line || !ask || !messageIds.has(line) || messageIds.has(ask) || !statuses.includes('finished')) continue
    out[groupId] = statuses.length
  }
  return out
}

/**
 * What a handed consultation asks the member, from its stored history: the 「確認をお願いします」 it stopped on — the title
 * that consultation's AI gave its review request (the request's field, not a reply's text; still another AI's words, so
 * it is quoted as outside text wherever it goes). Null when its latest message asks nothing that is stored (a question
 * card in the middle of a turn is the screen's only).
 */
export function tomariHandedQuestion(messages: ChatSession['messages'] | undefined): string | null {
  const last = messages?.at(-1)
  if (!last || last.role !== 'assistant') return null
  const record = readReviewRecord(last.reviewRequests?.at(-1))
  return record ? record.title : null
}

/** The line a change of a handoff gets: only on entering a finish not yet seen, the member's turn, or a stop. */
export function tomariHandoffLine(prev: TomariHandoffFacts, next: TomariHandoffFacts): TomariHandoffLineKind | null {
  if (prev.status === next.status && prev.resultSeen === next.resultSeen) return null
  if (next.status === 'finished') return next.resultSeen || (prev.status === 'finished' && !prev.resultSeen) ? null : 'finished'
  if (prev.status === next.status) return null
  if (next.status === 'needsYou') return 'yourTurn'
  if (next.status === 'failed' || next.status === 'interrupted' || next.status === 'notStarted') return 'stopped'
  return null
}

/**
 * The folder a handed job writes in, company-relative ('' = the whole company folder), or null when it writes no files.
 * Anything that escapes or does not read is refused (`undefined`).
 */
export function tomariHandoffFolder(raw: unknown): string | null | undefined {
  if (raw === null) return null
  if (typeof raw !== 'string' || raw.length > TOMARI_HANDOFF_LIMITS.folderChars || raw.includes('\0')) return undefined
  const folder = normalizeRepoPath(raw.trim())
  return folder === null ? undefined : pathKey(folder)
}

/** Two jobs' folders overlap: one is the other or inside it ('' overlaps every folder; a job writing no files, none). */
export function tomariFoldersOverlap(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false
  return isSameOrAncestorPath(a, b) || isSameOrAncestorPath(b, a)
}

export interface TomariHandoffWaiting {
  requestId: string
  folder: string | null
  queuedAt: number
}

/**
 * Why a handed job waits: every slot is taken (`slots`), a job in an overlapping folder works (`folder`), or there was
 * no main window to start it in (`noWindow`: it starts at the queue's next turn once there is one).
 */
export type TomariHandoffWait = 'slots' | 'folder' | 'noWindow'

/**
 * Which waiting handoffs start now, which waited too long, and why the others wait. Oldest first; a slot is taken only
 * up to `TOMARI_HANDOFF_LIMITS.running` with the ones working; one whose folder overlaps a working (or just started)
 * one waits, and a later one in another folder may go first. A clock turned back never makes a handoff expire.
 */
export function tomariHandoffStarts(waiting: readonly TomariHandoffWaiting[], working: readonly { folder: string | null }[], now: number): { start: string[]; expired: string[]; waits: Record<string, Exclude<TomariHandoffWait, 'noWindow'>> } {
  const start: string[] = []
  const expired: string[] = []
  const waits: Record<string, Exclude<TomariHandoffWait, 'noWindow'>> = {}
  const busy = working.map(w => w.folder)
  for (const w of [...waiting].sort((a, b) => a.queuedAt - b.queuedAt)) {
    if (now - w.queuedAt >= TOMARI_HANDOFF_LIMITS.waitMs) { expired.push(w.requestId); continue }
    if (busy.length >= TOMARI_HANDOFF_LIMITS.running) { waits[w.requestId] = 'slots'; continue }
    if (busy.some(folder => tomariFoldersOverlap(folder, w.folder))) { waits[w.requestId] = 'folder'; continue }
    start.push(w.requestId)
    busy.push(w.folder)
  }
  return { start, expired, waits }
}

/** What makes two calls in one turn the same job (I3): all four, tidied; any one different is another job. */
export interface TomariHandoffJob {
  folder: string | null
  recordId?: string
  title: string
  message: string
}

/** Spaces and Unicode forms do not make another job; everything else does (a different first message is another job). */
const tidy = (text: string) => text.normalize('NFC').replace(/\s+/gu, ' ').trim()

export function tomariHandoffJobKey(job: TomariHandoffJob): string {
  return JSON.stringify([job.folder, job.recordId ?? null, tidy(job.title), tidy(job.message)])
}

/** One turn's intake ledger (I2, I3): the jobs it took, in order. Pure; `handoff-tool.ts` holds one per turn. */
export interface TomariTurnLedger {
  readonly jobs: readonly string[]
}

export const TOMARI_TURN_LEDGER_EMPTY: TomariTurnLedger = Object.freeze({ jobs: Object.freeze([]) as readonly string[] })

/**
 * A call of the turn asks to hand `key` on: `new` (counted now, before anything is awaited), `same` (this turn took
 * it already: the first call's answer is its answer), or `full` (the turn took `perTurn` jobs: nothing is handed on).
 */
export function tomariTurnIntake(ledger: TomariTurnLedger, key: string): { kind: 'new'; ledger: TomariTurnLedger } | { kind: 'same' | 'full'; ledger: TomariTurnLedger } {
  if (ledger.jobs.includes(key)) return { kind: 'same', ledger }
  if (ledger.jobs.length >= TOMARI_HANDOFF_LIMITS.perTurn) return { kind: 'full', ledger }
  return { kind: 'new', ledger: { jobs: [...ledger.jobs, key] } }
}

/** A job that was not handed on (not written, the gate or the 件 not checkable) gives its place back. */
export function tomariTurnRelease(ledger: TomariTurnLedger, key: string): TomariTurnLedger {
  return ledger.jobs.includes(key) ? { jobs: ledger.jobs.filter(k => k !== key) } : ledger
}

/**
 * What とまり's AI is told for each outcome (I7): fixed Japanese decided by the app, so the AI repeats facts, never an
 * explanation of its own. `same` is added to the first call's answer when the same job is asked again in the turn.
 */
export type TomariHandoffAnswerKind = 'starting' | `wait:${TomariHandoffWait}` | 'alreadyHanded' | 'existing' | 'same' | 'full'

export const TOMARI_HANDOFF_ANSWER_WORDS: Readonly<Record<TomariHandoffAnswerKind, string>> = Object.freeze({
  starting: '受け付けました。始めています。',
  'wait:slots': `受け付けました。順番待ちです（同時に動くのは${TOMARI_HANDOFF_LIMITS.running}つまで）。空いたら自動で始まります。`,
  'wait:folder': '受け付けました。順番待ちです（同じフォルダの仕事が終わってから始めます）。',
  'wait:noWindow': '受け付けました。順番待ちです（アプリの画面が開いたら始めます）。',
  alreadyHanded: 'この件はもう相談に渡してあります（始まるのを待っているか、始めたところです）。新しく渡しません。',
  existing: 'この件の相談がすでにあります。新しく作らず、tomari_relay_tell でその相談に伝えるか、その相談を開くよう伝えてください。',
  same: '同じ仕事は、この頼みの中ですでに受け付けています。2つ目は作りません。',
  full: `1回に渡せるのは${TOMARI_HANDOFF_LIMITS.perTurn}件までです。この仕事は渡していません。`,
})
