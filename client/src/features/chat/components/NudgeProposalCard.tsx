import { memo, useContext, useRef, useState } from 'react'
import { BellRinging } from '@phosphor-icons/react'
import { runCommand, useCommandAvailable } from '../../../shared/commands/commands'
import { Button } from '../../../shared/ui/primitives'
import { STATE_BOX, type StateBoxTone } from '../../../shared/ui/stateStyles'
import { useWhenVisible } from '../../../shared/hooks/useWhenVisible'
import type { NudgeOutcome, NudgeProposalCardRef } from '../../../../shared/nudge-proposals'
import { NUDGE_PROPOSAL_WORDS as W } from '../../../../shared/nudge-proposal-press'
import { pressNudgeProposal, readMemberName, type MemberNamePort, type NudgeProposalPort } from '../api'
import { CardAnsweredContext } from '../cardAnswered'

type Person = { kind: 'reading' } | { kind: 'name'; name: string } | { kind: 'gone' } | { kind: 'unknown' }

/** What each answer of the server says on the card (all but a passing error end the card). */
function outcomeView(r: NudgeOutcome, name: string): { tone: StateBoxTone; text: string; final: boolean } {
  switch (r.kind) {
    case 'sent': return { tone: 'ok', text: W.done(name), final: true }
    case 'alreadyToday': return { tone: 'info', text: W.alreadyToday, final: true }
    case 'notWaiting': return { tone: 'warn', text: W.notWaiting, final: true }
    case 'cannotRead': return { tone: 'warn', text: W.cannotRead, final: true }
    case 'gone': return { tone: 'info', text: W.gone, final: true }
    case 'off': return { tone: 'info', text: W.off, final: true }
    case 'error': return { tone: 'error', text: r.text, final: false }
  }
}

/**
 * 「知らせる案」 (client/shared/nudge-proposals.ts), drawn by the app — never from the AI's text. Nothing reaches the colleague
 * until the member presses ［知らせる］ (`POST /nudges` with their session; the server decides who and how often). The
 * colleague's name is read when shown; one who is no longer a member, or not read, disables the press.
 */
export const NudgeProposalCard = memo(function NudgeProposalCard({ card, port }: { card: NudgeProposalCardRef; port?: NudgeProposalPort & MemberNamePort }) {
  const [person, setPerson] = useState<Person>({ kind: 'reading' })
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<{ tone: StateBoxTone; text: string; final: boolean } | null>(null)
  const asked = useRef(false)
  const canOpen = useCommandAvailable('record.open')
  const answered = useContext(CardAnsweredContext)

  const visibleRef = useWhenVisible<HTMLDivElement>(() => {
    if (asked.current) return
    asked.current = true
    void (port ? readMemberName(card.companyId, card.person, port) : readMemberName(card.companyId, card.person)).then(setPerson, () => setPerson({ kind: 'unknown' }))
  })

  const name = person.kind === 'name' ? person.name : null
  const press = async () => {
    if (busy || !name) return
    setBusy(true)
    setOutcome(null)
    try {
      const view = outcomeView(await (port ? pressNudgeProposal(card, port) : pressNudgeProposal(card)), name)
      setOutcome(view)
      if (view.final) answered?.(card.id)
    } finally {
      setBusy(false)
    }
  }

  const finished = outcome?.final === true
  const personText = person.kind === 'name' ? `${person.name}さん` : person.kind === 'reading' ? W.personReading : person.kind === 'gone' ? W.personGone : W.personUnknown
  return (
    <div ref={visibleRef} role="group" aria-label={W.heading(name)} data-nudge-proposal className={`my-2 rounded-card border p-3 ${STATE_BOX.plain}`}>
      <div className="flex items-center gap-1.5 text-body font-strong text-text">
        <BellRinging size={15} weight="bold" aria-hidden className="text-text-muted" />
        {W.heading(name)}
      </div>
      <p className="mt-1 text-small text-text-muted">{W.lead}</p>
      <div className="mt-2 space-y-1 text-small">
        <div className="flex min-w-0 items-baseline gap-2"><span className="shrink-0 text-text-muted">{W.record}</span><span className="min-w-0 break-words text-text">{card.recordTitle}</span></div>
        <div className="flex gap-2"><span className="text-text-muted">{W.person}</span><span data-nudge-person className={person.kind === 'name' ? 'text-text' : 'text-text-muted'}>{personText}</span></div>
      </div>
      <p className="mt-1 text-caption font-normal text-text-subtle">{W.once}</p>
      {outcome && <div role={outcome.tone === 'error' ? 'alert' : 'status'} className={`mt-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX[outcome.tone]}`}>{outcome.text}</div>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {!finished && <Button size="sm" variant="primary" disabled={busy || !name} onClick={() => void press()}>{busy ? W.pressing : W.press}</Button>}
        {!finished && <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setOutcome({ tone: 'plain', text: W.declined, final: true }); answered?.(card.id) }}>{W.decline}</Button>}
        {canOpen && <Button size="sm" variant="ghost" onClick={() => { void runCommand('record.open', { recordId: card.recordId }) }}>{W.open}</Button>}
      </div>
    </div>
  )
})
