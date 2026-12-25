import { useState, type ComponentProps, type ReactNode } from 'react'
import { MESSAGE_ID_RE } from '../../shared/outbound-mail'
import { ownPoints } from '../../shared/step-deliverables'
import { RecordMailCard } from '../features/chat/components/PreparedMailCard'
import { PreparedSetCard, type SetDrawn } from '../features/chat/components/PreparedSetCard'
import { StepDeliverables } from '../features/plugin-steps/components/StepDeliverables'
import { useStepDeliverables } from '../features/plugin-steps/hooks/useStepDeliverables'

interface Props {
  companyId: string
  rootPath: string
  recordId: string
  renderPrepared: ComponentProps<typeof StepDeliverables>['renderPrepared']
  renderFile: ComponentProps<typeof StepDeliverables>['renderFile']
  /** Where the two stand in the record's page. */
  children: (parts: { set: ReactNode; made: ReactNode }) => ReactNode
}

/**
 * 「確かめて送る」 and 「AI が用意したもの」 of one record, from one read: the AI's 確かめる点 of what the set sends stands just
 * above its press, and then not a second time below. The points of another preparation stay below, never beside this press.
 * A message's own page has the card that sends it there (nothing else is prepared for a message).
 */
export function RecordPrepared({ companyId, rootPath, recordId, renderPrepared, renderFile, children }: Props) {
  const made = useStepDeliverables(companyId, rootPath, recordId)
  const [drawn, setDrawn] = useState<SetDrawn | null>(null)
  const points = drawn ? ownPoints(made.view, drawn.ids) : null
  // What the mail itself says it could not confirm comes first: the two are the same matters in two wordings.
  const above = drawn?.open && !drawn.unconfirmed ? points : null
  return children({
    set: MESSAGE_ID_RE.test(recordId) ? <RecordMailCard companyId={companyId} messageId={recordId} /> : <PreparedSetCard companyId={companyId} recordId={recordId} onDrawn={setDrawn} points={{ state: made.state, text: above, reread: made.reread }} />,
    made: <StepDeliverables view={made.view} questionsShown={above !== null} renderPrepared={renderPrepared} renderFile={renderFile} />,
  })
}
