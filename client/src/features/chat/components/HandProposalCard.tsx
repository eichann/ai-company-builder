import { memo, useContext, useRef, useState } from 'react'
import { ArrowsLeftRight } from '@phosphor-icons/react'
import { runCommand, useCommandAvailable } from '../../../shared/commands/commands'
import { Button } from '../../../shared/ui/primitives'
import { InlineText } from '../../../shared/ui/InlineText'
import { STATE_BOX, type StateBoxTone } from '../../../shared/ui/stateStyles'
import { useWhenVisible } from '../../../shared/hooks/useWhenVisible'
import { HAND_NOTE_MAX, type HandProposalCardRef } from '../../../../shared/hand-proposals'
import { HAND_PROPOSAL_WORDS as W } from '../../../../shared/hand-proposal-words'
import { readMemberName, type MemberNamePort } from '../api'
import { pressHandProposal, readHandRecordTitle, type HandProposalOutcome, type HandProposalPort } from '../api/handProposal'
import { openThingLabel } from '../../../../shared/thing-words'
import { CardAnsweredContext } from '../cardAnswered'

type Person = { kind: 'reading' } | { kind: 'name'; name: string } | { kind: 'gone' } | { kind: 'unknown' }
type Title = { kind: 'reading' } | { kind: 'title'; text: string } | { kind: 'gone' } | { kind: 'unread' }

function outcomeView(r: HandProposalOutcome, name: string, label: string): { tone: StateBoxTone; text: string; final: boolean } {
  switch (r.kind) {
    case 'done': return { tone: 'ok', text: W.done(name, label), final: true }
    case 'changed': return { tone: 'warn', text: W.changed, final: true }
    case 'gone': return { tone: 'info', text: W.gone, final: true }
    case 'self': return { tone: 'info', text: W.self, final: true }
    case 'note-needed': return { tone: 'warn', text: W.noteNeeded, final: false }
    case 'error': return { tone: 'error', text: r.text, final: false }
  }
}

/**
 * 「渡す案」 (client/shared/hand-proposals.ts), drawn by the app — never from the AI's text but its note. Nothing changes until the
 * member presses ［渡す］: the record is read again (the card's version only) and the action runs as the member's own
 * `tasks:act` with their session. The record's title and the person's name are read when shown.
 */
export const HandProposalCard = memo(function HandProposalCard({ card, port }: { card: HandProposalCardRef; port?: HandProposalPort & MemberNamePort }) {
  const [note, setNote] = useState(card.note)
  const [person, setPerson] = useState<Person>({ kind: 'reading' })
  const [title, setTitle] = useState<Title>({ kind: 'reading' })
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<{ tone: StateBoxTone; text: string; final: boolean } | null>(null)
  const asked = useRef(false)
  const canOpen = useCommandAvailable('record.open')
  const answered = useContext(CardAnsweredContext)

  // The record is shown before ［渡す］ can be pressed (Codex review): a title not read keeps it disabled and offers ［読み直す］.
  const readTitle = () => {
    setTitle({ kind: 'reading' })
    void (port ? readHandRecordTitle(card.companyId, card.recordId, port) : readHandRecordTitle(card.companyId, card.recordId))
      .then(t => setTitle(typeof t === 'string' ? { kind: 'title', text: t } : t === null ? { kind: 'gone' } : { kind: 'unread' }), () => setTitle({ kind: 'unread' }))
  }
  const visibleRef = useWhenVisible<HTMLDivElement>(() => {
    if (asked.current) return
    asked.current = true
    void (port ? readMemberName(card.companyId, card.person, port) : readMemberName(card.companyId, card.person)).then(setPerson, () => setPerson({ kind: 'unknown' }))
    readTitle()
  })

  const name = person.kind === 'name' ? person.name : null
  const shown = name !== null && title.kind === 'title'
  const press = async () => {
    if (busy || !shown) return
    setBusy(true)
    setOutcome(null)
    try {
      const r = await (port ? pressHandProposal(card, note, port) : pressHandProposal(card, note))
      setOutcome(outcomeView(r, name, card.actionLabel))
      if (r.kind !== 'error' && r.kind !== 'note-needed') answered?.(card.id)
    } finally {
      setBusy(false)
    }
  }

  const finished = outcome?.final === true
  const personText = person.kind === 'name' ? `${person.name}さん` : person.kind === 'reading' ? W.personReading : person.kind === 'gone' ? W.personGone : W.unknownPerson
  const titleText = title.kind === 'title' ? title.text : title.kind === 'gone' ? W.recordGone : title.kind === 'unread' ? W.recordUnread : W.recordReading
  return (
    <div ref={visibleRef} role="group" aria-label={W.heading} data-hand-proposal className={`my-2 rounded-card border p-3 ${STATE_BOX.plain}`}>
      <div className="flex items-center gap-1.5 text-body font-strong text-text">
        <ArrowsLeftRight size={15} weight="bold" aria-hidden className="text-text-muted" />
        {W.heading}
      </div>
      <p className="mt-1 text-small text-text-muted">{W.lead}</p>
      <div className="mt-2 space-y-1 text-small">
        <div className="flex min-w-0 gap-2"><span className="shrink-0 text-text-muted">{W.record}</span><span data-hand-record className="min-w-0 text-text">{titleText}</span>{title.kind === 'unread' && !finished && <button type="button" className="shrink-0 text-link" onClick={readTitle}>{W.reread}</button>}</div>
        <div className="flex gap-2"><span className="text-text-muted">{W.what}</span><span className="text-text">{card.actionLabel}</span></div>
        <div className="flex gap-2"><span className="text-text-muted">{W.person}</span><span data-hand-person className={person.kind === 'name' ? 'text-text' : 'text-text-muted'}>{personText}</span></div>
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-text-muted">{W.note}</span>
          <span className="min-w-0 text-text">
            <InlineText value={note ?? ''} label={W.editNote} fieldLabel={W.note} maxLength={HAND_NOTE_MAX} busy={busy || finished}
              onSave={async draft => { setNote(draft.trim() ? draft.trim() : null); return null }}>
              {note ?? W.noNote}
            </InlineText>
          </span>
        </div>
      </div>
      {canOpen && !finished && <Button size="sm" variant="ghost" className="mt-1" onClick={() => { void runCommand('record.open', { recordId: card.recordId }) }}>{openThingLabel(title.kind === 'title' ? title.text : null)}</Button>}
      {outcome && <div role={outcome.tone === 'error' ? 'alert' : 'status'} className={`mt-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX[outcome.tone]}`}>{outcome.text}</div>}
      {!finished && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" disabled={busy || !shown} onClick={() => void press()}>{busy ? W.pressing : W.press}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setOutcome({ tone: 'plain', text: W.declined, final: true }); answered?.(card.id) }}>{W.decline}</Button>
        </div>
      )}
    </div>
  )
})
