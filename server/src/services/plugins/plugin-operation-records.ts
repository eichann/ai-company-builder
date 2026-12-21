/**
 * The operation record (操作の控え, plugins.md "Typed operations"): a new row
 * as it is written before the send, the receipt and actor its ledger entry
 * carries, and how its record's readers see it (`OperationView`, the answer
 * of every operation route).
 */
import type { AcbValue } from '../../../shared/core/plugins'
import type { ExternalReceipt } from '../../../shared/core/record-ledger'
import { storedWriteOutcome, WriteEffect } from '../../../shared/core/send-outcome'
import type { PluginOperationRow } from '../../ports/plugins'
import type { Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import type { OperationChecks } from '../plugin-operation-checks'
import {
  CREATE_UNDO_LABEL, notFound, UNDO_LABEL,
  type OperationActor, type OperationView, type PluginOperationDeps, type RunAnswer,
} from './plugin-operation-common'
import type { ActivePlugin } from './plugins'
import { readsRecordNow } from '../record-access'
import { currentTypes } from '../record-index'

/** Update rows always store the raw previous values of the properties written; creates and archives store none. */
export const kindOf = (o: PluginOperationRow): OperationView['kind'] => (o.operation === 'undo' ? 'undo' : o.previous === '{}' ? 'create' : 'update')

export function receiptFor(plugin: ActivePlugin, op: PluginOperationRow, externalId: string, externalUpdatedAt: string | null): ExternalReceipt {
  return {
    plugin: plugin.pluginId, pluginVersion: op.pluginVersion, fingerprint: op.fingerprint, mappingVersion: op.mappingVersion,
    connectionId: op.connectionId, accountId: op.accountId, object: op.object, externalId, externalUpdatedAt, operationId: op.id, kind: 'written',
    ...(op.approvedBy ? { approvedBy: op.approvedBy } : {}),
  }
}

export const actorOf = (op: PluginOperationRow, proposedBy: 'ai' | null = null) =>
  ({ id: op.actorId, kind: op.actorKind, source: op.actorSource, conversationId: op.conversationId, proposedBy: op.actorKind === 'human' ? proposedBy : null, runId: op.actorKind === 'ai' ? op.runId ?? null : null })

type NewRowParts = Pick<PluginOperationRow, 'operation' | 'accountId' | 'object' | 'externalId' | 'recordId' | 'fields' | 'written' | 'previous'> & { approvedBy?: string | null; undoOf?: string | null }

export function createOperationRecords(deps: Pick<PluginOperationDeps, 'companyData' | 'clock' | 'ids' | 'plugins' | 'roleOf'> & Pick<OperationChecks, 'valuesOf'>) {
  const { companyData, clock, plugins } = deps

  function newRow(member: Member, actor: OperationActor, plugin: ActivePlugin, parts: NewRowParts): PluginOperationRow {
    const at = clock.now()
    return {
      id: deps.ids.newId(), pluginId: plugin.pluginId, pluginVersion: plugin.version, fingerprint: plugin.fingerprint, mappingVersion: plugin.mappingVersion,
      connectionId: plugin.connectionId, actorId: member.userId, actorKind: actor.kind, actorSource: actor.kind === 'ai' ? actor.source ?? null : null,
      conversationId: actor.conversationId ?? null, state: 'pending', reason: null, undoOf: parts.undoOf ?? null, undoneBy: null, recordVersion: null,
      createdAt: at, updatedAt: at, replacedBy: null, approvedBy: parts.approvedBy ?? null, runId: actor.kind === 'ai' ? actor.runId ?? null : null,
      operation: parts.operation, accountId: parts.accountId, object: parts.object, externalId: parts.externalId, recordId: parts.recordId,
      fields: parts.fields, written: parts.written, previous: parts.previous,
    }
  }

  function view(companyId: string, o: PluginOperationRow): OperationView {
    const handle = companyData.forCompany(companyId)
    const kind = kindOf(o)
    // The ledger entry of an applied update says exactly what changed (before → after).
    const entry = kind !== 'create' && o.state === 'applied' && o.recordVersion !== null && o.recordId !== null
      ? handle.records.ledger(o.recordId).find(e => e.version === o.recordVersion) : undefined
    const created = kind === 'create'
    const outside = plugins.outsideWordsFor(companyId, o.pluginId)
    const row = o.recordId ? handle.records.byIds([o.recordId])[0] : undefined
    const fields = JSON.parse(o.fields) as Record<string, AcbValue>
    const changes = entry ? entry.changes.map(c => ({ field: c.field, before: c.before as AcbValue, after: c.after as AcbValue })) : null
    // How a choice's values are shown (the type's option_labels): a card and the AI say 「A（高）」, not `a`.
    const def = row ? currentTypes(handle.records).get(row.type)?.definition : undefined
    const valueLabels: Record<string, Record<string, string>> = {}
    for (const f of new Set([...Object.keys(fields), ...(changes ?? []).map(c => c.field)])) {
      const labels = def?.fields[f]?.optionLabels
      if (labels) valueLabels[f] = { ...labels }
    }
    return {
      id: o.id, operation: o.operation, kind, recordId: o.recordId, recordTitle: row?.title ?? null,
      state: o.state, fields, changes, valueLabels,
      actorKind: o.actorKind === 'ai' ? 'ai' : 'human', reason: o.reason,
      undoable: o.operation !== 'undo' && o.state === 'applied' && o.undoneBy === null,
      undoLabel: created ? CREATE_UNDO_LABEL : UNDO_LABEL, undoNotice: created ? outside.createUndoNotice : outside.undoNotice,
      undoOf: o.undoOf, undoneBy: o.undoneBy, replacedBy: o.replacedBy,
      recreatable: created && o.state === 'sent-unknown' && o.reason === 'not-found' && o.replacedBy === null,
      approvedBy: o.approvedBy, recordVersion: o.recordVersion, createdAt: o.createdAt,
    }
  }

  function answerFor(member: Member, op: PluginOperationRow, recheck = true): Outcome<RunAnswer> {
    // The answer is handed out after awaiting the outside system: access taken away meanwhile (a role, a
    // place, the list, the audience, the record removed) gets the ordinary missing-record answer, nothing of
    // the operation or its record (second authorization review #3). The one read rule decides (`readsRecordNow`).
    // What was sent stays known to the run's key and the approval (`effect`), never to the caller.
    if (recheck && op.recordId !== null && !readsRecordNow(companyData.forCompany(member.companyId), member, op.recordId, deps.roleOf)) {
      const refused = notFound()
      const effect = WriteEffect.ofSend(storedWriteOutcome('plugin-write', op.state), { kind: 'plugin-operation', id: op.id })
      return effect ? { ...refused, effect } : refused
    }
    const record = op.recordId ? { id: op.recordId, version: deps.valuesOf(member.companyId, op.recordId).version } : null
    if (op.state === 'failed' && op.reason === 'other-value-observed') {
      // Closed because the outside holds another value: it may have been there for a moment, so a run's key keeps it as unknown.
      const effect = WriteEffect.ofSend(storedWriteOutcome('plugin-write', 'sent-unknown'), { kind: 'plugin-operation', id: op.id })
      return { ...refuse('conflict', plugins.outsideWordsFor(member.companyId, op.pluginId).changedFirst, { code: 'WRITE_FAILED', reason: op.reason, operation: view(member.companyId, op) }), ...(effect ? { effect } : {}) }
    }
    if (op.state === 'failed') {
      return refuse(op.reason === 'rate-limited' ? 'rate-limited' : 'conflict', plugins.outsideWordsFor(member.companyId, op.pluginId).writeFailed, { code: 'WRITE_FAILED', reason: op.reason, operation: view(member.companyId, op), record })
    }
    return ok({ operation: view(member.companyId, op), record })
  }

  /**
   * A refusal built after awaiting the outside system (a conflict naming the outside values, an account change…):
   * to someone who no longer reads the record, the ordinary missing-record answer instead (second authorization
   * review #3, Codex round 1). An answer that is a value goes through `answerFor`; a refusal that carries an effect
   * already did.
   */
  function refusalNow<T>(member: Member, recordId: string | null, outcome: Outcome<T>, values = false): Outcome<T> {
    // `values`: a value too is checked (an approval request's payload names the outside values it read).
    if ((outcome.ok && !values) || (!outcome.ok && (outcome.effect || outcome.kind === 'not-found')) || recordId === null) return outcome
    return readsRecordNow(companyData.forCompany(member.companyId), member, recordId, deps.roleOf) ? outcome : notFound()
  }

  return { newRow, view, answerFor, refusalNow }
}

export type OperationRecords = ReturnType<typeof createOperationRecords>
