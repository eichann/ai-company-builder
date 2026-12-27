/**
 * A list copied from an outside system, read again because someone opens it (owner decision 2026-12-27; never on a
 * clock): what changed outside since it was last read, brought in behind the answer. The list is answered with what ACB
 * holds and says where the read stands (`OutsideListRead`).
 *
 * - Who: only someone who reads a record of the type now starts a read or is told of one, never what or how many.
 *   The read itself is the company's, through the import's own steps (`ListReadSteps.readObject` → `applyOne`), so
 *   where a record lands, who it names and what is never written over are the import's rules.
 * - How often: one read per company at a time, shared by everyone; not again within `LIST_FRESH_MS` of the last one,
 *   whether it ended well, was busy or found the outside away. Not let in outside (the key, or what it may read), not
 *   again within `NOT_LET_IN_HOLD_MS`: such a read leaves the mark, so each one asks for all of it again. Another key or
 *   an admin's import ends the wait. Only after something was imported through this
 *   connection: the first import stays an owner's / admin's press.
 * - From where: `plugin_read_marks`. `through` is the outside system's own time, so ACB's clock being off misses
 *   nothing; it moves only when a read reached its end with nothing left for later (`moveMark`), never back.
 * - What was read but could not be made a record for now (`leftOut`: alike to one already here) does not hold the mark: it
 *   is asked for again by its id, once an hour at most, until it is in, gone, or no longer one ACB keeps.
 * - An admin's import goes first: it asks a read under way to stop and waits for it (`giveWay`).
 *
 * To drop this: this file, its use in plugin-import.ts, the three callers of `listOnUse`, `outside` in the answers and
 * the table; the import works on without it.
 */
import type { OutsideListRead } from '../../../shared/types/records'
import type { Clock } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { NoticesTogether } from '../../ports/notifications'
import type { PluginReadMarkRow } from '../../ports/plugins'
import { logCode, logId, logWarn } from '../../lib/error-log'
import type { Member } from '../access'
import type { Precheck } from './plugin-connector'
import type { ActivePlugin, PluginService } from './plugins'

/** How long a list read from the outside counts as fresh. */
export const LIST_FRESH_MS = 5 * 60_000
/** How long before a plugin that may not run now (turned off, no key) is asked about again. */
const NOT_RUNNING_HOLD_MS = 60_000
/** How long after the outside did not let the read in: only a person there or an admin here changes that. */
export const NOT_LET_IN_HOLD_MS = 60 * 60_000
/** The connector's words for it: 401 and 403. */
const NOT_LET_IN: readonly string[] = ['key-rejected', 'not-permitted']
/** One read's time; what is left goes on at the next opening. */
const LIST_READ_LIMIT_MS = 5 * 60_000
/** Read again before the mark: an object may show up in the outside's search some time after its change. */
export const LATE_IN_SEARCH_MS = 10 * 60_000
/** How often what could not be made a record is asked for again, and how many of an object are kept for it (the newest). */
export const LEFT_OUT_AGAIN_MS = 60 * 60_000
const LEFT_OUT_MAX = 50

/** One pass over one object, as `importObject` keeps it. */
export interface ObjectPass {
  /** The newest and oldest change the search named (the outside's time, ms); null: none. */
  newestMs: number | null
  oldestMs: number | null
  /** Why something could not be read for now (busy, down, the key not let in): the mark stays, so that it is read again. */
  held: string | null
  /** The kinds of object of which one was refused, not gone, and why. The mark waits only for a kind of which none could be read. */
  refused: Map<string, string>
  /** The object at hand has all its links read: else a read that is cut short does not count it as taken. */
  whole: boolean
  /** One object handled, as the search named it. */
  took(externalId: string, modified: string | null, how: Omit<Taken, 'modified'>): void
  /** The read of a list only: what is asked of the search, and what need not be read again. Null: the whole import. */
  changed: ChangedOnly | null
}
export interface ChangedOnly {
  sinceMs: number | null
  /** Read already, by the read before this one or by one that was cut short. */
  taken(externalId: string, modified: string | null): boolean
}
/** An object as a read took it. `leftOut`: it could not be made a record for now. */
export interface Taken { modified: string | null; whole: boolean; leftOut: boolean }
/** `took`: absent, nothing is remembered. */
export const newPass = (changed: ChangedOnly | null, took: ObjectPass['took'] = () => {}): ObjectPass =>
  ({ newestMs: null, oldestMs: null, held: null, refused: new Map(), whole: true, took, changed })

