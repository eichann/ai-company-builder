import { memo, useContext, useRef, useState } from 'react'
import { Briefcase } from '@phosphor-icons/react'
import { Button } from '../../../shared/ui/primitives'
import { STATE_BOX, type StateBoxTone } from '../../../shared/ui/stateStyles'
import { useWhenVisible } from '../../../shared/hooks/useWhenVisible'
import { WORK_PLACES, WORK_PLACE_WORDS, type WorkRunPlace } from '../../../../../shared/core/works'
import { companyDayText, parseCompanyDay } from '../../../../../shared/core/company-day'
import type { WorkProposalCardRef } from '../../../../shared/work-proposals'
import { WORK_PROPOSAL_WORDS as W } from '../../../../shared/work-proposal-words'
import { readMemberName, type MemberNamePort } from '../api'
import { pressWorkProposal, type WorkProposalPort } from '../api/workProposal'
import { CardAnsweredContext } from '../cardAnswered'

type Person = { kind: 'self' } | { kind: 'reading' } | { kind: 'name'; name: string } | { kind: 'gone' } | { kind: 'unknown' }
type WorkPort = WorkProposalPort & MemberNamePort

/**
 * 「任せる案」 (client/shared/work-proposals.ts), drawn by the app from the AI's cut-out of the conversation. Nothing exists until the
 * member presses ［任せる］: then the one 任せた仕事 is made with their session (`works:create`), with the place they chose here
 * (自動 by default; a work that needs this PC stays on this PC). The server checks the folders and the checker again.
 */
export const WorkProposalCard = memo(function WorkProposalCard({ card, port }: { card: WorkProposalCardRef; port?: WorkPort }) {
  const [place, setPlace] = useState<WorkRunPlace>(card.kind === 'this_pc' ? 'pc' : card.place)
  const [person, setPerson] = useState<Person>(card.checker === null ? { kind: 'self' } : { kind: 'reading' })
  const [busy, setBusy] = useState(false)
  // Once pressed, the place stays as sent (an answer lost: the same card again answers the work it made, at that place).
  const [pressed, setPressed] = useState(false)
  const [outcome, setOutcome] = useState<{ tone: StateBoxTone; text: string; final: boolean } | null>(null)
  const asked = useRef(false)
  const answered = useContext(CardAnsweredContext)

  const readChecker = () => {
    if (card.checker === null) return
    setPerson({ kind: 'reading' })
    void (port ? readMemberName(card.companyId, card.checker, port) : readMemberName(card.companyId, card.checker)).then(setPerson, () => setPerson({ kind: 'unknown' }))
  }
  const visibleRef = useWhenVisible<HTMLDivElement>(() => {
    if (asked.current) return
    asked.current = true
    readChecker()
  })
  // The checker must be known before anything is handed to them (they will read what it is for).
  const checkerKnown = person.kind === 'self' || person.kind === 'name'

  const press = async () => {
    if (busy || !checkerKnown) return
    setBusy(true)
    setPressed(true)
    setOutcome(null)
    try {
      const r = await (port ? pressWorkProposal(card, place, port) : pressWorkProposal(card, place))
      if (r.success) {
        setOutcome({ tone: 'ok', text: W.done(r.work.line), final: true })
        answered?.(card.id)
      } else setOutcome({ tone: r.offline ? 'error' : 'warn', text: r.error, final: false })
    } finally {
      setBusy(false)
    }
  }

  const finished = outcome?.final === true
  const dueDay = parseCompanyDay(card.due)
  const dueText = dueDay ? companyDayText(dueDay) : card.due ?? W.noDue
  const personText = person.kind === 'self' ? W.self : person.kind === 'name' ? `${person.name}さん` : person.kind === 'reading' ? W.personReading : W.unknownPerson
  const row = (label: string, value: string, attr?: string) => (
    <div className="flex min-w-0 gap-2"><span className="shrink-0 text-text-muted">{label}</span><span {...(attr ? { [attr]: '' } : {})} className="min-w-0 whitespace-pre-wrap text-text">{value}</span></div>
  )
  return (
    <div ref={visibleRef} role="group" aria-label={W.heading} data-work-proposal className={`my-2 rounded-card border p-3 ${STATE_BOX.plain}`}>
      <div className="flex items-center gap-1.5 text-body font-strong text-text">
        <Briefcase size={15} weight="bold" aria-hidden className="text-text-muted" />
        {W.heading}
      </div>
      <p className="mt-1 text-small text-text-muted">{W.lead}</p>
      <div className="mt-2 space-y-1 text-small">
        {row(W.title, card.title, 'data-work-title')}
        {row(W.goal, card.goal)}
        {row(W.inputs, card.inputs.length > 0 ? card.inputs.join('、') : W.noInputs)}
        {row(W.doneWhen, card.doneWhen)}
        {row(W.due, dueText)}
        <div className="flex min-w-0 gap-2"><span className="shrink-0 text-text-muted">{W.checker}</span><span className="min-w-0 text-text">{personText}</span>{(person.kind === 'unknown' || person.kind === 'gone') && !finished && <button type="button" className="shrink-0 text-link" onClick={readChecker}>{W.reread}</button>}</div>
      </div>
      <fieldset className="mt-2 text-small" disabled={busy || finished || pressed}>
        <legend className="text-text-muted">{W.place}</legend>
        {card.kind === 'this_pc'
          ? <p className="text-text">{W.thisPcOnly}</p>
          : (
            <div className="mt-1 flex flex-wrap gap-3">
              {WORK_PLACES.map(p => (
                <label key={p} className="flex items-center gap-1 text-text">
                  <input type="radio" name={`work-place-${card.id}`} value={p} checked={place === p} onChange={() => setPlace(p)} />
                  {WORK_PLACE_WORDS[p]}
                </label>
              ))}
            </div>
          )}
      </fieldset>
      {outcome && <div role={outcome.tone === 'error' ? 'alert' : 'status'} className={`mt-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX[outcome.tone]}`}>{outcome.text}</div>}
      {!finished && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" disabled={busy || !checkerKnown} onClick={() => void press()}>{busy ? W.pressing : W.press}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setOutcome({ tone: 'plain', text: W.declined, final: true }); answered?.(card.id) }}>{W.decline}</Button>
        </div>
      )}
    </div>
  )
})
