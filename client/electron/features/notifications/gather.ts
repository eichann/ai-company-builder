// When this PC's Mac notifications of あなたの番 and the notices go out (owner decision 2026-12-26): what cannot wait at
// once, the rest together in the morning, at 11:00 and at 16:00 (shared/core/notice-timing.ts). Only the interruption
// waits: 受け箱 and its counts change at once, as ever.
//
// - `AT_ONCE` is the whole list of the kinds told at once whatever the time: a new kind is gathered.
// - A question, an approval request and a set ready to press have no due of their own: the server says whether what they
//   hold up can wait (`tellNow`). Not said (an older server), each is told at once: 「no due」 is not 「not known」.
// - One record is one thing: its notices and its place in あなたの番 are told, and counted, once. So is a set with its requests.
// - What was told is remembered per member and company (`<userData>/notices-gathered.json`: ids and a time, no text),
//   written before it is shown. Not written: this run of the app still remembers it.
// - Told against the newest look: what is over by then is not counted.

import type { NotificationItem, NotificationKind } from '../../../../shared/types/notifications'
import { cannotWait, GATHERING_TIMES, lastGathering } from '../../../../shared/core/notice-timing'
import { SET_READY_NOTICE } from '../../../shared/decide-inbox'
import { countedNames, desktopNoticeFor, gatheredNotice, turnItemKey, type DesktopNotice, type SetToPress, type TurnItem } from '../../../shared/notifications-app'
import { thingName, WAITING_NAMES } from '../../../shared/thing-words'

/** Told at once whatever the time, and why; one the server marked (`tellNow`) goes by its mark. */
export const AT_ONCE: Readonly<Partial<Record<NotificationKind, string>>> = {
  company_restored: 'the company\'s automatic work stands still until an owner looks',
  push_refused: 'nobody\'s sync is received until an owner looks',
  run_question: 'a work waits for the answer, and an older server does not say whether it can wait',
}
const toldAtOnce = (n: NotificationItem): boolean => n.tellNow === undefined && Object.prototype.hasOwnProperty.call(AT_ONCE, n.kind)
/** The types that never say the due of the work they hold up: the server's mark does. */
const NO_DUE_OF_ITS_OWN = new Set(['approval'])
/** Of the notices told at once, at most this many a look; the rest at the next. */
const AT_ONCE_PER_LOOK = 3
/** Notice ids remembered as shown (the newest; older ones are no longer fresh anyway). */
const SHOWN_KEEP = 300
/** Sets remembered as told once they are gone (the newest). */
const SETS_KEEP = 100
/** The turn and the sets are read apart: a set found this long after one of its requests was told is that same news. */
const SAME_NEWS_MINUTES = 10
const minutesOf = (companyTime: string) => Date.parse(`${companyTime}Z`) / 60_000

export interface GatherMemory {
  /** Up to when the gatherings are over (company time, `YYYY-MM-DDTHH:MM`); '' = none yet. */
  at: string
  /** The items of あなたの番 told already, while they are in it (`turnItemKey`), and the sets (their key) with their requests. */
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
  /** null: 決めること was not read. */
  sets: readonly SetToPress[] | null
  /** Company time. */
  now: string
}

export interface GatherDeps {
  notify: (companyId: string, notice: DesktopNotice) => void
  /** Asked only while something waits to be told. */
  day: (companyId: string) => Promise<GatherDay>
  shownNotices?: { load(): string[]; save(ids: string[]): void }
  memory?: { load(): unknown; save(all: Record<string, GatherMemory>): void }
}

/** How near a thing is: its own due, or the server's word on what it holds up (undefined: not said). */
type Near = { due: string | null } | { tellNow: boolean | undefined }

interface Thing {
  /** The record's id, else its notice's or its set's own. */
  key: string
  /** '' for a question: it is about no record the member may see. */
  recordId: string
  name: string
  near: Near[]
  /** In the turn but not this week's: the morning's summary does not count it. */
  resting: boolean
  notice: DesktopNotice
  notices: Array<{ id: string; kind: NotificationKind }>
  turnKey: string | null
  set?: SetToPress
}

