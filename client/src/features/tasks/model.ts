// The task list's pure rules (tasks-ui.md): where each item and meeting goes by turn or by
// date, which part of the future folds, how a due reads, and the tag filter. "Today" is the
// company's day (Japan time until a company setting exists, calendar.md).
import { isNumberTag } from '../../../shared/tag-suggest'
import type { CalendarEvent } from '../../../shared/calendar'
import type { TaskListData, TaskListItem } from '../../../shared/tasks'
import type { TaskCardResult } from '../../../shared/task-card'
import type { RowMark } from '../../../shared/decide-inbox'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../../shared/core/calendar'
import { weekEndOf } from '../../../../shared/core/turn-timing'
import { isBusinessDay, nextBusinessDay } from '../../../../shared/core/business-days'
import { isPathWithin, normalizePathSeparators } from '../../shared/lib/path'
import { bundleWords } from '../../../shared/thing-words'
import type { BundleKind, BundleKindsResult } from '../../../../shared/types/records'
import { suggestFolderName } from '../../../../shared/core/names'
import { featuresFrom } from '../../../../shared/core/features'
import type { WhereWorkGoes } from '../../types'

/** 番ごと ｜ 〇〇ごと (what the items belong to: 案件, プロジェクト…) ｜ 日付ごと. */
export type ListMode = 'turn' | 'bundle' | 'date'

/** The company's clock now: its date, time and day of the week (0 = Sunday). */
export interface CompanyNow {
  date: string
  time: string
  weekday: number
  ms: number
}

export function companyNow(ms: number, timeZone = DEFAULT_COMPANY_TIME_ZONE): CompanyNow {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short',
  }).formatToParts(new Date(ms))
  const p = (t: Intl.DateTimeFormatPartTypes) => parts.find(x => x.type === t)?.value ?? ''
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p('weekday'))
  return { date: `${p('year')}-${p('month')}-${p('day')}`, time: `${p('hour')}:${p('minute')}`, weekday, ms }
}

/**
 * What the card shows after a read answered (`useTaskCard`): two reads may race and the older
 * answer land last, so an answer with an older version than the one shown is ignored; a failed
 * re-read keeps a shown card (unless the task is gone).
 */
export function nextCard(prev: TaskCardResult | null, next: TaskCardResult): TaskCardResult {
  if (!prev?.success) return next
  if (!next.success) return next.notFound ? next : prev
  return next.card.record.version < prev.card.record.version ? prev : next
}

/** `YYYY-MM-DD` plus `days`. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + days))
  return t.toISOString().slice(0, 10)
}

/**
 * The last day of "this week" (a Sunday): after it, a due is 「先のこと」. On a Saturday or
 * Sunday it is next week's Sunday, so tomorrow's work never folds away.
 */
export function weekEnd(now: CompanyNow): string {
  return weekEndOf(now.date)
}

export type DueWhen = 'overdue' | 'today' | 'week' | 'later' | 'none'

/** Where a due falls from today: a time today that has passed is overdue too. */
export function dueWhen(due: string | null, now: CompanyNow): DueWhen {
  if (!due) return 'none'
  const day = due.slice(0, 10)
  if (day < now.date) return 'overdue'
  if (day === now.date) return due.length > 10 && due.slice(11, 16) < now.time ? 'overdue' : 'today'
  return day <= weekEnd(now) ? 'week' : 'later'
}

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

/** A due in members' words: 今日 15:00 / 明日 / 11/7（金） / 2027/1/15. */
export function dueText(due: string, now: CompanyNow): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2}))?$/.exec(due)
  if (!m) return due
  const day = `${m[1]}-${m[2]}-${m[3]}`
  const time = m[4] ? ` ${m[4]}` : ''
  if (day === now.date) return `今日${time}`
  if (day === addDays(now.date, 1)) return `明日${time}`
  if (day === addDays(now.date, -1)) return `昨日${time}`
  const weekday = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay()
  const md = `${Number(m[2])}/${Number(m[3])}（${WEEKDAYS[weekday]}）`
  return `${m[1] === now.date.slice(0, 4) ? md : `${m[1]}/${md}`}${time}`
}

/**
 * A 「議事録を確認する」 row's meeting, in company time: 「会議 11/24（月） 10:00」, 「会議 今日 10:00」 — so several of one
 * meeting title are told apart (使い心地のメモ #40). Null for a time that does not parse.
 */
