import { memo, useContext, useRef, useState } from 'react'
import { Briefcase } from '@phosphor-icons/react'
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog'
import { Button } from '../../../shared/ui/primitives'
import { STATE_BOX, type StateBoxTone } from '../../../shared/ui/stateStyles'
import { useWhenVisible } from '../../../shared/hooks/useWhenVisible'
import { WORK_OPEN_STATES, WORK_PLACE_WORDS } from '../../../../../shared/core/works'
import { companyDayText, parseCompanyDay } from '../../../../../shared/core/company-day'
import type { WorkAct, WorkBrief, WorkProposalCardRef, WorkStartResult } from '../../../../shared/work-proposals'
import { WORK_PROPOSAL_WORDS as W } from '../../../../shared/work-proposal-words'
import { readMemberName, type MemberNamePort } from '../api'
import { actOnWork, pressWorkProposal, readWorkStart, withdrawWorkProposal, type WorkProposalPort } from '../api/workProposal'
import { CardAnsweredContext } from '../cardAnswered'

type Person = { kind: 'self' } | { kind: 'reading' } | { kind: 'name'; name: string } | { kind: 'gone' } | { kind: 'unknown' }
type WorkPort = WorkProposalPort & MemberNamePort

/**
 * The cards whose press was sent: from then on only the server can say there is no work (an answer may be lost, late, or another
 * press's). Kept past the card's own life (the conversation opened again while a press is on its way); gone once withdrawn.
 */
const SENT = new Set<string>()

/**
 * 「任せる案」 (client/shared/work-proposals.ts), drawn by the app from the AI's cut-out of the conversation. Nothing exists until the
 * member presses ［任せる］: then the one 任せた仕事 is made with their session (`works:create`)).
 * Where it runs, and whether it can be handed over at all, is the server's answer now (`works:start`, shared/core/works.ts
 * `workStart`): the card says it before anything is pressed and offers no place that starts nothing. A work the card already
 * made is shown as it is now, with the member's own buttons. The server checks everything again at the press.
 */
