// ACB foundation: 任せた催促 is entrusted on one feature's card and followed on another's screen, which may not import each
// other. This is what is entrusted, drawn whole from the server's fixed content. A corrected text comes back as a new
// content with its own hash (`onRevise`); nothing edited is kept here, so what is drawn is what a press names.
import { useState, type ReactNode } from 'react'
import { REMINDER_WORDS as W, WAIT_CHOICES, onlyPerson, reminderPeople, reminderTime, type ReminderChange, type ReminderOffer, type ReminderStepShown } from '../../../../shared/reminder-views'
import type { ReminderTime } from '../../../../../shared/core/entrusted-reminders'
import { InlineText } from '../InlineText'
import { Button, Callout } from '../primitives'

export type Revise = (change: ReminderChange) => Promise<string | null>

const FIELD = 'rounded-control border border-border-control bg-bg px-1.5 py-0.5 text-small text-text disabled:opacity-disabled'

/** The nth text as its first reader gets it, corrected where it stands. */
export function ReminderText({ offer, n, busy, onRevise }: { offer: ReminderOffer; n: number; busy: boolean; onRevise: Revise }) {
  const text = offer.texts[n]
  return (
    <div data-reminder-text={n + 1}>
      <p className="text-small text-text-muted">{W.nth(n + 1)}</p>
      <InlineText value={text} label={W.editText(n + 1)} fieldLabel={W.nth(n + 1)} multiline busy={busy} note={text.includes('{') ? W.marks : undefined} className="text-body text-text-muted"
        onSave={async draft => (draft.trim() === '' ? W.emptyText : draft === text ? null : onRevise({ texts: offer.texts.map((t, i) => (i === n ? draft : t)) }))}>
        {offer.letters[0]?.texts[n] ?? text}
      </InlineText>
    </div>
  )
}

/** The steps in their order, a line each; `now` is the one it waits on. */
export function ReminderOrder({ steps, now = null }: { steps: readonly ReminderStepShown[]; now?: number | null }) {
  return (
    <ol aria-label={W.order} className="text-body">
      {steps.map((s, i) => (
        <li key={i} aria-current={i === now ? 'step' : undefined} className={i === now ? 'font-strong text-text' : 'text-text-muted'}>
          {s.name}：{s.people.map(p => (p.name === null ? W.leftOut(p.seenAs) : `${p.name}さん`)).join('・')}{s.unnamed && s.unnamed !== 'ask' && W.picked(s.unnamed.to === null ? null : s.people[s.unnamed.to].name)}
        </li>
      ))}
    </ol>
  )
}

/** Who gets it in a step the site does not name the people of: asked in sight, and changed later among the people. */
function StepPick({ index, step, busy, onRevise }: { index: number; step: ReminderStepShown; busy: boolean; onRevise: Revise }) {
  const [failure, setFailure] = useState<string | null>(null)
  return (
    <div>
      <label className="flex flex-wrap items-center gap-2 text-body text-text">{W.pickOf(step.name)}
        <select className={FIELD} value={step.unnamed === 'ask' ? '' : step.unnamed?.to ?? 'all'} disabled={busy} onChange={e => { void onRevise({ step: index, to: e.target.value === 'all' ? null : Number(e.target.value) }).then(setFailure) }}>
          <option value="" disabled>{W.pick}</option>
          {step.people.map((p, i) => p.name !== null && <option key={i} value={i}>{W.pickOne(p.name)}</option>)}
          <option value="all">{W.pickAll}</option>
        </select>
      </label>
      {failure && <p role="alert" className="text-small text-danger-text">{failure}</p>}
    </div>
  )
}

