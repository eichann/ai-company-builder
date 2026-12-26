// When this PC's Mac notifications of あなたの番 and the notices go out (owner decision 2026-12-26): what cannot wait at
// once, the rest together in the morning, at 11:00 and at 16:00 (shared/core/notice-timing.ts). Only the interruption
// waits: 受け箱 and its counts change at once, as ever.
//
// - `AT_ONCE` is the whole list of the kinds told at once whatever the time: a new kind is gathered.
// - A thing whose due this app cannot know (`DUE_UNKNOWN`) is told at once: 「no due」 is not 「not known」.
// - One record is one thing: its notices and its place in あなたの番 are told, and counted, once.
// - What was told is remembered per member and company (`<userData>/notices-gathered.json`: ids and a time, no text),
//   written before it is shown. Not written: this run of the app still remembers it.
// - Told against the newest look: what is over by then is not counted.

import type { NotificationItem, NotificationKind } from '../../../../shared/types/notifications'
import { cannotWait, GATHERING_TIMES, lastGathering } from '../../../../shared/core/notice-timing'
import { desktopNoticeFor, gatheredNotice, turnItemKey, type DesktopNotice, type TurnItem } from '../../../shared/notifications-app'
import { thingName } from '../../../shared/thing-words'

/** Told at once whatever the time, and why. */
export const AT_ONCE: Readonly<Partial<Record<NotificationKind, string>>> = {
  company_restored: 'the company\'s automatic work stands still until an owner looks',
  push_refused: 'nobody\'s sync is received until an owner looks',
  run_question: 'a work waits for the answer, and its due is not known here',
}
const toldAtOnce = (kind: string): boolean => Object.prototype.hasOwnProperty.call(AT_ONCE, kind)
/** The types that never say the due of the work they hold up. */
const DUE_UNKNOWN = new Set(['approval'])
/** Of the notices told at once, at most this many a look; the rest at the next. */
const AT_ONCE_PER_LOOK = 3
/** Notice ids remembered as shown (the newest; older ones are no longer fresh anyway). */
const SHOWN_KEEP = 300

export interface GatherMemory {
  /** Up to when the gatherings are over (company time, `YYYY-MM-DDTHH:MM`); '' = none yet. */
  at: string
  /** The items of あなたの番 told already, while they are in it (`turnItemKey`). */
  told: string[]
}

/** What decides the day for this member: the company's own holidays, and whether they are away. */
export interface GatherDay { holidays: readonly string[]; absent: boolean }

export interface GatherLook {
  companyId: string
  userId: string
  /** null: not read (the records are off). */
  turn: { items: readonly TurnItem[]; total: number } | null
  notices: readonly NotificationItem[]
  /** Company time. */
  now: string
}

export interface GatherDeps {
  notify: (companyId: string, notice: DesktopNotice) => void
  /** Asked only while something waits to be told. */
  day: (companyId: string) => Promise<GatherDay>
  /** Another notification spoke for this record moments ago (told-once.ts): it is told. */
  spokenFor?: (companyId: string, recordId: string) => boolean
  /** Asked right before a record is told: false = as above. */
  mayTell?: (companyId: string, recordId: string) => boolean
  shownNotices?: { load(): string[]; save(ids: string[]): void }
  memory?: { load(): unknown; save(all: Record<string, GatherMemory>): void }
}

interface Thing {
  recordId: string
  name: string
  due: string | null
  dueKnown: boolean
  /** In the turn but not this week's: the morning's summary does not count it. */
  resting: boolean
  notice: DesktopNotice
  notices: Array<{ id: string; kind: NotificationKind }>
  turnKey: string | null
}

/** What waits for the member and was not told, one thing per record. `whole`: the turn is all of it, not cut short. */
function untold(turn: readonly TurnItem[], whole: boolean, notices: readonly NotificationItem[], shown: ReadonlySet<string>, told: ReadonlySet<string>): Thing[] {
  const items = new Map(turn.map(i => [i.id, i]))
  const things = new Map<string, Thing>()
  const thing = (key: string, item: TurnItem | undefined, r: { recordId: string; type: string }, notice: DesktopNotice): Thing => {
    const before = things.get(key)
    if (before) return before
    const made: Thing = {
      recordId: r.recordId, name: thingName({ type: r.type, state: item?.state ?? null }), due: item?.due ?? null, dueKnown: !DUE_UNKNOWN.has(r.type),
      resting: item?.timing !== undefined, notice, notices: [], turnKey: null,
    }
    things.set(key, made)
    return made
  }
  // The asker's words first: they speak for the record. A nudge stays one while its record waits: the server's own mark of a
  // fresh one is over before the next morning.
  const fresh = notices.filter(n => (n.desktop || (n.kind === 'nudged' && items.has(n.recordId))) && !n.read && !shown.has(n.id) && n.kind !== 'morning_summary' && !toldAtOnce(n.kind))
  for (const n of [...fresh].sort((a, b) => Number(b.kind === 'asked') - Number(a.kind === 'asked'))) {
    const item = items.get(n.recordId)
    // Asked of the member, and not theirs any more.
    if (n.kind === 'asked' && !item && whole) continue
    thing(n.recordId || n.id, item, { recordId: n.recordId, type: n.recordType }, {
      key: n.id, title: n.desktop?.title ?? n.text, body: n.desktop?.body ?? '', target: n.recordId ? { recordId: n.recordId } : 'app',
    }).notices.push({ id: n.id, kind: n.kind })
  }
  for (const item of turn) {
    const key = turnItemKey(item)
    if (!told.has(key)) thing(item.id, item, { recordId: item.id, type: item.type }, { key: `turn:${key}`, ...desktopNoticeFor(item), target: { recordId: item.id } }).turnKey = key
  }
  return [...things.values()]
}