export function meetingRowText(meetingAt: string, now: CompanyNow): string | null {
  const ms = Date.parse(meetingAt)
  if (Number.isNaN(ms)) return null
  const at = companyNow(ms)
  return `会議 ${dueText(`${at.date}T${at.time}`, now)}`
}

/** Earliest due first (a day before its own times), no due last; then by title. */
export function byDue(a: TaskListItem, b: TaskListItem): number {
  if (a.due !== b.due) {
    if (a.due === null) return 1
    if (b.due === null) return -1
    return a.due < b.due ? -1 : 1
  }
  return a.title.localeCompare(b.title, 'ja')
}

/** A meeting of today in the list: still to come, or over (it then goes to 「今日終わったこと」). */
export interface ListEvent {
  event: CalendarEvent
  /** Its start and end in company time (HH:MM; all-day: null). */
  start: string | null
  end: string | null
  past: boolean
}

export function listEvents(events: readonly CalendarEvent[], now: CompanyNow): ListEvent[] {
  return events.map(event => {
    const s = event.allDay ? null : companyNow(Date.parse(event.start)).time
    const e = event.allDay ? null : companyNow(Date.parse(event.end)).time
    return { event, start: s, end: e, past: !event.allDay && Date.parse(event.end) <= now.ms }
  })
}

export interface ListSection {
  key: string
  title: string
  items: TaskListItem[]
  events: ListEvent[]
  /** Folded until the member opens it (the far future). */
  foldable: boolean
  /** A small note at the right of its title. */
  note?: string
  /** 〇〇ごと: the bundle this section is (its title opens it). */
  bundle?: { id: string; title: string; typeLabel?: string }
  /** 番ごと's 期限切れ: one line with 「まとめて直す…」, its rows only inside it. */
  overdue?: true
  /** The new 受け箱's 番ごと (`turnSectionsForNewInbox`): the part of the list it belongs to, drawn under that part's heading. */
  group?: ListGroup
}

/** The new 受け箱's やること (tasks-ui.md "The list with the new 受け箱"): 自分の番, 待っている, 終わった. */
export type ListGroup = 'mine' | 'waiting' | 'done'

/**
 * 番ごと while the new 受け箱 is on (owner-approved demo 第3.1版): committed work only — what is not decided yet is the
 * 受け箱's 決めること, so 引き受け待ち is not here (③ there). 自分の番: 期限切れ (one line with まとめて直す, as before),
 * 今日 (a row with a mark first, then today's dues, today's meetings to come mixed in), このあと (every other due),
 * いつか (no due); 待っている: the AI's turn and someone else's; 終わった: finished today (folded). Empty ones are left out.
 */
export function turnSectionsForNewInbox(items: readonly TaskListItem[], events: readonly ListEvent[], now: CompanyNow, marks: ReadonlyMap<string, RowMark>): ListSection[] {
  const open = items.filter(i => i.turn !== 'done')
  const done = items.filter(i => i.turn === 'done').sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))
  const sorted = (list: TaskListItem[]) => [...list].sort(byDue)
  const mine = open.filter(i => i.turn === 'mine')
  const back = mine.filter(i => marks.has(i.id))
  const rest = mine.filter(i => !marks.has(i.id))
  const overdue = rest.filter(i => dueWhen(i.due, now) === 'overdue')
  const today = rest.filter(i => dueWhen(i.due, now) === 'today')
  const someday = rest.filter(i => i.due === null)
  const next = rest.filter(i => !overdue.includes(i) && !today.includes(i) && !someday.includes(i))
  const sections: ListSection[] = [
    { key: 'overdue', title: '期限切れ', items: sorted(overdue), events: [], foldable: false, overdue: true, group: 'mine' },
    { key: 'today', title: '今日', items: [...sorted(back), ...sorted(today)], events: events.filter(e => !e.past), foldable: false, group: 'mine' },
    { key: 'next', title: 'このあと', items: sorted(next), events: [], foldable: false, group: 'mine' },
    { key: 'someday', title: 'いつか', items: sorted(someday), events: [], foldable: false, group: 'mine' },
    { key: 'waiting', title: '待っている', items: sorted(open.filter(i => i.turn === 'ai' || i.turn === 'others')), events: [], foldable: false, group: 'waiting' },
    { key: 'done', title: '終わった', items: done, events: events.filter(e => e.past), foldable: true, group: 'done' },
  ]
  return sections.filter(s => s.items.length + s.events.length > 0)
}

