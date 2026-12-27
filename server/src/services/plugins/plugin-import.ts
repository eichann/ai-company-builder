/**
 * Bringing an outside system's objects into the company map (milestone 3 P5,
 * `.claude/rules/plugins.md` "Import"): the connector reads (search, get), the
 * mapping translates (`externalToAcb`), the engine's external entry writes
 * the records (server only: no file, owner rule §8-3) and the ledger
 * (`external`, with a receipt), and `plugin_external_links` remembers which
 * outside object of which connection and account each record stands for.
 *
 * - One run per company at a time (409 `IMPORT_RUNNING`), at most
 *   `IMPORT_TIME_LIMIT_MS`; one company per run, never a server-wide sweep.
 * - Before anything else the connection is checked against the outside
 *   account (`account_info`): the first answer binds it; another account
 *   stops every call until an owner/admin starts a new connection (review
 *   §5.7). A practice copy and the real system are different accounts, so they never mix.
 * - Every request re-asks `active()` (the kill switches), the records switch
 *   and the caller's role right before it is sent (review §6.5).
 * - What a run saw is reported as it is: how many, whether the `max` cut it
 *   (`truncated`), stopped or failed — never "all synchronised" (§6.8).
 *   Values seen are observations of the outside system: who changed them
 *   there is not known (`receipt.kind: observed`).
 */
import { createPluginPages } from './plugin-pages'
import { createListReads, newPass, newReadCache, type ObjectPass, type ReadCache } from './plugin-list-read'
import { externalToAcb, unreadableFields, type ExternalProperties } from '../../../shared/core/plugins'
import type { ExternalReceipt, LedgerValue } from '../../../shared/core/record-ledger'
import { RECORD_ID_RE } from '../../../shared/core/records'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { NoticesTogether } from '../../ports/notifications'
import type { ConnectorWire, WireFilter } from '../../ports/connector-wire'
import type { Transactions } from '../../ports/transactions'
import { hasFullAccess, type Member } from '../access'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import { EXTERNAL_ID_RE, installsAsPrepared, withNow, type ConnectorCall, type ConnectorResult, type Precheck, type PluginConnector } from './plugin-connector'
import { pluginAudience } from './plugin-audience'
import type { ActivePlugin, PluginService } from './plugins'
import { readsRecordNow, recordReader } from '../record-access'
import type { ExternalRecordWriter } from '../record-engine'
import { actorGone } from '../record-engine/types'
import { RECORD_NOT_FOUND } from '../records'
import { CONTACT_OBJECT, PLUGIN_NOT_FOUND, PLUGINS_FORBIDDEN, storeBusinessTypes } from './plugins'
import { refusingUniqueOverlap } from './plugin-service-common'
import { outsideName, outsideWords } from '../outside-words'
import { outsideValueNotHeld, type WhyNotHeld } from '../../../shared/core/outside-words'
import { logCode, logId, logWarn } from '../../lib/error-log'

export const IMPORT_TIME_LIMIT_MS = 5 * 60_000
/**
 * How long a record read from the outside system counts as fresh when it is used (owner decision 2026-12-24: the
 * outside system is the source of truth, ACB's record a copy read again when someone uses it, not on a clock). Also how
 * long a confirmed outside account is reused by those reads.
 */
export const FRESH_ON_USE_MS = 5 * 60_000
/** The fixed code logged when a read on use could not reach the outside system (nothing of the answer is logged). */
const UNREADABLE_ON_USE = 'outside-unavailable'
/** Above this many remembered reads, the ones older than FRESH_ON_USE_MS are forgotten. */
const ON_USE_MEMORY = 2000
const PAGE = 100
const MAX_CONTACTS = 20
/** A row skipped because a record with the same values in one of its type's `unique` keys is already here (a report's fixed word). */
export const DUPLICATE_SKIPPED = '同じ物がもうある記録'
/** An associated object (a deal's customer) that could not be read and is not in ACB yet: not linked, counted. */
export const LINK_NOT_READ = '読めなかったつながりの相手'
/** A row whose object could not be read whole (its get failed or answered another object): not applied, counted. */
export const NOT_READ_WHOLE = '読み直せなかった物'

export interface PluginImportDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  plugins: PluginService
  connector: PluginConnector
  writer: ExternalRecordWriter
  /** How the outside system's requests and answers read (ports/connector-wire.ts). */
  wire: ConnectorWire
  roleOf: (companyId: string, userId: string) => Role | null
  /** As `PluginServiceDeps.retiredType`: a retired type takes no plugin definition at the import either. */
  retiredType?: (companyId: string, type: string) => boolean
  /** Runs what brings in many records; what it hands on with each is told outside ACB together at the end (services/notifications.ts). */
  tellTogether: <T>(companyId: string, run: (together: NoticesTogether) => Promise<T>) => Promise<T>
  /** Whether the member reads any record of the type now (plugin-list-read.ts). */
  readsSome: (member: Member, type: string) => boolean
  /** As `PluginCallDeps.keyStamp` (plugin-list-read.ts). */
  keyStamp: (companyId: string, keyId: string) => string | null
}

// The report's shape is part of the API contract (the admin page shows it).
import type { ImportObjectReport, ImportReport } from '../../../shared/types/plugins'
import type { Role } from '../../../shared/core/roles'
export type { ImportObjectReport, ImportReport }

