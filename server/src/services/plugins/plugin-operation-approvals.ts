/**
 * The approval seam of the typed operations (milestone 4 G5, plugins.md "The
 * approval seam"; `services/approvals.ts` builds on it, no route here):
 * `prepareApproval` runs every check of a direct run except the policy gate
 * (which must say `prior`) and builds the fixed payload; `executeApproved`
 * re-checks everything at send time and sends exactly the payload's raw
 * values (never re-translated through the mapping).
 */
import { approvalReasonProblem, type ApprovalFieldChange, type ApproverSpec, type PluginApprovalPayload } from '../../../shared/core/approvals'
import { acbToExternal, approverFor, closingFieldsOf, effectiveFieldPolicy, externalToAcb, moneyNotWholeYen, notAuto, peopleGone, type AcbValue } from '../../../shared/core/plugins'
import { AI_STOPPED_WORDS, aiStopCovers } from '../../../shared/core/agent-stop'
import type { Member } from '../access'
import type { PluginOperationRow } from '../../ports/plugins'

/**
 * Whom an approved operation is run for: the requester (the ledger's actor), their consultation, the approval, and the
 * request's own reason (why the change: kept as the 経緯's note, the approver's words beside it as the decision's reason).
 */
export interface RequestedFor {
  userId: string
  /** The absent member they stood in for when they asked. */
  onBehalfOf: string | null
  actorKind: 'human' | 'ai'
  conversationId: string | null
  source?: string | null
  approvalId?: string | null
  reason?: string | null
}
import { ok, refuse, type Outcome } from '../outcome'
import { VAULT_UNAVAILABLE } from '../../ports/secret-cipher'
import { withNow, type Precheck } from './plugin-connector'
import { createPolicy, placeOf, type OperationChecks } from '../plugin-operation-checks'
import {
  accountRefused, changedMeanwhile, conflict, isObj, isoOf, notActive, notFound, notSentVault, operationOff, rawOf, stripTitle,
  type OperationActor, type OperationView, type PluginOperationDeps, type Serialised,
} from './plugin-operation-common'
import { attachedInput, newRecordWrite, noteOf, recordInput } from './plugin-operation-inputs'
import { kindOf, type OperationRecords } from './plugin-operation-records'
import { refusedByRules, type NewLinks, type OperationSending } from './plugin-operation-sending'
import type { ActivePlugin } from './plugins'
import { RECORDS_DISABLED } from '../records'