function memoriesOf(raw: unknown): Record<string, GatherMemory> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  return Object.fromEntries(Object.entries(raw).flatMap(([key, value]) => {
    const m = value as Partial<GatherMemory> | null
    if (typeof m?.at !== 'string' || !/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})?$/.test(m.at) || !Array.isArray(m.told)) return []
    return [[key, { at: m.at, told: m.told.filter((id): id is string => typeof id === 'string') }]]
  }))
}

export function createGather(deps: GatherDeps) {
  const quietly = <T>(fn: () => T, otherwise: T): T => { try { return fn() } catch { return otherwise } }
  let shown: Set<string> | null = null
  let memories: Record<string, GatherMemory> | null = null
  /** Per member and company: what waited already at this app's first look and has no due known here. It waits for the gathering. */
  const late = new Map<string, ReadonlySet<string>>()

  return {
    /** One look's answer. `gone`: signed out since — nothing is told any more. */
    async look(l: GatherLook, gone: () => boolean = () => false): Promise<void> {
      const ids = (shown ??= new Set(quietly(() => deps.shownNotices?.load() ?? [], [])))
      const all = (memories ??= quietly(() => memoriesOf(deps.memory?.load()), {}))
      const who = `${l.userId}/${l.companyId}`
      const known = all[who]
      const turn = l.turn?.items ?? []
      const present = new Set(turn.map(turnItemKey))
      const whole = !l.turn || l.turn.total <= turn.length
      // An item that left the turn and comes back is news again (a list cut short says nothing of the rest).
      const told = new Set((known?.told ?? []).filter(key => !l.turn || !whole || present.has(key)))
      // A clock set back by a day or more starts from now; within the day, no gathering comes twice.
      let at = known && known.at.slice(0, 10) <= l.now.slice(0, 10) ? known.at : known ? l.now : ''

      const mark = (t: Thing, except?: NotificationKind) => {
        for (const n of t.notices) if (n.kind !== except) ids.add(n.id)
        if (t.turnKey) told.add(t.turnKey)
      }
      let things = untold(turn, whole, l.notices, ids, told).filter(t => {
        if (!t.recordId || !deps.spokenFor?.(l.companyId, t.recordId)) return true
        mark(t)
        return false
      })
      // This PC knows nothing of the member yet: what waited before is not news.
      if (!known && l.turn) for (const t of things) if (t.notices.length === 0) mark(t)
      if (l.turn && !late.has(who)) late.set(who, new Set(things.flatMap(t => (!t.dueKnown && t.turnKey ? [t.turnKey] : []))))
      const again = () => { things = untold(turn, whole, l.notices, ids, told) }
      again()

      const day = things.length > 0 ? await deps.day(l.companyId) : { holidays: [], absent: false }
      if (gone()) return
      const out: DesktopNotice[] = []
      for (const n of l.notices.filter(n => n.desktop && !n.read && toldAtOnce(n.kind) && !ids.has(n.id)).slice(0, AT_ONCE_PER_LOOK)) {
        ids.add(n.id)
        out.push({ key: n.id, ...n.desktop!, target: n.questionId ? { questionId: n.questionId } : 'app' })
      }

      // The morning's summary counts this week's turn: it is the gathering of whatever came before it. It does not say
      // what is due tomorrow.
      const morning = l.notices.find(n => n.kind === 'morning_summary' && n.desktop && !n.read && !ids.has(n.id))
      if (morning) {
        ids.add(morning.id)
        out.push({ key: morning.id, ...morning.desktop!, target: 'tasks' })
        for (const t of things) if (!t.resting) mark(t, 'due_tomorrow')
        const first = `${l.now.slice(0, 10)}T${GATHERING_TIMES[0]}`
        at = [at, l.now, first].sort().pop()!
        again()
      }

      const gathering = lastGathering(l.now, day.holidays)
      const together = gathering !== null && gathering > at
      if (together) at = gathering
      const waited = late.get(who)
      const tellNow = day.absent ? [] : things.filter(t => together
        || (t.dueKnown ? cannotWait(t.due, l.now, day.holidays) : !(t.turnKey && waited?.has(t.turnKey))))
      for (const t of tellNow) mark(t)
      const news = tellNow.filter(t => !t.recordId || (deps.mayTell?.(l.companyId, t.recordId) ?? true))
      if (news.length > 0) out.push(news.length === 1 && !together ? news[0].notice : { key: 'gathered', ...gatheredNotice(news.map(t => t.name)), target: 'first' })

      const next: GatherMemory = { at, told: l.turn ? [...told] : known?.told ?? [] }
      if (l.turn && JSON.stringify(next) !== JSON.stringify(known)) {
        all[who] = next
        quietly(() => deps.memory?.save(all), undefined)
      }
      // Written before they are shown: a restart between the two loses one rather than showing it twice.
      if (ids.size > SHOWN_KEEP) { shown = new Set([...ids].slice(-SHOWN_KEEP)) }
      if (tellNow.length > 0 || out.length > 0) quietly(() => deps.shownNotices?.save([...shown!]), undefined)
      for (const n of out) quietly(() => deps.notify(l.companyId, n), undefined)
    },

    /** Sign-out: what is remembered of a member stays under their own key; what this run knew goes. */
    forget(): void {
      shown = null
      memories = null
      late.clear()
    },
  }
}
