// 「『…』の会議ですか？」 asked where the member looks first: under the meeting's row in 受け箱 and at the top of
// 「議事録を確認する」. Composed here: the question is the minutes feature's, the field and its chooser the tasks feature's.
import { useState } from 'react'
import { meetingBundleWords } from '../../shared/tasks'
import { linkMeetingBundle } from '../features/tasks/api'
import { BundleField } from '../features/tasks/components/BundleField'
import { useMeetingLinkConfirm } from './useMeetingLinkConfirm'
import { useMeetingQuestion } from './useMeetingQuestion'

/** What the question was answered with (`title`: linked to it; null: 〇〇はない). */
export function MeetingAnswered({ title, word }: { title: string | null; word: string }) {
  return <p role="status" className="text-small text-success-text">{title === null ? meetingBundleWords(word).declined : `「${title}」につなぎました`}</p>
}

export function MeetingQuestion({ companyId, meetingId, word, onAnswered }: {
  companyId: string; meetingId: string; word: string
  /** Linked to `title`, or null: 〇〇はない. */
  onAnswered: (title: string | null) => void
}) {
  const [linked, setLinked] = useState<string | null>(null)
  const confirm = useMeetingLinkConfirm(companyId)
  const done = (b: { title: string }) => { setLinked(b.title); onAnswered(b.title) }
  const question = useMeetingQuestion({ companyId, meetingId, word, onLinked: done, onDeclined: () => onAnswered(null) })
  if (linked !== null) return <MeetingAnswered title={linked} word={word} />
  if (!question) return null
  return <>
    <BundleField companyId={companyId} bundle={null} word={word} canSet busy={false} question={question}
      onSet={async b => {
        if (!await confirm.agreed(b, word)) return null
        const r = await linkMeetingBundle(companyId, meetingId, b.id, { onlyWhileUnlinked: true })
        if (!r.success) return r.error
        done(b)
        return null
      }}
      onRemove={async () => null} />
    {confirm.dialog}
  </>
}
