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
 *   Two whose folders overlap never work at the same time (`tomariFoldersOverlap`).
 * - A handoff cut off (its tab or window closed while the AI worked or waited for an answer) is 「止まりました」, and
 *   nothing here ever turns a stopped one back into a waiting or a working one: it never resumes by itself.
 * - The app's lines name no consultation or record (records by id only): fixed words, ids in the line's id.
 */
import { isSameOrAncestorPath, normalizeRepoPath, pathKey } from '../../shared/core/paths'
import { closeStopsTheAI, type ChatWindowStatus } from './chat-windows'
import type { TomariHandoffFacts, TomariHandoffStatus } from './tomari-requests'

export const TOMARI_HANDOFF_LIMITS = Object.freeze({
  /** Handed consultations working at once (design §5-4). */
  running: 3,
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
 * Which waiting handoffs start now and which waited too long. Oldest first; a slot is taken only up to
 * `TOMARI_HANDOFF_LIMITS.running` with the ones working; one whose folder overlaps a working (or just started) one
 * waits, and a later one in another folder may go first. A clock turned back never makes a handoff expire.
 */
export function tomariHandoffStarts(waiting: readonly TomariHandoffWaiting[], working: readonly { folder: string | null }[], now: number): { start: string[]; expired: string[] } {
  const start: string[] = []
  const expired: string[] = []
  const busy = working.map(w => w.folder)
  for (const w of [...waiting].sort((a, b) => a.queuedAt - b.queuedAt)) {
    if (now - w.queuedAt >= TOMARI_HANDOFF_LIMITS.waitMs) { expired.push(w.requestId); continue }
    if (busy.length >= TOMARI_HANDOFF_LIMITS.running) continue
    if (busy.some(folder => tomariFoldersOverlap(folder, w.folder))) continue
    start.push(w.requestId)
    busy.push(w.folder)
  }
  return { start, expired }
}
