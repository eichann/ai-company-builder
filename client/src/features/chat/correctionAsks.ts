// What the member asked with ［AI に直してもらう］, kept on this PC until the correction ended: the runner starts one that waits
// (`aiTurnQueue`), the set's card says where it stands and gives the words back when it was left halfway — nobody writes
// them twice. The one owner of that state; the server's own view of the set (`correction`, `correctedBy`) stays the truth of
// whether a correction runs. The words are never sent to the server nor logged.
import { correctedRunOf, correctionKey, type CorrectionAsk } from '../../../shared/ai-turn-steps/correction'
import { useAuthStore } from '../../stores/authStore'
import type { AiTurnClaimResult, AiTurnSettleResult } from '../../../shared/ai-turns'

export interface KeptAsk extends CorrectionAsk {
  /** `waiting`: the runner starts it (`said`: why the last try did not); `started`: the server's correction began here; `refused`: it did not (`said`); `over`: only `left` and `targets` are kept, no words. */
  state: 'waiting' | 'started' | 'refused' | 'over'
  /** The 案 the member had unticked (ids): still unticked on the corrected set, wherever its card is drawn again. */
  left?: string[]
  /** What each slot was about when the member asked (slot → the record's or mail's id): a corrected one about another is never folded away. */
  targets?: Readonly<Record<string, string>>
  said?: string
  /** The consultation it started in (the card says what its AI is doing). */
  conversationId?: string
}

/** Opened again this long after the press, the app starts it no more: its words stay for the member's next press. */
const WAITS_MS = 12 * 60 * 60_000
/** Words nobody came back to are forgotten. */
const KEPT_MS = 14 * 24 * 60 * 60_000
const UNREACHED = 'サーバーにつながらないため、まだ始めていません。つながったら、AI が直し始めます'
const NOT_NOW = 'いまは AI を使えないため、まだ始めていません。使えるようになったら、AI が直し始めます'
const REFUSED = 'いまは直しを始められませんでした。少し待ってから、もう一度頼んでください。'

/** Per member: another account on this PC reads none of them. */
const keyOf = (companyId: string) => `correctionAsks:${companyId}:${useAuthStore.getState().user?.id ?? ''}`
const NONE: readonly KeptAsk[] = []
const kept = new Map<string, readonly KeptAsk[]>()
const listeners = new Set<() => void>()
/** Why the runner starts none now (the chosen AI, a pause…), in its words; null: only its turn. Never kept. */
let waitReason: string | null = null

const isAsk = (v: unknown): v is KeptAsk => {
  const a = typeof v === 'object' && v !== null ? v as Partial<KeptAsk> : {}
  return typeof a.of === 'string' && (a.correction === null || typeof a.correction === 'string') && typeof a.step === 'string' && typeof a.title === 'string'
    && typeof a.words === 'string' && typeof a.at === 'number' && (a.state === 'waiting' || a.state === 'started' || a.state === 'refused' || a.state === 'over')
    && (a.left === undefined || (Array.isArray(a.left) && a.left.every(x => typeof x === 'string')))
}

export function correctionAsks(companyId: string, now = Date.now()): readonly KeptAsk[] {
  const there = kept.get(keyOf(companyId))
  if (there) return there
  let read: unknown = null
  try { read = JSON.parse(localStorage.getItem(keyOf(companyId)) ?? 'null') } catch { /* unreadable or unavailable: none */ }
  // One that had started when the app was closed runs nowhere now, and one asked long ago is not started unasked: their words stay.
  const asks = Array.isArray(read) ? read.filter(isAsk).filter(a => now - a.at < KEPT_MS).map((a): KeptAsk => (a.state === 'started' || (a.state === 'waiting' && now - a.at >= WAITS_MS) ? { ...a, state: 'refused' } : a)) : NONE
  kept.set(keyOf(companyId), asks)
  return asks
}

function save(companyId: string, asks: readonly KeptAsk[]): void {
  kept.set(keyOf(companyId), asks)
  try {
    if (asks.length > 0) localStorage.setItem(keyOf(companyId), JSON.stringify(asks))
    else localStorage.removeItem(keyOf(companyId))
  } catch { /* unavailable: this run of the app only */ }
  for (const l of listeners) l()
}