/** The kinds whose type lets the member move its due (`set_due`: a task's requester or assignee, a 返事のお願い's assignee). */
const DUE_MOVABLE_TYPES: ReadonlySet<string> = new Set(['task', 'reply_request'])

/**
 * What 「まとめて直す」 may do to an overdue row: move its due (`set_due`), and drop it — 「やめる」, the task's 「アーカイブ」
 * (`cancel`, a requester's action: only the member's own task). Anything else is opened and handled on its card.
 */
export function overdueFixes(item: TaskListItem): { move: boolean; drop: boolean } {
  return { move: DUE_MOVABLE_TYPES.has(item.type), drop: item.type === 'task' && item.own }
}

/**
 * Of what 「全部…」 would move, the tasks someone else asked of the member: moving their due tells the requester (the type's
 * `set_due` notifies `requested_by`), so the block says so before the press (owner decision 2026-11-26). 0 = nobody is told.
 */
export function askedByOthers(items: readonly TaskListItem[]): number {
  return items.filter(i => i.type === 'task' && !i.own && overdueFixes(i).move).length
}

/**
 * 「来週の月曜」 from today (company time), 09:00 — the Monday itself, as the button says, also when it is a holiday (the
 * list knows no company holidays; the member moves one on its card when it matters).
 */
export function nextMondayDue(now: CompanyNow): string {
  return `${addDays(now.date, ((8 - now.weekday) % 7) || 7)}T09:00`
}

/**
 * The sections of the list. By turn: 引き受け待ち, 期限切れ / 今日 (today's meetings to come mixed
 * in) / このあと (the member's turn), AI の番, ほかの人の番・返事待ち, 先のこと (tasks not started due after this week, folded),
 * いつか (tasks not started with no due, folded),
 * 今日終わったこと (with today's meetings that are over). By date: 期限切れ, 今日,
 * 明日, 今週, あとで (folded), 期限なし, 今日終わったこと. By bundle: each one with its open items,
 * then 「〇〇なし」. Empty sections are left out.
 */