export const WorkProposalCard = memo(function WorkProposalCard({ card, port }: { card: WorkProposalCardRef; port?: WorkPort }) {
  const [start, setStart] = useState<WorkStartResult | null>(null)
  const [work, setWork] = useState<WorkBrief | null>(null)
  const [stopping, setStopping] = useState(false)
  const [person, setPerson] = useState<Person>(card.checker === null ? { kind: 'self' } : { kind: 'reading' })
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<{ tone: StateBoxTone; text: string; final: boolean } | null>(null)
  const [sent, setSentShown] = useState(() => SENT.has(card.id))
  const setSent = (on: boolean) => {
    if (on) SENT.add(card.id)
    else SENT.delete(card.id)
    setSentShown(on)
  }
  const asked = useRef(false)
  const answered = useContext(CardAnsweredContext)

  const readChecker = () => {
    if (card.checker === null) return
    setPerson({ kind: 'reading' })
    void (port ? readMemberName(card.companyId, card.checker, port) : readMemberName(card.companyId, card.checker)).then(setPerson, () => setPerson({ kind: 'unknown' }))
  }
  const askStart = () => (port ? readWorkStart(card, port) : readWorkStart(card))
  const take = (r: WorkStartResult) => {
    if (!r.success || !r.work) return
    const read = r.work
    // A read that comes late never undoes what a press showed meanwhile (the version only grows).
    setWork(now => (now && now.version >= read.version ? now : read))
    setOutcome(o => (o?.text === W.declineUnknown ? null : o))
    // Its press arrived (the answer was lost, or the card was drawn again): answered.
    answered?.(card.id)
  }
  const readStart = () => {
    setStart(null)
    void askStart().then(r => {
      setStart(r)
      take(r)
    })
  }
  const visibleRef = useWhenVisible<HTMLDivElement>(() => {
    if (asked.current) return
    asked.current = true
    readChecker()
    readStart()
  })
  // The checker must be known before anything is handed to them (they will read what it is for).
  const checkerKnown = person.kind === 'self' || person.kind === 'name'
  const place = start?.success ? start.places[0] : undefined

  const handedOver = (made: WorkBrief) => {
    setWork(made)
    // The same card pressed before: its work may be over already (said as it is, never 「任せました」).
    setOutcome((WORK_OPEN_STATES as readonly string[]).includes(made.state) ? { tone: 'ok', text: W.done(made.line), final: true } : null)
    answered?.(card.id)
  }
  const press = async () => {
    if (busy || !checkerKnown || !place) return
    setBusy(true)
    setOutcome(null)
    setSent(true)
    try {
      const r = await (port ? pressWorkProposal(card, place, port) : pressWorkProposal(card, place))
      if (r.success) {
        handedOver(r.work)
      } else {
        setOutcome({ tone: r.offline ? 'error' : 'warn', text: r.error, final: false })
        if (!r.offline) return
        // The answer was lost: the server is asked by the same press id, and a work it made is shown.
        const now = await askStart()
        if (now.success && now.work) handedOver(now.work)
      }
    } finally {
      setBusy(false)
    }
  }

  /** ［やめる］: 「何も作っていません」 only when the server says so — at once for a card it already said made nothing. */
  const decline = async () => {
    if (busy) return
    setBusy(true)
    setOutcome(null)
    try {
      let made: WorkBrief | null = null
      if (sent || !start?.success) {
        // Its answer may be lost too.
        setSent(true)
        const settled = await (port ? withdrawWorkProposal(card, port) : withdrawWorkProposal(card))
        if (!settled.success) {
          setOutcome({ tone: 'error', text: W.declineUnknown, final: false })
          return
        }
        made = settled.work
      }
      setSent(false)
      if (made) {
        setWork(made)
        setOutcome({ tone: 'warn', text: W.declinedLate(made.can.stop), final: false })
      } else setOutcome({ tone: 'plain', text: W.declined, final: true })
      answered?.(card.id)
    } finally {
      setBusy(false)
    }
  }

  const act = async (which: WorkAct) => {
    if (busy || !work) return
    setStopping(false)
    setBusy(true)
    setOutcome(null)
    try {
      const r = await (port ? actOnWork(card, work, which, port) : actOnWork(card, work, which))
      if (r.success) setWork(r.work)
      else {
        setOutcome({ tone: r.offline ? 'error' : 'warn', text: r.error, final: false })
        // It moved meanwhile, or the answer was lost: shown as it is now.
        readStart()
      }
    } finally {
      setBusy(false)
    }
  }

  const finished = outcome?.final === true || work !== null
  const cannot = start === null ? null : !start.success ? start.error : place ? null : start.text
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
      {!finished && !sent && <p className="mt-1 text-small text-text-muted">{W.lead}</p>}
      <div className="mt-2 space-y-1 text-small">
        {row(W.title, card.title, 'data-work-title')}
        {row(W.goal, card.goal)}
        {row(W.inputs, card.inputs.length > 0 ? card.inputs.join('、') : W.noInputs)}
        {row(W.doneWhen, card.doneWhen)}
        {row(W.due, dueText)}
        <div className="flex min-w-0 gap-2"><span className="shrink-0 text-text-muted">{W.checker}</span><span className="min-w-0 text-text">{personText}</span>{(person.kind === 'unknown' || person.kind === 'gone') && !finished && <button type="button" className="shrink-0 text-link" onClick={readChecker}>{W.reread}</button>}</div>
      </div>
      {!finished && (
        <div data-work-place className="mt-2 text-small">
          {cannot === null
            ? row(W.place, place ? WORK_PLACE_WORDS[place] : W.placeReading)
            : <p className="text-text">{cannot}{card.kind !== 'this_pc' && <button type="button" className="ml-2 text-link" onClick={readStart}>{W.reread}</button>}</p>}
        </div>
      )}
      {work && outcome?.final !== true && <div role="status" data-work-line className={`mt-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX.plain}`}>{work.line}</div>}
      {outcome && <div role={outcome.tone === 'error' ? 'alert' : 'status'} className={`mt-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX[outcome.tone]}`}>{outcome.text}</div>}
      {!finished && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" disabled={busy || !checkerKnown || !place} onClick={() => void press()}>{busy ? W.pressing : W.press}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decline()}>{W.decline}</Button>
        </div>
      )}
      {work && (work.can.toCloud || work.can.stop) && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {work.can.toCloud && <Button size="sm" variant="primary" disabled={busy} onClick={() => void act('toCloud')}>{W.toCloud}</Button>}
          {work.can.stop && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setStopping(true)}>{W.stop}</Button>}
        </div>
      )}
      <ConfirmDialog isOpen={stopping} title={W.stopAsk} message={W.stopDetail} confirmText={W.stop} cancelText={W.stopCancel} danger onConfirm={() => void act('stop')} onCancel={() => setStopping(false)} />
    </div>
  )
})
