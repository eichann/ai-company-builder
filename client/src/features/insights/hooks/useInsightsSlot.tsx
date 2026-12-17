import { useCallback, useState, type ReactNode } from 'react'
import { dayWindow, DEFAULT_COMPANY_TIME_ZONE } from '../../../../../shared/core/calendar'
import { INSIGHTS_OFFLINE_TEXT, NO_INSIGHTS, type InsightDismissReason, type InsightMarkInput, type InsightSnooze, type InsightsState } from '../../../../shared/insights'
import { runCommand } from '../../../shared/commands/commands'
import type { WatchState } from '../../../../shared/watch-character'
import { WATCH_NAME } from '../../../../shared/thing-words'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { useWhenVisible } from '../../../shared/hooks/useWhenVisible'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { getInsightsState, markInsight, refreshInsights, subscribeInsights, type InsightsReads, type InsightsWrites } from '../api'
import { InsightsPanel } from '../components/InsightsPanel'
import { insightsPanelView, SNOOZE_CHOICES, type InsightButton, type InsightCard } from '../model'

interface InsightsSlotInput {
  companyId: string | undefined
  /**
   * A consultation about the record (AppShell: the same way as a task card's ［催促の下書きを作る］ / ［この件を相談する］):
   * `nudge` — the AI drafts a nudge, `talk` — a consultation to write a line to pass on. Nothing is sent from here.
   */
  onConsult: (recordId: string, purpose: 'nudge' | 'talk') => void
  /** The record's card in the middle (AppShell: as an inbox row opens one, 全社 first from a department not downloaded). */
  onOpenRecord: (recordId: string) => void
  /** A member's name (the asked person's, for 「中村さんにひとこと…」), as data; absent = no name. */
  memberName?: (memberId: string) => string | null
  /** The watch's character in a state (features/watch, composed by AppShell: no feature imports another). */
  character?: (state: WatchState) => ReactNode
  /** The company day (`YYYY-MM-DD`); only a preview on a fixed clock hands another. */
  today?: string
  /** A preview's ports; absent = the main process. */
  ports?: { reads?: InsightsReads; writes?: InsightsWrites }
  /** Drawn under the panel's head row (AppShell: 「とまりに話しかける」, which shows only where とまり is shown). */
  talk?: ReactNode
  /** Drawn under the panel's head row (AppShell: とまり's 「頼んだこと」, which shows only where とまり is shown). */
  asked?: ReactNode
  /**
   * The character's press where とまり is shown (AppShell: とまり's 「とまりに話しかける」 — D15, in place of stage 2's 「ACB に
   * 聞く」); absent = the character is not a button (no new consultation is ever opened from it).
   */
  characterPress?: { label: string; run: () => void }
}

export interface InsightsSlot {
  /**
   * The panel for the top of the inbox's content, in whichever frame (the inbox's slot draws it there): `openIds` are the
   * records and cards the member has open now, whose insights wait meanwhile (design §2-1). Nothing while the member's
   * switch is off; while it is on, always (with nothing to show, the head row alone: design §2-4).
   */
  panel: (openIds: ReadonlySet<string>) => ReactNode
}

/**
 * 気づき's slot (design §6: the panel is drawn by the frame's inbox, the feature imports no other feature): what main holds
 * for the company on screen, read when the company comes on screen, when main says it changed and when the panel comes
 * into view (main reads again only when its answer is older than a minute), and the card's presses.
 */