export function createPluginImportService(deps: PluginImportDeps) {
  const { companyData, transactions, clock, plugins, connector, writer, wire } = deps
  const objectOf = (body: unknown) => wire.objectOf(body)
  /** The outside property saying when an object last changed (the import's window and order). */
  const MODIFIED = wire.lastModified
  const running = new Set<string>()

  /**
   * The precheck before every request: the plugin still runs (every kill
   * switch), on the same connection, the records switch is on, and (for a
   * person's run) they still have the role it needs. `stop`: the caller's own reason to end now, asked with them.
   */
  function precheckFor(companyId: string, plugin: ActivePlugin, who: { userId: string; needsFullAccess: boolean } | null, stop: () => string | null = () => null): Precheck {
    // The awaited part (the plugin still active on this connection), then the synchronous part the connector asks again
    // right before the request leaves (plugin-connector.ts `Precheck`) — the installs as prepared included: the plugin
    // turned off or its connection renewed while the host was looked up (authorization review follow-up round 3).
    return withNow(async () => {
      const now = await plugins.active(companyId, plugin.pluginId)
      if (!now.ok) return now.problem
      return now.plugin.connectionId !== plugin.connectionId ? 'connection-changed' : null
    }, () => {
      if (!companyData.forCompany(companyId).records.settings().enabled) return 'records-off'
      if (who) {
        const role = deps.roleOf(companyId, who.userId)
        if (role === null || (who.needsFullAccess && !hasFullAccess(role))) return 'not-allowed'
      }
      return installsAsPrepared(companyData.forCompany(companyId).plugins, plugin) ?? stop()
    })
  }

  /**
   * The outside account of the key in use, checked against the connection:
   * bound on first sight; another account → refused (a new connection is an
   * owner/admin's decision). Returns the account id or why not.
   */
  /** Reads on use (`refreshOnUse`) under way, and when each record was last asked about, by company and record. */
  const onUseReads = new Map<string, Promise<void>>()
  const onUseAsked = new Map<string, number>()
  function rememberAsked(key: string): void {
    const now = clock.nowMs()
    onUseAsked.set(key, now)
    if (onUseAsked.size > ON_USE_MEMORY) for (const [k, at] of onUseAsked) if (now - at >= FRESH_ON_USE_MS) onUseAsked.delete(k)
  }

  /** The last confirmed outside account per connection and key (`verifyAccount`), reused only by reads on use. */
  const accountsSeen = new Map<string, { accountId: string; atMs: number }>()
  const accountKey = (companyId: string, plugin: ActivePlugin) => `${companyId}|${plugin.connectionId}|${plugin.keyId}`

  async function verifyAccount(companyId: string, plugin: ActivePlugin, precheck: Precheck, reuse = false): Promise<{ ok: true; accountId: string } | { ok: false; reason: string }> {
    if (!plugin.manifest.accountInfo) return { ok: true, accountId: plugin.accountId ?? '-' }
    // A read on use (`refreshOnUse`) takes the account confirmed within the window, for the connection's bound account
    // only; a write always asks (an account switched outside must stop it).
    const seenBefore = reuse ? accountsSeen.get(accountKey(companyId, plugin)) : undefined
    if (seenBefore && plugin.accountId === seenBefore.accountId && clock.nowMs() - seenBefore.atMs < FRESH_ON_USE_MS) return { ok: true, accountId: seenBefore.accountId }
    const confirmed = await askAccount(companyId, plugin, precheck)
    if (confirmed.ok) accountsSeen.set(accountKey(companyId, plugin), { accountId: confirmed.accountId, atMs: clock.nowMs() })
    return confirmed
  }

  async function askAccount(companyId: string, plugin: ActivePlugin, precheck: Precheck): Promise<{ ok: true; accountId: string } | { ok: false; reason: string }> {
    const r = await connector.call(companyId, plugin, { endpoint: 'account_info' }, precheck)
    if (!r.ok) return { ok: false, reason: r.reason }
    const seen = wire.accountOf(r.body)
    if (!seen || !EXTERNAL_ID_RE.test(seen)) return { ok: false, reason: 'account-unreadable' }
    if (plugin.accountId === seen) return { ok: true, accountId: seen }
    if (plugin.accountId === null) {
      // The first bind is a write after the answer's await: the caller's right asked again first (`stillWrites`).
      const stop = stillWrites(precheck)
      if (stop) return { ok: false, reason: stop }
      const repo = companyData.forCompany(companyId).plugins
      const at = clock.now()
      // The connection and its account are the connector's (shared by every business plugin using it).
      if (repo.bindAccount(plugin.connectorId, plugin.connectionId, seen, { id: deps.ids.newId(), pluginId: plugin.connectorId, action: 'account', at, by: 'connector', change: JSON.stringify({ connectionId: plugin.connectionId, accountId: seen }) })) {
        return { ok: true, accountId: seen }
      }
      const again = repo.install(plugin.connectorId)
      return again?.accountId === seen && again.connectionId === plugin.connectionId ? { ok: true, accountId: seen } : { ok: false, reason: 'account-changed' }
    }
    return { ok: false, reason: 'account-changed' }
  }

  function receiptOf(plugin: ActivePlugin, accountId: string, object: string, externalId: string, updatedAt: string | null): ExternalReceipt {
    return {
      plugin: plugin.pluginId, pluginVersion: plugin.version, fingerprint: plugin.fingerprint, mappingVersion: plugin.mappingVersion,
      connectionId: plugin.connectionId, accountId, object, externalId, externalUpdatedAt: updatedAt, operationId: null, kind: 'observed',
    }
  }

  /** The fields the mapping reads of `object`, plus the last-modified property. */
  const propertiesOf = (plugin: ActivePlugin, object: string) =>
    [...new Set([...Object.values(plugin.mapping.objects[object]?.fields ?? {}).map(f => f.from), MODIFIED])]

  /**
   * Read before what the record already holds (a write went out while an import was reading, or the other way round):
   * an old reading, nothing to write or to decide by. Both are the outside system's own time of its last change.
   */
  function isOlder(companyId: string, plugin: ActivePlugin, accountId: string, object: string, item: { id: string; properties: ExternalProperties }): boolean {
    const known = companyData.forCompany(companyId).plugins.link(plugin.connectionId, accountId, object, item.id)?.externalUpdatedAt
    const read = item.properties[MODIFIED]
    return typeof read === 'string' && !!known && Date.parse(read) < Date.parse(known)
  }

  /**
   * A link a member's create wrote (its `create` entry says it) that the outside knows nothing of — it names no record for
   * it — stays while it is still the one written then: ACB does not link the two outside, so an import would empty it. What
   * the outside names replaces it as always.
   */
  function keepMadeLinks(companyId: string, recordId: string, links: Record<string, string[]>): Record<string, string[]> {
    const empty = Object.keys(links).filter(name => links[name].length === 0)
    if (empty.length === 0) return links
    const records = companyData.forCompany(companyId).records
    const now = records.linksFrom([recordId]).filter(l => empty.includes(l.name) && l.targetId !== null)
    if (now.length === 0) return links
    // Its create, or the entry of a create that found the object read in already (plugin-operation-sending.ts `settleCreated`).
    const made = records.ledger(recordId).filter(e => e.version === 1 || e.receipt?.operationId).flatMap(e => e.changes)
    const kept = now.filter(l => made.some(c => c.field === `links.${l.name}` && c.after === l.targetId))
    return { ...links, ...Object.fromEntries(kept.map(l => [l.name, [l.targetId as string]])) }
  }

  /**
   * Translate one outside object and hand it to the engine; remember the
   * link. Returns what happened, or null when it could not be applied. `leftOut`: told when that is only for now.
   */
  function applyOne(
    companyId: string, plugin: ActivePlugin, accountId: string, object: string,
    item: { id: string; properties: ExternalProperties }, links: Record<string, string[]>, report: ImportObjectReport | null, together: NoticesTogether | null, leftOut?: () => void,
  ): { recordId: string; created: boolean; changed: boolean } | null {
    const pkg = { manifest: plugin.manifest, types: plugin.types }
    const { values, problems } = externalToAcb(pkg, plugin.mapping, object, item.properties)
    if (report) for (const p of problems) report.problems[p] = (report.problems[p] ?? 0) + 1
    const { title, summary: _summary, ...fields } = values
    void _summary
    const repo = companyData.forCompany(companyId).plugins
    const existing = repo.link(plugin.connectionId, accountId, object, item.id)
    // An outside object another business plugin brought in through the same connector stays that plugin's record:
    // never rewritten with this plugin's type, mapping or ledger (plugins.md "Two roles").
    if (existing && existing.pluginId !== plugin.pluginId) {
      if (report) report.problems['ほかの業務の記録'] = (report.problems['ほかの業務の記録'] ?? 0) + 1
      return null
    }
    const updatedAt = typeof item.properties[MODIFIED] === 'string' ? item.properties[MODIFIED] as string : null
    // Never written over the newer one.
    if (existing && isOlder(companyId, plugin, accountId, object, item)) return { recordId: existing.recordId, created: false, changed: false }
    // One transaction: the audience is the one in force when the record is written (plugins.md "Who sees its records").
    const result = transactions.run(() => {
      const r = writer.apply(companyId, {
        recordId: existing?.recordId ?? null,
        type: plugin.manifest.objects[object].recordType as string,
        folder: plugin.mapping.objects[object]?.visibleToFolder ?? null,
        audience: pluginAudience(companyData.forCompany(companyId), plugin.pluginId),
        title: typeof title === 'string' ? title : null,
        fields: fields as Record<string, LedgerValue>,
        links: existing ? keepMadeLinks(companyId, existing.recordId, links) : links,
        action: `${plugin.pluginId}.import`,
        source: plugin.pluginId,
        receipt: receiptOf(plugin, accountId, object, item.id, updatedAt),
        ...(together ? { together } : {}),
      })
      if (!r.ok) return r
      repo.saveLink({
        pluginId: plugin.pluginId, connectionId: plugin.connectionId, accountId, object, externalId: item.id,
        recordId: r.recordId, externalUpdatedAt: updatedAt, seenAt: clock.now(),
      })
      return r
    })
    if (!result.ok) {
      if (result.reason === 'duplicate') leftOut?.()
      // The same deal and month as a record already here (the type's `unique`): this one is skipped, the run goes on.
      if (result.reason === 'duplicate' && report) report.problems[DUPLICATE_SKIPPED] = (report.problems[DUPLICATE_SKIPPED] ?? 0) + 1
      return null
    }
    return { recordId: result.recordId, created: result.created, changed: result.changed }
  }

  /**
   * Of `fields`, those whose value outside (`properties`, just read and handed to `applyOne`) the record does not hold, and
   * why: whoever changes one sees an older value, not the one they would replace. Not one the answer does not name.
   */
  function notHeld(companyId: string, plugin: ActivePlugin, object: string, recordId: string, properties: ExternalProperties, fields: readonly string[]): Map<string, WhyNotHeld> {
    const pkg = { manifest: plugin.manifest, types: plugin.types }
    const rules = plugin.mapping.objects[object]?.fields
    const out = new Map<string, WhyNotHeld>(unreadableFields(pkg, plugin.mapping, object, properties, fields)
      .map(f => [f, rules?.[f].values || rules?.[f].people ? 'no-word' : 'not-kept']))
    // A summary is not taken in (`applyOne`).
    const values = Object.entries(externalToAcb(pkg, plugin.mapping, object, properties).values).filter(([f]) => f !== 'summary' && fields.includes(f))
    for (const [f, why] of writer.notHeld(companyId, recordId, Object.fromEntries(values))) out.set(f, why)
    return out
  }

  /** The refusal to change `fields` over a value outside that the record does not hold (`notHeld`). */
  function overNotHeld(companyId: string, plugin: ActivePlugin, object: string, recordId: string, properties: ExternalProperties, fields: readonly string[]): Refusal | null {
    const not = notHeld(companyId, plugin, object, recordId, properties, fields)
    const why = [...not.values()][0]
    if (why === undefined) return null
    const type = plugin.types[plugin.manifest.objects[object]?.recordType ?? '']
    const labels = [...not].filter(([, w]) => w === why).map(([f]) => type?.fields[f]?.label ?? f)
    return refuse('conflict', outsideValueNotHeld(outsideName(plugin.manifest), labels, why), { code: 'OUTSIDE_VALUE_UNKNOWN', fields: [...not.keys()] })
  }

  /**
   * An import's write after awaiting the outside: the precheck's synchronous part asked again (the one place the import
   * asks it before `applyOne`; inventory-tested). Non-null: nothing is written.
   */
  function stillWrites(precheck: Precheck): string | null {
    return precheck.now?.() ?? null
  }

  /**
   * One outside object not in ACB yet, brought in as the import would (similar records before a create: a deal the
   * person is about to make again). Only as the object asked for; only in a pipeline the import takes (another pipeline
   * is another business). Not its `updated_within_days`: an old deal is still the one the person would duplicate.
   * Without its links: their records land in their own places, which the member may not read, and each costs a read
   * while the person waits; the next import links it. The caller decides that the member may read where the object
   * itself lands. Not brought in: `not-read` (it
   * could not be read now: the caller says the outside was not fully asked) or `not-taken` (it is not one ACB keeps).
   */
  async function bringIn(companyId: string, plugin: ActivePlugin, accountId: string, object: string, externalId: string, precheck: Precheck): Promise<{ recordId: string } | { left: 'not-read' | 'not-taken' }> {
    const rule = plugin.mapping.objects[object]
    if (!rule || !plugin.manifest.objects[object]?.endpoints.get || !EXTERNAL_ID_RE.test(externalId)) return { left: 'not-taken' }
    const pipelines = rule.import.pipelines
    const properties = [...new Set([...propertiesOf(plugin, object), ...(pipelines.length > 0 ? [wire.pipeline] : [])])]
    const got = await connector.call(companyId, plugin, { endpoint: 'get', object, id: externalId, query: wire.getQuery({ properties }) }, precheck)
    const full = got.ok ? objectOf(got.body) : null
    if (!full || full.id !== externalId) return { left: 'not-read' }
    if (pipelines.length > 0 && !pipelines.includes(String(full.properties[wire.pipeline] ?? ''))) return { left: 'not-taken' }
    if (stillWrites(precheck)) return { left: 'not-read' }
    const applied = applyOne(companyId, plugin, accountId, object, full, {}, null, null)
    return applied ? { recordId: applied.recordId } : { left: 'not-taken' }
  }

  /**
   * What an earlier read could not make a record of, asked for again by id (plugin-list-read.ts), as the import takes it:
   * in full, only in a pipeline it reads. Those that need not be asked for again. Ends where the outside cannot be read for now.
   */
  async function readLeftOut(
    companyId: string, plugin: ActivePlugin, accountId: string, object: string, ids: readonly string[], precheck: Precheck,
    deadline: number, cache: ReadCache, together: NoticesTogether,
  ): Promise<Set<string>> {
    const settled = new Set<string>()
    const rule = plugin.mapping.objects[object]
    const { pipelines } = rule.import
    const associations = Object.values(rule.links).map(l => l.fromAssociation)
    const query = wire.getQuery({ properties: [...new Set([...propertiesOf(plugin, object), ...(pipelines.length > 0 ? [wire.pipeline] : [])])], ...(associations.length > 0 ? { associations } : {}) })
    if (!plugin.manifest.objects[object]?.endpoints.get) return settled
    for (const id of ids) {
      if (clock.nowMs() > deadline) break
      const got = await connector.call(companyId, plugin, { endpoint: 'get', object, id, behind: true, query }, precheck)
      if (!got.ok && notForNow(got)) break
      const full = got.ok ? objectOf(got.body) : null
      // Gone, merged into another, or moved to a pipeline that is not this business's.
      if (isGone(got) || (full && (full.id !== id || (pipelines.length > 0 && !pipelines.includes(String(full.properties[wire.pipeline] ?? '')))))) { settled.add(id); continue }
      if (!full) continue
      const pass = newPass({ sinceMs: null, taken: () => false })
      const links = await linkedRecords(companyId, plugin, accountId, object, full.associations, precheck, cache, null, pass, together)
      if (pass.held !== null) break
      let left = false
      if (stillWrites(precheck)) break
      applyOne(companyId, plugin, accountId, object, full, links, null, together, () => { left = true })
      if (!left) settled.add(id)
    }
    return settled
  }

  /** Records for the associated objects of `item` (their own get, mapped like any object), by link name. */
  async function linkedRecords(
    companyId: string, plugin: ActivePlugin, accountId: string, object: string, associations: Record<string, string[]>,
    precheck: Precheck, cache: ReadCache, report: ImportObjectReport | null, pass: ObjectPass | null, together: NoticesTogether,
  ): Promise<Record<string, string[]>> {
    const repo = companyData.forCompany(companyId).plugins
    const type = plugin.types[plugin.manifest.objects[object].recordType as string]
    const out: Record<string, string[]> = {}
    for (const [linkName, rule] of Object.entries(plugin.mapping.objects[object]?.links ?? {})) {
      const link = type?.links[linkName]
      // A link to an interface names no type: it is never one object's record type. (Before 2026-12-13 it matched a type
      // that happened to share the interface's written name, so renaming the interface would have changed the import.)
      const target = link && !link.targetIsInterface ? link.target : undefined
      const targetObject = target === undefined ? undefined : Object.entries(plugin.manifest.objects).find(([, o]) => o.recordType === target)?.[0]
      if (!targetObject || !plugin.mapping.objects[targetObject] || !plugin.manifest.objects[targetObject].endpoints.get) continue
      const ids: string[] = []
      for (const externalId of (associations[rule.fromAssociation] ?? []).slice(0, 20)) {
        const key = `${targetObject}|${externalId}`
        if (!cache.linked.has(key)) {
          const r = await connector.call(companyId, plugin, { endpoint: 'get', object: targetObject, id: externalId, behind: pass?.changed != null, query: wire.getQuery({ properties: propertiesOf(plugin, targetObject) }) }, precheck)
          const item = r.ok ? objectOf(r.body) : null
          if (pass && !r.ok && notForNow(r)) pass.held = r.reason
          noteAccess(cache, targetObject, key, r)
          // Written only while the run may still write, asked after the answer's await (`stillWrites`), and only as the
          // object asked for: another one's answer (merged into it) would link this record to that one.
          const applied = item && item.id === externalId && stillWrites(precheck) === null ? applyOne(companyId, plugin, accountId, targetObject, item, {}, null, together)?.recordId ?? null : null
          // Not read now (refused, busy, another object answered): the record already brought in for that outside object
          // stays linked — replacing the links must not drop it. None yet: not linked, counted.
          const known = applied === null ? repo.link(plugin.connectionId, accountId, targetObject, externalId) : null
          const kept = known && known.pluginId === plugin.pluginId ? known.recordId : null
          if (applied === null && kept === null && report) report.problems[LINK_NOT_READ] = (report.problems[LINK_NOT_READ] ?? 0) + 1
          cache.linked.set(key, applied ?? kept)
        }
        const refused = cache.refused.get(key)
        if (pass && refused !== undefined) { pass.refused.set(targetObject, refused); pass.whole = false }
        const recordId = cache.linked.get(key)
        if (recordId) ids.push(recordId)
      }
      out[linkName] = ids
    }
    return out
  }

  /** A read refused for now (busy, down, not sent), not for good: what it would have brought is asked for again. */
  const notForNow = (r: ConnectorResult): boolean => !r.ok && (r.kind !== 'refused' || r.status === 401)
  /** The outside says the object is no more: nothing to come back for. Any other refusal may be the key's, and be lifted. */
  const isGone = (r: ConnectorResult): boolean => !r.ok && (r.status === 404 || r.status === 410)

  /** Which kinds of object this run could read, and which objects it was refused (`ObjectPass.refused`). */
  function noteAccess(cache: ReadCache, object: string, key: string, r: ConnectorResult): void {
    if (r.ok) cache.readable.add(object)
    else if (r.kind === 'refused' && !isGone(r)) cache.refused.set(key, r.reason)
  }

  /** An object pass over: what a kind of object refused all along held back is asked for again; one object kept to itself is not. */
  function heldByRefusal(pass: ObjectPass, cache: ReadCache): void {
    for (const [object, reason] of pass.refused) if (!cache.readable.has(object)) pass.held ??= reason
  }

  async function importObject(
    companyId: string, plugin: ActivePlugin, accountId: string, object: string, precheck: Precheck,
    deadline: number, cache: ReadCache, pass: ObjectPass, together: NoticesTogether,
  ): Promise<{ report: ImportObjectReport; stop: { status: ImportReport['status']; reason: string } | null }> {
    const rule = plugin.mapping.objects[object]
    const report: ImportObjectReport = { seen: 0, created: 0, updated: 0, unchanged: 0, truncated: false, problems: {} }
    const filters: WireFilter[] = []
    if (rule.import.pipelines.length > 0) filters.push({ property: wire.pipeline, is: 'one-of', values: rule.import.pipelines })
    const { changed } = pass
    const from = [
      ...(rule.import.updatedWithinDays !== null ? [clock.nowMs() - rule.import.updatedWithinDays * 86_400_000] : []),
      ...(changed && changed.sinceMs !== null ? [changed.sinceMs] : []),
    ]
    if (from.length > 0) filters.push({ property: MODIFIED, is: 'at-least', value: String(Math.max(...from)) })
    // Links to an interface are never in `rule.links` (`interfaceLinks`, plugin-mapping.ts): none asks for a get per record.
    const hasLinks = Object.keys(rule.links).length > 0
    let after: string | null = null
    for (;;) {
      if (clock.nowMs() > deadline) return { report, stop: { status: 'timed-out', reason: 'time-limit' } }
      const limit = Math.min(PAGE, rule.import.max - report.seen)
      const call: ConnectorCall = {
        endpoint: 'search', object, behind: changed !== null,
        body: wire.searchBody({ anyOf: filters.length > 0 ? [filters] : [], properties: propertiesOf(plugin, object), newestFirst: true, limit, after }),
      }
      const r: ConnectorResult = await connector.call(companyId, plugin, call, precheck)
      if (!r.ok) return { report, stop: { status: r.kind === 'not-sent' ? 'stopped' : 'failed', reason: r.reason } }
      const page = wire.searchPage(r.body)
      const results = page.items ?? []
      for (const raw of results) {
        const item = objectOf(raw)
        if (!item || !EXTERNAL_ID_RE.test(item.id)) { report.problems['取り込めない形の答え'] = (report.problems['取り込めない形の答え'] ?? 0) + 1; continue }
        const modified = typeof item.properties[MODIFIED] === 'string' ? item.properties[MODIFIED] as string : null
        // The search's own times, never a get's: what changes while its pages are read is newer than the first page, so
        // the mark stays before it and the next read finds it.
        const at = modified === null ? NaN : Date.parse(modified)
        if (!Number.isNaN(at)) {
          pass.newestMs = Math.max(pass.newestMs ?? at, at)
          pass.oldestMs = Math.min(pass.oldestMs ?? at, at)
        }
        if (changed?.taken(item.id, modified)) continue
        report.seen++
        let links: Record<string, string[]> = {}
        let read = item
        if (hasLinks) {
          // Associations come with a get of the object (search answers carry none).
          const got = await connector.call(companyId, plugin, {
            endpoint: 'get', object, id: item.id, behind: changed !== null,
            query: wire.getQuery({ properties: propertiesOf(plugin, object), associations: Object.values(rule.links).map(l => l.fromAssociation) }),
          }, precheck)
          noteAccess(cache, object, `${object}|${item.id}`, got)
          const refused = cache.refused.get(`${object}|${item.id}`)
          if (refused !== undefined) pass.refused.set(object, refused)
          const full = got.ok ? objectOf(got.body) : null
          if (!got.ok && got.kind === 'not-sent') return { report, stop: { status: 'stopped', reason: got.reason } }
          // Busy or down: the read of a list stops there (nobody waits for it); an import goes on and reports it.
          if (!got.ok && notForNow(got)) {
            if (changed) return { report, stop: { status: 'failed', reason: got.reason } }
            pass.held = got.reason
          }
          // Not read whole (a failure, or another object answered): not applied — with no links it would drop the record's
          // links, and the search's values are of another moment than the links.
          if (!full || full.id !== item.id) { report.problems[NOT_READ_WHOLE] = (report.problems[NOT_READ_WHOLE] ?? 0) + 1; continue }
          pass.whole = true
          links = await linkedRecords(companyId, plugin, accountId, object, full.associations, precheck, cache, report, pass, together)
          if (changed && pass.held !== null) return { report, stop: { status: 'failed', reason: pass.held } }
          // The values and the links of one moment: the get's.
          read = full
        }
        // The page was awaited (and each object's get): the run's right asked again before anything of it is written —
        // the person demoted, the plugin turned off or its connection renewed meanwhile → the run stops, nothing applied.
        let leftOut = false
        const stop = stillWrites(precheck)
        if (stop) return { report, stop: { status: 'stopped', reason: stop } }
        const done = applyOne(companyId, plugin, accountId, object, read, links, report, together, () => { leftOut = true })
        pass.took(item.id, modified, { whole: pass.whole, leftOut })
        if (!done) { report.problems['反映できませんでした'] = (report.problems['反映できませんでした'] ?? 0) + 1; continue }
        if (done.created) report.created++
        else if (done.changed) report.updated++
        else report.unchanged++
      }
      const next = page.next
      if (report.seen >= rule.import.max) {
        report.truncated = next !== null || (page.total !== null && page.total > report.seen)
        heldByRefusal(pass, cache)
        return { report, stop: null }
      }
      if (!next || results.length === 0) { heldByRefusal(pass, cache); return { report, stop: null } }
      after = next
    }
  }

  const pages = createPluginPages({ companyData, plugins })
  const lists = createListReads({
    companyData, clock, plugins, readsSome: deps.readsSome, keyStamp: deps.keyStamp, tellTogether: deps.tellTogether, running,
    steps: {
      precheckFor, verifyAccount, readLeftOut,
      async readObject(companyId, plugin, accountId, object, precheck, deadline, cache, pass, together) {
        const { report, stop } = await importObject(companyId, plugin, accountId, object, precheck, deadline, cache, pass, together)
        return { truncated: report.truncated, stopped: stop?.reason ?? null }
      },
    },
  })
  const service = {
    /** The outside service's own page of a record the plugin brought in (plugin-pages.ts); the caller checks the reading. */
    outsidePage: pages.outsidePage,
    /** A list opened (plugin-list-read.ts): what changed outside is read behind the answer. */
    listOnUse: lists.listOnUse,
    listRead: lists.listRead,
    /** POST /plugins/:pluginId/import — owner/admin: one run for this company. */
    async run(member: Member, pluginId: string): Promise<Outcome<ImportReport>> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', PLUGINS_FORBIDDEN)
      const companyId = member.companyId
      if (typeof pluginId !== 'string' || !companyData.forCompany(companyId).plugins.install(pluginId)) return refuse('not-found', PLUGIN_NOT_FOUND.error, { code: PLUGIN_NOT_FOUND.code })
      const active = await plugins.active(companyId, pluginId)
      if (!active.ok) return refuse('conflict', 'いまは取り込めません', { code: 'PLUGIN_NOT_ACTIVE', problem: active.problem })
      if (!companyData.forCompany(companyId).records.settings().enabled) return refuse('conflict', '記録の仕組みがオフのため、取り込めません', { code: 'RECORDS_DISABLED' })
      // A list's read under way (nobody pressed it) stops for the import; another import does not.
      await lists.giveWay(companyId, pluginId)
      if (running.has(companyId)) return refuse('conflict', 'この会社の取り込みが実行中です。終わってからもう一度お試しください', { code: 'IMPORT_RUNNING' })
      running.add(companyId)
      const startedAt = clock.now()
      const deadline = clock.nowMs() + IMPORT_TIME_LIMIT_MS
      const report: ImportReport = { status: 'complete', reason: null, objects: {}, startedAt, finishedAt: startedAt }
      try {
        const plugin = active.plugin
        const precheck = precheckFor(companyId, plugin, { userId: member.userId, needsFullAccess: true })
        const account = await verifyAccount(companyId, plugin, precheck)
        // The account was awaited: the run's right asked again before the types are stored (`stillWrites`).
        const stop = account.ok ? stillWrites(precheck) : null
        if (!account.ok) {
          report.status = account.reason === 'account-changed' ? 'failed' : 'stopped'
          report.reason = account.reason
        } else if (stop) {
          report.status = 'stopped'
          report.reason = stop
        } else {
          // One transaction: a version whose new `unique` finds records sharing it stores nothing, and nothing is brought in.
          const stored = refusingUniqueOverlap(() => transactions.run(() => storeBusinessTypes(companyData, companyId, plugin.pluginId, plugin.types, startedAt, type => deps.retiredType?.(companyId, type) ?? false)))
          if (!Array.isArray(stored)) {
            report.status = 'stopped'
            report.reason = 'unique-overlap'
          } else {
            const cache = newReadCache()
            await deps.tellTogether(companyId, async together => {
              for (const object of Object.keys(plugin.mapping.objects)) {
                if (!plugin.manifest.objects[object]?.endpoints.search) continue
                const pass = lists.passOver(companyId, plugin, object, null)
                const { report: r, stop } = await importObject(companyId, plugin, account.accountId, object, precheck, deadline, cache, pass, together)
                report.objects[object] = r
                if (stop) { report.status = stop.status; report.reason = stop.reason; break }
                // The lists go on from here (plugin-list-read.ts).
                lists.moveMark(companyId, plugin, account.accountId, object, pass, r.truncated, Date.parse(startedAt))
                if (r.truncated) report.status = 'truncated'
              }
            })
          }
        }
      } finally {
        running.delete(companyId)
        report.finishedAt = clock.now()
        companyData.forCompany(companyId).plugins.addHistory({
          id: deps.ids.newId(), pluginId, action: 'import', at: report.finishedAt, by: member.userId, change: JSON.stringify(report),
        })
      }
      if (report.reason === 'account-changed') {
        return refuse('conflict', plugins.outsideWordsFor(companyId, pluginId).accountChangedImport, { code: 'ACCOUNT_CHANGED', report })
      }
      return ok(report)
    },

    /**
     * Bring one record up to date from the outside system (before a write, and
     * when the AI reads it, P6). Only a record the member may read; nothing is
     * asked outside for any other (review §5.1: no read by outside id).
     */
    async refreshRecord(member: Member, pluginId: string, recordId: string, precheck?: () => Promise<string | null>, actor?: { held?: () => boolean }, onUse = false): Promise<Outcome<{ recordId: string; version: number; changed: boolean; accountId: string; external: { object: string; externalId: string; properties: ExternalProperties } }>> {
      const handle = companyData.forCompany(member.companyId)
      const row = RECORD_ID_RE.test(recordId) ? handle.records.byIds([recordId])[0] : undefined
      const readable = row && row.removedAt === null && recordReader(member, handle.scopes.listWithRules()).record(row)
      if (!readable) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      const active = await plugins.active(member.companyId, pluginId)
      if (!active.ok) return refuse('conflict', plugins.outsideWordsFor(member.companyId, pluginId).notConnected, { code: 'PLUGIN_NOT_ACTIVE', problem: active.problem })
      const plugin = active.plugin
      const words = outsideWords(outsideName(plugin.manifest))
      const link = handle.plugins.linkOfRecord(recordId)
      if (!link || link.pluginId !== pluginId || link.connectionId !== plugin.connectionId) {
        return refuse('conflict', 'この記録は、いまの接続から取り込んだものではありません', { code: 'NOT_LINKED' })
      }
      // Access may be taken away while the outside system answers (second authorization review #3): the record is read
      // again, by the one read rule, before each request leaves and before anything is answered.
      // The AI's token too, when an AI asked (`actorGone`; Codex follow-up round 3).
      const readsNow = () => !actorGone(actor) && readsRecordNow(handle, member, recordId, deps.roleOf)
      const base = precheck ?? precheckFor(member.companyId, plugin, { userId: member.userId, needsFullAccess: false })
      const check = withNow(base, () => (base as Precheck).now?.() ?? (readsNow() ? null : 'not-allowed'))
      const account = await verifyAccount(member.companyId, plugin, check, onUse)
      if (!readsNow()) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      if (!account.ok) return refuse('conflict', words.accountNotConfirmed, { code: account.reason === 'account-changed' ? 'ACCOUNT_CHANGED' : 'NOT_CONFIRMED', reason: account.reason })
      if (account.accountId !== link.accountId) return refuse('conflict', words.recordOfOtherAccount, { code: 'ACCOUNT_CHANGED' })
      const r = await connector.call(member.companyId, plugin, { endpoint: 'get', object: link.object, id: link.externalId, query: wire.getQuery({ properties: propertiesOf(plugin, link.object) }) }, check)
      // Gone while it was asked: the ordinary missing-record answer, nothing of the outside answer (the import keeps it up to date anyway).
      if (!readsNow()) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      const item = r.ok ? objectOf(r.body) : null
      if (!item) return refuse('unavailable', words.unreadable, { code: 'OUTSIDE_UNAVAILABLE', reason: r.ok ? 'unreadable-answer' : r.reason })
      // The outside system answered another object than this record's (merged into it there, or a wrong answer): nothing
      // of it is brought in here — `applyOne` goes by the answer's id, so it would write that object's record (or make a
      // new one) and answer success for this one. As every read before a write (plugin-operation-sending.ts `readOutside`).
      if (item.id !== link.externalId) return refuse('unavailable', words.unreadable, { code: 'OUTSIDE_UNAVAILABLE', reason: 'other-object' })
      if (stillWrites(check)) return refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
      const applied = applyOne(member.companyId, plugin, account.accountId, link.object, item, {}, null, null)
      if (!applied) return refuse('conflict', '記録に反映できませんでした', { code: 'NOT_APPLIED' })
      const version = handle.records.states([recordId])[0]?.version ?? 0
      return ok({ recordId, version, changed: applied.changed, accountId: account.accountId, external: { object: link.object, externalId: link.externalId, properties: item.properties } })
    },

    /**
     * Read one record again from the outside system because someone uses it (owner decision 2026-12-24): a person
     * opening it, the AI reading it to start work. Not when it was read (or the outside could not be read) within
     * FRESH_ON_USE_MS; two uses at once share one read. Everything `refreshRecord` asks holds: a member who may not read
     * the record, or is not in the connector's read scope, causes no outside call. `waitMs`: wait for the read at most
     * that long, then answer with what the record holds. Answers when the record was last read from outside (null: it
     * is not from an outside system), for its reader only (callers answer it with the record).
     */
    async refreshOnUse(member: Member, recordId: string, opts: { waitMs?: number; actor?: { held?: () => boolean } } = {}): Promise<{ readAt: string | null }> {
      const handle = companyData.forCompany(member.companyId)
      const link = RECORD_ID_RE.test(recordId) && readsRecordNow(handle, member, recordId, deps.roleOf) ? handle.plugins.linkOfRecord(recordId) : null
      if (!link) return { readAt: null }
      const key = `${member.companyId}|${recordId}`
      let reading = onUseReads.get(key)
      if (!reading) {
        const last = Math.max(Date.parse(link.seenAt) || 0, onUseAsked.get(key) ?? 0)
        if (clock.nowMs() - last < FRESH_ON_USE_MS) return { readAt: link.seenAt }
        reading = (async () => {
          try {
            const r = await service.refreshRecord(member, link.pluginId, recordId, undefined, opts.actor, true)
            // The outside answered, or could not be read: either way not asked again within the window. A refusal
            // about this member (not allowed, not linked) holds nothing back for another one.
            if (r.ok || r.kind === 'unavailable') rememberAsked(key)
            if (!r.ok && r.kind === 'unavailable') logWarn('plugins', 'reading a record on use failed', { company: logId(member.companyId), kind: logCode(UNREADABLE_ON_USE) })
          } catch {
            rememberAsked(key)
          } finally {
            onUseReads.delete(key)
          }
        })()
        onUseReads.set(key, reading)
      }
      if (opts.waitMs !== undefined && opts.waitMs > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([reading, new Promise<void>(resolve => { timer = setTimeout(resolve, opts.waitMs) })])
        clearTimeout(timer)
      }
      return { readAt: handle.plugins.linkOfRecord(recordId)?.seenAt ?? link.seenAt }
    },

    /**
     * The contacts of a deal the member may read (outbound mail's verified
     * recipients, outbound-mail.md): read fresh from the outside system on every
     * call — the deal with its contacts' association, then each contact's
     * `get` (both as the wire names them: `ConnectorWire.contacts`). Only for
     * a record the member may read, imported through the current connection,
     * by a member in the connection's read scope, and only when the package
     * declares a `contact` object with `get`. Nothing is stored.
     */
    async recordContacts(member: Member, recordId: string): Promise<{ ok: true; contacts: Array<{ externalId: string; email: string | null; name: string | null }>; still: () => boolean } | { ok: false; reason: string }> {
      const handle = companyData.forCompany(member.companyId)
      const row = RECORD_ID_RE.test(recordId) ? handle.records.byIds([recordId])[0] : undefined
      const readable = row && row.removedAt === null && recordReader(member, handle.scopes.listWithRules()).record(row)
      if (!readable) return { ok: false, reason: 'not-found' }
      const link = handle.plugins.linkOfRecord(recordId)
      if (!link) return { ok: false, reason: 'not-linked' }
      const active = await plugins.active(member.companyId, link.pluginId)
      if (!active.ok) return { ok: false, reason: active.problem }
      const plugin = active.plugin
      if (link.connectionId !== plugin.connectionId) return { ok: false, reason: 'not-linked' }
      if (!plugins.readAllowed(member.companyId, member.userId, plugin.connectorId)) return { ok: false, reason: 'read-not-allowed' }
      if (!plugin.manifest.objects[CONTACT_OBJECT]?.endpoints.get) return { ok: false, reason: 'contacts-not-declared' }
      const base = precheckFor(member.companyId, plugin, { userId: member.userId, needsFullAccess: false })
      // Both rights are asked before every request and before answering (Codex round 2): the connector's read and the record.
      // The plugin and its connector still on, as prepared, on this connection (`installsAsPrepared`): a source turned off
      // while another one was read offers nothing (authorization review follow-up round 3).
      const mayStill = () => installsAsPrepared(handle.plugins, plugin) === null
        && plugins.readAllowed(member.companyId, member.userId, plugin.connectorId) && readsRecordNow(handle, member, recordId, deps.roleOf)
      const check = withNow(base, () => base.now?.() ?? (mayStill() ? null : 'not-allowed'))
      const account = await verifyAccount(member.companyId, plugin, check)
      if (!account.ok) return { ok: false, reason: account.reason }
      if (account.accountId !== link.accountId) return { ok: false, reason: 'account-changed' }
      const deal = await connector.call(member.companyId, plugin, { endpoint: 'get', object: link.object, id: link.externalId, query: wire.getQuery({ properties: wire.idOnly, associations: wire.contacts.association }) }, check)
      const item = deal.ok ? objectOf(deal.body) : null
      if (!item) return { ok: false, reason: deal.ok ? 'unreadable-answer' : deal.reason }
      // Only the answer about this record's object (a merged one answers another): its contacts are offered as checked
      // recipients, so another deal's never are. The same for each contact.
      if (item.id !== link.externalId) return { ok: false, reason: 'other-object' }
      const contacts: Array<{ externalId: string; email: string | null; name: string | null }> = []
      for (const externalId of (item.associations[wire.contacts.association] ?? []).slice(0, MAX_CONTACTS)) {
        const r = await connector.call(member.companyId, plugin, { endpoint: 'get', object: CONTACT_OBJECT, id: externalId, query: wire.getQuery({ properties: [...wire.contacts.properties] }) }, check)
        const c = r.ok ? objectOf(r.body) : null
        if (!c) return { ok: false, reason: r.ok ? 'unreadable-answer' : r.reason }
        if (c.id !== externalId) return { ok: false, reason: 'other-object' }
        contacts.push({ externalId, ...wire.contactOf(c.properties) })
      }
      // Read from the outside system for a reader of before: handed out only while the record is still theirs to read.
      if (!mayStill()) return { ok: false, reason: 'not-found' }
      // `still`: the same right, for a caller that awaits something else before answering (outbound mail's sources).
      return { ok: true, contacts, still: mayStill }
    },

    /** The display names of the company's connectors that can provide a record's contacts (`plugins.contactProviders`). */
    contactProviders(companyId: string): string[] {
      return plugins.contactProviders(companyId)
    },

    /** POST /plugins/:pluginId/connection/renew — owner/admin, a connector: the outside account changed on purpose; a new connection. */
    renewConnection(member: Member, pluginId: string): Outcome<{ connectionId: string }> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', PLUGINS_FORBIDDEN)
      const repo = companyData.forCompany(member.companyId).plugins
      const install = typeof pluginId === 'string' ? repo.install(pluginId) : null
      if (!install) return refuse('not-found', PLUGIN_NOT_FOUND.error, { code: PLUGIN_NOT_FOUND.code })
      // The connection is the connector's (a business plugin has none of its own).
      if (install.service === '') return plugins.notAConnector(member.companyId, pluginId)
      const connectionId = deps.ids.newId()
      const at = clock.now()
      repo.renewConnection(pluginId, connectionId, at, member.userId, {
        id: deps.ids.newId(), pluginId, action: 'connection', at, by: member.userId,
        change: JSON.stringify({ before: { connectionId: install.connectionId, accountId: install.accountId }, after: { connectionId } }),
      })
      return ok({ connectionId })
    },

    /** For P6: the account check and the precheck builder. */
    verifyAccount,
    precheckFor,
    applyOne,
    notHeld,
    overNotHeld,
    isOlder,
    propertiesOf,
    bringIn,
  }
  return service
}

export type PluginImportService = ReturnType<typeof createPluginImportService>
