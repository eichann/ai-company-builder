// Where ［AI に直してもらう］ stands for the set on the card: the server's view of the set first (another PC may be at work on
// it), then what the member asked here. Pure.
import type { PreparedSetView } from '../../../../shared/types/prepared-press'
import type { KeptAsk } from './correctionAsks'

export interface CorrectionStage {
  /**
   * `none`: no correction is under way — the set is as it can be pressed. `waiting`: asked here, not started. `working`: an
   * AI is at it. `halted`: left halfway; what was there before cannot be sent any more, and nobody is at it.
   */
  name: 'none' | 'waiting' | 'working' | 'halted'
  /** The run ［頼む］ corrects; null: this set cannot be corrected (a server without it). */
  of: string | null
  /** The correction already open, when there is one. */
  run: string | null
  /** What the member wrote last, while it is not done. */
  words: string
  /** Why it did not start, or why it still waits. */
  said: string | null
}

export function correctionStage(set: Pick<PreparedSetView, 'runId' | 'step' | 'readiness' | 'correction'>, asks: readonly KeptAsk[], waits: string | null = null): CorrectionStage {
  // The correction is this set's own run until it ends; ended, the set is corrected like any other.
  const open = set.correction !== undefined && (set.readiness === 'preparing' || set.readiness === 'stopped')
  const of = open ? set.correction!.of : set.runId
  const run = open ? set.runId : null
  const ask = asks.find(a => a.of === of)
  const words = ask?.words ?? ''
  if (set.step === undefined) return { name: open ? 'working' : 'none', of: null, run, words: '', said: null }
  if (ask?.state === 'waiting') return { name: 'waiting', of, run, words, said: waits }
  // `started` here is the word of this very app, newer than a set read a moment ago.
  if (ask?.state === 'started' || (open && set.correction!.working === true)) return { name: 'working', of, run, words, said: null }
  return { name: open ? 'halted' : 'none', of, run, words, said: ask?.said ?? null }
}

/** Whether the set may be sent as far as its correction goes: never while one waits, runs or was left halfway. */
export const maySendCorrected = (stage: CorrectionStage): boolean => stage.name === 'none'

export const CORRECTION_WORDS = {
  open: 'AI に直してもらう',
  goOn: '続きを直してもらう',
  field: 'どこを直しますか',
  ask: '頼む',
  close: 'やめる',
  stop: '直すのをやめる',
  stopping: '止めています…',
  before: '直し始めると、いまの内容は送れなくなります。',
  waiting: 'ほかの作業が終わったら、AI が直し始めます',
  working: 'AI が直しています',
  halted: '直しが途中で止まっています。前の内容は送れません',
  done: '直しました。変わった所を確かめてください',
} as const

/** The card's one line while a correction stands there or has just ended; null: the card's own. */
export function correctionLine(set: PreparedSetView, stage: CorrectionStage): string | null {
  if (stage.name === 'waiting') return stage.said ?? CORRECTION_WORDS.waiting
  if (stage.name === 'working') return CORRECTION_WORDS.working
  if (stage.name === 'halted') return CORRECTION_WORDS.halted
  return set.correction ? CORRECTION_WORDS.done : null
}

/** What must stay in sight: what is not corrected, why it did not start or stop. Never behind ［くわしく］. */
export function correctionAlerts(set: PreparedSetView, { stage, stopError }: { stage: CorrectionStage; stopError: string | null }): string[] {
  const left = stage.name === 'none' ? (set.correction?.left ?? []).map(l => `直っていない所：${l}`) : []
  return [...left, ...(stage.said && stage.name !== 'waiting' ? [stage.said] : []), ...(stopError ? [stopError] : [])]
}
