// 気づき's panel at the top of the inbox (orchestrator design §2-1–§2-4, stage 1 PR 1-2): what it shows of main's answer,
// and each card's buttons. Pure. The rules and the words are the server's (`shared/core/insights.ts`, `insight-words.ts`):
// this only picks the cards, hides what the member has open now, and says which button opens what.
import { INSIGHTS_NOTHING_WATCHED, insightsCheckedLine, insightsHeadline, insightsWatchedLines } from '../../../../shared/core/insight-words'
import { insightsQuietHeadline, insightsUncheckedLines, insightsWatching, type InsightActedAction, type InsightItem, type InsightsState } from '../../../shared/insights'
import type { WatchState } from '../../../shared/watch-character'

/** The panel's name (design D12: the mechanism is 「気づき」). The character beside it is named only by `WATCH_NAME`. */
export const INSIGHTS_NAME = '気づき'

/** Cards drawn at the head; the rest is 「ほかに N 件」 (design §2-1). */
export const INSIGHT_HEAD_MAX = 3

/**
 * What a card's button does. **Only opens** (design D5: stage 1 never changes a record from the panel): a consultation
 * about the record (the AI drafts, the member sends), the record's card, or one of the inbox's cards. A kind that
 * approves, sends or completes does not exist here — `pressesOnlyOpen` in model.test.ts fails to compile if one is added.
 */
export type InsightPress =
  | { kind: 'consult'; recordId: string; purpose: 'nudge' | 'talk' }
  | { kind: 'openRecord'; recordId: string }
  | { kind: 'openCard'; card: 'mail' | 'approval'; id: string }

export interface InsightButton {
  label: string
  press: InsightPress
  /** What the server counts the press as (`acted`: opening only). */
  acted: InsightActedAction
}

export interface InsightCard {
  key: string
  line: string
  evidence: string
  /** The one blue button: the member's next step. */
  primary: InsightButton
  others: InsightButton[]
}

export interface InsightsPanelView {
  /** 「気になることが N 件あります」, or with no card `insightsQuietHeadline` (「いまは気になることはありません」…). */
  headline: string
  /** 「14:30 に確かめました」 (the server's clock); '' when the server has not answered a check yet. */
  checked: string
  /** 「確かめられていないもの」 now (offline, the server's own coverage). */
  unchecked: string[]
  head: InsightCard[]
  folded: InsightCard[]
  /** No card to show: the head row alone, compact (no cards, no fold). */
  quiet: boolean
  /** Off line: the answer shown is the last one kept; only opening is offered (no 後回し / 要らない). */
  unreached: boolean
  /** The character's state (watch.md, design §9): motion only, the words above say what it means. */
  character: WatchState
  /** 「見張っているもの」: what the kinds on now look at (`insightsWatchedLines`); none on → one line saying so. */
  watched: string[]
}

/**
 * The character's state from what the panel says (design §9, the top one wins): something not confirmed (off line, the
 * server's own coverage) → `stale`, which stands still (owner decision: 「確かめられていない」はじっと止まる); insights to
 * show → `noticed`; nothing → `idle`.
 */
export function insightsCharacterState(unchecked: readonly string[], shown: number): WatchState {
  if (unchecked.length > 0) return 'stale'
  return shown > 0 ? 'noticed' : 'idle'
}

/** Shown always, under 「見張っているもの」 (design §2-4): what the watch cannot see by its nature. */
export const INSIGHTS_NEVER_SEEN = 'ACB の外（Gmail から直接など）で送ったメールの返事待ちは見ていません'


/**
 * Where the AI consultations' state is (とまり design D15, §9 段2-2, piece U6): never in 気づき — the stage-2 「このパソコンの相談
 * の気づき」 was replaced, so a consultation's state shows in one place only. Where とまり is shown, what it handed on is in
 * 「頼んだこと」 and the rest in 「AIへの相談」; without とまり, all of them in 「AIへの相談」.
 */
export function insightsConsultationsLine(tomariShown: boolean): string {
  return tomariShown
    ? 'AI への相談の様子は、ここには出しません。とまりに頼んだものは「頼んだこと」に、ほかの相談は「AIへの相談」の一覧に出ます'
    : 'AI への相談の様子は、ここには出しません。「AIへの相談」の一覧に出ます'
}

