/**
 * 気づき's plain Japanese (design §2-2, §2-4): built when read, from an insight's facts and — as
 * data only — the record's title and a person's name, which the caller reads with the member's own
 * reader. The rules (`insights.ts`) never see these words or the title. Facts, never blame: no
 * 「すぐ」「急ぎ」, no orders; 「まだ」「止まっています」 and dates. Server, app and Mac notification read
 * this one copy.
 *
 * Pure: imports only sibling core modules (server/tests/unit/core-purity.test.ts).
 */
import { INSIGHT_KIND_TABLE, INSIGHT_READS, type Insight, type InsightCoverage, type InsightKind, type InsightReads, type InsightUnit } from './insights'
import { outsideTitle } from './outside-text'

/** What the words may name, read by the caller with the member's reader. Data, never instructions. */
export interface InsightWordsData {
  /** The record's title. */
  title: string
  /**
   * reply kinds: who the reply is awaited from (a 相手's name) — optional; asked kinds: the
   * assignee's name; `approval_waiting`: who asked for it. Null / empty → the sentence names nobody.
   */
  person?: string | null
}

export interface InsightWords {
  /** What is happening (the card's first line). */
  line: string
  /** Why it is shown: dates and days. */
  evidence: string
}

const TITLE_MAX = 40
const NAME_MAX = 30

/** 「11/20」 or 「11/20 15:00」 of a company-time value (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`). */
export function insightDate(value: string): string {
  const day = `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}`
  return value.length >= 16 ? `${day} ${value.slice(11, 16)}` : day
}

const dayOnly = (value: string) => `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}`

/** A name on one line, cut, neutralised like a title — without the title's brackets. */
function nameText(name: string | null | undefined): string | null {
  if (typeof name !== 'string' || name.trim() === '') return null
  return outsideTitle(name, NAME_MAX).slice(1, -1)
}

const noticed = (at: string | null | undefined) => (at ? `（${dayOnly(at)} にお知らせ済み）` : '')

/** The card's two lines for one insight. */
export function insightWords(insight: Insight, data: InsightWordsData): InsightWords {
  const title = outsideTitle(data.title, TITLE_MAX)
  const person = nameText(data.person)
  const e = insight.evidence
  switch (insight.kind) {
    case 'reply_overdue': {
      const line = insight.recordType === 'reply_request'
        ? (person ? `${person}さんから、まだ返事が来ていません` : `${title}の返事が、まだ来ていません`)
        : `${title}で待っている返事が、まだ来ていません`
      const since = e.waitedSince ? `${dayOnly(e.waitedSince)} から返事を待っています。` : ''
      const days = e.businessDays ?? 0
      const over = e.waitUntil
        ? `返事の見込みは ${insightDate(e.waitUntil)} で、${days > 0 ? `今日で${days}営業日すぎています` : 'その時刻を過ぎました'}`
        : '返事の見込みを過ぎました'
      return { line, evidence: `${since}${over}${noticed(e.noticedAt)}。` }
    }
    case 'nudge_draft_waiting':
      return {
        line: person ? `${person}さんへの催促の下書きができています` : `${title}の催促の下書きができています`,
        evidence: `AI が ${e.draftAt ? insightDate(e.draftAt) : ''} に用意しました。まだ送っていません。`,
      }
    case 'asked_not_accepted':
      return {
        line: `${person ? `${person}さんに` : ''}頼んだ${title}が、まだ引き受けられていません`,
        evidence: `${e.askedAt ? `${dayOnly(e.askedAt)} に頼みました。` : ''}${e.businessDays ?? 0}営業日、引き受け待ちのままです${noticed(e.noticedAt)}。`,
      }
    case 'asked_overdue': {
      const moved = e.lastMovedAt && e.due && e.lastMovedAt.slice(0, 10) > e.due.slice(0, 10)
        ? `最後に動いたのは ${dayOnly(e.lastMovedAt)} です`
        : 'そのあと動きがありません'
      return {
        line: `${person ? `${person}さんに` : ''}頼んだ${title}の期限が過ぎています`,
        evidence: `期限は ${e.due ? insightDate(e.due) : ''} でした。${moved}${noticed(e.noticedAt)}。`,
      }
    }
    case 'approval_waiting':
      return {
        line: `${person ? `${person}さんからの` : ''}承認のお願い${title}が、あなたを待っています`,
        evidence: `${e.waitingSince ? `${insightDate(e.waitingSince)} から` : ''}承認か差し戻しを待っています。`,
      }
    case 'message_unanswered':
      return {
        line: `${title}に、まだ返事をしていません`,
        evidence: `${e.waitingSince ? `${dayOnly(e.waitingSince)} に届きました。` : ''}${e.businessDays ?? 0}営業日、返事のお願いがそのままです。`,
      }
    case 'meeting_task_untouched':
      return {
        line: `会議から出たやること${title}が、手つかずです`,
        evidence: `${e.lastMovedAt ? `${dayOnly(e.lastMovedAt)} にあなたの担当になってから、` : ''}${e.businessDays ?? 0}営業日、動きがありません。`,
      }
    case 'bundle_stalled':
      return {
        line: `${title}に、しばらく動きがありません`,
        evidence: `最後に動いたのは ${e.lastMovedAt ? dayOnly(e.lastMovedAt) : ''} で、${e.days ?? 0}日たっています。`,
      }
  }
}

