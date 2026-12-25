import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'
import type { PreparedSetView } from '../../../../../shared/types/prepared-press'
import { correctionKey, type CorrectionAsk } from '../../../../shared/ai-turn-steps/correction'
import { useInterval } from '../../../shared/hooks/useInterval'
import { stopCorrection } from '../api'
import { askCorrection, correctionAsks, correctionWaitReason, forgetCorrection, subscribeCorrections, type KeptAsk } from '../correctionAsks'
import { consultationStatusOfConversation, subscribeConsultationStatuses } from '../consultationStatusStore'
import { correctionStage, type CorrectionStage } from '../correctionStage'

const NONE_LEFT: readonly string[] = []
const NO_ASKS: readonly KeptAsk[] = []
const NO_STAGE: CorrectionStage = { name: 'none', of: null, run: null, words: '', said: null }

function useAsks(companyId: string | undefined): readonly KeptAsk[] {
  return useSyncExternalStore(subscribeCorrections, () => (companyId ? correctionAsks(companyId) : NO_ASKS))
}

/** What the member asked to be corrected and the runner has not started yet. */
export function useWaitingCorrections(companyId: string | undefined): readonly CorrectionAsk[] {
  const asks = useAsks(companyId)
  return useMemo(() => asks.filter(a => a.state === 'waiting'), [asks])
}

/** How often a set being corrected is read again (the correction may run, or end, on another PC). */
const REREAD_MS = 5_000

export interface Correction {
  stage: CorrectionStage
  /** ［頼む］ with what the member wrote. */
  ask: (words: string, left: readonly string[]) => void
  /** What each slot was about when its correction was asked here (`KeptAsk.targets`); undefined: not known. */
  was: KeptAsk['targets']
  /** The 案 unticked before the set was corrected, as kept with what was asked. */
  left: readonly string[]
  /** ［直すのをやめる］. */
  stop: () => void
  stopping: boolean
  /** Why ［直すのをやめる］ did not go. */
  stopError: string | null
}

/** Where ［AI に直してもらう］ stands for the set on the card, and the member's two presses. `set`: null while none is drawn; `reread`: read it again (one that stays the same function). */
export function useCorrection(companyId: string, set: PreparedSetView | null, title: string, targets: KeptAsk['targets'], reread: () => void): Correction {
  const asks = useAsks(companyId)
  // What was asked moved on (started, refused, ended): the set read before may no longer be the one to send, so it is read again.
  const moved = useCallback((changed: () => void) => subscribeCorrections(() => { changed(); reread() }), [reread])
  const waits = useSyncExternalStore(moved, correctionWaitReason)
  // What its AI does now, as 「AIへの相談」 says it (only one that runs in this window).
  const conversationId = asks.find(a => a.state === 'started' && (a.of === set?.runId || a.of === set?.correction?.of))?.conversationId
  const doing = useSyncExternalStore(subscribeConsultationStatuses, () => {
    const status = conversationId ? consultationStatusOfConversation(conversationId) : undefined
    return status?.state === 'working' ? status.line : null
  })
  const stage = set ? correctionStage(set, asks, waits, doing) : NO_STAGE
  const [stopping, setStopping] = useState(false)
  const [stopError, setStopError] = useState<string | null>(null)
  useInterval(reread, stage.name === 'working' || stage.name === 'waiting' ? REREAD_MS : null)
  const ask = useCallback((words: string, left: readonly string[]) => {
    if (!set?.step || !stage.of) return
    setStopError(null)
    askCorrection(companyId, { of: stage.of, correction: stage.run, step: set.step, title, words: words.trim(), left: [...left], targets })
  }, [companyId, set?.step, stage.of, stage.run, title, targets])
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
  const left = asks.find(a => a.of === set?.runId)?.left ?? asks.find(a => a.of === set?.correction?.of)?.left ?? NONE_LEFT
  return { stage, ask, left, was: asks.find(a => a.of === set?.correction?.of)?.targets, stop, stopping, stopError }
}