/** Whether it must be told now; null: not known. */
function mustTell(t: Thing, now: string, holidays: readonly string[]): boolean | null {
  const said = t.near.map(n => ('due' in n ? cannotWait(n.due, now, holidays) : n.tellNow))
  return said.includes(true) ? true : said.includes(undefined) ? null : false
}

/** What waits for the member and was not told, one thing per record or set. `whole`: the turn is all of it, not cut short. */
function untold(l: GatherLook, whole: boolean, shown: ReadonlySet<string>, told: ReadonlySet<string>): Thing[] {
  const turn = l.turn?.items ?? []
  const items = new Map(turn.map(i => [i.id, i]))
  const things = new Map<string, Thing>()
  const nearOf = (type: string, item: TurnItem | undefined): Near => (NO_DUE_OF_ITS_OWN.has(type) ? { tellNow: item?.tellNow } : { due: item?.due ?? null })
  const thing = (key: string, made: Omit<Thing, 'key' | 'notices' | 'turnKey'>): Thing => {
    const before = things.get(key)
    if (before) return before
    things.set(key, { key, ...made, notices: [], turnKey: null })
    return things.get(key)!
  }
  // A set speaks for its requests: those in あなたの番 are no things of their own.
  const inSet = new Set<string>()
  for (const set of l.sets ?? []) {
    for (const id of set.itemIds) inSet.add(id)
    if (told.has(set.key)) continue
    thing(set.key, {
      recordId: set.recordId, name: WAITING_NAMES.set, resting: false, set, notice: { key: set.key, ...SET_READY_NOTICE, target: { recordId: set.recordId } },
      near: [{ tellNow: set.tellNow }, ...set.itemIds.flatMap(id => (items.has(id) ? [nearOf(items.get(id)!.type, items.get(id))] : []))],
    })
  }
  // The asker's words first: they speak for the record. A nudge stays one while its record waits, and a question while it
  // does (the server lists no other): the server's own mark of a fresh one is over before the next morning.
  const waits = (n: NotificationItem) => n.kind === 'run_question' || (n.kind === 'nudged' && items.has(n.recordId))
  const fresh = l.notices.filter(n => (n.desktop || waits(n)) && !n.read && !shown.has(n.id) && n.kind !== 'morning_summary' && !toldAtOnce(n))
  for (const n of [...fresh].sort((a, b) => Number(b.kind === 'asked') - Number(a.kind === 'asked'))) {
    const item = items.get(n.recordId)
    // Asked of the member, and not theirs any more.
    if (n.kind === 'asked' && !item && whole) continue
    const question = n.kind === 'run_question'
    thing(n.recordId || n.id, {
      recordId: n.recordId, name: question ? WAITING_NAMES.question : thingName({ type: n.recordType, state: item?.state ?? null }), resting: item?.timing !== undefined,
      near: [question ? { tellNow: n.tellNow } : nearOf(n.recordType, item)],
      notice: { key: n.id, title: n.desktop?.title ?? n.text, body: n.desktop?.body ?? '', target: n.questionId ? { questionId: n.questionId } : n.recordId || n.watchRecordId ? { recordId: n.recordId || n.watchRecordId! } : 'app' },
    }).notices.push({ id: n.id, kind: n.kind })
  }
  for (const item of turn) {
    const key = turnItemKey(item)
    if (told.has(key) || inSet.has(item.id)) continue
    thing(item.id, {
      recordId: item.id, name: thingName({ type: item.type, state: item.state }), resting: item.timing !== undefined, near: [nearOf(item.type, item)],
      notice: { key: `turn:${key}`, ...desktopNoticeFor(item), target: { recordId: item.id } },
    }).turnKey = key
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
  /** Per member and company: what of the turn was not told at this app's first look. It waits for the gathering, unless known that it cannot. */
  const late = new Map<string, ReadonlySet<string>>()
  /** When this run of the app told of a record by itself, in no set. */
  const toldAlone = new Map<string, number>()

  return {
    /** One look's answer. `gone`: signed out since — nothing is told any more. */
    async look(l: GatherLook, gone: () => boolean = () => false): Promise<void> {
      const ids = (shown ??= new Set(quietly(() => deps.shownNotices?.load() ?? [], [])))
      const all = (memories ??= quietly(() => memoriesOf(deps.memory?.load()), {}))
      const who = `${l.userId}/${l.companyId}`
      const known = all[who]
      const turn = l.turn?.items ?? []
      const present = new Set([...turn.map(turnItemKey), ...(l.sets ?? []).flatMap(s => [s.key, ...s.itemIds])])
      const whole = !l.turn || l.turn.total <= turn.length
      // An item that left the turn and comes back is news again (a list cut short says nothing of the rest); a set is not:
      // one read of the sets may miss it.
      const before = known?.told ?? []
      const oldSets = new Set(before.filter(key => key.startsWith('set:') && !present.has(key)).slice(-SETS_KEEP))
      const told = new Set(before.filter(key => (key.startsWith('set:') ? present.has(key) || oldSets.has(key) : !l.turn || !whole || present.has(key))))
      // A clock set back by a day or more starts from now; within the day, no gathering comes twice.
      let at = known && known.at.slice(0, 10) <= l.now.slice(0, 10) ? known.at : known ? l.now : ''

      const mark = (t: Thing, except?: NotificationKind) => {
        for (const n of t.notices) if (n.kind !== except) ids.add(n.id)
        if (t.turnKey) told.add(t.turnKey)
        if (t.set) for (const key of [t.set.key, ...t.set.itemIds]) told.add(key)
      }
      let things = untold(l, whole, ids, told)
      const again = () => { things = untold(l, whole, ids, told) }
      const justTold = (id: string) => { const then = toldAlone.get(`${who}/${id}`); return then !== undefined && Math.abs(minutesOf(l.now) - then) <= SAME_NEWS_MINUTES }
      for (const t of things) if (t.set?.itemIds.some(justTold)) mark(t)
      again()
      // This PC knows nothing of the member yet: what waited before is not news.
      if (!known && l.turn) for (const t of things) if (t.notices.length === 0) mark(t)
      if (l.turn && !late.has(who)) late.set(who, new Set(things.flatMap(t => (t.turnKey ? [t.turnKey] : []))))
      again()

      const day = things.length > 0 ? await deps.day(l.companyId) : { holidays: [], absent: false }
      if (gone()) return
      const out: DesktopNotice[] = []
      for (const n of l.notices.filter(n => n.desktop && !n.read && toldAtOnce(n) && !ids.has(n.id)).slice(0, AT_ONCE_PER_LOOK)) {
        ids.add(n.id)
        out.push({ key: n.id, ...n.desktop!, target: n.questionId ? { questionId: n.questionId } : 'app' })
      }

      // The morning's summary counts this week's turn: it is the gathering of whatever came before it, said with what is in
      // no turn (a question, a set of a draft alone). It does not say what is due tomorrow.
      const morning = l.notices.find(n => n.kind === 'morning_summary' && n.desktop && !n.read && !ids.has(n.id))
      if (morning) {
        ids.add(morning.id)
        const apart = things.filter(t => (t.set ? !t.set.itemIds.some(id => turn.some(i => i.id === id)) : !t.recordId)).map(t => t.name)
        const { title, body } = morning.desktop!
        out.push({ key: morning.id, title, body: apart.length > 0 ? `ほかに ${countedNames(apart)}。${body}` : body, target: 'tasks' })
        for (const t of things) if (!t.resting) mark(t, 'due_tomorrow')
        const first = `${l.now.slice(0, 10)}T${GATHERING_TIMES[0]}`
        at = [at, l.now, first].sort().pop()!
        again()
      }

      const gathering = lastGathering(l.now, day.holidays)
      const together = gathering !== null && gathering > at
      if (together) at = gathering
      // Someone away is told nothing but a question that cannot wait: it goes to nobody in their place.
      const tellNow = things.filter(t => {
        const must = mustTell(t, l.now, day.holidays)
        if (day.absent) return must === true && !t.recordId
        return together || (must ?? !(t.set ? t.set.waited : !!t.turnKey && late.get(who)?.has(t.turnKey)))
      })
      for (const t of tellNow) mark(t)
      for (const t of tellNow) if (t.recordId && !t.set) toldAlone.set(`${who}/${t.recordId}`, minutesOf(l.now))
      if (tellNow.length > 0) out.push(tellNow.length === 1 && !together ? tellNow[0].notice : { key: 'gathered', ...gatheredNotice(tellNow.map(t => t.name)), target: 'first' })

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
      toldAlone.clear()
    },
  }
}