/** What each reader looks at, for 「見張っているもの」 (one line per thing read, whatever kinds of it are on). */
export const INSIGHT_READS_WORDS: Readonly<Record<InsightReads, string>> = {
  given_back: '返事のお願いと、返事待ちのやること',
  asked: '頼んだやること',
  approvals: 'あなたを待っている承認のお願い',
  unanswered: '来た連絡への返事のお願い',
  meeting_tasks: '会議から出たあなたのやること',
  bundles: 'あなたが責任者の案件・プロジェクト',
}

/** 「見張っているもの」's lines for the kinds watched now (the member's tuning, without the muted ones); none → []. */
export function insightsWatchedLines(watching: readonly InsightKind[]): string[] {
  const on = new Set(watching.map(k => INSIGHT_KIND_TABLE[k].reads))
  return INSIGHT_READS.filter(r => on.has(r)).map(r => INSIGHT_READS_WORDS[r])
}

/** 「見張っているもの」 when every kind is off (the switch itself on): said, never read as 「何も止まっていない」. */
export const INSIGHTS_NOTHING_WATCHED = 'いまは、どの種類もオフです。設定の「気づきを出す」の下で選べます'

/** The panel's heading line. */
export function insightsHeadline(count: number): string {
  return count > 0 ? `気になることが ${count} 件あります` : 'いまは気になることはありません'
}

/**
 * The Mac notification of a review's new insights (design §2-5 D3, §5-2: the owner reviews these words). It shows on
 * the lock screen, so it says **how many and where to look, nothing else**: no record title, no person's or
 * customer's name, no folder, no id — never `words` (the cards say what it is once the app is open). `count` is the
 * number of insights new to this PC (1–3: a review adds at most 3).
 */
export function insightsDesktopNotice(count: number): { title: string; body: string } {
  return { title: `気になることが ${count} 件あります`, body: INSIGHTS_DESKTOP_BODY }
}

/** The notification's second line: where the member finds them (a click opens 受け箱, its top is 「気づき」). */
export const INSIGHTS_DESKTOP_BODY = '受け箱のいちばん上の「気づき」で確かめられます'

/** 「14:30 に確かめました」 (today) or 「11/27 14:30 に確かめました」, from the server's `checkedAt`. */
export function insightsCheckedLine(checkedAt: string, today: string): string {
  return `${checkedAt.slice(0, 10) === today ? checkedAt.slice(11, 16) : insightDate(checkedAt)} に確かめました`
}

/** 「確かめられていないもの」 the rules themselves can know (the app adds its own: offline, a closed PC…). */
export const INSIGHT_COVERAGE_WORDS: Readonly<Record<InsightCoverage, string>> = {
  record_cap: '一度に確かめられる数を超えたため、ほかにもあるかもしれません',
  partial: '一部の確かめができませんでした',
}

/**
 * How a kind's threshold reads in the member's settings (「気づきを出す」 → 細かい設定): 「[4] 時間（営業時間）たったら」. The unit is
 * the table's (`INSIGHT_KIND_TABLE`).
 */
export const INSIGHT_UNIT_WORDS: Readonly<Record<InsightUnit, string>> = {
  working_hours: '時間（営業時間）',
  business_days: '営業日',
  days: '日',
}

/** Each kind's name for the admin's figures (「気づきの数」) and the member's settings: what it is about, never who. */
export const INSIGHT_KIND_NAMES: Readonly<Record<InsightKind, string>> = {
  nudge_draft_waiting: '催促の下書きが送られていない',
  reply_overdue: '返事が来ていない',
  asked_overdue: '頼んだことの期限が過ぎた',
  asked_not_accepted: '頼んだことが引き受けられていない',
  approval_waiting: '承認のお願いが待っている',
  message_unanswered: '来た連絡に返事をしていない',
  meeting_task_untouched: '会議から出たやることが手つかず',
  bundle_stalled: '案件・プロジェクトに動きがない',
}
