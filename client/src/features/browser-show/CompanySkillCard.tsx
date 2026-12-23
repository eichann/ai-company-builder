import { memo, useRef, useState } from 'react'
import { SealCheck } from '@phosphor-icons/react'
import { Button } from '../../shared/ui/primitives'
import { STATE_BOX, type StateBoxTone } from '../../shared/ui/stateStyles'
import { useWhenVisible } from '../../shared/hooks/useWhenVisible'
import { companySkillState, makeCompanySkill, type CompanySkillPort } from './api'
import { COMPANY_SKILL_WORDS as W, type CompanySkillCardRef, type CompanySkillState } from '../../../shared/browser-show/company-skill-card'
import { DRAFT_TRIAL_WORDS, draftTrialSection, type DraftTrialSection, type DraftTrialTone } from '../../../shared/browser-show/draft-trial'

/** The trial section's box by how it came out (the state tokens only). */
const TRIAL_TONE: Record<DraftTrialTone, StateBoxTone> = { ok: 'ok', note: 'ok', stop: 'warn', none: 'plain' }

type Outcome = { tone: StateBoxTone; text: string; final: boolean }

/** What a request's state says on the card drawn again (null: nothing asked yet — the buttons show). */
function stateOutcome(s: CompanySkillState, name: string): Outcome | null {
  if (s.kind === 'none') return null
  switch (s.state) {
    case 'approved': return { tone: 'ok', text: W.approved(name), final: true }
    case 'pending':
    case 'writing': return { tone: 'info', text: W.waiting, final: true }
    case 'declined': return { tone: 'warn', text: W.declined, final: false }
    case 'replaced': return { tone: 'plain', text: W.replaced, final: true }
  }
}

/**
 * 「手順ができました」 (client/shared/browser-show/company-skill-card.ts), drawn by the app from what main read of the member's
 * own draft — never the AI's text. Nothing happens until the person presses ［会社で使えるようにする］: main sends exactly the
 * card's draft version with their session, and the server decides (an owner / admin: written and approved now; anyone else:
 * one request to the owners and admins).
 */
/**
 * `say`: the consultation's own send (the member's message, as if typed), handed in by the chat that draws the card; absent
 * outside a consultation (the card then says what to ask instead of a button).
 */
export const CompanySkillCard = memo(function CompanySkillCard({ card, port, say }: { card: CompanySkillCardRef; port?: CompanySkillPort; say?: (text: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  // The latest 送らない試し of exactly this card's draft version, once read (nothing is said before it is).
  const [trial, setTrial] = useState<DraftTrialSection | null>(null)
  const [handed, setHanded] = useState(false)

  // Read once the card is seen (an old reply scrolled into view, or a decision made since): a press already shown wins.
  const asked = useRef(false)
  const visibleRef = useWhenVisible<HTMLDivElement>(() => {
    if (asked.current) return
    asked.current = true
    companySkillState(card.companyId, card.draftId, card.conversationId, port)
      .then((s) => {
        setOutcome(o => o ?? stateOutcome(s, card.name))
        // A main before 12-23 answers no `trial`: the section is left out rather than saying 「まだ試していません」.
        if (s.trial !== undefined) setTrial(draftTrialSection(s.trial, { draftId: card.draftId, draftVersion: card.version }))
      })
      .catch(() => { /* drawn with its buttons: the press says what happened */ })
  })

  const press = async () => {
    if (busy) return
    setBusy(true)
    try {
      const r = await makeCompanySkill(card.companyId, card.draftId, card.version, card.conversationId, port)
      if (r.kind === 'approved') setOutcome({ tone: 'ok', text: W.approved(r.name), final: true })
      else if (r.kind === 'asked') setOutcome({ tone: 'info', text: W.asked(r.name), final: true })
      else setOutcome({ tone: 'error', text: r.text, final: false })
    } catch {
      setOutcome({ tone: 'error', text: W.failed, final: false })
    } finally {
      setBusy(false)
    }
  }

  const finished = outcome?.final === true
  return (
    <div ref={visibleRef} role="group" aria-label={W.heading} data-browser-company-skill className={`my-2 rounded-card border p-3 ${STATE_BOX.plain}`}>
      <div className="flex items-center gap-1.5 text-body font-strong text-text">
        <SealCheck size={15} weight="bold" aria-hidden className="text-text-muted" />
        {`${W.heading}：${card.title ?? card.name}`}
      </div>
      {card.title && <p className="mt-1 text-caption text-text-muted">{W.skillName(card.name)}</p>}
      <p className="mt-2 text-small text-text-muted">{W.site(card.domain)}</p>
      {card.writes.length > 0 && (
        <div className="mt-1">
          <p className="text-small font-strong text-text">{W.writesTitle}</p>
          <ul className="text-small text-text">
            {card.writes.map(w => <li key={w} className="break-all">{w}</li>)}
          </ul>
        </div>
      )}
      {trial && (
        <div data-draft-trial={trial.tone} className={`mt-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX[TRIAL_TONE[trial.tone]]}`}>
          <p className="font-strong text-text">{DRAFT_TRIAL_WORDS.title}</p>
          <p className="text-text">{trial.lines[0]}</p>
          {trial.lines.slice(1).map(l => <p key={l} className="text-text-muted">{l}</p>)}
          {trial.next && <TrialNext next={trial.next} headline={trial.lines[0]} say={say} asked={handed} onAsk={() => setHanded(true)} />}
        </div>
      )}
      <p className="mt-2 text-small text-text-muted">{W.firstRun}</p>
      {outcome && <div role={outcome.tone === 'error' ? 'alert' : 'status'} className={`mt-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX[outcome.tone]}`}>{outcome.text}</div>}
      {!finished && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void press()}>{busy ? W.pressing : W.press}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOutcome({ tone: 'plain', text: W.laterSaid, final: true })}>{W.later}</Button>
        </div>
      )}
    </div>
  )
})

/**
 * The next step of a trial that did not pass: the procedure to fix or the trial to run again is one press that hands it to
 * the AI in this consultation (fixed words and the result's sentence, never a value); someone else's to change or a question
 * to answer first is said only. Outside a consultation (no way to send) the ask is said instead of a button.
 */
function TrialNext({ next, headline, say, asked, onAsk }: {
  next: NonNullable<DraftTrialSection['next']>; headline: string; say: ((text: string) => void) | undefined; asked: boolean; onAsk: () => void
}) {
  const pressable = next.kind === 'fix' || next.kind === 'retry' || next.kind === 'login' || next.kind === 'account'
  return (
    <>
      <p className="mt-1 text-text">{next.text}</p>
      {pressable && (say
        ? (
          <div className="mt-1.5">
            <Button size="sm" variant="secondary" disabled={asked} onClick={() => { onAsk(); say(next.kind === 'fix' ? DRAFT_TRIAL_WORDS.fixAsk(headline) : DRAFT_TRIAL_WORDS.retryAsk) }}>
              {next.kind === 'fix' ? DRAFT_TRIAL_WORDS.fixPress : DRAFT_TRIAL_WORDS.retryPress}
            </Button>
          </div>
        )
        : <p className="mt-1 text-text-muted">{DRAFT_TRIAL_WORDS.askHere}</p>)}
    </>
  )
}