const others = (companyId: string, of: string) => correctionAsks(companyId).filter(a => a.of !== of)
/** `at`: the press it is of. What comes back of an earlier press changes nothing of a newer one. */
const change = (companyId: string, of: string, at: number, to: (a: KeptAsk) => KeptAsk) => {
  const mine = correctionAsks(companyId).find(a => a.of === of && a.at === at)
  if (mine) save(companyId, [...others(companyId, of), to(mine)])
}

/** ［頼む］. */
export function askCorrection(companyId: string, ask: Omit<CorrectionAsk, 'at'> & Pick<KeptAsk, 'left' | 'targets'>, now = Date.now()): void {
  // Asked to go on with one left halfway: what it was about is what was kept at the first press.
  const targets = ask.targets ?? correctionAsks(companyId).find(a => a.of === ask.of)?.targets
  save(companyId, [...others(companyId, ask.of), { ...ask, ...(targets ? { targets } : {}), at: now, state: 'waiting' }])
}

/** The words go: the correction ended, or the member stopped it. What they unticked and what it was about stay. */
export function forgetCorrection(companyId: string, of: string): void {
  const mine = correctionAsks(companyId).find(a => a.of === of)
  if (mine) save(companyId, [...others(companyId, of), ...(mine.left?.length || mine.targets ? [{ of, correction: null, step: mine.step, title: '', words: '', at: mine.at, state: 'over' as const, left: mine.left, targets: mine.targets }] : [])])
}

/** Whether this very press still waits (not stopped, nor asked again with other words, since the runner chose it). */
export const correctionWaits = (companyId: string, key: string, at: number): boolean =>
  correctionAsks(companyId).some(a => a.of === correctedRunOf(key) && a.at === at && a.state === 'waiting')

/** The runner's claim was answered. One that only could not be asked now keeps waiting, and says why. */
export function correctionClaimed(companyId: string, key: string, at: number, result: AiTurnClaimResult, conversationId?: string): void {
  const of = correctedRunOf(key)
  if (!of) return
  if (!result.claimed && result.reason !== 'taken') {
    const said = result.said ?? (result.reason === 'unavailable' ? UNREACHED : NOT_NOW)
    change(companyId, of, at, a => ({ ...a, said }))
    return
  }
  change(companyId, of, at, a => (result.claimed ? { ...a, state: 'started', said: undefined, conversationId } : { ...a, state: 'refused', said: result.said ?? REFUSED }))
}

/** The runner settled a correction (any other id: nothing). Left halfway, the words stay to go on with. */
export function correctionEnded(companyId: string, key: string, at: number, done: boolean): void {
  const of = correctedRunOf(key)
  if (!of) return
  if (done) { if (correctionAsks(companyId).some(a => a.of === of && a.at === at)) forgetCorrection(companyId, of) }
  else change(companyId, of, at, a => ({ ...a, state: 'refused', said: undefined }))
}

/**
 * A correction is the runner's alone: once the runner is gone (another company shown, the window read again) its AI stopped with
 * it, so the next one has main give the run back — else the set would say an AI is at it, with nobody there. Asked at a runner's first look.
 */
export async function giveBackCorrections(companyId: string, settle: (key: string) => Promise<AiTurnSettleResult>): Promise<void> {
  await Promise.all(correctionAsks(companyId).filter(a => a.state === 'started' || a.state === 'refused').map(async a => {
    const key = correctionKey(a.of)
    const r = await settle(key).catch((): AiTurnSettleResult => ({ outcome: 'unknown' }))
    if (r.outcome !== 'unknown' || a.state === 'started') correctionEnded(companyId, key, a.at, r.outcome === 'done')
  }))
}

export function subscribeCorrections(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function noteCorrectionWait(reason: string | null): void {
  if (reason === waitReason) return
  waitReason = reason
  for (const l of listeners) l()
}

export const correctionWaitReason = (): string | null => waitReason