/** Whom a name on the site is taken for: put right where it is wrong or where no colleague was found. */
function PersonPick({ offer, step, person, busy, onRevise }: { offer: ReminderOffer; step: number; person: number; busy: boolean; onRevise: Revise }) {
  const [failure, setFailure] = useState<string | null>(null)
  const p = offer.steps[step].people[person]
  const who = W.who(offer.steps[step].name, p.seenAs)
  return (
    <div>
      <label className="flex flex-wrap items-center gap-2 text-small text-text">{who}{p.name === null && <span className="text-text-muted">{W.notFound}</span>}
        <select aria-label={who} className={FIELD} value={offer.members.find(m => m.name === p.name)?.id ?? ''} disabled={busy} onChange={e => { void onRevise({ step, person, member: e.target.value || null }).then(setFailure) }}>
          <option value="">{W.nobody}</option>
          {offer.members.map(m => <option key={m.id} value={m.id}>{`${m.name}さん`}</option>)}
        </select>
      </label>
      {failure && <p role="alert" className="text-small text-danger-text">{failure}</p>}
    </div>
  )
}

/** One of the times, changed where it stands: sent once the member leaves the row, `data-editing` until the server took it. */
function TimeRow({ time, busy, onChange, onRemove }: { time: ReminderTime; busy: boolean; onChange: (t: ReminderTime) => Promise<string | null>; onRemove?: () => Promise<string | null> }) {
  const [draft, setDraft] = useState<ReminderTime | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const t = draft ?? time
  const day = t.from.slice(0, 10)
  const save = async () => {
    if (!draft || busy) return
    if (draft.from === time.from && draft.until === time.until) { setDraft(null); return }
    const why = await onChange(draft)
    setFailure(why)
    if (why === null) setDraft(null)
  }
  const name = reminderTime(time)
  return (
    <li>
      <div role="group" aria-label={name} data-editing={draft ? '' : undefined} className="flex flex-wrap items-center gap-1.5 text-small text-text"
        onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) void save() }}>
        <input type="date" aria-label={W.day} className={FIELD} value={day} disabled={busy} onChange={e => { if (e.target.value) setDraft({ from: `${e.target.value}${t.from.slice(10)}`, until: `${e.target.value}${t.until.slice(10)}` }) }} />
        <input type="time" aria-label={W.from} className={FIELD} value={t.from.slice(11)} disabled={busy} onChange={e => { if (e.target.value) setDraft({ ...t, from: `${day}T${e.target.value}` }) }} />〜
        <input type="time" aria-label={W.until} className={FIELD} value={t.until.slice(11)} disabled={busy} onChange={e => { if (e.target.value) setDraft({ ...t, until: `${day}T${e.target.value}` }) }} />
        {onRemove && <Button size="sm" variant="ghost" aria-label={W.removeTime(name)} disabled={busy} onClick={() => { void onRemove().then(setFailure) }}>{W.remove}</Button>}
      </div>
      {failure && <p role="alert" className="text-small text-danger-text">{failure}</p>}
    </li>
  )
}

function Times({ offer, busy, onRevise }: { offer: ReminderOffer; busy: boolean; onRevise: Revise }) {
  const [failure, setFailure] = useState<string | null>(null)
  const { times, waitHours } = offer
  return (
    <div className="space-y-1">
      <p className="text-small text-text-muted">{W.times}</p>
      <ul className="space-y-1">
        {times.map((t, i) => (
          <TimeRow key={t.from} time={t} busy={busy} onChange={to => onRevise({ times: times.map((x, k) => (k === i ? to : x)) })}
            onRemove={times.length > 1 ? () => onRevise({ times: times.filter((_, k) => k !== i) }) : undefined} />
        ))}
      </ul>
      <label className="flex flex-wrap items-center gap-2 text-small text-text">{W.wait}
        <select className={FIELD} value={waitHours} disabled={busy} onChange={e => { void onRevise({ waitHours: Number(e.target.value) }).then(setFailure) }}>
          {[...new Set([...WAIT_CHOICES, waitHours])].sort((a, b) => a - b).map(h => <option key={h} value={h}>{W.waitChoice(h)}</option>)}
        </select>
      </label>
      {failure && <p role="alert" className="text-small text-danger-text">{failure}</p>}
    </div>
  )
}

