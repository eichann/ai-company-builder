import { memo, useContext, useState } from 'react'
import { PencilSimpleLine } from '@phosphor-icons/react'
import { Button } from '../../../shared/ui/primitives'
import { STATE_BOX, type StateBoxTone } from '../../../shared/ui/stateStyles'
import { pressParagraphProposal, type ParagraphRewritePort } from '../api/paragraphProposal'
import { PARAGRAPH_PROPOSAL_WORDS as W, type ParagraphProposalCardRef, type ParagraphRewriteOutcome } from '../../../../shared/paragraph-proposals'
import { CardAnsweredContext } from '../cardAnswered'

type Phase = 'proposed' | 'done' | 'closed'

function outcomeView(r: ParagraphRewriteOutcome, undoing: boolean): { tone: StateBoxTone; text: string; phase: Phase | null } {
  switch (r.kind) {
    case 'done': return { tone: 'ok', text: W.done, phase: 'done' }
    case 'undone': return { tone: 'ok', text: W.undone, phase: 'closed' }
    case 'already': return { tone: 'info', text: W.already, phase: 'closed' }
    case 'changed': return { tone: 'warn', text: undoing ? W.changedSinceDone : W.changed, phase: 'closed' }
    case 'gone': return { tone: 'info', text: undoing ? W.goneUndo : W.gone, phase: 'closed' }
    case 'not-kept': return { tone: 'error', text: W.notKept, phase: null }
    case 'cannot': return { tone: 'warn', text: W.cannot, phase: 'closed' }
    case 'failed': return { tone: 'error', text: W.error, phase: null }
  }
}

/**
 * 「段落の書き換え案」 (client/shared/paragraph-proposals.ts), drawn by the app. Nothing changes until the member presses
 * ［この段落を書き換える］: main rewrites that paragraph only, after keeping the file's version; the press sends the card's id
 * alone. ［元に戻す］ follows while nothing else changed the file.
 */
export const ParagraphProposalCard = memo(function ParagraphProposalCard({ card, port }: { card: ParagraphProposalCardRef; port?: ParagraphRewritePort }) {
  const [phase, setPhase] = useState<Phase>('proposed')
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<{ tone: StateBoxTone; text: string } | null>(null)
  const answered = useContext(CardAnsweredContext)

  const run = async (undoing: boolean) => {
    if (busy) return
    setBusy(true)
    setOutcome(null)
    try {
      const r = await pressParagraphProposal(card.companyId, card.id, undoing, port)
      const v = outcomeView(r, undoing)
      setOutcome({ tone: v.tone, text: v.text })
      if (v.phase) setPhase(v.phase)
      if (!undoing && v.phase) answered?.(card.id)
    } catch {
      setOutcome({ tone: 'error', text: W.error })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div role="group" aria-label={W.heading} data-paragraph-proposal className={`my-2 rounded-card border p-3 ${STATE_BOX.plain}`}>
      <div className="flex items-center gap-1.5 text-body font-strong text-text">
        <PencilSimpleLine size={15} weight="bold" aria-hidden className="text-text-muted" />
        {W.heading}
      </div>
      {phase === 'proposed' && <p className="mt-1 text-small text-text-muted">{W.lead}</p>}
      <div className="mt-2 space-y-2 text-small">
        <div className="flex gap-2"><span className="shrink-0 text-text-muted">{W.file}</span><span className="min-w-0 break-all text-text">{card.fileName}</span></div>
        <div>
          <div className="text-text-muted">{W.before}</div>
          <p data-paragraph-before className="mt-0.5 whitespace-pre-wrap text-text-muted line-through">{card.before}</p>
        </div>
        <div>
          <div className="text-text-muted">{W.after}</div>
          <p data-paragraph-after className="mt-0.5 whitespace-pre-wrap text-text">{card.after}</p>
        </div>
      </div>
      {outcome && <div role={outcome.tone === 'error' ? 'alert' : 'status'} className={`mt-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX[outcome.tone]}`}>{outcome.text}</div>}
      {phase === 'proposed' && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void run(false)}>{busy ? W.pressing : W.press}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setOutcome({ tone: 'plain', text: W.declined }); setPhase('closed'); answered?.(card.id) }}>{W.decline}</Button>
        </div>
      )}
      {phase === 'done' && (
        <div className="mt-2">
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(true)}>{busy ? W.undoing : W.undo}</Button>
        </div>
      )}
    </div>
  )
})
