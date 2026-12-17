/**
 * 気づき, the watch, in the app (orchestrator design 2026-11-28 §3-4, stage 1 PR 1-1; `.claude/rules/notifications.md`
 * "気づき in the app"): what main read of `GET /me/insights` for the company on screen, as the renderer gets it
 * (`insights:state`), and the member's own presses on a card (`insights:mark`). The session stays in main; the rules
 * and the words are the server's (`shared/core/insights.ts`, `insight-words.ts`) — the app only draws the answer.
 *
 * Pure: imports only `shared/`.
 */
import { insightDate, insightsHeadline, INSIGHT_COVERAGE_WORDS } from '../../shared/core/insight-words'
import type { InsightActedAction, InsightCoverage, InsightDismissReason, InsightItem, InsightKind, InsightSnooze } from '../../shared/types/insights'

export type { InsightActedAction, InsightCoverage, InsightDismissReason, InsightItem, InsightKind, InsightSnooze }

/** The company's watch as main last read it. */
export interface InsightsState {
  /**
   * The watch runs for this member and company: their switch 「気づき」 is on and the server knows it. False →
   * everything else is empty and main reads nothing more until the switch is turned on (or the app starts again).
   */
  available: boolean
  /** Company time `YYYY-MM-DDTHH:MM` of the server's last check ('' when none). Never this PC's clock. */
  checkedAt: string
  /** Why the server's list may be short (`INSIGHT_COVERAGE_WORDS`). */
  coverage: InsightCoverage[]
  /** What the panel shows, in the server's order. */
  items: InsightItem[]
  /** Found, waiting for the next review (見直し) to be added. */
  pending: number
  mutedKinds: InsightKind[]
  /** The kinds the server looked for (the member's tuning; an older server: those on by default). */
  watching: InsightKind[]
  /**
   * The server could not be reached since `checkedAt` (off line, or it failed): what is shown is that answer, kept;
   * the panel says so (`insightsUncheckedLines`) and offers to open only.
   */
  unreached: boolean
}

export const NO_INSIGHTS: InsightsState = Object.freeze({
  available: false, checkedAt: '', coverage: [], items: [], pending: 0, mutedKinds: [], watching: [], unreached: false,
}) as InsightsState

/** A card's press the server keeps (the member's own; it never changes a record). */
export type InsightMarkInput =
  | { mark: 'snooze'; until: InsightSnooze }
  | { mark: 'dismiss'; reason?: InsightDismissReason }
  /** 確認した: put away as 要らない is, no reason, counted apart (server `…/checked`). */
  | { mark: 'checked' }
  | { mark: 'acted'; action: InsightActedAction }

export type InsightMarkResult =
  | { success: true; state: InsightsState }
  | { success: false; code: string | null; error: string }

/**
 * 設定 → AI に任せること 「気づきを出す」 (design D7, stage 1 PR 1-4): what turning it on does, for the member.
 * The 2 a day and the hours are `INSIGHT_LIMITS.desktopPerDay` and `WORKING_HOURS` (shared/core/insights.ts).
 */
export const INSIGHTS_SWITCH_TEXT =
  '返事が来ていない・頼んだことが引き受けられていないなど、止まったままのものを、受け箱のいちばん上の「気づき」で知らせます。' +
  '見るのはあなたが見られる記録だけで、何かを変えることはありません。新しく見つかると Mac の通知が出ます（初めは1日2回まで、営業日の 9:00〜18:00）。' +
  'オンにすると、出す種類・何日たったら出すか・1日の数を下で変えられます（このパソコンだけに残ります）。' +
  'この設定はあなただけのものです。'

export const INSIGHTS_OFFLINE_TEXT = 'サーバーにつながらないため、いまは気づきの印を付けられません。'

/** No answer of the server's check yet (it could not be reached): nothing is known, so nothing is said to be fine. */
export const INSIGHTS_NOT_CHECKED_LINE = 'まだサーバーで確かめられていません。気になることがあるかどうかは、つながってから分かります'

/** The kinds watched now: what the server looked for, without the ones the member muted (「この種類は出さない」). */
export const insightsWatching = (state: InsightsState): InsightKind[] => state.watching.filter(k => !state.mutedKinds.includes(k))

/**
 * The head row's line when no card is shown (design §2-4: never only 「いまは気になることはありません」 — the check time and
 * ［見張っているもの］ always come with it). Said only when it is true of what the server answered (audit 12-17 H12):
 * not checked yet → 「まだ確かめられていません」; nothing watched → so; found but kept for a later review (`pending`: the
 * day's or the review's limit) → 「いま出すものはありません…」; off line since the last check → 「気になることは見つかって
 * いません」 (what was found by then, not a claim about now); else `insightsHeadline(0)` (one about what is open now waits
 * while it is open: design §2-1).
 */
export function insightsQuietHeadline(state: InsightsState): string {
  if (!state.checkedAt) return 'まだ確かめられていません'
  if (insightsWatching(state).length === 0) return '見張っている種類がありません'
  if (state.pending > 0) return 'いま出すものはありません。前回の確認で、出すのを待っているものがあります'
  if (state.unreached) return '気になることは見つかっていません'
  return insightsHeadline(0)
}

/**
 * 「確かめられていないもの」 the app shows above the cards (design §2-4): the server's own (`coverage`), and — when
 * the server could not be reached since its last answer — 「14:05 からサーバーにつながっていません…」, or never answered yet —
 * `INSIGHTS_NOT_CHECKED_LINE`. `today` is
 * the company day (`YYYY-MM-DD`), for 「11/27 14:05」 on another day.
 */
export function insightsUncheckedLines(state: InsightsState, today: string): string[] {
  const lines: string[] = []
  if (!state.checkedAt) lines.push(INSIGHTS_NOT_CHECKED_LINE)
  else if (state.unreached) {
    const at = state.checkedAt.slice(0, 10) === today ? state.checkedAt.slice(11, 16) : insightDate(state.checkedAt)
    lines.push(`${at} からサーバーにつながっていません。それより後のことは確かめられていません`)
  }
  for (const c of state.coverage) lines.push(INSIGHT_COVERAGE_WORDS[c])
  return lines
}