export function createOperationApprovals(
  deps: Pick<PluginOperationDeps, 'companyData' | 'plugins' | 'importer' | 'roleOf' | 'aiStops'> & {
    checks: Pick<OperationChecks, 'writeWhen' | 'recordChecks' | 'newRecordChecks' | 'readable' | 'basisOf' | 'newRecordReadable' | 'valuesOf' | 'unmetRules' | 'mayRun' | 'mayRunAt' | 'createWhoHolds' | 'precheckFor' | 'approvalStepRefusal'>
    records: Pick<OperationRecords, 'newRow' | 'view' | 'refusalNow'>
    sending: Pick<OperationSending, 'readBeforeWrite' | 'writeUnsettled' | 'sendAndSettle' | 'sendCreate' | 'sendNewRecord' | 'reconcileCreate'>
    serialised: Serialised
  },
) {
  const { companyData, plugins, importer, checks, records, sending, serialised } = deps

  /** A create an approval left `pending` becomes `sent-unknown` and is looked up outside; anything else as it stands. */
  async function settledLeftover(companyId: string, pluginId: string, op: PluginOperationRow): Promise<PluginOperationRow> {
    if (op.state !== 'pending' || kindOf(op) !== 'create') return op
    const repo = companyData.forCompany(companyId).plugins
    repo.updateOperation(op.id, { state: 'sent-unknown', reason: null }, new Date().toISOString())
    const unknown = repo.operation(op.id)!
    const active = await plugins.active(companyId, pluginId)
    if (!active.ok) return unknown
    try { return await sending.reconcileCreate(companyId, active.plugin, unknown) } catch { return repo.operation(op.id) ?? unknown }
  }
  const { valuesOf, precheckFor } = checks
  /** The member-facing sentences naming the outside system the plugin reaches (outside-words.ts). */
  const words = (companyId: string, pluginId: string) => plugins.outsideWordsFor(companyId, pluginId)

  const api = {
    /**
     * The approval seam (milestone 4, design §3-4; the approvals service
     * builds on it). Runs every check a direct run would — except the policy
     * gate, which must say `prior` (a request with an `off` field is refused;
     * one with every field `auto` needs no approval) — reads the outside object
     * now (update: the raw value of each property before), and builds the
     * fixed payload. Sends nothing, writes nothing.
     */
    async prepareApproval(
      member: Member, actor: OperationActor, pluginId: string, recordId: string | null, operation: string, input: unknown,
    ): Promise<Outcome<{ payload: PluginApprovalPayload; approver: ApproverSpec; folder: string | null; standsInFor: readonly string[]; still: () => string | null }>> {
      // Inside a step's run a request needs the step's `approvals` (C4) — except what asks only because of who
      // writes (`WriteWhen`): that is the AI's own way to write, prepared for its person, so it never needs them.
      const gate = () => checks.approvalStepRefusal(member, actor, pluginId)
      const b = isObj(input) ? input : null
      if (!b) return refuse('bad-request', 'The input must be an object')
      const basis = isObj(b.basis) ? b.basis : {}
      const meetingId = typeof basis.meetingId === 'string' && basis.meetingId.length <= 100 ? basis.meetingId : null
      const quote = typeof basis.quote === 'string' && basis.quote.length <= 2000 ? basis.quote.normalize('NFC') : null
      const head = (plugin: ActivePlugin) => ({
        v: 1 as const, kind: 'plugin_operation' as const, plugin: { id: plugin.pluginId, version: plugin.version, fingerprint: plugin.fingerprint },
        mappingVersion: plugin.mappingVersion, connectionId: plugin.connectionId, operation, basis: { meetingId, quote },
      })

      if (recordId === null) {
        const refused = await gate()
        if (refused) return refused
        const c = await checks.newRecordChecks(member, actor, pluginId, operation)
        if (c.refusal) return c.refusal
        const { plugin, op, place, standsInFor } = c
        const given = recordInput(plugin, op, b)
        if (!given.ok) return refuse('bad-request', given.error, { code: given.code ?? 'BAD_VALUE', ...(given.errors ? { errors: given.errors } : {}) })
        const noted = noteOf(b, op, actor)
        if (!noted.ok) return noted.refusal
        const policy = createPolicy(plugin, operation, op, checks.writeWhen(member, actor))
        if (policy === 'off') return operationOff()
        if (policy !== 'prior') return conflict('この操作は承認なしで動きます', 'APPROVAL_NOT_NEEDED')
        const unmet = checks.unmetRules(member.companyId, plugin, newRecordWrite(plugin, op, given, actor, true))
        if (unmet) return unmet
        const precheck = precheckFor(member, actor, plugin, op.who, null, place, () => true, { creates: op.object })
        const account = await importer.verifyAccount(member.companyId, plugin, precheck)
        if (!account.ok) return accountRefused(account, words(member.companyId, pluginId).accountUnconfirmable)
        return ok({
          payload: { ...head(plugin), accountId: account.accountId, record: null, object: op.object, externalId: null, changes: [], create: { title: given.fields.title as string, properties: given.properties } },
          approver: approverFor(plugin.manifest, plugin.mapping, operation, {}), standsInFor, folder: place, still: () => precheck.now?.() ?? null,
        })
      }

      const c = await checks.recordChecks(member, actor, pluginId, recordId, operation)
      if (c.refusal) return c.refusal
      const { plugin, op, link, place, standsInFor } = c
      if (op.kind === 'read') return refuse('bad-request', '読む操作に承認は要りません', { code: 'APPROVAL_NOT_NEEDED' })
      const noted = noteOf(b, op, actor)
      if (!noted.ok) return noted.refusal
      const precheck = precheckFor(member, actor, plugin, op.who, recordId, place, () => true)

      if (op.kind === 'create') {
        const given = attachedInput(op, b)
        if (!given.ok) return refuse('bad-request', given.error, { code: 'BAD_INPUT' })
        const policy = createPolicy(plugin, operation, op, checks.writeWhen(member, actor))
        if (policy === 'off') return operationOff()
        if (policy !== 'prior') return conflict('この操作は承認なしで動きます', 'APPROVAL_NOT_NEEDED')
        const prepared = createPolicy(plugin, operation, op) === 'auto' ? [operation] : []
        if (prepared.length === 0) { const refused = await gate(); if (refused) return refused }
        const account = await importer.verifyAccount(member.companyId, plugin, precheck)
        if (!account.ok || account.accountId !== link.accountId) return accountRefused(account, words(member.companyId, pluginId).accountOfRecord)
        return ok({
          payload: {
            ...head(plugin), accountId: link.accountId, record: { id: recordId, version: valuesOf(member.companyId, recordId).version }, object: op.object,
            externalId: link.externalId, changes: [], create: { title: typeof given.fields.title === 'string' ? given.fields.title : '', properties: given.properties },
          },
          approver: approverFor(plugin.manifest, plugin.mapping, operation, {}, [], prepared), standsInFor, folder: place, still: () => precheck.now?.() ?? null,
        })
      }

      // An update.
      if (!Number.isInteger(b.expectedVersion) || (b.expectedVersion as number) < 0) return refuse('bad-request', 'expectedVersion: the version you saw', { code: 'VERSION_REQUIRED' })
      if (!isObj(b.fields) || Object.keys(b.fields).length === 0 || Object.keys(b.fields).length > 30) return refuse('bad-request', 'fields: { <field>: value } (1–30)')
      const asked = b.fields as Record<string, AcbValue>
      const names = Object.keys(asked)
      // A move to or from a closing stage (won / lost) is an approval request even where the field is automatic.
      const writeValues = { asked, current: valuesOf(member.companyId, recordId).fields }
      const when = checks.writeWhen(member, actor)
      const policy = notAuto(plugin, operation, names, writeValues, when)
      if (policy.off.length > 0) return refuse('bad-request', `書き戻さない欄です：${policy.off.join('、')}（何も変えていません）`, { code: 'FIELD_NOT_WRITABLE', fields: policy.off })
      if (policy.prior.length === 0) return conflict('この変更は承認なしで書けます', 'APPROVAL_NOT_NEEDED')
      const askedBefore = notAuto(plugin, operation, names, writeValues).prior
      // A run that only prepares: a field that did not ask before is its person's own to check, one the run may write alone
      // (`unattended` lists it) included — held with the others, it brings no approver of its own.
      // The same when a field asks only because an AI writes it (`ai_prior`): the whole write waits for its person.
      const heldForWriter = policy.prior.some(f => !askedBefore.includes(f))
      const prepared = heldForWriter || (when.unattended && plugin.mapping.unattended !== 'auto-fields') ? names.filter(f => !askedBefore.includes(f)) : []
      if (askedBefore.length > 0) { const refused = await gate(); if (refused) return refused }
      const closing = closingFieldsOf(plugin, operation, names, writeValues)
      const pkg = { manifest: plugin.manifest, types: plugin.types }
      const rules = plugin.mapping.objects[op.object]?.fields ?? {}
      const translated = acbToExternal(pkg, plugin.mapping, op.object, asked)
      if (!translated.ok) return refuse('bad-request', '書き戻せない値があります（何も変えていません）', { code: 'BAD_VALUE', errors: translated.errors })
      const current = valuesOf(member.companyId, recordId)
      if (current.version !== b.expectedVersion) return changedMeanwhile(current.version)
      return records.refusalNow(member, recordId, await serialised(`${member.companyId}|${plugin.connectionId}|${link.object}|${link.externalId}`, async () => {
        const account = await importer.verifyAccount(member.companyId, plugin, precheck)
        if (!account.ok || account.accountId !== link.accountId) return accountRefused(account, words(member.companyId, pluginId).accountOfRecord)
        const properties = Object.keys(translated.properties)
        const outside = await sending.readBeforeWrite(member.companyId, plugin, link.accountId, link.object, link.externalId, properties, precheck)
        if (!outside) return refuse('unavailable', words(member.companyId, pluginId).currentUnreadable, { code: 'OUTSIDE_UNAVAILABLE' })
        // The precheck again before the answer is written into the record (Codex follow-up round 3).
        if (precheck.now?.()) return refuse('unavailable', words(member.companyId, pluginId).currentUnreadable, { code: 'OUTSIDE_UNAVAILABLE' })
        const seen = importer.applyOne(member.companyId, plugin, link.accountId, link.object, outside, {}, null, null)
        const notHeld = importer.overNotHeld(member.companyId, plugin, link.object, recordId, outside.properties, names)
        if (notHeld) return notHeld
        if (seen?.changed) {
          const now = externalToAcb(pkg, plugin.mapping, link.object, outside.properties).values
          return conflict(words(member.companyId, pluginId).changedFirst, 'VERSION_CONFLICT', {
            version: valuesOf(member.companyId, recordId).version, current: Object.fromEntries(names.map(n => [n, now[n] ?? null])),
          })
        }
        // Someone else's write may have gone first while this one waited: what was asked for was read before it.
        const version = valuesOf(member.companyId, recordId).version
        if (version !== b.expectedVersion) return changedMeanwhile(version)
        // After what the outside holds was brought in: a field filled there is not missing.
        const unmet = checks.unmetRules(member.companyId, plugin, {
          object: op.object, recordId, asked, written: translated.properties, by: actor, gives: f => effectiveFieldPolicy(plugin, plugin.mapping, operation, f) !== 'off',
          okAtApproval: true,
        })
        if (unmet) return unmet
        const now = valuesOf(member.companyId, recordId)
        const changes: ApprovalFieldChange[] = names.map(field => {
          const property = rules[field].from
          const raw = outside.properties[property]
          return {
            field, property, before: (now.fields[field] ?? null) as AcbValue, after: asked[field] ?? null,
            rawBefore: raw === undefined || raw === null || raw === '' ? null : String(raw), rawAfter: translated.properties[property],
          }
        })
        return ok({
          payload: {
            ...head(plugin), accountId: link.accountId, record: { id: recordId, version: now.version }, object: link.object,
            externalId: link.externalId, changes, create: null,
          },
          approver: approverFor(plugin.manifest, plugin.mapping, operation, asked, closing, prepared), standsInFor, folder: place, still: () => precheck.now?.() ?? null,
        })
      }), true)
    },

    /**
     * Run what a person approved (the approvals service calls it once, after
     * checking the approver and the payload's hash). Re-checks everything at
     * send time: the plugin runs on the same package, mapping version,
     * connection and account; the requester is still a member and may still
     * do it (AI: not stopped); the policy is not `off`; for an update the
     * outside raw values still equal `rawBefore` (else 409 CHANGED_OUTSIDE,
     * nothing sent), for a create the record's version is unchanged. Then it
     * writes the operation record and sends exactly the payload's raw values
     * (never re-translated); the ledger actor is the requester, the entry a
     * decision with the approver's reason, the approver on the receipt and the
     * operation record. Never re-sent on a lost answer. `rulesAsAsked` (synchronous): the `ok_by` rules the write needs
     * are still those recorded in the request; when not — at the start, after the outside was read, or right before the
     * request leaves — nothing is sent and the request is stale (APPROVAL_STALE); so too when someone the values name has
     * left the company since. `newLinks`: what a new record is linked to.
     */
    async executeApproved(
      approver: Member, requestedFor: RequestedFor,
      payload: PluginApprovalPayload, reason: string, approverNow: () => boolean = () => true, approvedOnBehalfOf: string | null = null,
      rulesAsAsked: () => boolean = () => true, newLinks?: NewLinks,
    ): Promise<Outcome<OperationView>> {
      const approvalId = requestedFor.approvalId ?? null
      const run = () => api.executeNow(approver, requestedFor, payload, reason, approverNow, approvedOnBehalfOf, rulesAsAsked, newLinks)
      if (approvalId === null) return run()
      // One approval's executions run one after another in this process, so a row found here is never one another press
      // is still sending: it is what an earlier one left. Looked up before any other check (they would trip over what that
      // first send itself changed outside and here): one not definitely refused is the answer, and nothing more is sent.
      return serialised(`${approver.companyId}|approval|${approvalId}`, async () => {
        const started = companyData.forCompany(approver.companyId).plugins.startedOperationOf(approvalId)
        return started ? ok(records.view(approver.companyId, await settledLeftover(approver.companyId, payload.plugin.id, started))) : run()
      })
    },

    /** `executeApproved` once it is known that this approval started nothing yet (or carries no id). */
    async executeNow(
      approver: Member, requestedFor: RequestedFor,
      payload: PluginApprovalPayload, reason: string, approverNow: () => boolean, approvedOnBehalfOf: string | null,
      rulesAsAsked: () => boolean, newLinks?: NewLinks,
    ): Promise<Outcome<OperationView>> {
      // The approver lost the right while something was awaited: nothing sent, the request stays pending (no operation).
      const approverGone = () => refuse('forbidden', 'この承認のお願いを承認できるのは、決められた人だけです', { code: 'NOT_APPROVER' })
      // Every precheck also asks the approver, synchronously, right before each request leaves (`withNow`).
      // Stopped before it left by the approver's re-check (`asApproved`'s own reason): nothing was sent, so the request
      // stays pending rather than failed (Codex follow-up rounds 1–2; an outside refusal is not this).
      const stoppedForApprover = (o: { state: string; reason: string | null }) => o.state === 'failed' && o.reason === 'approver-changed'
      const asApproved = (p: Precheck): Precheck => withNow(p, () => p.now?.() ?? (!approverNow() ? 'approver-changed' : staleNow()))
      // The rules the write needs changed since it was asked (an OK the card did not show, or one it showed no longer so).
      const rulesChanged = () => conflict('お願いのあとで、OK が要る決まりが変わったため、送っていません。もう一度お願いしてください', 'APPROVAL_STALE')
      const personLeft = () => conflict('お願いに入っている人が会社からいなくなったため、送っていません。もう一度お願いしてください', 'APPROVAL_STALE')
      /** Why the request may not go out as it was asked any more, read now: asked wherever something was awaited, and last right before the send. */
      const staleNow = (): keyof typeof STALE | null => {
        if (!rulesAsAsked()) return 'rules-changed'
        const raw = payload.create?.properties ?? Object.fromEntries((payload.changes ?? []).map(c => [c.property, c.rawAfter]))
        return peopleGone(plugin.mapping, payload.object, raw, id => deps.roleOf(companyId, id) !== null).length > 0 ? 'person-left' : null
      }
      const STALE = { 'rules-changed': rulesChanged, 'person-left': personLeft }
      const stale = () => { const why = staleNow(); return why ? STALE[why]() : null }
      const stoppedStale = (o: { state: string; reason: string | null }) =>
        (o.state === 'failed' && (o.reason === 'rules-changed' || o.reason === 'person-left') ? STALE[o.reason]() : null)
      const reasonProblem = approvalReasonProblem(reason)
      if (reasonProblem) return refuse('bad-request', reasonProblem, { code: 'REASON_REQUIRED' })
      if (!isObj(payload) || payload.v !== 1 || payload.kind !== 'plugin_operation' || !isObj(payload.plugin)) return refuse('bad-request', 'payload: a plugin operation (v1)')
      const companyId = approver.companyId
      const role = deps.roleOf(companyId, requestedFor.userId)
      if (role === null) return conflict('お願いした人がもうこの会社のメンバーではありません', 'REQUESTER_NOT_MEMBER')
      const member: Member = { companyId, userId: requestedFor.userId, role }
      /**
       * Start the operation this approval sends: at most one per approval (the database holds it). One already started and
       * not definitely refused is answered from its row and nothing more is sent (done when the outside took it, else
       * unclear, which the approval keeps as not known to have arrived). Without an id it inserts as before. null: go on.
       */
      const startFor = (row0: PluginOperationRow, open: null | (() => Outcome<OperationView> | null)): Outcome<OperationView> | null => {
        const approvalId = requestedFor.approvalId ?? null
        if (approvalId === null) {
          if (!open) { repo.insertOperation(row0); return null }
          return repo.insertOpenOperation(row0) ? null : open()!
        }
        const r = repo.startApprovedOperation({ ...row0, approvalId }, open !== null)
        if (r.started) { row0.approvalId = approvalId; return null }
        return r.existing ? ok(records.view(companyId, r.existing)) : open!()!
      }
      // The approver's own press is their OK of an `ok_by` rule (owner decision 2026-12-22), judged with the role they
      // pressed with, and only while they still have it at each ask (also right before the request leaves); never a
      // delegate's, who approves for an absent approver.
      const approverWrites = (place: string) => (approvedOnBehalfOf === null && deps.roleOf(companyId, approver.userId) === approver.role
        ? { member: approver, actor: { kind: 'human' as const }, place, askedBy: [requestedFor.userId, requestedFor.onBehalfOf, ...(payload.askers ?? [])] } : undefined)
      const actor: OperationActor = {
        kind: requestedFor.actorKind === 'ai' ? 'ai' : 'human', conversationId: requestedFor.conversationId,
        ...(requestedFor.actorKind === 'ai' ? { source: requestedFor.source ?? undefined } : {}),
      }
      if (!companyData.forCompany(companyId).records.settings().enabled) return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
      const active = await plugins.active(companyId, payload.plugin.id)
      if (!active.ok) return notActive(active.problem, words(companyId, payload.plugin.id))
      if (!approverNow()) return approverGone()
      const plugin = active.plugin
      if (plugin.version !== payload.plugin.version || plugin.fingerprint !== payload.plugin.fingerprint || plugin.mappingVersion !== payload.mappingVersion
        || plugin.connectionId !== payload.connectionId || (plugin.accountId !== null && plugin.accountId !== payload.accountId)) {
        return conflict('承認のあとで設定（プラグインの版・読み替え表・つなぎ先）が変わったため、送っていません。もう一度お願いしてください', 'APPROVAL_STALE')
      }
      { const no = stale(); if (no) return no }
      // The requester's AI stopped (now, or while the account or the outside values were read, or right before the send):
      // nothing is sent and the request stays pending (never stale or failed for it), as for an approver who changed.
      const aiStopped = () => actor.kind === 'ai' && aiStopCovers(deps.aiStops(member), 'plugin-operation')
      const aiStoppedRefusal = () => refuse('forbidden', AI_STOPPED_WORDS, { code: 'ACB_STOPPED' })
      const stoppedForAi = (o: { state: string; reason: string | null }) => o.state === 'failed' && (o.reason === 'ai-stopped' || (o.reason === 'stopped' && aiStopped()))
      if (aiStopped()) return aiStoppedRefusal()
      // The key could not be opened right before the write: nothing left, still pending (press it again).
      const stoppedForVault = (o: { state: string; reason: string | null }) => o.state === 'failed' && o.reason === VAULT_UNAVAILABLE
      const operation = payload.operation
      const op = Object.prototype.hasOwnProperty.call(plugin.manifest.operations, operation) ? plugin.manifest.operations[operation] : undefined
      if (!op || op.kind === 'read' || op.object !== payload.object) return refuse('bad-request', 'この操作はありません', { code: 'OPERATION_NOT_FOUND' })
      const repo = companyData.forCompany(companyId).plugins
      // The change's reason is the request's own (the AI's or the requester's words, why the change); the approver's
      // words are the decision's reason beside it: neither replaces the other in the record's 経緯.
      const asked = requestedFor.reason?.trim() ? requestedFor.reason : null
      const decided = { note: asked ?? reason, decision: true, decisionReason: reason, proposedBy: null }

      if (op.kind === 'create' && op.createsRecord) {
        if (payload.record !== null || !payload.create) return refuse('bad-request', 'payload: a create of a record')
        const place = plugin.mapping.objects[op.object]?.visibleToFolder ?? ''
        if (!checks.newRecordReadable(member, plugin.pluginId, place) || !checks.mayRunAt(member, actor, op.who, {}, place, { pluginId: plugin.pluginId, recordId: null })
          || !checks.createWhoHolds(member, actor, plugin, op.object, place)) return refuse('forbidden', 'お願いした人には、もうこの操作をする権限がありません', { code: 'NOT_ALLOWED' })
        if (createPolicy(plugin, operation, op) === 'off') return operationOff()
        const precheck = asApproved(precheckFor(member, actor, plugin, op.who, null, place, p => createPolicy(p, operation, op) !== 'off', { creates: op.object }))
        const asked = { title: payload.create.title, ...stripTitle(externalToAcb({ manifest: plugin.manifest, types: plugin.types }, plugin.mapping, op.object, payload.create.properties).values) }
        const sent = await sending.sendNewRecord(member, actor, plugin, operation, op, { fields: asked, properties: payload.create.properties }, precheck, { ...decided, approvedBy: approver.userId, author: () => approverWrites(place), approvalId: requestedFor.approvalId ?? null, newLinks }, payload.accountId)
        // A new record's failed write is already answered as a refusal (`answerFor`), which would use the request up: why it
        // stopped is read from there.
        const settled = sent.ok ? sent.value.operation : sent.body.code === 'WRITE_FAILED' ? { state: 'failed', reason: typeof sent.body.reason === 'string' ? sent.body.reason : null } : null
        if (settled && stoppedForApprover(settled)) return approverGone()
        { const no = settled && stoppedStale(settled); if (no) return no }
        // The requester's AI stopped while the account was read or right before the send: nothing left, still pending.
        if (!sent.ok && aiStopped()) return aiStoppedRefusal()
        if (settled && stoppedForAi(settled)) return aiStoppedRefusal()
        // Also when the key store was busy while the account was read (another refusal than a failed write).
        if (!sent.ok && sent.body.reason === VAULT_UNAVAILABLE) return notSentVault()
        return sent.ok ? (sent.value.operation ? ok(sent.value.operation) : refuse('conflict', words(companyId, payload.plugin.id).notSent, { code: 'WRITE_FAILED' })) : sent
      }

      // On a record: it must still be readable, linked through this connection to the same outside object.
      const recordId = payload.record?.id ?? ''
      const row = checks.readable(member, recordId)
      if (!row) return notFound()
      const link = repo.linkOfRecord(recordId)
      if (!link || link.pluginId !== plugin.pluginId || link.connectionId !== plugin.connectionId || link.accountId !== payload.accountId || link.externalId !== payload.externalId) {
        return conflict('この記録は、いまの接続から取り込んだものではありません', 'NOT_LINKED')
      }
      const place = placeOf(row)
      if (!checks.mayRun(member, actor, op.who, recordId, place, plugin.pluginId)) return refuse('forbidden', 'お願いした人には、もうこの操作をする権限がありません', { code: 'NOT_ALLOWED' })

      if (op.kind === 'create') {
        if (!payload.create) return refuse('bad-request', 'payload: a create')
        // What is sent is the payload's own content (not the record's values) to the same linked outside object (checked
        // above): a record that moved on since the request (a step's normal ending moves it) changes neither.
        if (createPolicy(plugin, operation, op) === 'off') return operationOff()
        const precheck = asApproved(precheckFor(member, actor, plugin, op.who, recordId, place, p => createPolicy(p, operation, op) !== 'off'))
        const account = await importer.verifyAccount(companyId, plugin, precheck)
        if (!approverNow()) return approverGone()
        if (aiStopped()) return aiStoppedRefusal()
        { const no = stale(); if (no) return no }
        if (!account.ok || account.accountId !== payload.accountId) return accountRefused(account, words(companyId, payload.plugin.id).accountOfApproval)
        // The ACB words of what is sent, from the payload's raw content (for the operation record and card).
        const fields: Record<string, AcbValue> = {}
        for (const [slot, property] of Object.entries(op.content)) {
          const raw = payload.create.properties[property]
          if (raw !== undefined) fields[slot] = slot === 'at' ? isoOf(raw) : raw
        }
        const row0 = records.newRow(member, actor, plugin, {
          operation, accountId: payload.accountId, object: op.object, externalId: null, recordId, fields: JSON.stringify(fields), written: '', previous: '{}', approvedBy: approver.userId,
        })
        row0.written = JSON.stringify({ ...payload.create.properties, [op.correlationProperty as string]: row0.id })
        const start = startFor(row0, null)
        if (start !== null) return start
        const settled = await sending.sendCreate(companyId, plugin, row0, link.externalId, precheck, decided)
        if (stoppedForApprover(settled)) return approverGone()
        { const no = stoppedStale(settled); if (no) return no }
        if (stoppedForAi(settled)) return aiStoppedRefusal()
        if (stoppedForVault(settled)) return notSentVault()
        return settled.state === 'failed'
          ? refuse('conflict', words(companyId, payload.plugin.id).writeFailed, { code: 'WRITE_FAILED', reason: settled.reason, operation: records.view(companyId, settled) })
          : ok(records.view(companyId, settled))
      }

      // An update: exactly the payload's raw values, only while the outside system still holds rawBefore.
      if (!Array.isArray(payload.changes) || payload.changes.length === 0) return refuse('bad-request', 'payload: changes')
      const names = payload.changes.map(c => c.field)
      const stillWritable = (p: ActivePlugin) => names.every(f => effectiveFieldPolicy(p, p.mapping, operation, f) !== 'off')
      if (!stillWritable(plugin)) return refuse('bad-request', 'いまは書き戻さない欄が含まれています（何も変えていません）', { code: 'FIELD_NOT_WRITABLE' })
      // A request kept from before money was checked as whole yen (#1268): a fraction is never sent.
      if (moneyNotWholeYen(plugin.types[plugin.manifest.objects[link.object]?.recordType ?? ''], plugin.mapping.objects[link.object]?.fields ?? {}, payload.changes).length > 0) {
        return refuse('bad-request', '金額が円の整数ではないため、何も送っていません。金額を直して、もう一度お願いしてください', { code: 'BAD_VALUE' })
      }
      const precheck = asApproved(precheckFor(member, actor, plugin, op.who, recordId, place, stillWritable))
      const externalId = link.externalId
      return serialised(`${companyId}|${plugin.connectionId}|${link.object}|${externalId}`, async () => {
        const open = () => sending.writeUnsettled(companyId, plugin, link.object, externalId)
        const account = await importer.verifyAccount(companyId, plugin, precheck)
        if (!approverNow()) return approverGone()
        if (aiStopped()) return aiStoppedRefusal()
        { const no = stale(); if (no) return no }
        if (!account.ok) { const held = open(); if (held) return held } // The request stays pending.
        if (!account.ok || account.accountId !== payload.accountId) return accountRefused(account, words(companyId, payload.plugin.id).accountOfApproval)
        const props = payload.changes.map(c => c.property)
        const outside = await sending.readBeforeWrite(companyId, plugin, link.accountId, link.object, externalId, props, precheck)
        if (!approverNow()) return approverGone()
        if (aiStopped()) return aiStoppedRefusal()
        { const no = stale(); if (no) return no }
        // The whole precheck again before the answer is written into the record (the plugin off, a renewed connection).
        if (outside && precheck.now?.()) return refuse('unavailable', words(companyId, payload.plugin.id).currentUnreadableNothingChanged, { code: 'OUTSIDE_UNAVAILABLE' })
        if (!outside) return open() ?? refuse('unavailable', words(companyId, payload.plugin.id).currentUnreadableNothingChanged, { code: 'OUTSIDE_UNAVAILABLE' })
        outside.settle()
        importer.applyOne(companyId, plugin, link.accountId, link.object, outside, {}, null, null)
        const now = rawOf(outside.properties, props)
        if (payload.changes.some(c => (c.rawBefore ?? '') !== now[c.property])) {
          // The fields whose value there the record does not hold, though it was just brought in: ACB has no word for it, or
          // the record could not be written. What the record says of them is not what is outside.
          const notHeld = [...importer.notHeld(companyId, plugin, link.object, recordId, outside.properties, names).keys()]
          return conflict(words(companyId, payload.plugin.id).changedAfterApproval, 'CHANGED_OUTSIDE', {
            notHeld,
            current: Object.fromEntries(payload.changes.map(c => [c.field, now[c.property] === '' ? null : now[c.property]])),
          })
        }
        // Asked for over a value the record did not hold: nothing sent, and the request stays pending until it does.
        const over = importer.overNotHeld(companyId, plugin, link.object, recordId, outside.properties, names)
        if (over) return over
        const written = Object.fromEntries(payload.changes.map(c => [c.property, c.rawAfter]))
        const asked = Object.fromEntries(payload.changes.map(c => [c.field, c.after])) as Record<string, AcbValue>
        // Judged again with the record as it is now: nothing sent, and the request stays pending until the fields are there.
        // The approver's own OK at the record's place as it is now (read again each time it is asked).
        const unmet = () => {
          const now = checks.readable(member, recordId)
          return checks.unmetRules(companyId, plugin, { object: link.object, recordId, asked, written, by: { kind: 'human' }, author: now ? approverWrites(placeOf(now)) : undefined })
        }
        const refused = unmet()
        if (refused) return refused
        // The record now holds what the outside holds: the rules its write needs, judged again on it.
        { const no = stale(); if (no) return no }
        const row0 = records.newRow(member, actor, plugin, {
          operation, accountId: payload.accountId, object: link.object, externalId, recordId,
          fields: JSON.stringify(asked), written: JSON.stringify(written), previous: JSON.stringify(Object.fromEntries(props.map(p => [p, now[p]]))), approvedBy: approver.userId,
        })
        // An earlier write may still arrive: nothing sent, the request stays pending.
        const start = startFor(row0, open)
        if (start !== null) return start
        const settled = await sending.sendAndSettle(member, actor, plugin, row0, asked, precheck, unmet, { action: `${plugin.pluginId}.${operation}`, note: decided.note, decision: true, decisionReason: reason, restsOn: () => {
          // The meeting the request named (shown on the card), kept with the decision while the requester may still name it.
          const id = payload.basis?.meetingId
          return typeof id === 'string' ? checks.basisOf(member, id) : null
        } })
        // Stopped before it left because the approver changed: nothing was sent, the request stays pending (not failed).
        if (stoppedForApprover(settled)) return approverGone()
        { const no = stoppedStale(settled); if (no) return no }
        if (stoppedForAi(settled)) return aiStoppedRefusal()
        if (stoppedForVault(settled)) return notSentVault()
        const stopped = refusedByRules(settled, unmet)
        if (stopped) return stopped
        return settled.state === 'failed'
          ? refuse(settled.reason === 'rate-limited' ? 'rate-limited' : 'conflict', words(companyId, payload.plugin.id).writeFailed, { code: 'WRITE_FAILED', reason: settled.reason, operation: records.view(companyId, settled) })
          : ok(records.view(companyId, settled))
      })
    },
  }
  return api
}
