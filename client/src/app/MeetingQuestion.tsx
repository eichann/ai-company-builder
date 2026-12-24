// 「『…』の会議ですか？」 asked where the member looks first: under the meeting's row in 受け箱 and at the top of
// 「議事録を確認する」. Composed here: the question is the minutes feature's, the field and its chooser the tasks feature's.
import { useState } from 'react'
import { meetingBundleWords } from '../../shared/tasks'
import { linkMeetingBundle } from '../features/tasks/api'
import { BundleField } from '../features/tasks/components/BundleField'
import { useMeetingLinkConfirm } from './useMeetingLinkConfirm'
import { useReadyThanks } from './useLinkAndSend'
import { useMeetingQuestion } from './useMeetingQuestion'
import { SMALL_BUTTON } from '../shared/ui/RecordPage'

/** Where the thanks prepared for the meeting is confirmed: its own card. */
export interface ThanksOnCard {
  /** The member's あなた待ち, made anew with every reading of the notices (`usePreparedNext`). */
  waiting: ReadonlySet<string>
  /** Opens the meeting's card; absent: it is on screen beside the question. */
  openCard?: () => void
}

/** What the question was answered with (`title`: linked to it; null: 〇〇はない). */
export function MeetingAnswered({ title, word }: { title: string | null; word: string }) {
  return <p role="status" className="text-small text-success-text">{title === null ? meetingBundleWords(word).declined : `「${title}」につなぎました`}</p>
}

export function MeetingQuestion({ companyId, meetingId, word, thanks, onAnswered }: {
  companyId: string; meetingId: string; word: string
  /**
   * While a thanks can go together with the link, this place has no ［はい］ and leads to the card, where the whole mail is
   * read before the one press for both: a mail is never sent from a place that does not show it.
   */
  thanks?: ThanksOnCard
  /** Linked to `title`, or null: 〇〇はない. */
  onAnswered: (title: string | null) => void
}) {
  const [linked, setLinked] = useState<string | null>(null)
  const confirm = useMeetingLinkConfirm(companyId)
  const done = (b: { title: string }) => { setLinked(b.title); onAnswered(b.title) }
  const question = useMeetingQuestion({ companyId, meetingId, word, onLinked: done, onDeclined: () => onAnswered(null) })
  const ready = useReadyThanks({ companyId, meetingId, targetId: linked === null ? question?.only?.id ?? null : null, waiting: thanks?.waiting ?? null })
  if (linked !== null) return <MeetingAnswered title={linked} word={word} />
  if (!question) return null
  // ［はい］ only once it is known that nothing goes with it.
  const shown = ready === null ? question : { ...question, yes: undefined, ...(ready ? { note: undefined } : {}) }
  return <>
    <BundleField companyId={companyId} bundle={null} word={word} canSet busy={false} question={shown}
      onSet={async b => {
        if (!await confirm.agreed(b, word)) return null
        const r = await linkMeetingBundle(companyId, meetingId, b.id, { onlyWhileUnlinked: true })
        if (!r.success) return r.error
        done(b)
        return null
      }}
      onRemove={async () => null} />
    {ready && <div role="note" className="mt-1.5 flex flex-wrap items-center gap-2 text-small text-text">
      <span className="min-w-0 flex-1">{thanks?.openCard ? 'お礼のメールも用意できています。会議のカードで、一緒に確かめて送れます。' : '右のカードで、お礼と一緒に確かめて送れます。'}</span>
      {thanks?.openCard && <button type="button" onClick={thanks.openCard} className={SMALL_BUTTON}>お礼と一緒に確かめる</button>}
    </div>}
    {confirm.dialog}
  </>
}
