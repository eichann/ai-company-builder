import type { ReactNode, Ref } from 'react'
import { ArrowRight, CaretRight, CheckCircle, CircleNotch, Hourglass, Info, PaperPlaneTilt, WarningCircle, WarningOctagon, type Icon } from '@phosphor-icons/react'

/** What the card is about to the member; only its mark is coloured. `ask`: it waits for their press, `attention`: they look into it. */
export type InfoCardState = 'ask' | 'running' | 'done' | 'awaiting' | 'attention' | 'failed' | 'plain'

const MARK: Record<InfoCardState, { icon: Icon; colour: string }> = {
  ask: { icon: PaperPlaneTilt, colour: 'text-primary' },
  running: { icon: CircleNotch, colour: 'text-primary' },
  done: { icon: CheckCircle, colour: 'text-success-icon' },
  awaiting: { icon: Hourglass, colour: 'text-awaiting-icon' },
  attention: { icon: WarningCircle, colour: 'text-warning-icon' },
  failed: { icon: WarningOctagon, colour: 'text-failed-icon' },
  plain: { icon: Info, colour: 'text-text-muted' },
}

export interface InfoValue {
  label: string
  value: ReactNode
  /** Where the value comes from, when the member must know it (「AI が画面で読んだ値」). */
  from?: ReactNode
  /** Coloured: a value the member should look at. */
  look?: boolean
  /** A long text: its label above it, over the card's whole width. */
  long?: boolean
  /** Marks on the row itself, for the card's own code and its tests. */
  data?: Readonly<Record<`data-${string}`, string | undefined>>
}

const LOOK = 'rounded-small bg-warning-bg px-1 font-medium text-warning-text'

