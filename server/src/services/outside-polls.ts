/**
 * The server reading a connector's events list (`.claude/rules/outside-works.md` "Reading the events list"; design
 * memo 2026-12-01 §4-4): the declared `polls` entry (`GET <path>?<cursor param>=…`), answering **the same envelopes**
 * as the webhook endpoint takes, so an event that came both ways is kept once (`outside_events`' key ignores how it
 * came). An owner / admin runs it now, and the server clock runs it every `every` (`runDue`).
 *
 * Per page, in order: read → each envelope against the connector's typed events (`outsideFieldRules`,
 * `readOutsideEnvelope`; a type not declared is skipped and counted, a malformed one counted) → kept once through the
 * same `take` (its limits; `endpoint_id` NULL) → **only then** the cursor moves to the page's `next`. Stops at the end
 * (no `next`, the same `next`, an empty page), over a limit (the cursor stays), a refusal, or `MAX_PAGES`. A service
 * answering 410 `CURSOR_EXPIRED` is told as such (an admin decides; nothing is reset by itself). One run per company
 * at a time. Read as `system` with the connector's key; nothing of a body is kept beyond the typed fields.
 */
import { CALL_CURSOR_RE, type PluginPoll } from '../../shared/core/plugins'
import { settingDurationMinutes } from '../../shared/core/plugin-settings'
import { outsideFieldRules, readOutsideEnvelope } from '../../shared/core/outside-events'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import { requireFullAccess, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import type { PluginConnector } from './plugin-connector'
import { notActive } from './plugin-operation-common'
import type { PluginShelf } from './plugin-shelf'
import type { PluginService } from './plugins'
import type { ActivePlugin } from './plugin-service-common'
import { OUTSIDE_PER_DAY, OUTSIDE_PER_MINUTE } from './webhooks'

/** Pages read in one run at most. */
export const POLL_MAX_PAGES = 10
/**
 * What the server clock reads for one company in one tick at most — polls, and pages of each (the rest next tick): the
 * clock awaits companies one after another, so no company's slow service holds up the others' deadlines.
 */
export const POLLS_PER_TICK = 2
export const CLOCK_POLL_PAGES = 3

export interface OutsidePollReport {
  pages: number
  taken: number
  duplicates: number
  /** Well-formed events of a type the connector does not declare: skipped, never kept. */
  ignored: number
  /** Entries that are not a well-formed envelope of a declared type: skipped. */
  malformed: number
  /** Why the run ended: the list's end, the page cap, a limit (the cursor stays), the service's refusal, an expired cursor. */
  ended: 'end' | 'page-cap' | 'over-limit' | 'failed' | 'cursor-expired' | 'stopped'
}

export interface OutsidePollDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  plugins: Pick<PluginService, 'active' | 'outsideWordsFor'>
  shelf: Pick<PluginShelf, 'find'>
  connector: Pick<PluginConnector, 'callDeclared'>
  /**
   * The business plugins with a kind of work turned on (outside-works.ts owns that rule): only their connectors' polls
   * are read by the clock. Injected so this reader knows nothing of how works are routed.
   */
  pluginsListening: (companyId: string) => string[]
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined)

