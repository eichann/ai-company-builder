// What the member asked with ［AI に直してもらう］, kept on this PC until the correction ended: the runner starts one that waits
// (`aiTurnQueue`), the set's card says where it stands and gives the words back when it was left halfway — nobody writes
// them twice. The one owner of that state; the server's own view of the set (`correction`, `correctedBy`) stays the truth of
// whether a correction runs. The words are never sent to the server nor logged.
import { correctedRunOf, type CorrectionAsk } from '../../../shared/ai-turn-steps/correction'
import type { AiTurnClaimResult } from '../../../shared/ai-turns'

export interface KeptAsk extends CorrectionAsk {
  /** `waiting`: the runner starts it; `started`: the server's correction began here; `refused`: it did not (`said`). */
  state: 'waiting' | 'started' | 'refused'
  said?: string
}

/** Opened again this long after the press, the app starts it no more: its words stay for the member's next press. */
const WAITS_MS = 12 * 60 * 60_000
/** Words nobody came back to are forgotten. */
const KEPT_MS = 14 * 24 * 60 * 60_000
const REFUSED = 'いまは直しを始められませんでした。少し待ってから、もう一度頼んでください。'

const keyOf = (companyId: string) => `correctionAsks:${companyId}`
const NONE: readonly KeptAsk[] = []
const kept = new Map<string, readonly KeptAsk[]>()
const listeners = new Set<() => void>()
/** Why the runner starts none now (the chosen AI, a pause…), in its words; null: only its turn. Never kept. */
let waitReason: string | null = null

const isAsk = (v: unknown): v is KeptAsk => {
  const a = typeof v === 'object' && v !== null ? v as Partial<KeptAsk> : {}
  return typeof a.of === 'string' && (a.correction === null || typeof a.correction === 'string') && typeof a.step === 'string' && typeof a.title === 'string'
    && typeof a.words === 'string' && typeof a.at === 'number' && (a.state === 'waiting' || a.state === 'started' || a.state === 'refused')
}

export function correctionAsks(companyId: string, now = Date.now()): readonly KeptAsk[] {
  const there = kept.get(companyId)
  if (there) return there
  let read: unknown = null
  try { read = JSON.parse(localStorage.getItem(keyOf(companyId)) ?? 'null') } catch { /* unreadable or unavailable: none */ }
  // One that had started when the app was closed runs nowhere now, and one asked long ago is not started unasked: their words stay.
  const asks = Array.isArray(read) ? read.filter(isAsk).filter(a => now - a.at < KEPT_MS).map((a): KeptAsk => (a.state === 'started' || (a.state === 'waiting' && now - a.at >= WAITS_MS) ? { ...a, state: 'refused' } : a)) : NONE
  kept.set(companyId, asks)
  return asks
}

function save(companyId: string, asks: readonly KeptAsk[]): void {
  kept.set(companyId, asks)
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
export function askCorrection(companyId: string, ask: Omit<CorrectionAsk, 'at'>, now = Date.now()): void {
  save(companyId, [...others(companyId, ask.of), { ...ask, at: now, state: 'waiting' }])
}

/** The words go: the correction ended, or the member stopped it. */
export function forgetCorrection(companyId: string, of: string): void {
  if (correctionAsks(companyId).some(a => a.of === of)) save(companyId, others(companyId, of))
}

/** The runner's claim was answered (one that only could not be asked now keeps waiting). */
export function correctionClaimed(companyId: string, key: string, at: number, result: AiTurnClaimResult): void {
  const of = correctedRunOf(key)
  if (!of || (!result.claimed && result.reason !== 'taken')) return
  change(companyId, of, at, a => (result.claimed ? { ...a, state: 'started', said: undefined } : { ...a, state: 'refused', said: result.said ?? REFUSED }))
}

/** The runner settled a correction (any other id: nothing). Left halfway, the words stay to go on with. */
export function correctionEnded(companyId: string, key: string, at: number, done: boolean): void {
  const of = correctedRunOf(key)
  if (!of) return
  if (done) { if (correctionAsks(companyId).some(a => a.of === of && a.at === at)) forgetCorrection(companyId, of) }
  else change(companyId, of, at, a => ({ ...a, state: 'refused', said: undefined }))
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