/** What one run remembers over all its objects. */
export interface ReadCache {
  /** The record of each linked object asked for (null: none), by `object|id`. */
  linked: Map<string, string | null>
  /** Why an object was refused, though not gone, by `object|id`. */
  refused: Map<string, string>
  /** The kinds of object of which one was read. */
  readable: Set<string>
}
export const newReadCache = (): ReadCache => ({ linked: new Map(), refused: new Map(), readable: new Set() })

export interface ListReadSteps {
  /** The import's precheck, with the read's own reason to stop. */
  precheckFor(companyId: string, plugin: ActivePlugin, who: null, stop: () => string | null): Precheck
  verifyAccount(companyId: string, plugin: ActivePlugin, precheck: Precheck, reuse?: boolean): Promise<{ ok: true; accountId: string } | { ok: false; reason: string }>
  /** One object read and applied as the import does; `stopped`: why it did not reach its end. */
  readObject(companyId: string, plugin: ActivePlugin, accountId: string, object: string, precheck: Precheck, deadline: number, cache: ReadCache, pass: ObjectPass, together: NoticesTogether): Promise<{ truncated: boolean; stopped: string | null }>
  /** These objects asked for by id and applied; those that need not be asked for again (in, gone, not one ACB keeps). */
  readLeftOut(companyId: string, plugin: ActivePlugin, accountId: string, object: string, ids: readonly string[], precheck: Precheck, deadline: number, cache: ReadCache, together: NoticesTogether): Promise<Set<string>>
}

export interface ListReadDeps {
  companyData: CompanyDataSource
  clock: Clock
  plugins: Pick<PluginService, 'active' | 'listSource'>
  /** Whether the member reads any record of the type now (the records query's own rule). */
  readsSome(member: Member, type: string): boolean
  /** Identifies the key's current value (`PluginCallDeps.keyStamp`). */
  keyStamp(companyId: string, keyId: string): string | null
  /** The companies an import or a read is under way for: the import's own lock. */
  running: Set<string>
  /** As `PluginImportDeps.tellTogether`: a read may bring in as many records as an import. */
  tellTogether: <T>(companyId: string, run: (together: NoticesTogether) => Promise<T>) => Promise<T>
  steps: ListReadSteps
}