/** Label and value, one a line. */
export function Facts({ values, label }: { values: readonly InfoValue[]; label?: string }) {
  return (
    <dl aria-label={label} className="mt-3 space-y-1.5">
      {values.map((v, i) => (
        <div key={i} data-fact {...v.data} className={v.long ? 'text-body' : 'flex gap-3 text-body'}>
          <dt className={v.long ? 'text-text-muted' : 'w-24 shrink-0 break-words text-text-muted'}>{v.label}</dt>
          <dd className="min-w-0 whitespace-pre-wrap break-words text-text">
            <span className={v.look ? LOOK : ''}>{v.value}</span>
            {v.from && <span className="ml-2 text-small text-text-muted">{v.from}</span>}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** The one or two values that matter most, large. */
export function KeyValues({ values }: { values: readonly [InfoValue] | readonly [InfoValue, InfoValue] }) {
  return (
    <dl className="mt-3 flex flex-wrap gap-x-8 gap-y-2">
      {values.map((v, i) => (
        <div key={i} data-fact data-key-value {...v.data} className="min-w-0">
          <dt className="text-small text-text-muted">{v.label}</dt>
          <dd className="whitespace-pre-wrap break-words text-page tabular-nums text-text"><span className={v.look ? LOOK : ''}>{v.value}</span></dd>
          {v.from && <dd className="text-small text-text-muted">{v.from}</dd>}
        </div>
      ))}
    </dl>
  )
}

/** A longer text than this reads as a sentence: not drawn large. */
const LARGE_MAX = 24

/** The value of a change: before → after, the after standing out (`large`: as one of the card's `keyValues`; `quiet`: words to read, no larger than the rest). */
export function Change({ before, after, note, large = false, quiet = false }: { before: string; after: string; note?: string | null; large?: boolean; quiet?: boolean }) {
  return (
    <span className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
      <span className="text-body text-text-muted">{before}</span>
      <ArrowRight size={14} aria-hidden className="shrink-0 self-center text-text-subtle" /><span className="sr-only">から</span>
      <span className={quiet ? 'text-body' : after.length > LARGE_MAX ? 'text-body font-medium' : large ? 'text-page' : 'text-title'}>{after}</span>
      {note && <span className="text-small text-text-muted">{note}</span>}
    </span>
  )
}

/** One headed part of ［くわしく］. */
export function MoreSection({ title, children }: { title: string; children: ReactNode }) {
  return <div><p className="font-strong text-text">{title}</p><div className="mt-0.5 whitespace-pre-wrap break-words">{children}</div></div>
}

/**
 * The one form of a card that tells the member something and may ask for a press (owner 2026-12-25): what happens in one
 * line → what is out of the ordinary → the one or two values that matter, large → the other values → the press with one
 * line beside it → the rest behind ［くわしく］. The order is the component's: a card only says what goes where.
 *
 * - `alerts` is for what is out of the ordinary, dangerous or could not be checked: always in sight, one box however many.
 *   Never put such a thing in `more`.
 * - `primary` is the card's one main button; the others stand beside it. (`client/tests/info-card.test.ts`)
 */
export function InfoCard({ state, about, title, where, line, alerts = [], keyValues, values = [], children, primary, others, note, more, moreOpen, actionsStay = false, part = false, label, className = '', cardRef, data }: {
  state: InfoCardState
  /** Above the title: the record the whole card is of, when the page around it does not say so first. */
  about?: ReactNode
  title: ReactNode
  /** Small, at the right of the title: the site, who asks, the record. */
  where?: ReactNode
  /** One muted line under the title. */
  line?: ReactNode
  alerts?: readonly ReactNode[]
  keyValues?: readonly [InfoValue] | readonly [InfoValue, InfoValue]
  values?: readonly InfoValue[]
  children?: ReactNode
  primary?: ReactNode
  others?: ReactNode
  /** One line beside the buttons: how many go, whether it can be taken back. */
  note?: ReactNode
  /** Behind ［くわしく］, closed at first. */
  more?: ReactNode
  /** ［くわしく］ is open at first: what the member is to do is in it. */
  moreOpen?: boolean
  /** The buttons stay in reach at the bottom of the view while a long card is on it. */
  actionsStay?: boolean
  /** Drawn inside a row of another card, which says its title and state: no frame, no title line. */
  part?: boolean
  /** The card's name for assistive tools. */
  label: string
  className?: string
  cardRef?: Ref<HTMLElement>
  data?: Readonly<Record<`data-${string}`, string | undefined>>
}) {
  const { icon: Mark, colour } = MARK[state]
  return (
    <section ref={cardRef} role="group" aria-label={label} {...data} className={`${part ? '' : 'my-2 rounded-card border border-[color:var(--color-border)] bg-surface-raised p-4 shadow-card'} ${className}`}>
      {about && <div data-card-about className="mb-2 min-w-0 break-words text-body text-text">{about}</div>}
      {!part && <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Mark size={18} weight={state === 'running' ? 'bold' : 'fill'} aria-hidden className={`shrink-0 ${colour} ${state === 'running' ? 'motion-safe:animate-spin' : ''}`} />
        <span className="min-w-0 break-words text-title text-text">{title}</span>
        {where && <span className="ml-auto min-w-0 break-words text-small text-text-muted">{where}</span>}
      </div>}
      {line && <p role="status" className="mt-2 break-words text-body text-text-muted">{line}</p>}
      {alerts.length > 0 && (
        <div role="note" className="mt-3 flex items-start gap-1.5 rounded-control bg-warning-bg px-3 py-2 text-body font-medium text-warning-text">
          <WarningCircle size={16} weight="fill" aria-hidden className="mt-0.5 shrink-0 text-warning-icon" />
          <div className="min-w-0 space-y-1 break-words">{alerts.map((a, i) => <p key={i}>{a}</p>)}</div>
        </div>
      )}
      {keyValues && <KeyValues values={keyValues} />}
      {values.length > 0 && <Facts values={values} />}
      {children}
      {(primary || others || note) && (
        <div data-card-actions className={actionsStay ? 'sticky bottom-0 -mx-4 mt-2 flex flex-wrap items-center gap-2 bg-surface-raised px-4 py-2' : 'mt-4 flex flex-wrap items-center gap-2'}>
          {primary}{others}
          {note && <span className="min-w-0 text-small text-text-muted">{note}</span>}
        </div>
      )}
      {more && (
        <details open={moreOpen} className="group/more mt-3 border-t border-[color:var(--color-border)] pt-2 text-small text-text-muted">
          <summary className="flex cursor-pointer list-none items-center gap-1 rounded-small hover:text-text [&::-webkit-details-marker]:hidden">
            <CaretRight size={12} aria-hidden className="transition-transform group-open/more:rotate-90" />くわしく
          </summary>
          <div className="mt-2 space-y-2.5 pl-4">{more}</div>
        </details>
      )}
    </section>
  )
}
