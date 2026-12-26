/**
 * Undo, people only (plugins.md "Typed operations" 「変更前の値を書き戻す」,
 * "Creates" 「作ったものを取り消す」): a new compensating operation — the stored
 * raw previous values of an applied update, or an archive of what an applied
 * create made — re-checked like a new write, on the same connection and
 * account, serialised with every other write to the same outside object.
 */
import { FULL_ACCESS_ROLES } from '../../../shared/core/permissions'
import { reaches, type Call } from '../../../shared/core/record-types'
import { mayHaveLeft, sendOutcomeOf } from '../../../shared/core/send-outcome'
import { acbToExternal, externalToAcb, notAuto, type AcbValue, type PluginOperation } from '../../../shared/core/plugins'
import type { PluginOperationRow } from '../../ports/plugins'
import type { LedgerEntry, LedgerValue, LedgerVia } from '../../../shared/core/record-ledger'
import type { Member } from '../access'
import { refuse, type Outcome, type Refusal } from '../outcome'
import { createPolicy, fieldsAuto, placeOf, type OperationChecks } from '../plugin-operation-checks'
import {
  CREATE_UNDO_LABEL, UNDO_LABEL, accountRefused, conflict, markUndone, notActive, notFound, opNotFound, operationOff, rawOf,
  type OperationActor, type PluginOperationDeps, type RunAnswer, type Serialised,
} from './plugin-operation-common'
import { receiptFor, type OperationRecords } from './plugin-operation-records'
import { refusedByRules, type OperationSending } from './plugin-operation-sending'
import { pluginAudience } from './plugin-audience'
import type { ActivePlugin } from './plugins'

/**
 * Undo from a plugin's screen: a change made through that plugin's screens (its ledger entry's `via`) — or, on a
 * person's press, the AI's automatic change (nobody approved it) — to this record, of fields the screen is handed, by
 * an operation reachable from `call`, while what it writes back did not move on since (`fieldsMovedOn`).
 */
export interface LastChangeOnly {
  recordId: string; call: Call; via: LedgerVia; handed: (field: string) => boolean
  /** Only these fields of the operation (the screen's ［元に戻す］ on one field); absent = all of them. */
  fields?: readonly string[]
}
/** One of the operation's fields, or the record's state, changed after it (in ACB or outside, brought in): not undone over from a screen. */
export const CHANGED_SINCE = { error: 'このあとに変わったため、元に戻せません。今の値を見て直してください', code: 'CHANGED_SINCE' } as const

const onlyOf = (props: readonly string[], raw: Record<string, string>) => Object.fromEntries(Object.entries(raw).filter(([k]) => props.includes(k)))
const sameRaw = (a: Record<string, string>, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => k in b && a[k] === b[k])