/** `bundleWord`: the name of 「〇〇なし」 when nothing in the list belongs to one (the department's kind). */
export function listSections(items: readonly TaskListItem[], events: readonly ListEvent[], mode: ListMode, now: CompanyNow, bundleWord?: string): ListSection[] {
  const open = items.filter(i => i.turn !== 'done')
  const done = items.filter(i => i.turn === 'done').sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))
  const coming = events.filter(e => !e.past)
  const over = events.filter(e => e.past)
  const sorted = (list: TaskListItem[]) => [...list].sort(byDue)
  const sections: ListSection[] = []
  if (mode === 'turn') {
    // Only a task resting in the member's turn (not started, nothing to press) leaves 「あなたの番」:
    // due after this week → 先のこと, no due → いつか (shared/core/turn-timing.ts; the title bar's
    // count and the morning summary leave out the same ones).
    const mine = open.filter(i => i.turn === 'mine')
    const later = mine.filter(i => i.resting && dueWhen(i.due, now) === 'later')
    const someday = mine.filter(i => i.resting && i.due === null)
    // 「あなたの番」 by when (owner decision 2026-11-26: a due today is the left list's, never the inbox's): 期限切れ
    // as one line with まとめて直す, 今日 (today's meetings to come mixed in), このあと.
    const turnNow = mine.filter(i => !later.includes(i) && !someday.includes(i))
    const overdue = turnNow.filter(i => dueWhen(i.due, now) === 'overdue')
    const today = turnNow.filter(i => dueWhen(i.due, now) === 'today')
    sections.push(
      { key: 'acceptance', title: '引き受け待ち', items: sorted(open.filter(i => i.turn === 'acceptance')), events: [], foldable: false, note: '引き受けるか、受けられないかを決めてください' },
      { key: 'overdue', title: '期限切れ', items: sorted(overdue), events: [], foldable: false, overdue: true },
      { key: 'today', title: '今日', items: sorted(today), events: coming, foldable: false },
      { key: 'next', title: 'このあと', items: sorted(turnNow.filter(i => !overdue.includes(i) && !today.includes(i))), events: [], foldable: false },
      { key: 'ai', title: 'AI の番', items: sorted(open.filter(i => i.turn === 'ai')), events: [], foldable: false },
      { key: 'others', title: 'ほかの人の番・返事待ち', items: sorted(open.filter(i => i.turn === 'others')), events: [], foldable: false },
      { key: 'later', title: '先のこと', items: sorted(later), events: [], foldable: true, note: `${dueText(addDays(weekEnd(now), 1), now)}から` },
      { key: 'someday', title: 'いつか', items: sorted(someday), events: [], foldable: true, note: '期限のない、まだ始めていないもの' },
    )
  } else if (mode === 'bundle') {
    // Each bundle with open items, in the order of its earliest due; then those in none.
    const groups = new Map<string, TaskListItem[]>()
    for (const i of sorted(open)) if (i.bundle) groups.set(i.bundle.id, [...(groups.get(i.bundle.id) ?? []), i])
    for (const [id, list] of groups) {
      const b = list[0].bundle!
      sections.push({ key: `bundle:${id}`, title: b.title, items: list, events: [], foldable: false, note: b.typeLabel, bundle: b })
    }
    sections.push({ key: 'no-bundle', title: `${bundleListWord(items, bundleWord)}なし`, items: sorted(open.filter(i => !i.bundle)), events: [], foldable: false })
  } else {
    // 期限切れ・今日・明日・今週・あとで (folded)・期限なし (言葉の決まり 5.).
    const tomorrow = addDays(now.date, 1)
    const at = (w: ReturnType<typeof dueWhen>) => open.filter(i => dueWhen(i.due, now) === w)
    const week = at('week')
    sections.push(
      { key: 'overdue', title: '期限切れ', items: sorted(at('overdue')), events: [], foldable: false },
      { key: 'today', title: '今日', items: sorted(at('today')), events: coming, foldable: false },
      { key: 'tomorrow', title: '明日', items: sorted(week.filter(i => i.due!.slice(0, 10) === tomorrow)), events: [], foldable: false },
      { key: 'week', title: `今週（〜${dueText(weekEnd(now), now)}）`, items: sorted(week.filter(i => i.due!.slice(0, 10) !== tomorrow)), events: [], foldable: false },
      { key: 'later', title: 'あとで', items: sorted(at('later')), events: [], foldable: true, note: `${dueText(addDays(weekEnd(now), 1), now)}から` },
      { key: 'none', title: '期限なし', items: sorted(at('none')), events: [], foldable: false },
    )
  }
  sections.push({ key: 'done', title: '今日終わったこと', items: done, events: over, foldable: false, note: 'あしたの朝に空になります' })
  return sections.filter(s => s.items.length + s.events.length > 0)
}

/**
 * The word of 「〇〇ごと」: the member's list crosses departments, so it is the kinds actually in
 * it (「案件」, 「案件・プロジェクト」); with none, the company's name for its own kind.
 */
export function bundleListWord(items: readonly TaskListItem[], companyWord = 'プロジェクト'): string {
  return bundleWords(items.map(i => i.bundle?.typeLabel), companyWord)
}

/**
 * What the department on screen makes (`folder`; 全社 = none → the company's own kind), null until
 * the kinds are read. Its name is the word of ［〇〇につなぐ］ and 「〇〇を選ぶ」.
 */
export function departmentBundleKind(kinds: BundleKindsResult | null | undefined, folder: string | null | undefined): BundleKind | null {
  if (!kinds) return null
  const kind = kinds.departments.find(d => d.folder === folder)?.kind ?? kinds.core
  // プロジェクト turned off (「使う機能」, `coreOff`): the core's kind is made nowhere, so nothing is offered to make.
  return kinds.coreOff && kind.source === 'core' ? null : kind
}

/**
 * The word of 「どの〇〇の会議ですか？」 and ［〇〇につなぐ］: the department's kind; none → the company's own kind's name, or
 * while that is turned off (`coreOff`) the kinds the company does have. Never a fixed 「プロジェクト」 in a company of 案件.
 */
export function bundleKindWord(kinds: BundleKindsResult | null | undefined, kind: BundleKind | null | undefined): string {
  if (kind || !kinds) return kind?.name ?? 'プロジェクト'
  return kinds.coreOff ? bundleWords(kinds.kinds.filter(k => k.source !== 'core').map(k => k.name), kinds.core.name) : kinds.core.name
}

