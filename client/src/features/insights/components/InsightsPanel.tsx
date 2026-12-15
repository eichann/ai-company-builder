import { useRef, useState, type ReactNode } from 'react'
import { CaretRight, CaretUp, Eye, X } from '@phosphor-icons/react'
import { Button } from '../../../shared/ui/primitives'
import { MoreMenu } from '../../../shared/ui/MoreMenu'
import { useDismiss } from '../../../shared/hooks/useDismiss'
import type { WatchState } from '../../../../shared/watch-character'
import { DISMISS_REASONS, INSIGHTS_NAME, INSIGHTS_NEVER_SEEN, INSIGHTS_WATCHED, insightsConsultationsLine, SNOOZE_CHOICES, type InsightButton, type InsightCard, type InsightsPanelView } from '../model'
import type { InsightDismissReason, InsightSnooze } from '../../../../shared/insights'

export interface InsightsPanelProps {
  /** Null: the member's switch is off; only the answer to a last press (a refusal, the reason after 要らない) if any. */
  view: InsightsPanelView | null
  onPress: (card: InsightCard, button: InsightButton) => void
  onSnooze: (card: InsightCard, until: InsightSnooze) => void
  onDismiss: (card: InsightCard) => void
  /** 「確認した」: seen and handled — put away like 要らない, no reason asked. */
  onChecked: (card: InsightCard) => void
  /** After 「要らない」: the optional reason for the card just put away (null: none asked now). */
  reasonFor: string | null
  onReason: (reason: InsightDismissReason) => void
  onReasonClose: () => void
  /** The last press's answer: a refusal (alert) or what was done (status). */
  error: string | null
  status: string | null
  /** The watch's character in its state, composed by the app (features/watch); absent = a quiet round mark. */
  character?: (state: WatchState) => ReactNode
  /**
   * The character's press (とまり design D15): 「とまりに話しかける」 where とまり is shown — the caret into its box, nothing
   * opened or sent. Absent: the character is not a button.
   */
  characterPress?: { label: string; run: () => void }
  /** Under the head row, before the cards (design §2-3 row 2): 「とまりに話しかける」, composed by the app. */
  talk?: ReactNode
  /** Under the head row, before the cards (design §2-3 rows 2–3): とまり's 「昨日から」 and 「頼んだこと」, composed by the app. */
  asked?: ReactNode
}

/**
 * 気づき at the top of the inbox (design §2-1): the head row — the character, 「気になることが N 件あります」, the server's
 * check time, ［見張っているもの］ — then a card each, three at most, the rest folded under 「ほかに N 件」. With no card
 * (`quiet`) the head row stays, compact: 「いまは気になることはありません」 with the check time and ［見張っているもの］ (design
 * §2-4: silence is never read as 「何も止まっていない」). Without its part the character is a round mark: it says nothing
 * by itself, the words carry everything.
 */
export function InsightsPanel({ view, onPress, onSnooze, onDismiss, onChecked, reasonFor, onReason, onReasonClose, error, status, character, characterPress, talk, asked }: InsightsPanelProps) {
  const [foldedOpen, setFoldedOpen] = useState(false)
  // The switch off: no panel, only the optional reason after 「要らない」 (or a refusal) until answered or closed.
  if (!view) {
    return reasonFor || error
      ? <section aria-label={INSIGHTS_NAME} data-insights className="border-b border-[color:var(--color-border)] bg-bg pt-2">
          <PressLines reasonFor={reasonFor} onReason={onReason} onReasonClose={onReasonClose} error={error} status={null} />
        </section>
      : null
  }
  const face = character ? character(view.character) : <span aria-hidden className="flex size-tap items-center justify-center rounded-full border border-ai-border bg-ai-bg text-ai-icon"><Eye size={14} /></span>
  const pressLines = <PressLines reasonFor={reasonFor} onReason={onReason} onReasonClose={onReasonClose} error={error} status={status} />
  return (
    <section aria-label={INSIGHTS_NAME} data-insights data-insights-quiet={view.quiet || undefined} className="border-b border-[color:var(--color-border)] bg-bg">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pt-2.5 pb-1.5">
        {characterPress
          ? <button type="button" aria-label={characterPress.label} title={characterPress.label} onClick={characterPress.run} data-insights-character={view.character}
              className="flex size-tap flex-shrink-0 items-center justify-center rounded-full hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-focus-ring">
              {face}
            </button>
          : <span data-insights-character={view.character} className="flex size-tap flex-shrink-0 items-center justify-center">{face}</span>}
        <h3 aria-live="polite" className="text-small font-strong text-text">{view.headline}</h3>
        {view.checked && <span data-insights-checked className="text-caption font-normal text-text-subtle">{view.checked}</span>}
        <span className="flex-1" />
        <Watched view={view} tomariShown={!!characterPress} />
      </div>
      {view.unchecked.map(line => (
        <p key={line} data-insights-unchecked className="px-3 pb-1 text-small text-warning-text">{line}</p>
      ))}
      {/* Always, small (design §2-4): the watch never sees mail sent outside ACB. */}
      <p data-insights-never className={`px-3 text-caption font-normal text-text-subtle ${view.quiet ? 'pb-2' : 'pb-1'}`}>{INSIGHTS_NEVER_SEEN}</p>
      {talk}
      {asked}
      {pressLines}
      {view.head.length > 0 && <ul className="px-3 pb-2">
        {view.head.map(card => <Card key={card.key} card={card} offline={view.unreached} onPress={onPress} onSnooze={onSnooze} onDismiss={onDismiss} onChecked={onChecked} />)}
      </ul>}
      {view.folded.length > 0 && (
        <div className="px-3 pb-2">
          <button type="button" aria-expanded={foldedOpen} data-insights-fold onClick={() => setFoldedOpen(o => !o)}
            className="inline-flex items-center gap-1 text-small text-link hover:text-link-hover">
            {foldedOpen ? <><CaretUp size={12} aria-hidden />たたむ</> : <><CaretRight size={12} aria-hidden />ほかに {view.folded.length} 件</>}
          </button>
          {foldedOpen && <ul className="pt-1">
            {view.folded.map(card => <Card key={card.key} card={card} offline={view.unreached} onPress={onPress} onSnooze={onSnooze} onDismiss={onDismiss} onChecked={onChecked} />)}
          </ul>}
        </div>
      )}
    </section>
  )
}