export function useInsightsSlot({ companyId, onConsult, onOpenRecord, memberName, character, today, ports, talk, asked, characterPress }: InsightsSlotInput): InsightsSlot {
  const reads = ports?.reads
  const writes = ports?.writes
  const [held, setHeld] = useState<{ companyId: string | undefined; value: InsightsState }>({ companyId, value: NO_INSIGHTS })
  const [press, setPress] = useState<{ companyId: string | undefined; error: string | null; status: string | null; reasonFor: string | null }>({ companyId, error: null, status: null, reasonFor: null })
  // An answer is kept only for the company still on screen (one read for another may arrive after a switch).
  const onScreen = useLatestRef(companyId)
  const keep = useCallback((c: string, value: InsightsState) => { if (onScreen.current === c) setHeld({ companyId: c, value }) }, [onScreen])
  // Read once when subscribed (the company came on screen), then whenever main says this company's 気づき changed.
  const subscribe = useCallback((listener: (payload: undefined) => void) => {
    if (!companyId) return undefined
    listener(undefined)
    return subscribeInsights(companyId, () => listener(undefined), reads)
  }, [companyId, reads])
  useIpcEvent(subscribe, () => {
    if (!companyId) return
    void getInsightsState(companyId, reads).then(value => keep(companyId, value))
  }, !!companyId)
  const seen = useWhenVisible<HTMLDivElement>(() => {
    if (companyId) void refreshInsights(companyId, reads).then(value => keep(companyId, value))
  })
  // Another company's answer or press never shows here (it may arrive after a switch).
  const state = held.companyId === companyId ? held.value : NO_INSIGHTS
  const shownPress = press.companyId === companyId ? press : { error: null, status: null, reasonFor: null }

  const mark = async (key: string, input: InsightMarkInput, done: { status: string | null; reasonFor: string | null }) => {
    if (!companyId) return
    const c = companyId
    setPress({ companyId: c, error: null, status: null, reasonFor: null })
    const r = await markInsight(c, key, input, writes)
    if (onScreen.current !== c) return
    if (r.success) { keep(c, r.state); setPress({ companyId: c, error: null, ...done }) } else setPress({ companyId: c, error: r.error || INSIGHTS_OFFLINE_TEXT, status: null, reasonFor: null })
  }
  // A button opens what the member does next; the server only counts which (`acted`, never a state change of a record).
  const onPress = (card: InsightCard, button: InsightButton) => {
    if (!companyId) return
    void markInsight(companyId, card.key, { mark: 'acted', action: button.acted }, writes)
    const p = button.press
    switch (p.kind) {
      case 'consult': onConsult(p.recordId, p.purpose); break
      case 'openRecord': onOpenRecord(p.recordId); break
      case 'openCard': void runCommand('card.open', { kind: p.card, id: p.id }).catch(() => {}); break
      default: { const unhandled: never = p; return unhandled }
    }
  }
  const onSnooze = (card: InsightCard, until: InsightSnooze) =>
    void mark(card.key, { mark: 'snooze', until }, { status: SNOOZE_CHOICES.find(c => c.until === until)?.done ?? null, reasonFor: null })
  const onDismiss = (card: InsightCard) => void mark(card.key, { mark: 'dismiss' }, { status: null, reasonFor: card.key })
  // 確認した: put away like 要らない, without asking why (owner decision 2026-12-15).
  const onChecked = (card: InsightCard) => void mark(card.key, { mark: 'checked' }, { status: '確認済みにしました', reasonFor: null })
  const onReason = (reason: InsightDismissReason) => {
    if (shownPress.reasonFor) void mark(shownPress.reasonFor, { mark: 'dismiss', reason }, { status: '理由を残しました', reasonFor: null })
  }

  const panel = (openIds: ReadonlySet<string>) => {
    if (!companyId) return null
    // 「気づきを出す」 off: no 気づき, but とまり's box and 「頼んだこと」 (their own gate) still sit at the top of 受け箱.
    if (!state.available) {
      return talk || asked ? <section aria-label={WATCH_NAME} data-insights-off className="border-b border-[color:var(--color-border)] bg-bg pt-2">{talk}{asked}</section> : null
    }
    const view = insightsPanelView(state, openIds, today ?? dayWindow(Date.now(), DEFAULT_COMPANY_TIME_ZONE).date, memberName)
    // Seen with no card too: opening the inbox asks main to read again (it may have something new).
    return (
      <div ref={seen} data-insights-slot>
        <InsightsPanel key={companyId} view={view} onPress={onPress} onSnooze={onSnooze} onDismiss={onDismiss} onChecked={onChecked}
          reasonFor={shownPress.reasonFor} onReason={onReason} onReasonClose={() => setPress(p => ({ ...p, reasonFor: null }))}
          error={shownPress.error} status={shownPress.status} character={character} characterPress={characterPress} talk={talk} asked={asked} />
      </div>
    )
  }
  return { panel }
}