/** A department a new 案件・プロジェクト may belong to (null folder = 全社), with what it makes there. */
export interface BundlePlace {
  folder: string | null
  name: string
  kind: BundleKind | null
  /** The department's id (null = 全社): who may make a 非公開 one there. */
  departmentId: string | null
}

/**
 * Who may make a 非公開 案件・プロジェクト (records.md "Private 案件・プロジェクト"): exactly who may create a
 * private folder there today — owners / admins anywhere, a department's managers inside it. Never where the department
 * makes a business plugin's kind: its records are never in a private folder (the server's `PRIVATE_NOT_FOR_TYPE`), and
 * the private folder would be made first and left empty.
 */
export function mayMakePrivateBundle(place: BundlePlace, rights: { role: string; managedDepartmentIds: readonly string[] }): boolean {
  if (place.kind?.source === 'plugin') return false
  if (rights.role === 'owner' || rights.role === 'admin') return true
  return place.departmentId !== null && rights.managedDepartmentIds.includes(place.departmentId)
}

/** The private folder's name for a 非公開 one: its name as a folder name, then -2, -3… when that is taken. */
export function privateBundleFolderNames(title: string, word: string): string[] {
  const base = suggestFolderName(title).slice(0, 80) || suggestFolderName(word) || 'project'
  return [base, ...[2, 3, 4, 5].map(n => `${base}-${n}`)]
}

/**
 * Where 「新しい〇〇にする」 may put a new one and where it goes unless the member changes it (records.md "A task and its
 * 案件・プロジェクト"). `defaultFolder`: the member's home department (所属, the first in the company's order); absent =
 * nothing chosen for them — they belong nowhere or 所属 could not be read — so the dialog asks. Never 全社 by default:
 * without the department tab, an unknown place used to mean 「全社を選んだ」. `waiting`: 所属 is still being read.
 */
export interface NewBundlePlaces {
  choices: BundlePlace[]
  defaultFolder?: string
  waiting?: true
}

/**
 * The departments in the company's order, each with what it makes, from 所属's answer for what the server keeps
 * (`affiliationPlaces().request`, the same answer as a request's place); 全社 only for a company **known** to have no
 * department (`company`) — never for departments that could not be read (`loading`: waits). The default from 所属, never 全社.
 */
export function bundlePlacesOf(kinds: BundleKindsResult | null | undefined, where: BundlePlacesAnswer): NewBundlePlaces {
  if (where.state === 'loading') return { choices: [], waiting: true }
  if (where.state === 'company') return { choices: [{ folder: null, name: '全社', kind: kinds?.core ?? null, departmentId: null }] }
  const choices: BundlePlace[] = where.choices.map(d => ({ folder: d.folder, name: d.name, kind: departmentBundleKind(kinds, d.folder), departmentId: d.id }))
  return where.home ? { choices, defaultFolder: where.home.folder } : { choices }
}

/** 所属's answer as `bundlePlacesOf` reads it (`affiliationPlaces().request`, handed in by the screen). */
export type BundlePlacesAnswer = WhereWorkGoes<{ id: string; folder: string; name: string }>

/**
 * The place 「新しい〇〇にする」 puts it in: the member's pick (null = 全社) while offered, else the default; with neither,
 * 全社 only when it is the one place (a company with no department). One department is never chosen for a member who
 * belongs nowhere or whose 所属 could not be read: they are asked (Codex review).
 */
export function chosenBundlePlace(places: NewBundlePlaces, picked: string | null | undefined): BundlePlace | undefined {
  const of = (folder: string | null | undefined) => (folder !== undefined ? places.choices.find(c => c.folder === folder) : undefined)
  const only = places.choices.length === 1 && places.choices[0].folder === null ? places.choices[0] : undefined
  return of(picked) ?? of(places.defaultFolder) ?? only
}

/**
 * Where a task asked of someone from the list's one line is shown (tasks-ui.md: its readers are the folder's): the
 * member's home department; `loading` while 所属 is read; `ask` (the line asks which department) when they belong nowhere
 * or 所属 could not be read — never 全社, which the server takes as said on purpose. `company` only in a company known to
 * have no department at all: there the company is the one place (Codex review: such a request was always refused).
 */
export type RequestPlace =
  | { kind: 'department'; folder: string; name: string }
  | { kind: 'loading' }
  | { kind: 'ask'; choices: Array<{ folder: string; name: string }> }
  | { kind: 'company' }