/** The answer to the last press: a refusal, what was done, or the optional reason after 「要らない」. */
function PressLines({ reasonFor, onReason, onReasonClose, error, status }: Pick<InsightsPanelProps, 'reasonFor' | 'onReason' | 'onReasonClose' | 'error' | 'status'>) {
  return <>
    {error && <p role="alert" className="px-3 pb-1 text-small text-danger-text">{error}</p>}
    {status && !error && <p role="status" className="px-3 pb-1 text-small text-success-text">{status}</p>}
    {reasonFor && (
      <div data-insights-reason className="flex flex-wrap items-center gap-1.5 px-3 pb-1.5 text-small text-text-muted">
        <span>「要らない」にしました。よければ理由を選んでください：</span>
        {DISMISS_REASONS.map(r => <Button key={r.reason} size="sm" variant="ghost" onClick={() => onReason(r.reason)}>{r.label}</Button>)}
        <button type="button" aria-label="理由を選ばない" onClick={onReasonClose} className="rounded-control p-1 text-text-subtle hover:bg-surface-sunken hover:text-text"><X size={12} aria-hidden /></button>
      </div>
    )}
  </>
}

function Card({ card, offline, onPress, onSnooze, onDismiss, onChecked }: { card: InsightCard; offline: boolean } & Pick<InsightsPanelProps, 'onPress' | 'onSnooze' | 'onDismiss' | 'onChecked'>) {
  return (
    <li data-insight={card.key} className="mt-1.5 rounded-control border border-[color:var(--color-border)] bg-surface-raised px-3 py-2">
      <p className="text-body font-strong text-text">{card.line}</p>
      <p className="mt-0.5 text-small text-text-muted">{card.evidence}</p>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="primary" onClick={() => onPress(card, card.primary)}>{card.primary.label}</Button>
        {card.others.map(b => <Button key={b.label} size="sm" variant="secondary" onClick={() => onPress(card, b)}>{b.label}</Button>)}
        {/* Off line the marks cannot reach the server: only opening is offered (design §2-4). */}
        {!offline && <Button size="sm" variant="ghost" onClick={() => onChecked(card)}>確認した</Button>}
        {!offline && <MoreMenu compact label="この気づきのほかの操作" items={[
          ...SNOOZE_CHOICES.map(c => ({ label: c.label, hint: 'その時まで出しません', onClick: () => onSnooze(card, c.until) })),
          { label: '要らない', hint: 'この気づきは二度と出しません（材料が変わると、別の気づきとして出ます）', onClick: () => onDismiss(card) },
        ]} />}
      </div>
    </li>
  )
}

/** ［見張っているもの］ (design §2-4): what is watched, when the server checked, and what could not be checked. */
function Watched({ view, tomariShown }: { view: InsightsPanelView; tomariShown: boolean }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useDismiss(ref.current, open, () => setOpen(false))
  return (
    <div ref={ref} className="relative">
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)}
        className="rounded-control px-1.5 py-1 text-small text-text-muted hover:bg-surface-sunken hover:text-text">見張っているもの</button>
      {open && (
        <div role="dialog" aria-label="見張っているもの" data-insights-watched
          className="absolute right-0 top-full z-menu mt-1 w-72 rounded-card border border-[color:var(--color-border)] bg-surface-raised p-3 text-small text-text shadow-pop">
          <p className="font-strong">見張っているもの</p>
          <ul className="mt-1 list-disc pl-4 text-text-muted">{INSIGHTS_WATCHED.map(w => <li key={w}>{w}</li>)}</ul>
          <p data-insights-consultations className="mt-1 text-text-muted">{insightsConsultationsLine(tomariShown)}</p>
          {view.checked && <p className="mt-2 text-text-muted">サーバーで {view.checked}</p>}
          <p className="mt-2 font-strong">確かめられていないもの</p>
          <ul className="mt-1 list-disc pl-4 text-text-muted">
            {view.unchecked.map(line => <li key={line}>{line}</li>)}
            <li>{INSIGHTS_NEVER_SEEN}</li>
          </ul>
        </div>
      )}
    </div>
  )
}
