// これを外すと起きる事故：届いたか分からない書き込みの上に次を送り、遅れて届いた古い値が外の新しい値を消す（#1405）
/**
 * Sending a typed operation and settling it (plugins.md "Typed operations",
 * "Creates"): one PATCH / POST / DELETE for an operation row already written
 * as pending, then `applied` (with the ledger entry), `failed`, or
 * `sent-unknown` — and the reads that compare the outside state with the
 * stored evidence afterwards (reconcile). **A write is never re-sent**: a lost
 * update is read back (`observed` when the intended values are there), a lost
 * create is looked up by its correlation value, a lost archive by its `get`.
 */
import { mayHaveLeft, sendOutcomeOf, unsettledWrite } from '../../../shared/core/send-outcome'
import { externalToAcb, moneyPropertiesNotWholeYen, type AcbValue, type ExternalProperties, type PluginOperation } from '../../../shared/core/plugins'
import type { LedgerValue } from '../../../shared/core/record-ledger'
import type { PluginOperationRow } from '../../ports/plugins'
import type { Member } from '../access'
import type { Outcome, Refusal } from '../outcome'
import { EXTERNAL_ID_RE, installsAsPrepared, withNow, type Precheck } from './plugin-connector'
import type { OperationChecks, OperationWrite } from '../plugin-operation-checks'
import {
  CREATE_SEARCH_DELAY_MS, LATE_ARRIVAL_MS, accountRefused, conflict, markUndone, rawOf, same, stripTitle,
  type OperationActor, type PluginOperationDeps, type RunAnswer,
} from './plugin-operation-common'
import { actorOf, receiptFor, type OperationRecords } from './plugin-operation-records'
import { pluginAudience } from './plugin-audience'
import type { ActivePlugin } from './plugins'
import type { ExternalRecordWriter } from '../record-engine'

const RULES_UNMET = 'rules-unmet'

/**
 * A send known not to have left (`failed`: stopped by the type's rules right before it left, or by anything else) whose
 * rules are not met now: their refusal, so an approved request stays pending until the fields are there. Null otherwise.
 */
export function refusedByRules(settled: Pick<PluginOperationRow, 'state'>, unmet: () => Refusal | null): Refusal | null {
  return settled.state === 'failed' ? unmet() : null
}

/** The links a new record is written with, asked right as it is written (services/create-join.ts). */
export type NewLinks = () => Record<string, string[]>

