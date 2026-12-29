import { useState } from 'react'
import type { OperatorQuestion } from '../../../../shared/browser-stop-answer'
import { useInterval } from '../../../shared/hooks/useInterval'
import { getOperatorQuestion, type OperatorQuestionPort } from '../api'

const LOOK_MS = 1000

/**
 * The question of the site's operator that waits in this consultation, read from main's memory (no server) each second
 * while the consultation's AI works and is on the screen: an operator works only within such a turn. `aside`: the member
 * writes to the consultation instead — from the start when they were in the middle of it (`writing`).
 */
export function useOperatorQuestion({ companyId, conversationId, enabled, writing, port }: {
  companyId: string | undefined; conversationId: string | null; enabled: boolean; writing: () => boolean; port?: OperatorQuestionPort
}) {
  const [kept, setKept] = useState<{ of: string; question: OperatorQuestion; aside: boolean } | null>(null)
  // A question is of the consultation it was read for: an answer that comes after another one is shown is not that one's.
  const of = `${companyId}|${conversationId}`
  const shown = kept?.of === of ? kept : null
  const on = enabled && !!companyId && !!conversationId
  useInterval(() => {
    if (!companyId || !conversationId) return
    void (async () => {
      const q = await (port ? getOperatorQuestion(companyId, conversationId, port) : getOperatorQuestion(companyId, conversationId)).catch(() => null)
      setKept(was => (!q ? (was?.of === of ? null : was) : was?.of === of && was.question.id === q.id ? was : { of, question: q, aside: writing() }))
    })()
  }, on ? LOOK_MS : null)
  // Nothing is kept past the turn (or the tab) it was read in, a late answer neither.
  if (!on && kept) setKept(null)
  return {
    question: shown?.question ?? null,
    /** The reply box stands where the consultation's input is. */
    replying: shown !== null && !shown.aside,
    setAside: (aside: boolean) => setKept(was => was && { ...was, aside }),
  }
}
