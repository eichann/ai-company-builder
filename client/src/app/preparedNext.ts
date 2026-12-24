// 「次に確かめるもの」 of a meeting: what was prepared for it and waits for the member's own press (a mail to check, an
// approval…). One rule for every way in — the meeting's card (`NextToConfirm.tsx`) and ［はい］ on a row of やること, 受け箱 or
// the title bar (`usePreparedNext`): the records linked to it that are the member's あなた待ち now, and what they are to send
// themselves (`toSend`, main's word on the card: a message is no `work`, so あなたの番 never has it). No kind is named here.
import { useMemo, useRef, useState } from 'react'
import type { NoticesState } from '../../shared/notifications-app'
import type { RecordCardResult, RecordViewSummary } from '../../shared/record-views'
import { waitsForMember } from '../features/inbox/model'
import { refreshNotices } from '../features/notifications/api'
import { getRecordCard } from '../features/records/api'
import { useLatestRef } from '../shared/hooks/useLatestRef'
import { currentCompanyEra, inEra } from '../shared/lib/companyEra'

/** The ids of the member's あなた待ち (受け箱's own rule). */
const waitingIds = (notices: NoticesState): ReadonlySet<string> => new Set(notices.myTurn.items.filter(waitsForMember).map(i => i.id))

export function preparedFor(answer: RecordCardResult, waiting: ReadonlySet<string>): RecordViewSummary[] {
  if (!answer.success) return []
  const found = new Map<string, RecordViewSummary>()
  for (const { record } of answer.card.links) if (record && !record.finished && (record.toSend || waiting.has(record.id))) found.set(record.id, record)
  return [...found.values()]
}

/**
 * `show(meetingId)`: its question was answered on a row. Its card opens only when something is prepared already and the
 * member is still where they pressed (the same company and middle, no later answer). Nothing prepared, or not readable
 * now: nothing opens and nothing waits; the answer itself is saved, and what was prepared stays in あなた待ち.
 */
export function usePreparedNext({ companyId, notices, middle, openRecord }: { companyId: string | undefined; notices: NoticesState; /** The middle's tab. */ middle: string | null; openRecord: (recordId: string) => void }) {
  const waiting = useMemo(() => waitingIds(notices), [notices])
  const [reveal, setReveal] = useState<{ recordId: string; done: boolean } | null>(null)
  const presses = useRef(0)
  const middleNow = useLatestRef(middle)
  const show = async (meetingId: string): Promise<void> => {
    if (!companyId) return
    const era = currentCompanyEra()
    const press = ++presses.current
    try {
      // あなた待ち is read again now: the one on screen may be from before the mail was made, or sent.
      const [card, now] = await Promise.all([getRecordCard(companyId, meetingId), refreshNotices(companyId)])
      if (preparedFor(card, waitingIds(now)).length === 0) return
      if (!inEra(era) || press !== presses.current || middleNow.current !== middle) return
      setReveal({ recordId: meetingId, done: false })
      openRecord(meetingId)
    } catch { /* see above */ }
  }
  return { waiting, reveal, show: (meetingId: string) => { void show(meetingId) } }
}