export function createOutsidePolls(deps: OutsidePollDeps) {
  const { companyData, clock, ids, plugins, shelf, connector } = deps
  /** The companies with a run going (one process: outside-works.md "Reading the events list"). */
  const running = new Set<string>()

  /** The pages of one declared poll, under the company's lock (the caller took it); the run is recorded whatever its end. */
  async function readPages(companyId: string, plugin: ActivePlugin, poll: string, declared: PluginPoll, rules: NonNullable<ReturnType<typeof outsideFieldRules>>, maxPages: number): Promise<OutsidePollReport> {
    const store = companyData.forCompany(companyId).webhooks
    const report: OutsidePollReport = { pages: 0, taken: 0, duplicates: 0, ignored: 0, malformed: 0, ended: 'end' }
    // Every page asks again whether the plugin may run (a stop acts from the next page).
    const precheck = async () => ((await plugins.active(companyId, plugin.pluginId)).ok ? null : 'stopped')
    try {
      for (;;) {
        if (report.pages >= maxPages) { report.ended = 'page-cap'; break }
        const cursor = store.pollCursor(plugin.connectorId, plugin.connectionId, poll)
        const r = await connector.callDeclared(companyId, plugin, {
          method: 'GET', path: declared.path, query: cursor ? { [declared.cursor.param]: cursor } : {}, actor: { member: 'system', email: null },
        }, precheck)
        if (!r.ok) {
          report.ended = r.kind === 'not-sent' && r.reason === 'stopped' ? 'stopped' : r.status === 410 && r.code === 'CURSOR_EXPIRED' ? 'cursor-expired' : 'failed'
          break
        }
        report.pages++
        const items = isObj(r.body) && Array.isArray(r.body[declared.items]) ? r.body[declared.items] as unknown[] : null
        if (!items) { report.ended = 'failed'; break }
        let overLimit = false
        for (const item of items) {
          const read = readOutsideEnvelope(item, rules)
          if (!read.ok) { if (read.error === 'UNKNOWN_EVENT_TYPE') report.ignored++; else report.malformed++; continue }
          if (read.event.test) { report.ignored++; continue }
          const nowMs = clock.nowMs()
          const iso = (ms: number) => new Date(ms).toISOString()
          const taken = store.take({
            id: ids.newId(), pluginId: plugin.connectorId, pluginVersion: plugin.connectorVersion, pluginFingerprint: plugin.fingerprint.split('+')[1] ?? plugin.fingerprint,
            connectionId: plugin.connectionId, endpointId: null, externalId: read.event.externalId, envelopeVersion: read.event.version,
            type: read.event.type, occurredAt: read.event.occurredAt, receivedAt: iso(nowMs), fields: JSON.stringify(read.event.fields),
          }, { minuteFrom: iso(nowMs - 60_000), perMinute: OUTSIDE_PER_MINUTE, dayFrom: iso(nowMs - 24 * 3_600_000), perDay: OUTSIDE_PER_DAY })
          if (taken === 'over-limit') { overLimit = true; break }
          if (taken === 'taken') report.taken++
          else report.duplicates++
        }
        // The cursor moves only after every event of the page was saved.
        if (overLimit) { report.ended = 'over-limit'; break }
        const next = isObj(r.body) ? r.body[declared.cursor.next] : undefined
        if (typeof next !== 'string' || !CALL_CURSOR_RE.test(next) || next === cursor || items.length === 0) {
          if (typeof next === 'string' && CALL_CURSOR_RE.test(next) && next !== cursor) store.setPollCursor(plugin.connectorId, plugin.connectionId, poll, next, clock.now())
          break
        }
        store.setPollCursor(plugin.connectorId, plugin.connectionId, poll, next, clock.now())
      }
    } catch (err) {
      // Thrown half-way (a store or the connector): a failed run, shown and tried again at the next `every`.
      report.ended = 'failed'
      throw err
    } finally {
      // Kept whatever the end (an empty page, a failure, a throw): the clock's next turn is counted from it, and the
      // admin sees a failure until a run ends well.
      store.setPollRun(plugin.connectorId, plugin.connectionId, poll, clock.now(), report.ended)
    }
    return report
  }

  /** The connector's declared poll and its event rules, for an active business plugin; null when it cannot be read. */
  function pollOf(companyId: string, plugin: ActivePlugin, poll: string): { declared: PluginPoll; rules: NonNullable<ReturnType<typeof outsideFieldRules>> } | 'not-found' | 'not-possible' {
    const connectorManifest = shelf.find(companyId, plugin.connectorId, plugin.connectorVersion)?.pkg.manifest
    const declared = typeof poll === 'string' ? own(connectorManifest?.polls, poll) : undefined
    if (!connectorManifest || !declared) return 'not-found'
    const rules = outsideFieldRules(connectorManifest.events)
    return rules ? { declared, rules } : 'not-possible'
  }

  return {
    /** POST …/plugins/:pluginId/polls/:poll/run — owners / admins; `pluginId` is a business plugin using the connector. */
    async run(member: Member, pluginId: string, poll: string): Promise<Outcome<OutsidePollReport>> {
      const allowed = requireFullAccess(member, '外の出来事の一覧を読むのは、持ち主と管理者だけです')
      if (!allowed.ok) return allowed
      const active = await plugins.active(member.companyId, pluginId)
      if (!active.ok) return notActive(active.problem, plugins.outsideWordsFor(member.companyId, pluginId))
      const found = pollOf(member.companyId, active.plugin, poll)
      if (found === 'not-found') return refuse('not-found', 'この一覧はありません', { code: 'POLL_NOT_FOUND' })
      if (found === 'not-possible') return refuse('conflict', '知らせの項目の形が宣言されていないため読めません', { code: 'POLL_NOT_POSSIBLE' })
      if (running.has(member.companyId)) return refuse('conflict', 'いま読んでいるところです', { code: 'POLL_RUNNING' })
      running.add(member.companyId)
      try {
        return ok(await readPages(member.companyId, active.plugin, poll, found.declared, found.rules, POLL_MAX_PAGES))
      } finally {
        running.delete(member.companyId)
      }
    },

    /**
     * The server clock (outside-works.md "Reading the events list"): the declared polls of the connectors that an
     * enabled kind of work listens to, each when its `every` has passed since its last run (any end). At most
     * `POLLS_PER_TICK` a company a tick; nothing while a run of the company is going (an admin's, or a slow one).
     * No AI; the routing that follows on the same tick makes the works. Answers the polls run.
     */
    async runDue(companyId: string): Promise<number> {
      if (running.has(companyId)) return 0
      const handle = companyData.forCompany(companyId)
      const pluginIds = [...new Set(deps.pluginsListening(companyId))].sort()
      if (pluginIds.length === 0) return 0
      running.add(companyId)
      let ran = 0
      try {
        // Every due poll first, then the ones waiting longest (never run first): the cap defers, never starves one.
        const due: Array<DuePoll & { plugin: ActivePlugin; found: Exclude<ReturnType<typeof pollOf>, string> }> = []
        const seen = new Set<string>()
        for (const pluginId of pluginIds) {
          const active = await plugins.active(companyId, pluginId)
          if (!active.ok) continue
          const plugin = active.plugin
          const connectorManifest = shelf.find(companyId, plugin.connectorId, plugin.connectorVersion)?.pkg.manifest
          for (const poll of Object.keys(connectorManifest?.polls ?? {}).sort()) {
            // Two business plugins on one connector share its polls: each read once.
            const key = `${plugin.connectorId}\u0000${plugin.connectionId}\u0000${poll}`
            if (seen.has(key)) continue
            seen.add(key)
            const found = pollOf(companyId, plugin, poll)
            if (typeof found === 'string') continue
            const everyMinutes = settingDurationMinutes(found.declared.every)
            if (everyMinutes === null) continue
            const last = handle.webhooks.pollRun(plugin.connectorId, plugin.connectionId, poll)
            due.push({ key, lastPolledAt: last?.polledAt ?? null, everyMinutes, plugin, found, poll })
          }
        }
        for (const d of pickDuePolls(due, clock.nowMs(), POLLS_PER_TICK)) {
          await readPages(companyId, d.plugin, d.poll, d.found.declared, d.found.rules, CLOCK_POLL_PAGES)
          ran++
        }
      } finally {
        running.delete(companyId)
      }
      return ran
    },
  }
}