export function createListReads(deps: ListReadDeps) {
  const { companyData, clock, plugins, running, steps } = deps
  interface Reading { done: Promise<void>; giveWay: boolean }
  /** The list read under way in a company. */
  const readings = new Map<string, Reading>()
  /** When a plugin's lists were last asked about, by company and plugin: not again before `untilMs` with the same key. */
  const asked = new Map<string, { atMs: number; untilMs: number; failed: boolean; key: string | null }>()
  /**
   * What the reads took, by company, connection and object: since the mark, and before it as far back as the next read
   * asks again. The record's own time of its last reading does not tell: one opened by itself is read without its links.
   */
  const taken = new Map<string, Map<string, Taken>>()
  const takenKey = (companyId: string, plugin: ActivePlugin, object: string) => `${companyId}|${plugin.connectionId}|${plugin.pluginId}|${object}`
  function takenOf(companyId: string, plugin: ActivePlugin, object: string): Map<string, Taken> {
    const key = takenKey(companyId, plugin, object)
    const of = taken.get(key) ?? new Map<string, Taken>()
    taken.set(key, of)
    return of
  }
  /** When what was left out was last asked for, and how often, by the same key. */
  const leftOutAsked = new Map<string, { atMs: number; times: number }>()

  const within = (now: number, from: number, until: number) => now >= from && now < until

  /** The mark after a pass that reached its end: not past ACB's own clock (one object dated years ahead must not hide the rest), never back. */
  function moveMark(companyId: string, plugin: ActivePlugin, accountId: string, object: string, pass: ObjectPass, truncated: boolean, startedMs: number, settled: ReadonlySet<string> = new Set()): void {
    const repo = companyData.forCompany(companyId).plugins
    const before = repo.readMarks(plugin.pluginId, plugin.connectionId, accountId).find(m => m.object === object)
    const was = before?.through ? Date.parse(before.through) : null
    if (pass.held !== null) return
    // Cut at the mapping's `max`: whole only when it went back past everything the next read would no longer ask for, the
    // late ones before the mark included. A list's own read never asks further back, so cut, it leaves the mark.
    if (truncated && was !== null && (pass.oldestMs === null || pass.oldestMs >= was - LATE_IN_SEARCH_MS)) return
    const seen = pass.newestMs === null ? null : Math.min(pass.newestMs, startedMs)
    const through = seen === null ? was : was === null ? seen : Math.max(seen, was)
    const took = takenOf(companyId, plugin, object)
    repo.saveReadMark({
      pluginId: plugin.pluginId, connectionId: plugin.connectionId, accountId, object,
      through: through === null ? null : new Date(through).toISOString(), readAt: new Date(startedMs).toISOString(), leftOut: leftOutNow(before?.leftOut ?? [], took, settled),
    })
    for (const [id, t] of took) {
      if (through === null || t.modified === null || Date.parse(t.modified) < through - LATE_IN_SEARCH_MS) took.delete(id)
      // The mark went past it: what could not be read of its links was not for now only.
      else t.whole = true
    }
  }

  function leftOutNow(before: readonly string[], took: ReadonlyMap<string, Taken>, settled: ReadonlySet<string>): string[] {
    const left = new Set(before.filter(id => !settled.has(id)))
    // The newest last: a pass goes from the newest on, and may read an older one again.
    const at = (t: Taken) => (t.modified === null ? 0 : Date.parse(t.modified))
    for (const [id, t] of [...took].sort(([, a], [, b]) => at(a) - at(b))) { left.delete(id); if (t.leftOut && !settled.has(id)) left.add(id) }
    return [...left].slice(-LEFT_OUT_MAX)
  }

  /** What was left out before, asked for again when it is due: those that need not be any more. */
  async function again(companyId: string, plugin: ActivePlugin, accountId: string, object: string, leftOut: readonly string[], precheck: Precheck, deadline: number, cache: ReadCache, together: NoticesTogether): Promise<Set<string>> {
    const key = takenKey(companyId, plugin, object)
    const now = clock.nowMs()
    const last = leftOutAsked.get(key)
    if (leftOut.length === 0 || (last && within(now, last.atMs, last.atMs + LEFT_OUT_AGAIN_MS))) return new Set()
    const times = (last?.times ?? 0) + 1
    leftOutAsked.set(key, { atMs: now, times })
    // From one further on each time: one that cannot be read ends the round, and must not keep those behind it waiting for good.
    const from = (times - 1) % leftOut.length
    const settled = await steps.readLeftOut(companyId, plugin, accountId, object, [...leftOut.slice(from), ...leftOut.slice(0, from)], precheck, deadline, cache, together)
    for (const id of settled) { const t = takenOf(companyId, plugin, object).get(id); if (t) t.leftOut = false }
    return settled
  }

  /** A pass over an object. `mark`: only what changed since it (undefined: never read); null: all of it, an import's. */
  function passOver(companyId: string, plugin: ActivePlugin, object: string, mark: PluginReadMarkRow | undefined | null): ObjectPass {
    const took = takenOf(companyId, plugin, object)
    return newPass(mark === null ? null : {
      sinceMs: mark?.through ? Date.parse(mark.through) - LATE_IN_SEARCH_MS : null,
      taken: (id, modified) => { const t = took.get(id); return modified !== null && t !== undefined && t.whole && t.modified === modified },
    }, (id, modified, how) => { took.delete(id); took.set(id, { modified, ...how }) })
  }

  const holdAfter = (why: string | null) => (why !== null && NOT_LET_IN.includes(why) ? NOT_LET_IN_HOLD_MS : LIST_FRESH_MS)

  /** The read itself. Answers how long it is not asked again and whether it failed; null: it gave way, ask again at once. */
  async function read(companyId: string, pluginId: string, me: Reading): Promise<{ holdMs: number; failed: boolean; why: string | null } | null> {
    const active = await plugins.active(companyId, pluginId)
    if (!active.ok) return { holdMs: NOT_RUNNING_HOLD_MS, failed: true, why: active.problem }
    const plugin = active.plugin
    const precheck = steps.precheckFor(companyId, plugin, null, () => (me.giveWay ? 'import-first' : null))
    const startedMs = clock.nowMs()
    const account = await steps.verifyAccount(companyId, plugin, precheck, true)
    if (me.giveWay) return null
    if (!account.ok) return { holdMs: holdAfter(account.reason), failed: true, why: account.reason }
    const cache = newReadCache()
    return deps.tellTogether(companyId, async together => {
      let why: string | null = null
      for (const object of Object.keys(plugin.mapping.objects)) {
        if (!plugin.manifest.objects[object]?.endpoints.search) continue
        const mark = companyData.forCompany(companyId).plugins.readMarks(pluginId, plugin.connectionId, account.accountId).find(m => m.object === object)
        const pass = passOver(companyId, plugin, object, mark)
        const deadline = startedMs + LIST_READ_LIMIT_MS
        const r = await steps.readObject(companyId, plugin, account.accountId, object, precheck, deadline, cache, pass, together)
        if (me.giveWay) return null
        if (r.stopped !== null) { why = r.stopped; break }
        if (pass.held !== null) why = pass.held
        const settled = await again(companyId, plugin, account.accountId, object, mark?.leftOut ?? [], precheck, deadline, cache, together)
        if (me.giveWay) return null
        moveMark(companyId, plugin, account.accountId, object, pass, r.truncated, startedMs, settled)
      }
      return { holdMs: holdAfter(why), failed: why !== null, why }
    })
  }

  /** `stamp`: the key as it is now; one put in its place meanwhile is asked with at once. */
  function start(companyId: string, pluginId: string, stamp: string | null): void {
    const key = `${companyId}|${pluginId}`
    const me: Reading = { done: Promise.resolve(), giveWay: false }
    running.add(companyId)
    readings.set(companyId, me)
    me.done = read(companyId, pluginId, me)
      .catch(() => ({ holdMs: LIST_FRESH_MS, failed: true, why: 'error' }))
      .then(end => {
        const now = clock.nowMs()
        if (end) asked.set(key, { atMs: now, untilMs: now + end.holdMs, failed: end.failed, key: stamp })
        if (end?.why) logWarn('plugins', 'reading a list on use did not reach its end', { company: logId(companyId), plugin: logId(pluginId), reason: logCode(end.why) })
      })
      .finally(() => { readings.delete(companyId); running.delete(companyId) })
  }

  return {
    moveMark,
    passOver,

    /**
     * Someone opened a list, a count or a total of `type`: where its outside copy stands, for them (null: not of an
     * outside system, never imported, or they read none of its records), and a read behind the answer when it is due.
     * `start: false`: only told (nobody opened it: an AI working unattended). `reads`: the answer already holds a record
     * of the type they read; else it is looked up.
     */
    listOnUse(member: Member, type: string, opts: { start: boolean; reads: boolean }): OutsideListRead | null {
      const { companyId } = member
      const source = plugins.listSource(companyId, type)
      if (!source) return null
      const repo = companyData.forCompany(companyId).plugins
      const marks = repo.readMarks(source.pluginId, source.connectionId, source.accountId)
      if (marks.length === 0 && !repo.hasLinks(source.pluginId, source.connectionId, source.accountId)) return null
      if (!opts.reads && !deps.readsSome(member, type)) return null
      const now = clock.nowMs()
      const readAtOf = (objects: readonly string[]): string | null => {
        const at = objects.map(o => marks.find(m => m.object === o)?.readAt ?? null)
        return at.some(a => a === null) ? null : (at as string[]).sort()[0] ?? null
      }
      const last = asked.get(`${companyId}|${source.pluginId}`)
      const stamp = source.keyId === null ? null : deps.keyStamp(companyId, source.keyId)
      const held = last !== undefined && last.key === stamp && within(now, last.atMs, last.untilMs)
      // Everything the plugin reads, not this type alone: one read brings them all.
      const all = readAtOf(source.searched)
      const fresh = all !== null && within(now, Date.parse(all), Date.parse(all) + LIST_FRESH_MS)
      const due = !held && !fresh
      if (opts.start && due && !running.has(companyId)) start(companyId, source.pluginId, stamp)
      return {
        name: source.name,
        state: running.has(companyId) && due ? 'reading' : held && last.failed ? 'not-read' : 'read',
        readAt: readAtOf(source.ofType),
      }
    },

    /** The company's read under way is over, or `waitMs` has passed. */
    async listRead(companyId: string, waitMs: number): Promise<void> {
      const reading = readings.get(companyId)
      if (!reading) return
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([reading.done, new Promise<void>(resolve => { timer = setTimeout(resolve, waitMs) })])
      clearTimeout(timer)
    },

    /**
     * Before an owner's / admin's import: a read under way stops at its next step, and is over when this resolves. What
     * the plugin's last read ran into no longer holds the next one back.
     */
    async giveWay(companyId: string, pluginId: string): Promise<void> {
      const reading = readings.get(companyId)
      if (reading) {
        reading.giveWay = true
        await reading.done
      }
      asked.delete(`${companyId}|${pluginId}`)
    },
  }
}
