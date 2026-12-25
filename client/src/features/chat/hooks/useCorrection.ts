import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import type { PreparedSetView } from '../../../../../shared/types/prepared-press'
import { correctionKey, type CorrectionAsk } from '../../../../shared/ai-turn-steps/correction'
import { useInterval } from '../../../shared/hooks/useInterval'
import { stopCorrection } from '../api'
import { askCorrection, correctionAsks, correctionWaitReason, forgetCorrection, subscribeCorrections, WAITS_MS, type KeptAsk } from '../correctionAsks'
import { correctionStage, type CorrectionStage } from '../correctionStage'

const NO_ASKS: readonly KeptAsk[] = []

function useAsks(companyId: string | undefined): readonly KeptAsk[] {
  return useSyncExternalStore(subscribeCorrections, () => (companyId ? correctionAsks(companyId) : NO_ASKS))
}

/** What the member asked to be corrected and the runner has not started yet. */
export function useWaitingCorrections(companyId: string | undefined): readonly CorrectionAsk[] {
  const asks = useAsks(companyId)
  return useMemo(() => asks.filter(a => a.state === 'waiting' && Date.now() - a.at < WAITS_MS), [asks])
}

/** How often a set being corrected is read again (the correction may run, or end, on another PC). */
const REREAD_MS = 5_000

export interface Correction {
  stage: CorrectionStage
  /** ［頼む］ with what the member wrote. */
  ask: (words: string) => void
  /** ［直すのをやめる］. */
  stop: () => void
  stopping: boolean
  /** Why ［直すのをやめる］ did not go. */
  stopError: string | null
}

/** Where ［AI に直してもらう］ stands for the set on the card, and the member's two presses. `reread`: read the set again. */
export function useCorrection(companyId: string, set: PreparedSetView, title: string, reread: () => void): Correction {
  const asks = useAsks(companyId)
  const waits = useSyncExternalStore(subscribeCorrections, correctionWaitReason)
  const stage = correctionStage(set, asks, waits)
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState<string | null>(null)
  useInterval(reread, stage.name === 'working' || stage.name === 'waiting' ? REREAD_MS : null)
  const ask = useCallback((words: string) => {
    if (!set.step || !stage.of) return
    setStopError(null)
    askCorrection(companyId, { of: stage.of, correction: stage.run, step: set.step, title, words: words.trim() })
  }, [companyId, set.step, stage.of, stage.run, title])
  const stop = useCallback(() => {
    const { of, run } = stage
    if (!of) return
    setStopping(true)
    setStopError(null)
    void stopCorrection(companyId, correctionKey(of), run).catch(() => ({ ok: false as const, error: '止められませんでした。もう一度押してください。' })).then(r => {
      if (r.ok) forgetCorrection(companyId, of)
      else setStopError(r.error)
      setStopping(false)
      reread()
    })
  }, [companyId, stage, reread])
  return { stage, ask, stop, stopping, stopError }
}
