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

/** One pass over one object, as `importObject` keeps it. */
export interface ObjectPass {
  /** The newest and oldest change the search named (the outside's time, ms); null: none. */
  newestMs: number | null
  oldestMs: number | null
  /** Why something could not be read for now (busy, down, the key not let in): the mark stays, so that it is read again. */
  held: string | null
  /** The kinds of object of which one was refused, not gone, and why. The mark waits only for a kind of which none could be read. */
  refused: Map<string, string>
  /** The object at hand has all its links read: else it is not remembered as taken. */
  whole: boolean
  /** The read of a list only: what is asked of the search, and what need not be read again. Null: the whole import. */
  changed: ChangedOnly | null
}
export interface ChangedOnly {
  sinceMs: number | null
  /** Read already: covered by the mark, or taken by a read that was cut short. */
  taken(externalId: string, modified: string | null): boolean
  take(externalId: string, modified: string | null): void
}
export const newPass = (changed: ChangedOnly | null): ObjectPass => ({ newestMs: null, oldestMs: null, held: null, refused: new Map(), whole: true, changed })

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
  /** Objects a read took before it was cut short, by company, connection and object: the next one goes on after them. */
  const partly = new Map<string, Map<string, string>>()

  const within = (now: number, from: number, until: number) => now >= from && now < until

  /** The mark after a pass that reached its end: not past ACB's own clock (one object dated years ahead must not hide the rest), never back. */
  function moveMark(companyId: string, plugin: ActivePlugin, accountId: string, object: string, pass: ObjectPass, truncated: boolean, startedMs: number): void {
    const repo = companyData.forCompany(companyId).plugins
    const before = repo.readMarks(plugin.pluginId, plugin.connectionId, accountId).find(m => m.object === object)
    const was = before?.through ? Date.parse(before.through) : null
    if (pass.held !== null) return
    // Cut at the mapping's `max`: whole only when it went back past everything the next read would no longer ask for, the
    // late ones before the mark included. A list's own read never asks further back, so cut, it leaves the mark.
    if (truncated && was !== null && (pass.oldestMs === null || pass.oldestMs >= was - LATE_IN_SEARCH_MS)) return
    const seen = pass.newestMs === null ? null : Math.min(pass.newestMs, startedMs)
    const through = seen === null ? was : was === null ? seen : Math.max(seen, was)
    repo.saveReadMark({
      pluginId: plugin.pluginId, connectionId: plugin.connectionId, accountId, object,
      through: through === null ? null : new Date(through).toISOString(), readAt: new Date(startedMs).toISOString(),
    })
    partly.delete(`${companyId}|${plugin.connectionId}|${plugin.pluginId}|${object}`)
  }

  function changedSince(companyId: string, plugin: ActivePlugin, accountId: string, object: string, mark: PluginReadMarkRow | undefined): ChangedOnly {
    const repo = companyData.forCompany(companyId).plugins
    const throughMs = mark?.through ? Date.parse(mark.through) : null
    const key = `${companyId}|${plugin.connectionId}|${plugin.pluginId}|${object}`
    const before = partly.get(key) ?? new Map<string, string>()
    partly.set(key, before)
    return {
      sinceMs: throughMs === null ? null : throughMs - LATE_IN_SEARCH_MS,
      taken: (id, modified) => modified !== null && (before.get(id) === modified
        || (throughMs !== null && Date.parse(modified) <= throughMs && repo.link(plugin.connectionId, accountId, object, id)?.externalUpdatedAt === modified)),
      take: (id, modified) => { if (modified !== null) before.set(id, modified) },
    }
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
        const pass = newPass(changedSince(companyId, plugin, account.accountId, object, mark))
        const r = await steps.readObject(companyId, plugin, account.accountId, object, precheck, startedMs + LIST_READ_LIMIT_MS, cache, pass, together)
        if (me.giveWay) return null
        if (r.stopped !== null) { why = r.stopped; break }
        if (pass.held !== null) why = pass.held
        moveMark(companyId, plugin, account.accountId, object, pass, r.truncated, startedMs)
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