export function createOperationSending(
  deps: Pick<PluginOperationDeps, 'companyData' | 'transactions' | 'clock' | 'plugins' | 'connector' | 'writer' | 'importer' | 'wire'>
    & Pick<OperationChecks, 'valuesOf' | 'unmetRules'> & Pick<OperationRecords, 'newRow' | 'answerFor'>,
) {
  const { companyData, transactions, clock, plugins, connector, writer, importer, wire } = deps

  /** GET the outside object's properties the mapping reads (and those written). An older reading than ACB's is none. */
  async function readOutside(companyId: string, plugin: ActivePlugin, accountId: string, object: string, externalId: string, extra: string[], precheck: () => Promise<string | null>) {
    const properties = [...new Set([...importer.propertiesOf(plugin, object), ...extra])]
    const r = await connector.call(companyId, plugin, { endpoint: 'get', object, id: externalId, query: wire.getQuery({ properties }) }, precheck)
    const item = r.ok ? wire.objectOf(r.body) : null
    if (!item || item.id !== externalId || importer.isOlder(companyId, plugin, accountId, object, item)) return null
    return { id: externalId, properties: item.properties }
  }

  /**
   * Money leaves ACB as whole yen only (#1268): the one check every send passes, on exactly what would be sent. A value
   * that is not is never sent; the row fails (`not-whole-yen`), known not applied.
   */
  function notWholeYen(companyId: string, plugin: ActivePlugin, op: PluginOperationRow, written: Record<string, string>): boolean {
    if (moneyPropertiesNotWholeYen({ manifest: plugin.manifest, types: plugin.types }, plugin.mapping, op.object, written).length === 0) return false
    companyData.forCompany(companyId).plugins.updateOperation(op.id, { state: 'failed', reason: 'not-whole-yen' }, clock.now())
    return true
  }

  /**
   * `precheck` with the type's rules asked last, right before the request leaves: its own synchronous part first, then
   * the installs compared with the plugin the send was prepared on (`installsAsPrepared`), then the rules.
   */
  function rulesNow(companyId: string, plugin: ActivePlugin, precheck: Precheck, unmet: () => Refusal | null): Precheck {
    return withNow(precheck, () => precheck.now?.()
      ?? installsAsPrepared(companyData.forCompany(companyId).plugins, plugin)
      ?? (unmet() ? RULES_UNMET : null))
  }

  // ── updates ──

  /**
   * Send one PATCH for an operation row already recorded as pending, and
   * settle it: applied (with the ledger entry), sent-unknown / observed, or
   * failed. Never re-sent. `unmet` (the type's rules asked about this write) is asked once more right before it leaves:
   * the record may have changed while the connector waited (`RULES_UNMET`, nothing sent; `refusedByRules` says it).
   */
  async function sendAndSettle(
    member: Member, actor: OperationActor, plugin: ActivePlugin, op: PluginOperationRow, acbFields: Record<string, AcbValue>,
    precheck: Precheck, unmet: () => Refusal | null, ledger: { action: string; note: string; decision: boolean; decisionReason?: string; restsOn?: () => { actor: Member; meetingId: string } | null },
  ): Promise<PluginOperationRow> {
    const repo = companyData.forCompany(member.companyId).plugins
    const written = JSON.parse(op.written) as Record<string, string>
    const externalId = op.externalId as string
    const recordId = op.recordId as string
    if (notWholeYen(member.companyId, plugin, op, written)) return repo.operation(op.id)!
    const r = await connector.call(member.companyId, plugin, { endpoint: 'update', object: op.object, id: externalId, body: wire.updateBody(written) },
      rulesNow(member.companyId, plugin, precheck, unmet))
    const at = () => clock.now()
    if (!r.ok) {
      // A 5xx may have been applied: as unknown as a lost answer. A 429 / 4xx / nothing sent: known not applied.
      if (mayHaveLeft(sendOutcomeOf(r))) {
        repo.updateOperation(op.id, { state: 'sent-unknown', reason: r.reason }, at())
        return reconcileUpdate(member.companyId, plugin, repo.operation(op.id)!)
      }
      repo.updateOperation(op.id, { state: 'failed', reason: r.reason }, at())
      return repo.operation(op.id)!
    }
    repo.updateOperation(op.id, { state: 'external-ok' }, at())
    // ACB's confirmed write: its own entry, with the values it wrote.
    const current = deps.valuesOf(member.companyId, recordId)
    const applied = writer.apply(member.companyId, {
      recordId, type: plugin.manifest.objects[op.object].recordType as string, folder: null, title: null,
      audience: pluginAudience(companyData.forCompany(member.companyId), plugin.pluginId),
      fields: acbFields as Record<string, LedgerValue>, links: {}, action: ledger.action, source: plugin.pluginId, note: ledger.note, decision: ledger.decision, ...(ledger.decisionReason !== undefined ? { decisionReason: ledger.decisionReason } : {}),
      // The meeting it rests on, with the member as they are now (the write was awaited); the writer judges it.
      ...(ledger.decision && ledger.restsOn ? { restsOn: ledger.restsOn() ?? undefined } : {}),
      expectedVersion: current.version,
      actor: { ...actorOf(op, actor.kind === 'human' ? actor.proposedBy ?? null : null), source: actor.kind === 'ai' ? actor.source ?? null : null, via: actor.kind === 'human' ? actor.via ?? null : null },
      receipt: receiptFor(plugin, op, externalId, wire.updatedAtOf(r.body)),
    })
    // Not copied into ACB's record (the records turned off, the record gone meanwhile): said as it is, never as done.
    repo.updateOperation(op.id, applied.ok ? { state: 'applied', recordVersion: applied.version, reason: null } : { state: 'external-ok', reason: notCopied(applied.reason) }, at())
    // The record holds what the outside has since this write: an import that read it before is older (`isOlder`).
    const link = applied.ok ? repo.link(op.connectionId, op.accountId, op.object, externalId) : null
    const writtenAt = wire.updatedAtOf(r.body)
    if (link && writtenAt && !(Date.parse(writtenAt) <= Date.parse(link.externalUpdatedAt ?? ''))) repo.saveLink({ ...link, externalUpdatedAt: writtenAt, seenAt: at() })
    // Read back after writing: anything else changed meanwhile arrives as an observed change.
    const back = await readOutside(member.companyId, plugin, op.accountId, op.object, externalId, Object.keys(written), async () => null)
    return back ? settleRead(member.companyId, plugin, repo.operation(op.id)!, back) : repo.operation(op.id)!
  }

  /** The same values outside: as written there, or as ACB reads them (a date sent as a day comes back with a time). */
  function sameOutside(plugin: ActivePlugin, object: string, a: Record<string, string>, b: Record<string, string>): boolean {
    if (same(a, b)) return true
    const read = (props: Record<string, string>) => externalToAcb({ manifest: plugin.manifest, types: plugin.types }, plugin.mapping, object, props)
    return Object.keys(a).every(p => {
      if (a[p] === b[p]) return true
      const [x, y] = [read({ [p]: a[p] }), read({ [p]: b[p] })]
      return Object.keys(x.values).length > 0 && x.problems.length + y.problems.length === 0 && JSON.stringify(x.values) === JSON.stringify(y.values)
    })
  }

  /**
   * What was just read of the outside object, brought into ACB's record, and what it says of an update not settled yet
   * (review §5.6). Accepted by the outside system but not copied (`external-ok`) → `applied` once the record holds it;
   * changed outside again since, it stays as it is (never said to be in ACB). It did arrive: it holds nothing up.
   * Unknown, or never answered because the server stopped (`pending`), by what the outside holds now:
   * - the values asked for → `observed` (not ACB's confirmed success: someone else may have written them; not undoable);
   * - the values of before, or others (someone wrote there meanwhile) → still unknown (it may still arrive over them);
   *   `LATE_ARRIVAL_MS` after it was sent it no longer holds up the next write, which starts from what is there then.
   * A value the answer did not hold says nothing of the write. Never re-sends. Nothing in between awaits.
   */
  function settleRead(companyId: string, plugin: ActivePlugin, op: PluginOperationRow, outside: { id: string; properties: ExternalProperties }): PluginOperationRow {
    const repo = companyData.forCompany(companyId).plugins
    const copied = importer.applyOne(companyId, plugin, op.accountId, op.object, outside, {}, null, null) !== null
    const standing = unsettledWrite(op.state)
    if (standing === null) return op
    const written = JSON.parse(op.written) as Record<string, string>
    const previous = JSON.parse(op.previous) as Record<string, string>
    const now = rawOf(outside.properties, Object.keys(written))
    const unread = Object.keys(written).some(p => outside.properties[p] === undefined && previous[p] !== '')
    const there = !unread && sameOutside(plugin, op.object, written, now)
    if (standing === 'accepted') {
      if (copied && there) {
        repo.updateOperation(op.id, { state: 'applied' }, clock.now())
        markUndone(repo, op, clock.now())
      } else repo.releaseOperation(op.id)
    } else if (!unread) {
      if (there) {
        repo.updateOperation(op.id, copied ? { state: 'observed', reason: 'observed-actor-unknown' } : { state: 'sent-unknown', reason: 'ledger-not-written' }, clock.now())
      } else {
        // Another value outside (someone wrote there) is no proof the write will not still arrive over it: unknown, and
        // it holds up the next write as long as the values of before do.
        repo.updateOperation(op.id, { state: 'sent-unknown', reason: sameOutside(plugin, op.object, previous, now) ? 'not-observed' : 'other-value-observed' }, clock.now())
        if (clock.nowMs() - Date.parse(op.createdAt) >= LATE_ARRIVAL_MS) repo.releaseOperation(op.id)
      }
    }
    return repo.operation(op.id)!
  }

  /**
   * The outside object read right before a write, with an update still open on it settled by what was read
   * (`settleRead`). `settle` answers the refusal
   * when that update may still arrive (the write must not be sent), else null. Null for the whole: could not be read.
   * Called inside the object's serialiser: a row still `pending` here is not on its way, its server stopped.
   */
  async function readBeforeWrite(companyId: string, plugin: ActivePlugin, accountId: string, object: string, externalId: string, extra: string[], precheck: () => Promise<string | null>) {
    const repo = companyData.forCompany(companyId).plugins
    const open = repo.openOperation(plugin.connectionId, object, externalId)
    const outside = await readOutside(companyId, plugin, accountId, object, externalId, [...extra, ...(open ? Object.keys(JSON.parse(open.written) as object) : [])], precheck)
    if (!outside) return null
    const settle = () => {
      if (open) settleRead(companyId, plugin, open, outside)
      return writeUnsettled(companyId, plugin, object, externalId)
    }
    return { ...outside, settle }
  }

  /**
   * The refusal while an earlier write to the same object is still open (null: none is), saying when to try again:
   * nothing was sent. Also when the outside could not be read meanwhile — a failed reading settles nothing.
   */
  function writeUnsettled(companyId: string, plugin: ActivePlugin, object: string, externalId: string) {
    const open = companyData.forCompany(companyId).plugins.openOperation(plugin.connectionId, object, externalId)
    if (!open) return null
    const left = Math.ceil((Date.parse(open.createdAt) + LATE_ARRIVAL_MS - clock.nowMs()) / 60_000)
    const when = left > 0 ? `あと${left}分ほどたってから、もう一度お試しください` : '少したってから、もう一度お試しください'
    return conflict(`${plugins.outsideWordsFor(companyId, plugin.pluginId).writeUnsettled}。${when}`, 'WRITE_UNSETTLED')
  }

  /** Compare the outside state with an update's evidence now (`settleRead`). Never re-sends. */
  async function reconcileUpdate(companyId: string, plugin: ActivePlugin, op: PluginOperationRow): Promise<PluginOperationRow> {
    const written = JSON.parse(op.written) as Record<string, string>
    // Only a read, to collect facts: the stops are for new writes, not for this (review §6.5).
    const back = await readOutside(companyId, plugin, op.accountId, op.object, op.externalId as string, Object.keys(written), async () => null)
    if (!back) return op
    return settleRead(companyId, plugin, op, back)
  }

  // ── creates ──

  /**
   * After the outside system made the object (its id known — from the answer,
   * or found by the correlation value): a create of a record becomes a record
   * (the engine's external entry: server only, no file, linked like an
   * import); a create attached to a record gets an entry on that record's
   * ledger (no field changes; the receipt names the new object).
   */
  function settleCreated(companyId: string, plugin: ActivePlugin, op: PluginOperationRow, externalId: string, how: { note?: string; decision?: boolean; decisionReason?: string; reason?: string | null; proposedBy?: 'ai' | null; newLinks?: NewLinks } = {}): PluginOperationRow {
    const repo = companyData.forCompany(companyId).plugins
    if (op.externalId === null) repo.updateOperation(op.id, { externalId, state: 'external-ok' }, clock.now())
    const declared = plugin.manifest.operations[op.operation]
    const asked = JSON.parse(op.fields) as Record<string, AcbValue>
    const written = JSON.parse(op.written) as Record<string, string>
    const label = declared?.label ?? op.operation
    const title = typeof asked.title === 'string' ? asked.title : ''
    const summary = `${label}：「${title}」${typeof asked.at === 'string' ? `（${asked.at}）` : ''}`
    const common = {
      audience: pluginAudience(companyData.forCompany(companyId), plugin.pluginId),
      links: {}, action: `${plugin.pluginId}.${op.operation}`, source: plugin.pluginId, note: how.note ?? summary, decision: how.decision === true, ...(how.decisionReason !== undefined ? { decisionReason: how.decisionReason } : {}),
      actor: actorOf(op, how.proposedBy ?? null), receipt: receiptFor(plugin, op, externalId, null),
    }
    let applied: ReturnType<ExternalRecordWriter['apply']>
    if (declared?.createsRecord) {
      const fields = stripTitle(externalToAcb({ manifest: plugin.manifest, types: plugin.types }, plugin.mapping, op.object, written).values)
      // One transaction: the record in the audience in force now, its link, and the operation naming it.
      applied = transactions.run(() => {
        // A read of a list or an import may have brought the new object in before its create's answer came: that record is
        // this one, never a second. Its values were read outside after the create: newer than what was sent, so they stay.
        const link = repo.link(op.connectionId, op.accountId, op.object, externalId)
        const known = link?.pluginId === plugin.pluginId ? link.recordId : null
        const made = writer.apply(companyId, {
          ...common, recordId: known, entryWithoutChanges: true, type: plugin.manifest.objects[op.object].recordType as string,
          folder: plugin.mapping.objects[op.object]?.visibleToFolder ?? null,
          title: known === null ? title : null, fields: known === null ? fields as Record<string, LedgerValue> : {},
          links: how.newLinks?.() ?? {},
        })
        if (made.ok) {
          if (known === null) repo.saveLink({
            pluginId: plugin.pluginId, connectionId: op.connectionId, accountId: op.accountId, object: op.object, externalId,
            recordId: made.recordId, externalUpdatedAt: null, seenAt: clock.now(),
          })
          repo.updateOperation(op.id, { recordId: made.recordId }, clock.now())
        }
        return made
      })
    } else {
      const target = declared?.attachTo ? plugin.manifest.objects[declared.attachTo]?.recordType : null
      applied = op.recordId && target
        ? writer.apply(companyId, { ...common, recordId: op.recordId, type: target, folder: null, title: null, fields: {}, entryWithoutChanges: true })
        : { ok: false, reason: 'not-found' }
    }
    repo.updateOperation(op.id, {
      state: 'applied', recordVersion: applied.ok ? applied.version : null, reason: applied.ok ? how.reason ?? null : notCopied(applied.reason),
    }, clock.now())
    return repo.operation(op.id)!
  }

  /**
   * Why what the outside took was not copied into ACB: a record already holding the same values in one of its type's
   * `unique` keys (made while the outside was asked) is said as such, for the admin to tie the two by hand.
   */
  function notCopied(reason: string): string {
    return reason === 'duplicate' ? 'duplicate-not-copied' : 'ledger-not-written'
  }

  /**
   * Send one create for an operation row already recorded as pending (its
   * correlation value inside), and settle it. Never re-sent: a lost answer
   * or a 5xx is looked up by the correlation value, at once when the object
   * can be read by it, else by search after `CREATE_SEARCH_DELAY_MS`.
   */
  async function sendCreate(
    companyId: string, plugin: ActivePlugin, op: PluginOperationRow, attachTo: string | null, precheck: () => Promise<string | null>,
    how: { note?: string; decision?: boolean; decisionReason?: string; proposedBy?: 'ai' | null; newLinks?: NewLinks },
  ): Promise<PluginOperationRow> {
    const repo = companyData.forCompany(companyId).plugins
    const declared = plugin.manifest.operations[op.operation]
    const written = JSON.parse(op.written) as Record<string, string>
    if (notWholeYen(companyId, plugin, op, written)) return repo.operation(op.id)!
    const body = wire.createBody(written,
      attachTo && declared?.associationType ? { id: attachTo, associationType: declared.associationType } : null)
    const r = await connector.call(companyId, plugin, { endpoint: 'create', object: op.object, body }, precheck)
    if (!r.ok) {
      if (mayHaveLeft(sendOutcomeOf(r))) {
        repo.updateOperation(op.id, { state: 'sent-unknown', reason: r.reason }, clock.now())
        return reconcileCreate(companyId, plugin, repo.operation(op.id)!, how.newLinks)
      }
      repo.updateOperation(op.id, { state: 'failed', reason: r.reason }, clock.now())
      return repo.operation(op.id)!
    }
    const answered = wire.idOf(r.body)
    const id = answered !== null && EXTERNAL_ID_RE.test(answered) ? answered : null
    if (!id) {
      repo.updateOperation(op.id, { state: 'sent-unknown', reason: 'unreadable-answer' }, clock.now())
      return reconcileCreate(companyId, plugin, repo.operation(op.id)!, how.newLinks)
    }
    return settleCreated(companyId, plugin, op, id, how)
  }

  /**
   * Look a create whose answer was lost up by its correlation value (design
   * §4-4): the object's `get` with `idProperty` (a unique-value property),
   * else the declared search — only `CREATE_SEARCH_DELAY_MS` after the send.
   * Found → ours (`applied`, reason `found-by-correlation`). Not found → stays
   * `sent-unknown` (`not-found`, never "does not exist"); too early →
   * `too-early`. Only reads; never re-sends. `newLinks`: only within the press that drew them, never on a later look.
   */
  async function reconcileCreate(companyId: string, plugin: ActivePlugin, op: PluginOperationRow, newLinks?: NewLinks): Promise<PluginOperationRow> {
    const repo = companyData.forCompany(companyId).plugins
    const declared = plugin.manifest.operations[op.operation]
    const property = declared?.correlationProperty
    const endpoints = plugin.manifest.objects[op.object]?.endpoints ?? {}
    const mark = (reason: string) => { repo.updateOperation(op.id, { state: 'sent-unknown', reason }, clock.now()); return repo.operation(op.id)! }
    if (!property) return mark('cannot-look-up')
    const noStops = async () => null
    let decided: 'found' | 'not-found' | 'unreachable' | null = null
    let foundId: string | null = null
    if (endpoints.get && EXTERNAL_ID_RE.test(op.id)) {
      const r = await connector.call(companyId, plugin, { endpoint: 'get', object: op.object, id: op.id, query: wire.getQuery({ idProperty: property, properties: [property] }) }, noStops)
      const item = r.ok ? wire.objectOf(r.body) : null
      if (item && EXTERNAL_ID_RE.test(item.id) && item.properties[property] === op.id) {
        decided = 'found'; foundId = item.id
      } else if (!r.ok && r.kind === 'refused' && r.status === 404) decided = 'not-found'
      // A 400 (the property is not a unique identifier for this object) falls back to search.
      else if (!(!r.ok && r.kind === 'refused' && r.status === 400)) decided = 'unreachable'
    }
    if (decided === null) {
      if (!endpoints.search) return mark('cannot-look-up')
      if (clock.nowMs() - Date.parse(op.createdAt) < CREATE_SEARCH_DELAY_MS) return mark('too-early')
      const r = await connector.call(companyId, plugin, {
        endpoint: 'search', object: op.object,
        body: wire.searchBody({ anyOf: [[{ property, is: 'equal', value: op.id }]], properties: [property], limit: 2 }),
      }, noStops)
      const items = r.ok ? wire.searchPage(r.body).items : null
      if (!items) decided = 'unreachable'
      else {
        const hit = items.map(x => wire.objectOf(x)).find(x => x !== null && EXTERNAL_ID_RE.test(x.id) && x.properties[property] === op.id)
        decided = hit ? 'found' : 'not-found'
        foundId = hit?.id ?? null
      }
    }
    if (decided === 'found' && foundId) return settleCreated(companyId, plugin, op, foundId, { reason: 'found-by-correlation', newLinks })
    return mark(decided === 'not-found' ? 'not-found' : 'unreachable')
  }

  /** Send a create of a record (only reached through an approval) and settle it. */
  async function sendNewRecord(
    member: Member, actor: OperationActor, plugin: ActivePlugin, operation: string, op: PluginOperation,
    input: { fields: Record<string, AcbValue>; properties: Record<string, string> }, precheck: Precheck,
    how: { note: string; decision?: boolean; decisionReason?: string; approvedBy: string | null; author?: () => OperationWrite['author']; approvalId?: string | null; newLinks?: NewLinks }, expectedAccount?: string,
  ): Promise<Outcome<RunAnswer>> {
    // What is written grows by the correlation property below: the rules are asked again of all of it before sending.
    let sent: Record<string, string> = input.properties
    const unmet = () => deps.unmetRules(member.companyId, plugin, { object: op.object, recordId: null, asked: input.fields, written: sent, by: how.approvedBy === null ? actor : { kind: 'human' }, author: how.author?.() })
    const refused = unmet()
    if (refused) return refused
    const account = await importer.verifyAccount(member.companyId, plugin, precheck)
    if (!account.ok || (expectedAccount !== undefined && account.accountId !== expectedAccount)) {
      return accountRefused(account, plugins.outsideWordsFor(member.companyId, plugin.pluginId).accountOfApproval)
    }
    const row0 = deps.newRow(member, actor, plugin, {
      operation, accountId: account.accountId, object: op.object, externalId: null, recordId: null,
      fields: JSON.stringify(input.fields), written: '', previous: '{}', approvedBy: how.approvedBy,
    })
    sent = { ...input.properties, [op.correlationProperty as string]: row0.id }
    row0.written = JSON.stringify(sent)
    // An approval's create starts at most once (plugin-operation-approvals `startFor`): one started before is answered.
    if (how.approvalId) {
      const start = companyData.forCompany(member.companyId).plugins.startApprovedOperation({ ...row0, approvalId: how.approvalId }, false)
      if (!start.started) return deps.answerFor(member, start.existing!, false)
      row0.approvalId = how.approvalId
    } else companyData.forCompany(member.companyId).plugins.insertOperation(row0)
    const settled = await sendCreate(member.companyId, plugin, row0, null, rulesNow(member.companyId, plugin, precheck, unmet), { note: how.note || undefined, decision: how.decision, newLinks: how.newLinks, ...(how.decisionReason !== undefined ? { decisionReason: how.decisionReason } : {}) })
    const stopped = refusedByRules(settled, unmet)
    if (stopped) return stopped
    // Answered to the approver who executed it (approvals.ts `approve`), who saw the request: the approval must learn what
    // was sent whatever the requester reads now, so it is not checked against the requester here.
    return deps.answerFor(member, settled, false)
  }

  // ── archives (the undo of a create) ──

  /** An archive whose answer was lost: gone from the object's `get` → observed (who removed it is not known); else unknown. */
  async function reconcileArchive(companyId: string, plugin: ActivePlugin, op: PluginOperationRow): Promise<PluginOperationRow> {
    const repo = companyData.forCompany(companyId).plugins
    if (!plugin.manifest.objects[op.object]?.endpoints.get || op.externalId === null) return op
    const r = await connector.call(companyId, plugin, { endpoint: 'get', object: op.object, id: op.externalId, query: wire.getQuery({ properties: [wire.idOnly] }) }, async () => null)
    if (!r.ok && r.kind === 'refused' && r.status === 404) repo.updateOperation(op.id, { state: 'observed', reason: 'gone-actor-unknown' }, clock.now())
    else if (r.ok) repo.updateOperation(op.id, { state: 'sent-unknown', reason: 'still-there' }, clock.now())
    return repo.operation(op.id)!
  }

  return { sameOutside, readBeforeWrite, writeUnsettled, sendAndSettle, reconcileUpdate, sendCreate, reconcileCreate, sendNewRecord, reconcileArchive }
}

export type OperationSending = ReturnType<typeof createOperationSending>