/** A card's buttons, by kind (design §2-2 / §2-3). `nameOf` gives a member's name (the asked person), as data. */
export function insightButtons(item: InsightItem, nameOf: (memberId: string) => string | null = () => null): { primary: InsightButton; others: InsightButton[] } {
  const open: InsightButton = { label: 'やることを開く', press: { kind: 'openRecord', recordId: item.recordId }, acted: 'openRecord' }
  switch (item.kind) {
    case 'reply_overdue':
      return {
        primary: { label: '催促の下書きを作る', press: { kind: 'consult', recordId: item.recordId, purpose: 'nudge' }, acted: 'consultNudge' },
        // Both are the card's own (its 見込みの日, ［済んだ（もう待たない）］): the panel only opens it, the member presses there.
        others: [
          { label: '待つ日を変える…', press: { kind: 'openRecord', recordId: item.recordId }, acted: 'openRecord' },
          { label: '返事は別の所で来た…', press: { kind: 'openRecord', recordId: item.recordId }, acted: 'openRecord' },
        ],
      }
    case 'nudge_draft_waiting': {
      const draft = item.evidence.draftId
      return {
        primary: draft
          ? { label: '下書きを確かめて送る…', press: { kind: 'openCard', card: 'mail', id: draft }, acted: 'openMailDraft' }
          : { label: '下書きを確かめて送る…', press: { kind: 'openRecord', recordId: item.recordId }, acted: 'openRecord' },
        others: [],
      }
    }
    case 'asked_not_accepted':
    case 'asked_overdue': {
      // Design D6, stage 1 b: a consultation drafts a line the member passes on themselves (Slack…); nothing is sent.
      const name = item.evidence.assignee ? nameOf(item.evidence.assignee) : null
      return {
        primary: open,
        others: [{ label: name ? `${name}さんにひとこと…` : 'ひとこと伝える文を作る…', press: { kind: 'consult', recordId: item.recordId, purpose: 'talk' }, acted: 'openConsultation' }],
      }
    }
    // The card decides (承認・差し戻し on the approval card): the panel only opens it.
    case 'approval_waiting':
      return { primary: { label: '承認のお願いを開く…', press: { kind: 'openCard', card: 'approval', id: item.recordId }, acted: 'openApprovalCard' }, others: [] }
    case 'message_unanswered':
      return { primary: { label: '返事のお願いを開く', press: { kind: 'openRecord', recordId: item.recordId }, acted: 'openRecord' }, others: [] }
    case 'meeting_task_untouched':
      return { primary: open, others: [] }
    case 'bundle_stalled':
      return { primary: { label: '開く', press: { kind: 'openRecord', recordId: item.recordId }, acted: 'openRecord' }, others: [] }
  }
}

/** Is this insight about something the member has open now (a record's card, a card of the inbox)? Then it waits. */
export const isOpenNow = (item: InsightItem, openIds: ReadonlySet<string>): boolean =>
  openIds.has(item.recordId) || (!!item.evidence.draftId && openIds.has(item.evidence.draftId))

/**
 * The panel, or null only while the member's switch is off (`available` false, the default). While it is on the panel
 * always shows (design §2-4: silence is never read as 「何も止まっていない」): with nothing to show — none, or only ones
 * about what is open now — it is the head row alone (`quiet`): the character, `insightsQuietHeadline`, the check time,
 * ［見張っているもの］ and what is not confirmed (never checked yet, off line). `today` is the company day, for 「11/27 14:30」.
 */
export function insightsPanelView(state: InsightsState, openIds: ReadonlySet<string>, today: string, nameOf?: (memberId: string) => string | null): InsightsPanelView | null {
  if (!state.available) return null
  const shown = state.checkedAt ? state.items.filter(i => !isOpenNow(i, openIds)) : []
  const card = (item: InsightItem): InsightCard => ({ key: item.key, line: item.words.line, evidence: item.words.evidence, ...insightButtons(item, nameOf) })
  const head = shown.filter(i => i.head).slice(0, INSIGHT_HEAD_MAX)
  const atHead = new Set(head.map(i => i.key))
  const unchecked = insightsUncheckedLines(state, today)
  return {
    headline: shown.length > 0 ? insightsHeadline(shown.length) : insightsQuietHeadline(state),
    checked: state.checkedAt ? insightsCheckedLine(state.checkedAt, today) : '',
    unchecked,
    head: head.map(card),
    folded: shown.filter(i => !atHead.has(i.key)).map(card),
    quiet: shown.length === 0,
    unreached: state.unreached,
    character: insightsCharacterState(unchecked, shown.length),
    watched: (() => { const lines = insightsWatchedLines(insightsWatching(state)); return lines.length > 0 ? lines : [INSIGHTS_NOTHING_WATCHED] })(),
  }
}

/** The reasons offered after 「要らない」 (optional; design §2-3). */
export const DISMISS_REASONS = [
  { reason: 'done_already', label: 'もう済んでいる' },
  { reason: 'waiting_on_purpose', label: '待つと決めている' },
  { reason: 'not_mine', label: '自分の件ではない' },
] as const

export const SNOOZE_CHOICES = [
  { until: 'tomorrow', label: '後回し：明日の朝まで', done: '明日の朝まで後回しにしました' },
  { until: 'next_week', label: '後回し：来週の月曜まで', done: '来週の月曜まで後回しにしました' },
] as const
