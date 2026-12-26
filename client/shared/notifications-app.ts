/**
 * The title bar's 「あなたの番 N」 and the bell (知らせ) in the app (stage 2 S5,
 * `.claude/rules/notifications.md` "The app"). Pure: main (the watcher) and
 * the renderer use it. Both are drawn by the core app only; a plugin never
 * draws a notice.
 */
import type { NotificationItem, NotificationKind, NotificationList } from '../../shared/types/notifications'
import type { AiTurnItemView } from './ai-turns'
import { MEETING_NEEDS_BUNDLE_TEXT, meetingBundleWords, meetingSuggestedBundleText, type TaskListItem } from './tasks'
import { thingKindOf, thingName, TURN_ASKS, turnGroupLine, type ThingKind } from './thing-words'

/** One record waiting for the member (「あなたの番」: `GET /records/my-turn`). */
export interface TurnItem {
  id: string
  type: string
  title: string
  state: string | null
  /** `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, or null. */
  due: string | null
  /** The server clock gave it back: its 返事の見込み passed (`waitCameBack`, task version 12). */
  waitCameBack?: true
  /**
   * Not this week's (shared/core/turn-timing.ts): a task not started, nothing to press, due after
   * this week (`later`) or with no due (`someday`). Absent = this week's turn (counted).
   */
  timing?: 'later' | 'someday'
  /** An approval request: whether what it holds up can wait for the next gathering, as the server says; absent: not known. */
  tellNow?: boolean
}

/** 「確かめて送る」: what a run prepared, pressed at once. `itemIds`: its requests, or its record when it holds only a draft.
 * `waited`: it did when this app first read them. */
export interface SetToPress { key: string; recordId: string; itemIds: string[]; tellNow?: boolean; waited?: true }

/**
 * The title bar's 「あなたの番」 from the server's whole turn: only this week's items, counted (the
 * server's morning summary counts the same); `resting` = those left for the list's 「先のこと」 /
 * 「いつか」. Items past the server's first 200 are counted as this week's (never hidden).
 */
export function thisWeeksTurn(items: readonly TurnItem[], total: number): NoticesState['myTurn'] {
  const week = items.filter(i => !i.timing)
  const resting = items.length - week.length
  return { total: week.length + Math.max(0, total - items.length), items: week, ...(resting > 0 ? { resting } : {}) }
}

/**
 * What 「new in あなたの番」 compares: the record, and whether its wait came back — a 返事待ち task
 * was already in the list while it waited, so coming back is news of its own (one notice).
 */
export function turnItemKey(item: TurnItem): string {
  return item.waitCameBack ? `${item.id}#back` : item.id
}

/** 「あなたの番」 by kind (I.2): 「承認のお願い 3件 — 承認してください」 and its items, in the order first met. */
export interface TurnGroup {
  kind: ThingKind
  /** The kind's plain name and count, with what to do (`turnGroupLine`). */
  line: string
  items: TurnItem[]
}

export function turnGroups(items: readonly TurnItem[]): TurnGroup[] {
  const groups = new Map<string, { kind: ThingKind; name: string; items: TurnItem[] }>()
  for (const i of items) {
    const r = { type: i.type, state: i.state }
    const name = thingName(r)
    const g = groups.get(name) ?? { kind: thingKindOf(r), name, items: [] }
    g.items.push(i)
    groups.set(name, g)
  }
  return [...groups.values()].map(g => ({ kind: g.kind, line: turnGroupLine(g.name, g.items.length, TURN_ASKS[g.kind]), items: g.items }))
}

/** What main answers the renderer for one company. */
export interface NoticesState {
  /** false: the company's records are off (or nothing could be read yet) — no title bar parts. */
  available: boolean
  /**
   * Records are off but the company has notices of its own (`company_restored`, deployment.md "After a restore"):
   * the bell only, no 「あなたの番」.
   */
  bellOnly?: true
  /** This week's turn (`thisWeeksTurn`): what the title bar lists and counts. */
  myTurn: { total: number; items: TurnItem[]; resting?: number }
  notices: NotificationList
}

export const NO_NOTICES: NoticesState = {
  available: false,
  myTurn: { total: 0, items: [] },
  notices: { available: false, unread: 0, items: [] },
}

export type NoticesActionResult = { success: true } | { success: false; error: string }

export const NOTICES_OFFLINE_TEXT = 'サーバーにつながりませんでした。少し待ってからもう一度お試しください。'

/** A record the member opens from the lists. */
export interface NoticeTarget {
  recordId: string
  title: string
}

/** `2026-11-05` → 11/5, `2026-11-05T15:00` → 11/5 15:00. */
export function shortDue(due: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?$/.exec(due)
  return m ? `${Number(m[2])}/${Number(m[3])}${m[4] ? ` ${m[4]}` : ''}` : due
}

/** The Mac notification's words for one new item (the app's own words; no other content). */
export function desktopNoticeFor(item: TurnItem): { title: string; body: string } {
  return item.type === 'approval'
    ? { title: '承認のお願いが来ました', body: item.title }
    : item.waitCameBack
      ? { title: '返事の見込みを過ぎました（あなたの番に戻りました）', body: item.title }
      : { title: 'あなたの番に新しく来ました', body: item.title }
}

/** What clicking a Mac notification opens: 受け箱 (the morning summary), 受け箱 with what waits first (several told together), a record's card with 受け箱 beside it, an AI's question, else just the app. */
export type DesktopTarget = 'tasks' | 'first' | 'app' | { recordId: string } | { questionId: string }

export interface DesktopNotice {
  /** The notice's id, `turn:<item key>` for a new item in あなたの番, or `gathered`. */
  key: string
  title: string
  body: string
  target: DesktopTarget
}

