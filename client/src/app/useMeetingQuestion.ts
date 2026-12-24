// 「どの〇〇の会議ですか？」 as the tasks feature's field shows it: on the meeting's own card (RecordBundleFieldBox) and where
// the member looks first (MeetingQuestion). ［はい］ links by itself, so who will see part of the meeting stands beside it
// before the press.
import { useState } from 'react'
import { meetingLinkSentence } from '../../shared/minutes-app'
import { meetingBundleWords, meetingSuggestedBundleText } from '../../shared/tasks'
import { declineMeetingBundle } from '../features/minutes/api'
import { useMeetingBundleQuestion } from '../features/minutes/hooks/useMeetingBundleQuestion'
import { linkMeetingBundle } from '../features/tasks/api'
import type { BundleQuestion } from '../features/tasks/components/BundleField'

interface QuestionArgs {
  companyId: string
  /** Null: not a meeting (nothing is asked). */
  meetingId: string | null
  /** The 〇〇 linked now: taken off, the question is read again. */
  linkedId?: string | null
  /** The department's kind's name (「案件」). */
  word: string
  onLinked: (bundle: { id: string; title: string }) => void
  onDeclined: () => void
}

/** The question, with the one 〇〇 it suggests when there is no other near one and who will see part of the meeting is known. */
export type MeetingQuestion = BundleQuestion & { only?: { id: string; title: string } }

/** The question as the field shows it; null while it is read, undefined when it is not the member's to answer. */
export function useMeetingQuestion({ companyId, meetingId, linkedId = null, word, onLinked, onDeclined }: QuestionArgs): MeetingQuestion | null | undefined {
  const { asked, again } = useMeetingBundleQuestion(companyId, meetingId, linkedId)
  const [declined, setDeclined] = useState(false)
  if (!meetingId) return undefined
  if (!asked) return null
  if (!asked.success || !asked.canChoose) return undefined
  const words = meetingBundleWords(word)
  if (declined || asked.noBundle) return { text: words.declined }
  const s = asked.suggested
  return {
    text: s ? meetingSuggestedBundleText(s) : words.question,
    ...(asked.likely ? { likely: asked.likely } : {}),
    none: {
      label: words.noneLong,
      press: async () => {
        const r = await declineMeetingBundle(companyId, meetingId)
        if (!r.success) return r.error
        setDeclined(true)
        onDeclined()
        return null
      },
    },
    ...(s ? {
      pick: 'ちがう／選ぶ',
      // Who will see it not known (the read failed): no ［はい］, which would link without having said it.
      ...(!asked.viewers ? { note: 'だれに見えるかを確かめられませんでした', again: { label: 'もう一度確かめる', press: async () => { await again(); return null } } } : {
        note: meetingLinkSentence(s.typeLabel ?? word, asked.viewers),
        ...(s.others ? {} : { only: { id: s.id, title: s.title } }),
        yes: async () => {
          // The question was read earlier: linked only while none is, never over what someone chose meanwhile.
          const r = await linkMeetingBundle(companyId, meetingId, s.id, { onlyWhileUnlinked: true })
          if (!r.success) return r.error
          onLinked(s)
          return null
        },
      }),
    } : {}),
  }
}