/** 所属's answer for what the server keeps (`affiliationPlaces().request`, handed in by the screen). */
export type RequestPlacesAnswer = WhereWorkGoes<{ folder: string; name: string }>

export function askPlaceOf(where: RequestPlacesAnswer): RequestPlace {
  if (where.state === 'loading') return { kind: 'loading' }
  if (where.state === 'company') return { kind: 'company' }
  if (where.home) return { kind: 'department', folder: where.home.folder, name: where.home.name }
  return { kind: 'ask', choices: where.choices.map(d => ({ folder: d.folder, name: d.name })) }
}

/** Tags in use, most used first, with how many items carry each; a number alone (「#1」) is not offered (owner 2026-12-10). */
export function tagCounts(items: readonly TaskListItem[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>()
  for (const i of items) for (const t of i.tags) if (!isNumberTag(t)) counts.set(t, (counts.get(t) ?? 0) + 1)
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'ja'))
}

/** Only items carrying `tag` (null = all); meetings carry no tags, so a tag hides them. */
export function filterByTag(items: readonly TaskListItem[], tag: string | null): TaskListItem[] {
  return tag === null ? [...items] : items.filter(i => i.tags.includes(tag))
}

/**
 * What decides the やること tab: records on and 「やることの一覧」 on (使う機能). The admin's 「どの部署で、やることの一覧を
 * 使いますか？」 (`listDepartmentIds`, still in the answer for released apps) decides nothing here: it chose by the department
 * tab, which is gone (design memo 2026-12-11 §3; tasks.md "Company task settings").
 */
export interface TaskTabFacts {
  available: boolean
  taskList: boolean
}

/** The tab's facts from a list answer (an older main without `features` = everything on). */
export function taskTabFactsOf(data: TaskListData): TaskTabFacts {
  return { available: data.available, taskList: featuresFrom(data.features).taskList }
}

/** Facts this PC kept from an earlier answer (localStorage; an older app's extra keys are ignored): anything malformed is none. */
export function keptTaskTabFacts(raw: unknown): TaskTabFacts | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.available !== 'boolean' || typeof r.taskList !== 'boolean') return null
  return { available: r.available, taskList: r.taskList }
}

/**
 * Whether the やること tab shows. `facts`: the list's answer, else (while it is read) what an earlier answer said. Not known
 * yet → shown, with 「読み込んでいます」 inside: the tab is hidden only once an answer says the list is off (a busy company's
 * first list took long enough that the tab looked gone; 2026-11-25). Which departments the admin named does not hide it.
 */
export function taskTabShown(facts: TaskTabFacts | null): boolean {
  if (!facts) return true
  return facts.available && facts.taskList
}

/**
 * 「延ばす」's choices from now, in company time (owner 2026-11-03, 使い心地のメモ #7: more of them; since 2026-11-27 above the due's
 * own date picker): 1時間あと, 今日の夕方, あしたの朝, あさって, 今週の金曜, 来週の月曜, 来週の金曜, 2週間後,
 * 来月のはじめ. A day that is a weekend or a holiday (Japan's and the company's, `holidays`) moves to
 * the next business day; one already past (today or before) or on the same day as an earlier
 * choice is left out, so each row is a different day.
 */
export function postponeChoices(now: CompanyNow, holidays: readonly string[] = []): Array<{ label: string; due: string }> {
  const [h, m] = now.time.split(':').map(Number)
  const nextHour = h + (m > 0 ? 2 : 1)
  const out: Array<{ label: string; due: string }> = []
  if (nextHour <= 23) out.push({ label: '1時間あと', due: `${now.date}T${String(nextHour).padStart(2, '0')}:00` })
  // 今日の夕方 only while it is later than 1時間あと (never the same time twice).
  if (nextHour < 17) out.push({ label: '今日の夕方', due: `${now.date}T17:00` })
  const business = (day: string) => (isBusinessDay(day, holidays) ? day : nextBusinessDay(day, holidays))
  const nextMonday = addDays(now.date, ((8 - now.weekday) % 7) || 7)
  const [y, mo] = now.date.split('-').map(Number)
  const nextMonth = `${mo === 12 ? y + 1 : y}-${String(mo === 12 ? 1 : mo + 1).padStart(2, '0')}-01`
  const days: Array<{ label: string; day: string; time?: string }> = [
    { label: 'あしたの朝', day: addDays(now.date, 1), time: '09:00' },
    { label: 'あさって', day: addDays(now.date, 2) },
    // The week runs Monday to Sunday: on a Saturday or Sunday this week's Friday is past.
    { label: '今週の金曜', day: addDays(now.date, now.weekday === 0 ? -2 : 5 - now.weekday) },
    { label: '来週の月曜', day: nextMonday, time: '09:00' },
    { label: '来週の金曜', day: addDays(nextMonday, 4) },
    { label: '2週間後', day: addDays(now.date, 14) },
    { label: '来月のはじめ', day: nextMonth },
  ]
  const taken = new Set<string>()
  for (const c of days) {
    const day = business(c.day)
    if (day <= now.date || taken.has(day)) continue
    taken.add(day)
    out.push({ label: c.label, due: c.time ? `${day}T${c.time}` : day })
  }
  return out
}