export type OutsidePolls = ReturnType<typeof createOutsidePolls>

/**
 * How much earlier than its `every` a poll may run: its last run is stamped when it ended, a little after its tick began,
 * so a 5-minute poll on a 5-minute clock fell just short at the next tick and ran every 10 (seen 2026-12-04). Less than
 * a tick, so a poll never runs twice within one `every` by more than this.
 */
const POLL_EARLY_MS = 30_000

/** A declared poll the clock may run: when it last ran (null: never) and its `every`. */
export interface DuePoll { key: string; poll: string; lastPolledAt: string | null; everyMinutes: number }

/**
 * Which polls the clock runs now: those whose `every` has passed since their last run (any end), never-run first, then
 * the longest waiting, at most `limit` — so a tick's cap defers a poll to the next tick and never starves it.
 */
export function pickDuePolls<T extends DuePoll>(polls: readonly T[], nowMs: number, limit: number): T[] {
  const waited = (p: DuePoll) => (p.lastPolledAt === null ? Number.POSITIVE_INFINITY : nowMs - Date.parse(p.lastPolledAt))
  return polls
    .filter(p => p.lastPolledAt === null || waited(p) >= p.everyMinutes * 60_000 - POLL_EARLY_MS)
    .sort((a, b) => waited(b) - waited(a) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(0, limit)
}
