// ACB foundation: 任せた催促 is entrusted on one feature's card and followed on another's screen, which may not import each
// other. This is what is entrusted, drawn whole from the server's fixed content. A corrected text comes back as a new
// content with its own hash (`onRevise`); nothing edited is kept here, so what is drawn is what a press names.
import { ArrowRight } from '@phosphor-icons/react'
import { REMINDER_WORDS as W, onlyPerson, personLine, reminderTime, type ReminderOffer, type ReminderStep } from '../../../../shared/reminder-views'
import { InlineText } from '../InlineText'
import { Callout } from '../primitives'

export type ReviseText = (texts: string[]) => Promise<string | null>

/** The nth text as its first reader gets it, corrected where it stands. */
export function ReminderText({ offer, n, busy, onRevise }: { offer: ReminderOffer; n: number; busy: boolean; onRevise: ReviseText }) {
  const text = offer.texts[n]
  return (
    <div data-reminder-text={n + 1}>
      <p className="text-small text-text-muted">{W.nth(n + 1)}</p>
      <InlineText value={text} label={W.editText(n + 1)} fieldLabel={W.nth(n + 1)} multiline busy={busy} note={W.marks} className="text-body text-text"
        onSave={async draft => (draft.trim() === '' ? W.emptyText : draft === text ? null : onRevise(offer.texts.map((t, i) => (i === n ? draft : t))))}>
        {offer.letters[0]?.texts[n] ?? text}
      </InlineText>
    </div>
  )
}

/** 1次 → 2次 → …, each with whom the site names and who that is in ACB; `now` is the step it waits on. */
export function ReminderOrder({ steps, now = null }: { steps: readonly ReminderStep[]; now?: number | null }) {
  return (
    <ol aria-label={W.order} className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-body">
      {steps.map((s, i) => (
        <li key={i} aria-current={i === now ? 'step' : undefined} className={`inline-flex items-center gap-1.5 ${i === now ? 'font-strong text-text' : 'text-text-muted'}`}>
          {i > 0 && <ArrowRight size={12} aria-hidden className="shrink-0 text-text-subtle" />}{s.name}：{s.people.map(personLine).join('・')}
        </li>
      ))}
    </ol>
  )
}

export function ReminderLetters({ letters, steps }: { letters: ReminderOffer['letters']; steps: readonly ReminderStep[] }) {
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

/** The first text and what happens in sight; the order, the times and the other texts one press away. */
export function ReminderContent({ offer, busy, onRevise }: { offer: ReminderOffer; busy: boolean; onRevise: ReviseText }) {
  const one = onlyPerson(offer.steps)
  return (
    <div className="space-y-1">
      {offer.warnings.length > 0 && <Callout tone="warning">{offer.warnings.map((w, i) => <p key={i}>{w}</p>)}</Callout>}
      <ReminderText offer={offer} n={0} busy={busy} onRevise={onRevise} />
      <details>
        <summary className="cursor-pointer text-small text-link hover:underline">{one ? W.open : W.openOrder}</summary>
        <div className="mt-1 space-y-2">
          {(!one || one.seenAs !== one.name) && <div><p className="text-small text-text-muted">{W.orderLead}</p><ReminderOrder steps={offer.steps} /></div>}
          <div>
            <p className="text-small text-text-muted">{W.times}</p>
            <ul className="text-body text-text">{offer.times.map(t => <li key={t.from}>{reminderTime(t)}</li>)}</ul>
          </div>
          {offer.texts.slice(1).map((_, i) => <ReminderText key={i} offer={offer} n={i + 1} busy={busy} onRevise={onRevise} />)}
          {offer.letters.length > 1 && (
            <details data-reminder-letters>
              <summary className="cursor-pointer text-small text-link hover:underline">{W.everyone}</summary>
              <ReminderLetters letters={offer.letters.slice(1)} steps={offer.steps} />
            </details>
          )}
        </div>
      </details>
      <p className="text-small text-text-muted">{W.how(offer)}{W.hears(offer.via)}{!offer.watchesSource && W.notWatched}</p>
    </div>
  )
}