/** A local path inside the company folder as the server names it (`営業/見積.xlsx`); null outside it or the folder itself. */
export function companyPathOf(path: string, rootPath: string): string | null {
  const p = normalizePathSeparators(path)
  const root = normalizePathSeparators(rootPath).replace(/\/+$/, '')
  return root && isPathWithin(p, root) && p !== root ? p.slice(root.length + 1) : null
}

/** The open tasks a file may be linked to from the list (finished ones and other kinds are not offered). */
export function linkableTasks(items: readonly TaskListItem[]): TaskListItem[] {
  return items.filter(i => i.type === 'task' && i.turn !== 'done')
}

/** A row of a section: one item, or 「まとまりを選ぶ会議 n件」 holding the meetings of one 相手 or series. */
export type ListRow =
  | { kind: 'item'; item: TaskListItem }
  | { kind: 'bundle-group'; key: string; label: string; items: TaskListItem[] }

/**
 * Meetings asking 「どのまとまりの会議ですか？」 that the server put in one group (same 相手 or
 * series) become one row where the first of them stands, when there are two or more; everything
 * else stays one row per item, in order.
 */
export function listRows(items: readonly TaskListItem[]): ListRow[] {
  const groups = new Map<string, TaskListItem[]>()
  for (const i of items) {
    if (!i.needsBundle || !i.bundleGroup) continue
    groups.set(i.bundleGroup.key, [...(groups.get(i.bundleGroup.key) ?? []), i])
  }
  const out: ListRow[] = []
  const placed = new Set<string>()
  for (const i of items) {
    const g = i.needsBundle && i.bundleGroup ? groups.get(i.bundleGroup.key) : undefined
    if (!g || g.length < 2 || !i.bundleGroup) { out.push({ kind: 'item', item: i }); continue }
    if (placed.has(i.bundleGroup.key)) continue
    placed.add(i.bundleGroup.key)
    out.push({ kind: 'bundle-group', key: i.bundleGroup.key, label: i.bundleGroup.label, items: g })
  }
  return out
}

/**
 * What 「＋ファイル・フォルダをつなぐ」 offers: the company's files and every folder above them
 * (a folder can be linked too, owner decision 2026-11-03), each folder once, folders first.
 */
export function linkCandidates(files: readonly string[]): Array<{ path: string; folder: boolean }> {
  const folders = new Set<string>()
  for (const f of files) {
    const parts = f.split('/')
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'))
  }
  return [...[...folders].sort().map(path => ({ path, folder: true })), ...files.map(path => ({ path, folder: false }))]
}

/**
 * The items ↑ ↓ go over and 「3 / 11」 counts (tasks-ui.md "Working through a list"): the rows on screen, top to
 * bottom — a folded section or 「まとまりを選ぶ会議」 group only once opened (`open(key)`, the panel's keys) — without
 * what is finished (今日終わったこと) and without 期限切れ, whose rows live inside 「まとめて直す…」.
 */
export function workOrder(sections: readonly ListSection[], open: (key: string) => boolean): string[] {
  const out: string[] = []
  for (const s of sections) {
    if (s.overdue || (s.foldable && !open(s.key))) continue
    for (const r of listRows(s.items)) {
      const items = r.kind === 'item' ? [r.item] : open(`group:${r.key}`) ? r.items : []
      for (const i of items) if (i.turn !== 'done' && !out.includes(i.id)) out.push(i.id)
    }
  }
  return out
}
