import { memo, useContext, useRef, useState } from 'react'
import { UserPlus } from '@phosphor-icons/react'
import { runCommand, useCommandAvailable } from '../../../shared/commands/commands'
import { Button } from '../../../shared/ui/primitives'
import { InlineText } from '../../../shared/ui/InlineText'
import { STATE_BOX, type StateBoxTone } from '../../../shared/ui/stateStyles'
import { useWhenVisible } from '../../../shared/hooks/useWhenVisible'
import { ASK_PROPOSAL_WORDS as W, askTitleOf, type AskProposalCardRef } from '../../../../shared/ask-proposals'
import { ASK_MATERIAL_WORDS as M } from '../../../../shared/show-to-person'
import { readMemberName, type MemberNamePort } from '../api'
import { pressAskProposal, type AskProposalPort } from '../api/askProposal'
import { openThingLabel } from '../../../../shared/thing-words'
import { CardAnsweredContext } from '../cardAnswered'

type Person = { kind: 'reading' } | { kind: 'name'; name: string } | { kind: 'gone' } | { kind: 'unknown' }

/**
 * 「頼む案」 (client/shared/ask-proposals.ts), drawn by the app — never from the AI's text but the やること's title. Nothing is
 * created until the member presses ［頼む］: the record it came from is read again, an open やること of the same title stops
 * it, and the create is the member's own `tasks:create` with their session. The person's name is read when shown.
 */
export const AskProposalCard = memo(function AskProposalCard({ card, port, heading = W.heading, lead = W.lead }: { card: AskProposalCardRef; port?: AskProposalPort & MemberNamePort; heading?: string; lead?: string }) {
  const [title, setTitle] = useState(card.title)
  const [person, setPerson] = useState<Person>({ kind: 'reading' })
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<{ tone: StateBoxTone; text: string; final: boolean; recordId?: string } | null>(null)
  const asked = useRef(false)
  const canOpen = useCommandAvailable('record.open')
  const answered = useContext(CardAnsweredContext)

  const visibleRef = useWhenVisible<HTMLDivElement>(() => {
    if (asked.current) return
    asked.current = true
    void (port ? readMemberName(card.companyId, card.assignee, port) : readMemberName(card.companyId, card.assignee)).then(setPerson, () => setPerson({ kind: 'unknown' }))
  })

  const name = person.kind === 'name' ? person.name : null
  const press = async () => {
    if (busy || !name) return
    setBusy(true)
    setOutcome(null)
    try {
      const r = await (port ? pressAskProposal(card, title, port) : pressAskProposal(card, title))
      if (r.kind === 'done') setOutcome({ tone: 'ok', text: W.done(name), final: true, recordId: r.recordId })
      else if (r.kind === 'already') setOutcome({ tone: 'info', text: W.already, final: true, recordId: r.recordId })
      else if (r.kind === 'changed') setOutcome({ tone: 'warn', text: W.changed, final: true })
      else if (r.kind === 'gone') setOutcome({ tone: 'info', text: W.gone, final: true })
      else if (r.kind === 'self') setOutcome({ tone: 'info', text: W.self, final: true })
      else if (r.kind === 'cannot-open') setOutcome({ tone: 'warn', text: M.cannotOpen, final: true })
      else if (r.kind === 'not-linkable') setOutcome({ tone: 'warn', text: M.notLinkable, final: true })
      else setOutcome({ tone: 'error', text: r.text, final: false })
      if (r.kind !== 'error') answered?.(card.id)
    } finally {
      setBusy(false)
    }
  }

  const finished = outcome?.final === true
  const place = card.place
  const placeText = 'folder' in place ? W.placeFolder(place.folder) : 'bundleId' in place ? W.placeBundle : W.placeCompany
  const personText = person.kind === 'name' ? `${person.name}さん` : person.kind === 'reading' ? W.personReading : person.kind === 'gone' ? W.personGone : W.unknownPerson
  return (
    <div ref={visibleRef} role="group" aria-label={heading} data-ask-proposal className={`my-2 rounded-card border p-3 ${STATE_BOX.plain}`}>
      <div className="flex items-center gap-1.5 text-body font-strong text-text">
        <UserPlus size={15} weight="bold" aria-hidden className="text-text-muted" />
        {heading}
      </div>
      <p className="mt-1 text-small text-text-muted">{lead}</p>
      <div className="mt-2 space-y-1 text-small">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-text-muted">{W.title}</span>
          <span className="min-w-0 text-text">
            <InlineText value={title} label={W.editTitle} fieldLabel={W.title} maxLength={200} busy={busy || finished}
              onSave={async draft => { const t = askTitleOf(draft); if (!t) return '1行・200文字までで書いてください。'; setTitle(t); return null }}>
              {title}
            </InlineText>
          </span>
        </div>
        <div className="flex gap-2"><span className="text-text-muted">{W.person}</span><span data-ask-person className={person.kind === 'name' ? 'text-text' : 'text-text-muted'}>{personText}</span></div>
        <div className="flex gap-2"><span className="text-text-muted">{W.due}</span><span className="text-text">{card.due ?? W.noDue}</span></div>
        <div className="flex gap-2"><span className="text-text-muted">{W.place}</span><span className="text-text">{placeText}</span></div>
        {card.material && <div className="flex min-w-0 gap-2"><span className="shrink-0 text-text-muted">{M.material}</span><span data-ask-material className="min-w-0 break-all text-text">{card.material}</span></div>}
      </div>
      {canOpen && card.basis && !finished && <Button size="sm" variant="ghost" className="mt-1" onClick={() => { void runCommand('record.open', { recordId: card.basis!.recordId }) }}>{openThingLabel()}</Button>}
      {outcome && <div role={outcome.tone === 'error' ? 'alert' : 'status'} className={`mt-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX[outcome.tone]}`}>{outcome.text}</div>}
      {canOpen && outcome?.recordId && <Button size="sm" variant="ghost" className="mt-1" onClick={() => { void runCommand('record.open', { recordId: outcome.recordId! }) }}>{W.openMade}</Button>}
      {!finished && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" disabled={busy || !name} onClick={() => void press()}>{busy ? W.pressing : W.press}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setOutcome({ tone: 'plain', text: W.declined, final: true }); answered?.(card.id) }}>{W.decline}</Button>
        </div>
      )}
    </div>
  )
})
