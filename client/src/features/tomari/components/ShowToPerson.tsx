// 「人に見てもらう…」 after a review (とまり design N19, piece U5): a step of TomariReviewChoice.
import { useMemo, useState } from 'react'
import { Button } from '../../../shared/ui/primitives'
import type { AskProposalCardRef } from '../../../../shared/ask-proposals'
import { SHOW_TO_PERSON_WORDS as S, showPlaceOf } from '../../../../shared/show-to-person'
import { AskProposalCard } from '../../chat/components/AskProposalCard'
import type { DocumentOpeners } from '../api/showToPerson'
import type { ReviewEnd } from '../reviewEnd'

/**
 * 「人に見てもらう…」 (U5): the people the server says could open the document (asked at the press, `openers`; nobody else
 * is listed), then the 「頼む案」 card for the one chosen, carrying the document. Nothing is created until its ［頼む］, which
 * asks the server again.
 */
export function ShowToPerson({ end, openers, back }: { end: ReviewEnd; openers: DocumentOpeners | null; back: () => void }) {
  const [chosen, setChosen] = useState<string | null>(null)
  const card = useMemo<AskProposalCardRef | null>(() => (chosen === null ? null : {
    id: `review-ask-${end.seq}-${chosen}`, companyId: end.companyId, conversationId: null,
    title: S.title(end.document.split('/').pop() || end.document), assignee: chosen, due: null,
    place: showPlaceOf(end.document), basis: null, material: end.document, at: new Date().toISOString(),
  }), [chosen, end])

  if (card) return <div data-review-show><AskProposalCard card={card} heading={S.heading} lead={S.lead} /></div>
  return (
    <div className="space-y-1.5" data-review-show>
      {openers === null && <p className="text-text-muted" aria-live="polite">{S.reading}</p>}
      {openers?.kind === 'failed' && <p className="text-text-muted" role="alert">{S.failed}</p>}
      {openers?.kind === 'people' && !openers.linkable && <p className="text-text-muted">{S.notLinkable}</p>}
      {openers?.kind === 'people' && openers.linkable && openers.people.length === 0 && <p className="text-text-muted">{S.nobody}</p>}
      {openers?.kind === 'people' && openers.linkable && openers.people.length > 0 && <>
        <p className="text-text-muted">{S.choose}</p>
        <div className="flex flex-wrap gap-1.5">
          {openers.people.map(p => <Button key={p.userId} size="sm" onClick={() => setChosen(p.userId)}>{p.name}さん</Button>)}
        </div>
      </>}
      <Button size="sm" variant="ghost" onClick={back}>{S.back}</Button>
    </div>
  )
}