export function ReminderLetters({ letters, steps }: { letters: ReminderOffer['letters']; steps: readonly ReminderStepShown[] }) {
  return (
    <ul className="mt-1 space-y-2">
      {letters.map((l, i) => (
        <li key={i}>
          <p className="text-small font-strong text-text-muted">{W.letterTo(steps[l.step]?.name ?? null, l.name)}</p>
          {l.texts.map((t, n) => <p key={n} className="mt-0.5 whitespace-pre-wrap break-words text-small text-text">{W.nth(n + 1)}：{t}</p>)}
        </li>
      ))}
    </ul>
  )
}

/** One headed part of what opens. */
const Part = ({ title, children }: { title: string; children: ReactNode }) => <div className="space-y-1"><p className="font-strong text-text">{title}</p>{children}</div>

/**
 * To whom, how often and the first text whole — it goes in the member's own name —, and whatever is out of the ordinary or
 * still to be said, in sight; the later texts, the times and when it stops are filled in and one press away.
 */
export function ReminderContent({ offer, busy, onRevise }: { offer: ReminderOffer; busy: boolean; onRevise: Revise }) {
  const people = offer.steps.flatMap((s, step) => s.people.map((p, person) => ({ step, person, p })))
  return (
    <div className="space-y-2">
      <p data-reminder-people className="break-words text-body text-text">{reminderPeople(offer.steps)}</p>
      <p className="text-small text-text-muted">{W.often(offer)}</p>
      <ReminderText offer={offer} n={0} busy={busy} onRevise={onRevise} />
      {offer.warnings.length > 0 && <Callout tone="warning">{offer.warnings.map((w, i) => <p key={i}>{w}</p>)}</Callout>}
      {/* What ACB cannot notice here, unlike elsewhere: never folded. */}
      {offer.stepNamesOnly && <p className="text-small text-text-muted">{W.stepNamesOnly}</p>}
      {!offer.watchesSource && <p className="text-small text-text-muted">{W.notWatched}</p>}
      {offer.steps.map((s, i) => s.unnamed === 'ask' && <StepPick key={i} index={i} step={s} busy={busy} onRevise={onRevise} />)}
      {people.filter(x => x.p.name === null).map(x => <PersonPick key={`${x.step} ${x.person}`} offer={offer} step={x.step} person={x.person} busy={busy} onRevise={onRevise} />)}
      <details>
        <summary className="cursor-pointer text-small text-link hover:underline">{W.open}</summary>
        <div className="mt-2 space-y-3 text-small text-text-muted">
          {offer.texts.map((_, i) => i > 0 && <ReminderText key={i} offer={offer} n={i} busy={busy} onRevise={onRevise} />)}
          {offer.letters.length > 1 && (
            <details data-reminder-letters>
              <summary className="cursor-pointer text-link hover:underline">{W.everyone}</summary>
              <ReminderLetters letters={offer.letters.slice(1)} steps={offer.steps} />
            </details>
          )}
          <div className="space-y-1"><p>{W.pace(offer)}</p><Times offer={offer} busy={busy} onRevise={onRevise} /></div>
          <Part title={W.order}>
            {!onlyPerson(offer.steps) && <ReminderOrder steps={offer.steps} />}
            <p>{W.orderLead}</p>
            {people.filter(x => x.p.name !== null).map(x => <PersonPick key={`${x.step} ${x.person}`} offer={offer} step={x.step} person={x.person} busy={busy} onRevise={onRevise} />)}
            {offer.steps.map((s, i) => s.unnamed && s.unnamed !== 'ask' && <StepPick key={i} index={i} step={s} busy={busy} onRevise={onRevise} />)}
            {offer.skipped.length > 0 && <p>{W.skipped(offer.skipped)}</p>}
          </Part>
          <Part title={W.stops}>
            <ul className="space-y-1">
              <li>{W.onlyWhenSeen}</li>
              <li>{W.onAnswer(offer.via)}</li>
              <li>{W.hears(offer.via)}</li>
            </ul>
          </Part>
        </div>
      </details>
    </div>
  )
}
