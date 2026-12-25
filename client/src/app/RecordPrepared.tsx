import { useCallback, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { monthDay } from '../../shared/minutes-app'
import { MESSAGE_ID_RE } from '../../shared/outbound-mail'
import { ownPoints } from '../../shared/step-deliverables'
import { RecordMailCard } from '../features/chat/components/PreparedMailCard'
import { PreparedSetCard, type SetDrawn } from '../features/chat/components/PreparedSetCard'
import { StepDeliverables } from '../features/plugin-steps/components/StepDeliverables'
import { getRecordCard } from '../features/records/api'
import { useStepDeliverables } from '../features/plugin-steps/hooks/useStepDeliverables'

interface Props {
  companyId: string
  rootPath: string
  recordId: string
  /** The record's title and its type's label, once its card below was read (the tab shows the same). */
  look?: { title: string; typeLabel?: string | null }
  renderPrepared: ComponentProps<typeof StepDeliverables>['renderPrepared']
  renderFile: ComponentProps<typeof StepDeliverables>['renderFile']
  /** Where the two stand in the record's page. */
  children: (parts: { set: ReactNode; made: ReactNode }) => ReactNode
}

/**
 * 「確かめて送る」 and 「AI が用意したもの」 of one record, from one read: the AI's 確かめる点 of what the set sends stands just
 * above its press, and then not a second time below. The points of another preparation stay below, never beside this press.
 * The set says which record it is of, and the day of the meeting it was prepared from: only when its things name one and
 * the member can read it, else nothing of it is said.
 * A message's own page has the card that sends it there (nothing else is prepared for a message).
 */
export function RecordPrepared({ companyId, rootPath, recordId, look, renderPrepared, renderFile, children }: Props) {
  const made = useStepDeliverables(companyId, rootPath, recordId)
  const [drawn, keepDrawn] = useState<SetDrawn | null>(null)
  const [meeting, setMeeting] = useState<{ id: string; day: string } | null>(null)
  const asked = useRef<string | null>(null)
  const setDrawn = useCallback((now: SetDrawn | null) => {
    keepDrawn(now)
    const id = now?.meetingId ?? null
    if (id === null || asked.current === id) return
    asked.current = id
    void getRecordCard(companyId, id).then(r => {
      // Not read now: asked again when the set is read again.
      if (!r.success) { asked.current = null; return }
      const { detail } = r.card
      setMeeting({ id, day: detail?.kind === 'meeting' ? monthDay(detail.at) : '' })
    }, () => { asked.current = null })
  }, [companyId])
  const meetingDay = meeting && meeting.id === drawn?.meetingId ? meeting.day || null : null
  const points = drawn ? ownPoints(made.view, drawn.ids) : null
  // What the mail itself says it could not confirm comes first: the two are the same matters in two wordings.
  const above = drawn?.open && !drawn.unconfirmed ? points : null
  return children({
    set: MESSAGE_ID_RE.test(recordId) ? <RecordMailCard companyId={companyId} messageId={recordId} /> : <PreparedSetCard companyId={companyId} recordId={recordId} onDrawn={setDrawn} about={look?.typeLabel ? { typeLabel: look.typeLabel, title: look.title, meetingDay } : undefined} points={{ state: made.state, text: above, reread: made.reread }} />,
    made: <StepDeliverables view={made.view} questionsShown={above !== null} renderPrepared={renderPrepared} renderFile={renderFile} />,
  })
}
