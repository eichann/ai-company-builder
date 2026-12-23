import { useCallback, useState } from 'react'
import type { MeetingBundleQuestionResult } from '../../../../shared/minutes-app'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { bundleViewers, getMeetingBundleQuestion } from '../api'

/** The question, with who sees the suggested まとまり (null: not known, or none suggested). */
export type AskedBundle =
  | (Extract<MeetingBundleQuestionResult, { success: true }> & { viewers: Awaited<ReturnType<typeof bundleViewers>> })
  | Extract<MeetingBundleQuestionResult, { success: false }>

const read = async (companyId: string, meetingId: string): Promise<AskedBundle> => {
  const r = await getMeetingBundleQuestion(companyId, meetingId)
  return r.success ? { ...r, viewers: r.suggested ? await bundleViewers(companyId, r.suggested.id) : null } : r
}

/**
 * A meeting card's 「どのまとまりの会議ですか？」 (null while loading, or for what is no meeting), read
 * when the card opens and when its まとまり changes (`linkedId`): one taken off makes it askable again.
 * Shown only once who will see part of the meeting was asked too: ［はい］ links without a second question.
 * `again` reads it once more (［もう一度確かめる］); what is shown stays when that fails.
 */
export function useMeetingBundleQuestion(companyId: string, meetingId: string | null, linkedId: string | null): { asked: AskedBundle | null; again: () => Promise<void> } {
  const [result, setResult] = useState<AskedBundle | null>(null)
  // Read through useIpcEvent with nothing to listen to: the renderer's effect count is capped.
  const once = useCallback((listener: (at: { meetingId: string | null; linkedId: string | null }) => void) => { listener({ meetingId, linkedId }) }, [meetingId, linkedId])
  useIpcEvent(once, at => {
    if (!at.meetingId) return
    void read(companyId, at.meetingId).then(setResult, () => setResult({ success: false, error: '表示できませんでした。' }))
  })
  return {
    asked: result,
    again: async () => {
      if (!meetingId) return
      const next = await read(companyId, meetingId).catch(() => null)
      if (next?.success) setResult(next)
    },
  }
}