export function createOperationUndo(
  deps: Pick<PluginOperationDeps, 'companyData' | 'clock' | 'plugins' | 'connector' | 'writer' | 'importer'> & {
    checks: Pick<OperationChecks, 'opFor' | 'readable' | 'mayRun' | 'precheckFor' | 'valuesOf' | 'unmetRules'>
    records: Pick<OperationRecords, 'newRow' | 'answerFor' | 'refusalNow'>
    sending: Pick<OperationSending, 'readBeforeWrite' | 'writeUnsettled' | 'sendAndSettle' | 'sameOutside'>
    serialised: Serialised
  },
) {
  const { companyData, clock, plugins, connector, writer, importer, checks, records, sending, serialised } = deps
  const { readable, mayRun, precheckFor } = checks
  /**
   * Whether what an undo from a screen would write back moved on since the operation (CHANGED_SINCE): a later entry
   * changed one of its fields (the state too, when the operation wrote the state), or a version came that the ledger does
   * not account for (then nothing tells what changed). Another field changed since is no reason: the undo writes only the
   * operation's own fields. Nor is the state moving on by itself (a step's `finish_after_meeting` after the AI's write):
   * a plugin's write is not refused for the record's state, and moving to or from a closing stage is asked by the
   * approval rules (`notAuto`) like any write.
   */
  function movedOn(op: PluginOperationRow, fields: ReadonlySet<string>, ledger: readonly LedgerEntry[], nowVersion: number): boolean {
    if (op.recordId === null || op.recordVersion === null) return true
    const from = op.recordVersion
    if (nowVersion === from) return false
    const later = ledger.filter(e => e.version > from)
    const seen = new Set(later.map(e => e.version))
    for (let v = from + 1; v <= nowVersion; v++) if (!seen.has(v)) return true
    return later.some(e => e.changes.some(c => fields.has(c.field)) || (fields.has('state') && e.fromState !== e.toState))
  }
  /** The same, read now (after an await). */
  function fieldsMovedOn(companyId: string, op: PluginOperationRow, fields: ReadonlySet<string>): boolean {
    if (op.recordId === null) return true
    return movedOn(op, fields, companyData.forCompany(companyId).records.ledger(op.recordId), checks.valuesOf(companyId, op.recordId).version)
  }
  /**
   * The outside properties an undo of `names` writes back: every property the operation wrote when it is all of its
   * fields; else each chosen field's property — only while the mapping now writes the operation's values into exactly
   * the properties it wrote (else null): a mapping changed since could pair a field with another's property. Two fields
   * of one operation never share a property then (the mapping writes each property from one field), so a field alone
   * never takes another's value back with it.
   */
  function propsOf(plugin: ActivePlugin, op: PluginOperationRow, names: readonly string[], opFields: readonly string[]): string[] | null {
    const wrote = Object.keys(JSON.parse(op.written) as Record<string, string>)
    if (names.length === opFields.length) return wrote
    const again = acbToExternal({ manifest: plugin.manifest, types: plugin.types }, plugin.mapping, op.object, JSON.parse(op.fields) as Record<string, AcbValue>)
    if (!again.ok || !sameRaw(again.properties, JSON.parse(op.written) as Record<string, string>)) return null
    const mapped = plugin.mapping.objects[op.object]?.fields ?? {}
    const chosen = names.map(n => mapped[n]?.from)
    return chosen.every((p): p is string => p !== undefined && wrote.includes(p)) ? chosen : null
  }
  /**
   * Whether a plugin's screen reaches this change for ［元に戻す］ (`call` the screen's): one made through this plugin's
   * screens (its ledger entry's `via`; never another entrance's change), or the AI's change of this plugin's fields that a
   * person presses for — automatic (nobody approved it; 「AI が変えました」) or approved by the one pressing (a prepared
   * change they OK'd with their own press, #1662). One another person approved is theirs to answer for: not from here.
   */
  function screenReaches(member: Member, pluginId: string, op: PluginOperationRow, call: Call, ledger: readonly LedgerEntry[]): boolean {
    if (op.recordId === null || op.recordVersion === null) return false
    const entry = ledger.find(e => e.version === op.recordVersion)
    if (entry?.via?.plugin === pluginId) return true
    return call.by === 'person' && op.actorKind === 'ai' && entry?.actorKind === 'ai' && (op.approvedBy === null || op.approvedBy === member.userId)
  }
  /**
   * Who may write the change back: its actor (their own, or their own AI's — a change they prepared with their AI and
   * approved), an owner or admin, or the record's assignee for the AI's automatic change (told of it: 「AI が変えました」).
   */
  function mayUndo(member: Member, op: PluginOperationRow, now: Sight['now']): boolean {
    if (op.actorId === member.userId || FULL_ACCESS_ROLES.has(member.role)) return true
    return op.actorKind === 'ai' && op.approvedBy === null && op.recordId !== null && now.fields.assignee === member.userId
  }
  /** What the checks of an undo read about its record: read once (a history call reads it once for all its rows). */
  interface Sight {
    active: Awaited<ReturnType<typeof plugins.active>>
    ledger: readonly LedgerEntry[]
    now: { version: number; fields: Record<string, LedgerValue> }
    /** The plugin's operations on the record (its applied undos of one change are found here). */
    ops: readonly PluginOperationRow[]
    row: ReturnType<typeof readable>
  }
  async function sightOf(member: Member, pluginId: string, recordId: string | null): Promise<Sight> {
    const active = await plugins.active(member.companyId, pluginId)
    if (recordId === null) return { active, ledger: [], now: { version: 0, fields: {} }, ops: [], row: null }
    const handle = companyData.forCompany(member.companyId)
    return {
      active, ledger: handle.records.ledger(recordId), now: checks.valuesOf(member.companyId, recordId),
      ops: handle.plugins.operationsOn(pluginId, recordId, 500), row: readable(member, recordId),
    }
  }
  /** From a plugin's screen: how it calls, the fields it is handed, and whether it chose fields (records.undo `fields`). */
  interface FromScreen { call: Call; handed: (field: string) => boolean; chose: boolean }
  type Checked =
    | { refused: Refusal }
    | { create: PluginOperation; plugin: ActivePlugin }
    | { update: { plugin: ActivePlugin; declared: PluginOperation; recordId: string; place: string; props: string[] } }
  /**
   * Every check of an undo that does not need the outside system: the one rule the undo applies and the screen's button
   * (records.history `undoable`, `undoableFields`) is drawn from, so a button never stands for an undo that is refused
   * anyway. What it reads comes from `sight` (read once). The outside value and the write itself come after, at the press.
   */
  function check(member: Member, pluginId: string, op: PluginOperationRow, names: readonly string[], screen: FromScreen | undefined, sight: Sight): Checked {
    const no = (refused: Refusal): Checked => ({ refused })
    const opFields = Object.keys(JSON.parse(op.fields) as Record<string, unknown>)
    // A plugin's screen: an update its `via` lets it reach, of fields it is handed, made where the screen may take it back.
    if (screen) {
      const d = sight.active.ok ? sight.active.plugin.manifest.operations[op.operation] : undefined
      if (!d || d.kind !== 'update' || !reaches(d, screen.call)) return no(opNotFound())
      // Every field it wrote is one the screen is handed (else its answers — the value there now — would tell).
      if (!opFields.every(f => screen.handed(f))) return no(opNotFound())
      if (!screenReaches(member, pluginId, op, screen.call, sight.ledger)) return no(opNotFound())
      if (movedOn(op, new Set(names), sight.ledger, sight.now.version)) return no(conflict(CHANGED_SINCE.error, CHANGED_SINCE.code))
    }
    if (!mayUndo(member, op, sight.now)) {
      return no(refuse('forbidden', '自分の（自分の AI の）変更か、担当する記録を AI が変えたものか、管理者だけが書き戻せます', { code: 'NOT_ALLOWED' }))
    }
    if (op.operation === 'undo' || op.undoneBy !== null) return no(conflict('この変更はもう書き戻してあるか、書き戻しそのものです', 'NOT_UNDOABLE'))
    // The whole change, when a field of it is back already (a field at a time, from the screen): the rest is the screen's
    // to take back field by field — never again over a value someone put there since. Told before the outside is read.
    if (!screen?.chose && sight.ops.some(o => o.undoOf === op.id && o.state === 'applied')) {
      return no(conflict('一部の欄はもう戻してあります。残りは画面で欄ごとに戻してください', 'NOT_UNDOABLE'))
    }
    if (op.state !== 'applied') {
      return no(conflict(op.state === 'observed'
        ? words(member.companyId, pluginId).observedNoUndo
        : words(member.companyId, pluginId).unconfirmedNoUndo, 'NOT_UNDOABLE', { state: op.state }))
    }
    if (!sight.active.ok) return no(notActive(sight.active.problem, words(member.companyId, pluginId)))
    const plugin = sight.active.plugin
    if (plugin.connectionId !== op.connectionId || (plugin.accountId !== null && plugin.accountId !== op.accountId)) {
      return no(conflict(words(member.companyId, pluginId).changeOfOtherConnectionNoUndo, 'ACCOUNT_CHANGED'))
    }
    const declared = plugin.manifest.operations[op.operation]
    if (declared?.kind === 'create') return { create: declared, plugin }
    if (!declared || declared.undo !== 'restore_previous') return no(conflict('この操作は書き戻せません', 'NOT_UNDOABLE'))
    const recordId = op.recordId as string
    if (!sight.row) return no(notFound())
    const place = placeOf(sight.row)
    if (!mayRun(member, { kind: 'human' }, declared.who, recordId, place, plugin.pluginId)) return no(refuse('forbidden', 'この操作をする権限がありません', { code: 'NOT_ALLOWED' }))
    // The outside properties written back: those of the chosen fields (all of them for the whole operation).
    const props = propsOf(plugin, op, names, opFields)
    if (props === null) return no(conflict('読み替え表が変わったため、この欄だけは戻せません。今の値を見て直してください', 'NOT_UNDOABLE'))
    // Writing back the previous values is a move too: to or from a closing stage it is not automatic.
    const policy = notAuto(plugin, op.operation, [...names], { raw: onlyOf(props, JSON.parse(op.previous) as Record<string, string>), current: sight.now.fields })
    if (policy.prior.length + policy.off.length > 0) return no(conflict('いまは自動で書き戻せない欄が含まれています', 'APPROVAL_REQUIRED', { fields: [...policy.prior, ...policy.off] }))
    return { update: { plugin, declared, recordId, place, props } }
  }
  /**
   * The screen's ［元に戻す］ buttons for a record's changes (records.history): `undoable` — the whole change goes back
   * now — and `fields`, each field that goes back on its own (records.undo `fields`), by the undo's own rule (`check`),
   * the record read once. The outside value is asked at the press only.
   */
  async function undoableOn(member: Member, pluginId: string, recordId: string, ops: readonly PluginOperationRow[], call: Call, handed: (field: string) => boolean):
    Promise<Map<string, { undoable: boolean; fields: string[] }>> {
    const sight = await sightOf(member, pluginId, recordId)
    const goes = (op: PluginOperationRow, names: string[], chose: boolean) => 'update' in check(member, pluginId, op, names, { call, handed, chose }, sight)
    return new Map(ops.map(op => {
      const all = Object.keys(JSON.parse(op.fields) as Record<string, unknown>)
      return [op.id, { undoable: op.recordId === recordId && goes(op, all, false), fields: op.recordId === recordId ? all.filter(f => goes(op, [f], true)) : [] }]
    }))
  }
  /** The member-facing sentences naming the outside system the plugin reaches (outside-words.ts). */
  const words = (companyId: string, pluginId: string) => plugins.outsideWordsFor(companyId, pluginId)

  /**
   * 「変更前の値を書き戻す」 (a person only; review §6.4): a new compensating
   * write of the raw previous values stored with the operation — never
   * re-read through the current mapping — on the same connection and
   * account, only while the outside system still holds what ACB wrote, after every
   * check a new write gets. Downstream effects are not undone.
   * For a create, 「作ったものを取り消す」: an archive of the object ACB made
   * (only an `applied` create — its id came in the answer to ACB's create, or
   * was found by ACB's correlation value).
   */
  async function undo(
    member: Member, pluginId: string, operationId: string, provenance: Pick<OperationActor, 'conversationId' | 'proposedBy'> = {}, last?: LastChangeOnly,
  ): Promise<Outcome<RunAnswer>> {
    const op = await checks.opFor(member, pluginId, operationId)
    if (!op || (last && op.recordId !== last.recordId)) return opNotFound()
    const opFields = Object.keys(JSON.parse(op.fields) as Record<string, unknown>)
    // The fields written back: the ones the screen chose, each a field of this operation (else the one refusal), or all.
    const names = last?.fields ? [...new Set(last.fields)] : opFields
    if (names.length === 0 || names.some(n => !opFields.includes(n))) return opNotFound()
    const sight = await sightOf(member, pluginId, op.recordId)
    const checked = check(member, pluginId, op, names, last && { call: last.call, handed: last.handed, chose: last.fields !== undefined }, sight)
    if ('refused' in checked) return checked.refused
    const human: OperationActor = { kind: 'human', conversationId: provenance.conversationId ?? null, proposedBy: provenance.proposedBy ?? null, ...(last ? { via: last.via } : {}) }
    if ('create' in checked) return undoCreate(member, human, checked.plugin, op, checked.create)
    const { plugin, declared, recordId, place, props } = checked.update
    // Asked again after each await below (read now): its fields still unchanged right up to the send.
    const changedSince = () => last !== undefined && fieldsMovedOn(member.companyId, op, new Set(names))
    const only = (raw: Record<string, string>) => onlyOf(props, raw)
    const writeValues = () => ({ raw: only(JSON.parse(op.previous) as Record<string, string>), current: checks.valuesOf(member.companyId, recordId).fields })
    const auto = fieldsAuto(op.operation, names, writeValues)
    // From a screen, its fields still unchanged right before the send too (the connector's waits come after the checks below).
    const precheck = precheckFor(member, human, plugin, declared.who, recordId, place, p => auto(p) && !changedSince())
    const externalId = op.externalId as string

    return records.refusalNow(member, recordId, await serialised(`${member.companyId}|${op.connectionId}|${op.object}|${externalId}`, async () => {
      const open = () => sending.writeUnsettled(member.companyId, plugin, op.object, externalId)
      const account = await importer.verifyAccount(member.companyId, plugin, precheck)
      if (!account.ok) { const held = open(); if (held) return held }
      if (!account.ok || account.accountId !== op.accountId) return accountRefused(account, words(member.companyId, pluginId).changeOfOtherAccountNoUndo)
      const written = only(JSON.parse(op.written) as Record<string, string>)
      const previous = only(JSON.parse(op.previous) as Record<string, string>)
      const outside = await sending.readBeforeWrite(member.companyId, plugin, op.accountId, op.object, externalId, props, precheck)
      if (!outside) return open() ?? refuse('unavailable', words(member.companyId, pluginId).currentUnreadableNothingChanged, { code: 'OUTSIDE_UNAVAILABLE' })
      outside.settle()
      importer.applyOne(member.companyId, plugin, op.accountId, op.object, outside, {}, null, null)
      if (!sending.sameOutside(plugin, op.object, written, rawOf(outside.properties, props))) {
        const now = externalToAcb({ manifest: plugin.manifest, types: plugin.types }, plugin.mapping, op.object, outside.properties).values
        return conflict(words(member.companyId, pluginId).changedSinceNoUndo, 'CHANGED_OUTSIDE', { current: Object.fromEntries(names.map(n => [n, now[n] ?? null])) })
      }
      // The ACB values the previous raw values stand for (for the record's copy); the write itself sends the raw values.
      const back = externalToAcb({ manifest: plugin.manifest, types: plugin.types }, plugin.mapping, op.object, previous).values
      const asked = Object.fromEntries(names.filter(n => n in back).map(n => [n, back[n]]))
      const unmet = () => checks.unmetRules(member.companyId, plugin, { object: op.object, recordId, asked, written: previous, by: human })
      const refused = unmet()
      if (refused) return refused
      // Asked again after the outside read's await: a change of its fields written in ACB meanwhile is not undone over.
      if (changedSince()) return conflict(CHANGED_SINCE.error, CHANGED_SINCE.code)
      const undoRow = records.newRow(member, human, plugin, {
        operation: 'undo', accountId: op.accountId, object: op.object, externalId, recordId, undoOf: op.id,
        fields: JSON.stringify(Object.fromEntries(names.filter(n => n in back).map(n => [n, back[n]]))),
        written: JSON.stringify(previous), previous: JSON.stringify(rawOf(outside.properties, props)),
      })
      const repo = companyData.forCompany(member.companyId).plugins
      if (!repo.insertOpenOperation(undoRow)) return open()!
      const settled = await sending.sendAndSettle(member, human, plugin, undoRow, JSON.parse(undoRow.fields) as Record<string, AcbValue>, precheck, unmet,
        { action: `${pluginId}.undo`, note: `${UNDO_LABEL}（${op.id}）`, decision: false })
      // Written back as a whole once every property it wrote is (a field at a time: the undos of it together).
      if (settled.state === 'applied') markUndone(repo, settled, clock.now())
      return refusedByRules(settled, unmet) ?? records.answerFor(member, settled)
    }))
  }

  /**
   * 「作ったものを取り消す」: archive the object an applied create made (its id
   * is ACB's: the answer to its own create, or found by its correlation
   * value) — by its actor or an owner / admin, re-checked like a new write,
   * on the same connection and account. A new operation (`undo`, `undoOf`).
   */
  async function undoCreate(member: Member, human: OperationActor, plugin: ActivePlugin, op: PluginOperationRow, declared: PluginOperation): Promise<Outcome<RunAnswer>> {
    if (declared.undo !== 'archive' || op.externalId === null || !plugin.manifest.objects[op.object]?.endpoints.archive) return conflict('この操作は取り消せません', 'NOT_UNDOABLE')
    const row = op.recordId ? readable(member, op.recordId) : null
    if (!row) return notFound()
    const place = placeOf(row)
    if (!mayRun(member, human, declared.who, row.id, place, plugin.pluginId)) return refuse('forbidden', 'この操作をする権限がありません', { code: 'NOT_ALLOWED' })
    if (createPolicy(plugin, op.operation, declared) === 'off') return operationOff()
    const precheck = precheckFor(member, human, plugin, declared.who, row.id, place, p => createPolicy(p, op.operation, declared) !== 'off')
    const externalId = op.externalId
    return records.refusalNow(member, row.id, await serialised(`${member.companyId}|${op.connectionId}|${op.object}|${externalId}`, async () => {
      const account = await importer.verifyAccount(member.companyId, plugin, precheck)
      if (!account.ok || account.accountId !== op.accountId) return accountRefused(account, words(member.companyId, plugin.pluginId).operationOfOtherAccount)
      // An update still open on it is settled first, or waited for: archived, it could no longer be read.
      if (sending.writeUnsettled(member.companyId, plugin, op.object, externalId)) {
        const outside = await sending.readBeforeWrite(member.companyId, plugin, op.accountId, op.object, externalId, [], precheck)
        const held = outside ? outside.settle() : sending.writeUnsettled(member.companyId, plugin, op.object, externalId)
        if (held) return held
      }
      const repo = companyData.forCompany(member.companyId).plugins
      const undoRow = records.newRow(member, human, plugin, {
        operation: 'undo', accountId: op.accountId, object: op.object, externalId, recordId: row.id, undoOf: op.id, fields: op.fields, written: '{}', previous: '{}',
      })
      repo.insertOperation(undoRow)
      const r = await connector.call(member.companyId, plugin, { endpoint: 'archive', object: op.object, id: externalId }, precheck)
      if (!r.ok) {
        repo.updateOperation(undoRow.id, mayHaveLeft(sendOutcomeOf(r)) ? { state: 'sent-unknown', reason: r.reason } : { state: 'failed', reason: r.reason }, clock.now())
        return records.answerFor(member, repo.operation(undoRow.id)!)
      }
      const applied = writer.apply(member.companyId, {
        audience: pluginAudience(companyData.forCompany(member.companyId), plugin.pluginId),
        recordId: row.id, type: row.type, folder: null, title: null, fields: {}, links: {}, entryWithoutChanges: true,
        action: `${plugin.pluginId}.undo`, source: plugin.pluginId, note: `${CREATE_UNDO_LABEL}（${op.id}）`,
        actor: { id: member.userId, kind: 'human', source: null, conversationId: human.conversationId ?? null, proposedBy: human.proposedBy ?? null },
        receipt: receiptFor(plugin, undoRow, externalId, null),
      })
      repo.updateOperation(undoRow.id, { state: 'applied', recordVersion: applied.ok ? applied.version : null, reason: applied.ok ? null : 'ledger-not-written' }, clock.now())
      repo.updateOperation(op.id, { undoneBy: undoRow.id }, clock.now())
      return records.answerFor(member, repo.operation(undoRow.id)!)
    }))
  }

  return { undo, undoableOn }
}
