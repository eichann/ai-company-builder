/**
 * The server reading a connector's events list (`.claude/rules/outside-works.md` "Reading the events list"; design
 * memo 2026-12-01 §4-4): the declared `polls` entry (`GET <path>?<cursor param>=…`), answering **the same envelopes**
 * as the webhook endpoint takes, so an event that came both ways is kept once (`outside_events`' key ignores how it
 * came). An owner / admin runs it now (later: the server clock, before production).
 *
 * Per page, in order: read → each envelope against the connector's typed events (`outsideFieldRules`,
 * `readOutsideEnvelope`; a type not declared is skipped and counted, a malformed one counted) → kept once through the
 * same `take` (its limits; `endpoint_id` NULL) → **only then** the cursor moves to the page's `next`. Stops at the end
 * (no `next`, the same `next`, an empty page), over a limit (the cursor stays), a refusal, or `MAX_PAGES`. A service
 * answering 410 `CURSOR_EXPIRED` is told as such (an admin decides; nothing is reset by itself). One run per company
 * at a time. Read as `system` with the connector's key; nothing of a body is kept beyond the typed fields.
 */
import { CALL_CURSOR_RE } from '../../shared/core/plugins'
import { outsideFieldRules, readOutsideEnvelope } from '../../shared/core/outside-events'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import { requireFullAccess, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import type { PluginConnector } from './plugin-connector'
import { notActive } from './plugin-operation-common'
import type { PluginShelf } from './plugin-shelf'
import type { PluginService } from './plugins'
import { OUTSIDE_PER_DAY, OUTSIDE_PER_MINUTE } from './webhooks'

/** Pages read in one run at most. */
export const POLL_MAX_PAGES = 10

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
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined)

export function createOutsidePolls(deps: OutsidePollDeps) {
  const { companyData, clock, ids, plugins, shelf, connector } = deps
  const running = new Set<string>()

  return {
    /** POST …/plugins/:pluginId/polls/:poll/run — owners / admins; `pluginId` is a business plugin using the connector. */
    async run(member: Member, pluginId: string, poll: string): Promise<Outcome<OutsidePollReport>> {
      const allowed = requireFullAccess(member, '外の出来事の一覧を読むのは、持ち主と管理者だけです')
      if (!allowed.ok) return allowed
      const active = await plugins.active(member.companyId, pluginId)
      if (!active.ok) return notActive(active.problem, plugins.outsideWordsFor(member.companyId, pluginId))
      const plugin = active.plugin
      const connectorManifest = shelf.find(member.companyId, plugin.connectorId, plugin.connectorVersion)?.pkg.manifest
      const declared = typeof poll === 'string' ? own(connectorManifest?.polls, poll) : undefined
      if (!connectorManifest || !declared) return refuse('not-found', 'この一覧はありません', { code: 'POLL_NOT_FOUND' })
      const rules = outsideFieldRules(connectorManifest.events)
      if (!rules) return refuse('conflict', '知らせの項目の形が宣言されていないため読めません', { code: 'POLL_NOT_POSSIBLE' })
      const lock = `${member.companyId}`
      if (running.has(lock)) return refuse('conflict', 'いま読んでいるところです', { code: 'POLL_RUNNING' })
      running.add(lock)
      try {
        const store = companyData.forCompany(member.companyId).webhooks
        const report: OutsidePollReport = { pages: 0, taken: 0, duplicates: 0, ignored: 0, malformed: 0, ended: 'end' }
        // Every page asks again whether the plugin may run (a stop acts from the next page).
        const precheck = async () => ((await plugins.active(member.companyId, pluginId)).ok ? null : 'stopped')
        for (;;) {
          if (report.pages >= POLL_MAX_PAGES) { report.ended = 'page-cap'; break }
          const cursor = store.pollCursor(plugin.connectorId, plugin.connectionId, poll)
          const r = await connector.callDeclared(member.companyId, plugin, {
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
        return ok(report)
      } finally {
        running.delete(lock)
      }
    },
  }
}

export type OutsidePolls = ReturnType<typeof createOutsidePolls>