/** Several things told together, by their plain names: how many and what they are, never a name, a title or an amount. */
export function gatheredNotice(names: readonly string[]): { title: string; body: string } {
  return { title: `確かめてほしいことが ${names.length} 件あります`, body: countedNames(names) }
}

/** 「承認のお願い 2件・AI からの質問 1件」. */
export function countedNames(names: readonly string[]): string {
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts].map(([name, n]) => `${name} ${n}件`).join('・')
}

/**
 * What the task list would show about meetings, for a department that does not show the list
 * (tasks-ui.md "Minutes and AI turns"): the title bar carries it instead, so nothing waits
 * unseen. `minutes`: a received meeting in 「AI の番」, with where the AI stands; `bundle`:
 * 「どのまとまりの会議ですか？」. `needsPerson`: it waits for the member (counted in 「あなたの番」,
 * the bell's dot) — a まとまり to choose, or minutes the AI will not read by itself (stopped,
 * handed over, cannot start here, or nothing heard from the runner).
 */
export interface MeetingTurn {
  id: string
  title: string
  kind: 'minutes' | 'bundle'
  /** In plain Japanese: what it is and where it stands. */
  text: string
  needsPerson: boolean
  ai: AiTurnItemView | null
  /** `bundle` only: the server's one suggested まとまり (はい links it). */
  suggestedBundle?: { id: string; title: string; others?: true }
}

const AI_WORDS: Record<AiTurnItemView['state'], string> = {
  running: 'AI が読み取っています',
  waiting: 'AI が読み取る予定です',
  'not-allowed': 'AI では読み取れません',
  failed: 'AI が読み取れませんでした',
  handed: 'あなたに渡されました',
}

/** `word`: the department's kind's name (「案件」), so the question never says 「まとまり」. */
export function meetingTurns(items: readonly TaskListItem[], ai: readonly AiTurnItemView[], word?: string): MeetingTurn[] {
  const out: MeetingTurn[] = []
  const ask = word ? meetingBundleWords(word).ask : MEETING_NEEDS_BUNDLE_TEXT
  for (const i of items) {
    if (i.needsBundle) {
      const s = i.suggestedBundle
      out.push({ id: i.id, title: i.title, kind: 'bundle', text: s ? meetingSuggestedBundleText(s) : ask, needsPerson: true, ai: null, ...(s ? { suggestedBundle: s } : {}) })
    } else if (i.type === 'meeting' && i.turn === 'ai') {
      const view = ai.find(a => a.recordId === i.id) ?? null
      const words = view ? (view.reason ? `${AI_WORDS[view.state]}：${view.reason}` : AI_WORDS[view.state]) : '議事録が届きました'
      out.push({ id: i.id, title: i.title, kind: 'minutes', text: words, needsPerson: !view || (view.state !== 'running' && view.state !== 'waiting'), ai: view })
    }
  }
  return out
}

/**
 * A meeting as one inbox row (owner decision 2026-11-26 「議事録の帯をなくし、受け箱に統一」, notifications.md "The inbox"):
 * the minutes feature builds it (from the arrivals and, where the department shows no task list, `meetingTurns`); the
 * inbox places it. `arrived`: waits for ［AI に読ませる］／［読まない］ (also after the AI could not read it); `reading`: the
 * AI reads it or will; `read`: finished (「読み終わりました」); `stopped`: this PC's AI cannot go on (`stop` says how);
 * `ask`: something only the member answers that is no news (a まとまり to choose); `skipped`: another attendee chose
 * ［読まない］ (no buttons). Nothing here is stored.
 */
export type MeetingStage = 'arrived' | 'reading' | 'read' | 'stopped' | 'ask' | 'skipped'

export interface MeetingNews {
  id: string
  title: string
  stage: MeetingStage
  /** In plain Japanese: where it stands. */
  line: string
  /** The meeting's start (ISO), when known: the inbox's first day uses it for a finished one. */
  meetingAt: string | null
  /** The server drops a meeting 3 days after it (minutes.md): one that still waits says so a day before. */
  expiresSoon: boolean
  /** `read` only: its 「読み終わりました」 was looked at on this PC (the server keeps no such notice). */
  seen: boolean
  /** 「どの〇〇の会議か」 waits for the member's answer: the row carries the question, and stays in sight until answered. */
  asks?: true
  /** `stopped` only: a failure (red) or something the member must pick up (amber), as `STOP_LOOK`. */
  stop?: 'failed' | 'needsAction'
}

/** A row's own button from the feature it belongs to (a meeting's ［AI に読ませる］…): the inbox only places it. */
export interface RowButton {
  label: string
  run: () => void
  primary?: boolean
  disabled?: boolean
  /** Shown as its tooltip. */
  title?: string
}

/** A meeting row with its buttons, as the minutes feature hands it to the inbox. */
export type MeetingNewsRow = MeetingNews & { actions: RowButton[] }

/**
 * A meeting of a department without the task list (`meetingTurns`) as an inbox row: a reading this PC's AI failed or may
 * not do is a stop; the AI reading (or about to) is `reading`; anything else waiting for the member is `ask`.
 */
export function meetingNewsOfTurn(t: MeetingTurn): MeetingNews {
  const base = { id: t.id, title: t.title, line: t.text, meetingAt: null, expiresSoon: false, seen: false }
  if (t.ai?.state === 'failed') return { ...base, stage: 'stopped', stop: 'failed' }
  if (t.ai?.state === 'not-allowed') return { ...base, stage: 'stopped', stop: 'needsAction' }
  // The question itself is drawn under the row.
  if (t.kind === 'bundle') return { ...base, stage: 'ask', line: '議事録は読み終わっています', asks: true }
  return { ...base, stage: t.needsPerson ? 'ask' : 'reading' }
}

export type { NotificationItem, NotificationKind, NotificationList }
