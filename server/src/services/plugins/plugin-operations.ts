/**
 * Typed operations of a connector plugin (milestone 3 P6 + milestone 4 G5,
 * `.claude/rules/plugins.md` "Typed operations", "Creates", "The approval
 * seam"): a person (session) or their AI (record token) asks for
 * `update_deal` / `refresh_deal` on a record, `log_meeting` on a deal (a
 * create attached to a record) or `create_deal` (a create of a record); the
 * core decides, writes the operation record (操作の控え) before sending, sends
 * through the connector and writes the ledger through the engine's external
 * entry. Undo is a new, compensating write of the stored raw previous values
 * (update) or an archive of what ACB made (create), by a person.
 *
 * In order, every check refusing with nothing sent:
 * 1. the record is one the member may read (else the same 404 as a missing
 *    one — AI included: it acts only on what its owner can see); a create of
 *    a record: the folder the record would go to;
 * 2. the plugin runs (`active()`: operator stop, company switch, package,
 *    key, mapping, acknowledged auto fields and creates), the AI is not stopped;
 * 3. the operation's `who` (`viewer` = can read; `ai` only where listed and
 *    only for what the member may do themselves);
 * 4. the AI gives a reason for a decision operation;
 * 5. update: every field is `auto` — judged on the outside property; one
 *    `prior` (stage at best) or `off` field refuses the whole request (review
 *    §6.3); create: the operation's policy is `auto` (`effectiveOperationPolicy`;
 *    a create of a record never is); `prior` → 409 APPROVAL_REQUIRED (a person
 *    approves: `prepareApproval` / `executeApproved` below, the approvals
 *    service builds on them);
 * 6. the version the caller saw is current (update);
 * then, serialised per outside object inside this server (review §5.5):
 * 7. the outside account is the connection's; for an update the outside object
 *    is read again — a difference is brought in first (an `external` entry)
 *    and the request is refused as stale (a read just before detects known
 *    differences; the first connector's object update has no conditional form we can
 *    rely on, so a change made after this read can still be overwritten);
 * 8. right before the send — and the connector asks again after any wait —
 *    every switch, the member's role and the policy are checked again.
 *
 * A write is never re-sent. An update whose answer was lost → `sent-unknown`;
 * reading back the intended values makes it `observed` (who made them is not
 * known: not ACB's confirmed success, never undoable — review §5.6). A create
 * carries its operation id in the declaration's `correlation_property`
 * (`acb_operation_id`); after a lost answer it is looked up by that value
 * (`GET …/{opId}?idProperty=…` when the object has a `get`, else the declared
 * search, only 60 s after the send — an outside search may not see a new object
 * at once — design §4-4). Found → it is ours (the value proves it): `applied`,
 * undoable. Not found → stays `sent-unknown` (reason `not-found`: "not found"
 * never means "does not exist"); a person may then press 「もう一度作る」 (a new
 * operation with a new correlation value, after a warning).
 */
/*
 * The service is composed here from one module per responsibility:
 *
 *   plugin-operation-common.ts     words, the actor, refusals, the per-object serialiser, value helpers
 *   plugin-operation-inputs.ts     reading a body (attached create, create of a record, note / reason)
 *   plugin-operation-checks.ts     steps 1–3 and 8: readable, active, who, policy gates, the precheck
 *   plugin-operation-records.ts    the operation record (操作の控え): new row, receipt, view, answer
 *   plugin-operation-sending.ts    send and settle; reconcile (never re-sent)
 *   plugin-operation-undo.ts       「変更前の値を書き戻す」 / 「作ったものを取り消す」
 *   plugin-operation-approvals.ts  the approval seam (prepareApproval / executeApproved)
 *
 * and this module runs, reads, reconciles and recreates.
 */
import { FULL_ACCESS_ROLES } from '../../../shared/core/permissions'
import { acbToExternal, effectiveFieldPolicy, externalToAcb, notAuto, type AcbValue, type PluginOperation } from '../../../shared/core/plugins'
import { unsettledWrite } from '../../../shared/core/send-outcome'
import type { SimilarRecords } from '../../../shared/types/approvals'
import type { PluginOperationRow } from '../../ports/plugins'
import { OUTSIDE_FALLBACK } from '../../../shared/core/outside-words'
import type { Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import { VAULT_UNAVAILABLE } from '../../ports/secret-cipher'
import { KEY_VAULT_BUSY } from '../../../shared/core/vault-words'
import { createOperationApprovals } from './plugin-operation-approvals'
import { createOperationSimilar } from './plugin-operation-similar'
import { createOperationChecks, createPolicy, fieldsAuto, placeOf } from '../plugin-operation-checks'
import {
  accountRefused, approvalRequired, changedMeanwhile, conflict, createSerialiser, isObj, opNotFound, operationOff, rawOf, same,
  type OperationActor, type OperationView, type PluginOperationDeps, type RunAnswer,
} from './plugin-operation-common'
import { attachedInput, basisOf, noteOf, recordInput } from './plugin-operation-inputs'
import { createOperationRecords, kindOf } from './plugin-operation-records'
import { createOperationSending, refusedByRules } from './plugin-operation-sending'
import { createOperationUndo } from './plugin-operation-undo'
import { pluginAudience } from './plugin-audience'
import type { ActivePlugin } from './plugins'

export {
  CREATE_SEARCH_DELAY_MS, CREATE_UNDO_LABEL, UNDO_LABEL,
  type OperationActor, type OperationView, type PluginOperationDeps,
} from './plugin-operation-common'

/**
 * How many of a record's operations are read for a reader (the newest): the reader is told of fewer (`records.history`
 * keeps 50 after leaving out what they may not see, so what is hidden does not take a place).
 */
export const OPERATIONS_ON_RECORD_MAX = 1000

export function createPluginOperationService(deps: PluginOperationDeps) {
  const { companyData, clock, plugins, importer } = deps
  const serialised = createSerialiser()
  const checks = createOperationChecks(deps)
  const { valuesOf, precheckFor, recordChecks, newRecordChecks, opFor, approvalStepRefusal } = checks
  const records = createOperationRecords({ ...deps, valuesOf })
  const { newRow, view, answerFor } = records
  const sending = createOperationSending({ ...deps, valuesOf, unmetRules: checks.unmetRules, newRow, answerFor })
  const { readBeforeWrite, writeUnsettled, sendAndSettle, sendCreate, reconcileUpdate, reconcileCreate, reconcileArchive, sendNewRecord } = sending
  const undoing = createOperationUndo({ ...deps, checks, records, sending, serialised })
  const approvals = createOperationApprovals({ ...deps, checks, records, sending, serialised })
  const similar = createOperationSimilar({ ...deps, checks })
  /** The member-facing sentences naming the outside system the plugin reaches (outside-words.ts). */
  const words = (companyId: string, pluginId: string) => plugins.outsideWordsFor(companyId, pluginId)

  /** A create attached to a record, run directly (policy `auto`) — also 「もう一度作る」. */
  async function runAttached(
    member: Member, actor: OperationActor, plugin: ActivePlugin, operation: string, op: PluginOperation,
    link: { accountId: string; externalId: string }, recordId: string, place: string, b: Record<string, unknown>,
  ): Promise<Outcome<RunAnswer>> {
    const input = attachedInput(op, b)
    if (!input.ok) return refuse('bad-request', input.error, { code: 'BAD_INPUT' })
    const noted = noteOf(b, op, actor)
    if (!noted.ok) return noted.refusal
    const policy = createPolicy(plugin, operation, op, checks.writeWhen(member, actor))
    if (policy === 'off') return operationOff()
    // What asks only because nobody is there is a request even without the step's `approvals` (prepared for its person).
    if (policy !== 'auto') return (createPolicy(plugin, operation, op) === 'auto' ? null : await approvalStepRefusal(member, actor, plugin.pluginId)) ?? approvalRequired()
    const precheck = precheckFor(member, actor, plugin, op.who, recordId, place, p => createPolicy(p, operation, op, checks.writeWhen(member, actor)) === 'auto')
    const account = await importer.verifyAccount(member.companyId, plugin, precheck)
    if (!account.ok || account.accountId !== link.accountId) return accountRefused(account, words(member.companyId, plugin.pluginId).accountOfRecord)
    const row0 = newRow(member, actor, plugin, {
      operation, accountId: link.accountId, object: op.object, externalId: null, recordId, fields: JSON.stringify(input.fields), written: '', previous: '{}',
    })
    // The correlation value is the operation's own id, written with it before the send.
    row0.written = JSON.stringify({ ...input.properties, [op.correlationProperty as string]: row0.id })
    companyData.forCompany(member.companyId).plugins.insertOperation(row0)
    const settled = await sendCreate(member.companyId, plugin, row0, link.externalId, precheck,
      { note: noted.note.trim() || undefined, decision: op.decision, proposedBy: actor.kind === 'human' ? actor.proposedBy ?? null : null })
    return answerFor(member, settled)
  }

  const service = {
    /**
     * Run a typed operation on a record. `update`: { expectedVersion, fields:
     * { <ACB field>: value }, note? }; `read` (refresh): {}; a create attached
     * to the record (log_meeting): { title, body?, at, outcome?, note? }.
     */
    async run(member: Member, actor: OperationActor, pluginId: string, recordId: string, operation: string, body: unknown, only?: 'update'): Promise<Outcome<RunAnswer>> {
      const c = await recordChecks(member, actor, pluginId, recordId, operation)
      if (c.refusal) return c.refusal
      const { plugin, op, link, place } = c
      // `only`: a caller that may change values and nothing else (a plugin's screen, 「その場で直す」) — not a refresh, not a create.
      if (only !== undefined && op.kind !== only) return refuse('not-found', 'この操作はありません', { code: 'OPERATION_NOT_FOUND' })

      if (op.kind === 'read') {
        // The operation's own `who` asked too, before the read leaves and after it (its precheck), not only reading the record.
        const r = await importer.refreshRecord(member, pluginId, recordId, precheckFor(member, actor, plugin, op.who, recordId, place, () => true), actor)
        return r.ok ? ok({ operation: null, record: { id: recordId, version: r.value.version } }) : r
      }
      const b = isObj(body) ? body : null
      if (!b) return refuse('bad-request', 'The body must be an object')
      if (op.kind === 'create') return runAttached(member, actor, plugin, operation, op, link, recordId, place, b)

      // An update.
      if (!Number.isInteger(b.expectedVersion) || (b.expectedVersion as number) < 0) return refuse('bad-request', 'expectedVersion: the version you saw', { code: 'VERSION_REQUIRED' })
      if (!isObj(b.fields) || Object.keys(b.fields).length === 0 || Object.keys(b.fields).length > 30) return refuse('bad-request', 'fields: { <field>: value } (1–30)')
      const noted = noteOf(b, op, actor)
      if (!noted.ok) return noted.refusal
      const note = noted.note
      // The meeting it rests on (「元の会議」): kept with a decision (sending.ts), only while the actor reads it (asked when written).
      const meetingId = basisOf(b)
      const restsOn = () => meetingId === null ? null : checks.basisOf(member, meetingId)
      const asked = b.fields as Record<string, AcbValue>
      const names = Object.keys(asked)
      // A move to or from a closing stage (won / lost) asks first even where the field is automatic.
      const writeValues = () => ({ asked, current: valuesOf(member.companyId, recordId).fields })
      const policy = notAuto(plugin, operation, names, writeValues(), checks.writeWhen(member, actor))
      if (policy.off.length > 0) return refuse('bad-request', `書き戻さない欄です：${policy.off.join('、')}（何も変えていません）`, { code: 'FIELD_NOT_WRITABLE', fields: policy.off })
      // Before 「承認が要ります」 too: a request that would be refused in the end is not worth making.
      // What asks only because of who writes is a request even without the step's `approvals` (prepared for its person).
      if (policy.prior.length > 0) return (notAuto(plugin, operation, names, writeValues()).prior.length === 0 ? null : await approvalStepRefusal(member, actor, pluginId)) ?? approvalRequired(policy.prior)
      const pkg = { manifest: plugin.manifest, types: plugin.types }
      const translated = acbToExternal(pkg, plugin.mapping, op.object, asked)
      if (!translated.ok) return refuse('bad-request', '書き戻せない値があります（何も変えていません）', { code: 'BAD_VALUE', errors: translated.errors })
      if (valuesOf(member.companyId, recordId).version !== b.expectedVersion) {
        return changedMeanwhile(valuesOf(member.companyId, recordId).version)
      }
      const precheck = precheckFor(member, actor, plugin, op.who, recordId, place, fieldsAuto(operation, names, writeValues, () => checks.writeWhen(member, actor)))

      // What is answered after the outside system was read is for whoever reads the record now (refusalNow).
      return records.refusalNow(member, recordId, await serialised(`${member.companyId}|${plugin.connectionId}|${link.object}|${link.externalId}`, async () => {
        const open = () => writeUnsettled(member.companyId, plugin, link.object, link.externalId)
        const account = await importer.verifyAccount(member.companyId, plugin, precheck)
        if (!account.ok) { const held = open(); if (held) return held }
        if (!account.ok || account.accountId !== link.accountId) return accountRefused(account, words(member.companyId, pluginId).accountOfRecord)
        const properties = Object.keys(translated.properties)
        const outside = await readBeforeWrite(member.companyId, plugin, link.accountId, link.object, link.externalId, properties, precheck)
        // The outside read was awaited: its answer is written locally only while the precheck still holds (as an approval's).
        if (!outside) return open() ?? refuse('unavailable', words(member.companyId, pluginId).currentUnreadableNothingChanged, { code: 'OUTSIDE_UNAVAILABLE' })
        // Refused, not unreachable (a 4xx: nothing was sent, so a run never waits on it as an unknown outcome).
        const stop = precheck.now?.()
        if (stop) return conflict(words(member.companyId, pluginId).currentUnreadableNothingChanged, 'OUTSIDE_UNAVAILABLE', { reason: stop })
        // Someone changed it in the outside system: bring that in first, and refuse the stale request.
        const seen = importer.applyOne(member.companyId, plugin, link.accountId, link.object, outside, {}, null, null)
        const held = outside.settle()
        if (held) return held
        const notHeld = importer.overNotHeld(member.companyId, plugin, link.object, recordId, outside.properties, names)
        if (notHeld) return notHeld
        if (seen?.changed) {
          const now = externalToAcb(pkg, plugin.mapping, link.object, outside.properties).values
          return conflict(words(member.companyId, pluginId).changedFirst, 'VERSION_CONFLICT', {
            version: valuesOf(member.companyId, recordId).version, current: Object.fromEntries(names.map(n => [n, now[n] ?? null])),
          })
        }
        // Another request for this record may have gone first while this one waited (serialised above).
        if (valuesOf(member.companyId, recordId).version !== b.expectedVersion) {
          return changedMeanwhile(valuesOf(member.companyId, recordId).version)
        }
        const previous = rawOf(outside.properties, properties)
        if (same(translated.properties, previous)) {
          return ok({ operation: null, record: { id: recordId, version: valuesOf(member.companyId, recordId).version } })
        }
        // The writer's own OK (`ok_by`), asked again each time (here and right before it leaves): only while they still
        // have the role they pressed with (an owner / admin demoted meanwhile is no longer every rule's OK), and at the
        // record's place as it is now.
        const authorNow = () => {
          if (deps.roleOf(member.companyId, member.userId) !== member.role) return undefined
          const now = checks.readable(member, recordId)
          return now ? { member, actor, place: placeOf(now), askedBy: [] } : undefined
        }
        const unmet = () => checks.unmetRules(member.companyId, plugin, {
          object: op.object, recordId, asked, written: translated.properties, by: actor, gives: f => effectiveFieldPolicy(plugin, plugin.mapping, operation, f) !== 'off',
          author: authorNow(),
        })
        const refused = unmet()
        if (refused) return refused
        const row0 = newRow(member, actor, plugin, {
          operation, accountId: link.accountId, object: link.object, externalId: link.externalId, recordId,
          fields: JSON.stringify(asked), written: JSON.stringify(translated.properties), previous: JSON.stringify(previous),
        })
        if (!companyData.forCompany(member.companyId).plugins.insertOpenOperation(row0)) return open()!
        const settled = await sendAndSettle(member, actor, plugin, row0, asked, precheck, unmet, { action: `${pluginId}.${operation}`, note, decision: op.decision, restsOn })
        return refusedByRules(settled, unmet) ?? answerFor(member, settled)
      }), true)
    },

    /**
     * A create of a record (create_deal): { title, fields: { <ACB field>:
     * value }, note? }. Never `auto` — so a direct request is always refused
     * with 409 APPROVAL_REQUIRED (nothing sent) after every other check; the
     * write happens only through `executeApproved`.
     */
    async createRecord(member: Member, actor: OperationActor, pluginId: string, operation: string, body: unknown): Promise<Outcome<RunAnswer>> {
      const c = await newRecordChecks(member, actor, pluginId, operation)
      if (c.refusal) return c.refusal
      const { plugin, op, place } = c
      const b = isObj(body) ? body : null
      if (!b) return refuse('bad-request', 'The body must be an object')
      const input = recordInput(plugin, op, b)
      if (!input.ok) return refuse('bad-request', input.error, { code: input.code ?? 'BAD_VALUE', ...(input.errors ? { errors: input.errors } : {}) })
      const noted = noteOf(b, op, actor)
      if (!noted.ok) return noted.refusal
      const policy = createPolicy(plugin, operation, op, checks.writeWhen(member, actor))
      if (policy === 'off') return operationOff()
      if (policy !== 'auto') return (await approvalStepRefusal(member, actor, pluginId)) ?? approvalRequired()
      // Not reached while createPolicy holds (a create of a record is never auto); kept as the one send path.
      const precheck = precheckFor(member, actor, plugin, op.who, null, place, p => createPolicy(p, operation, op, checks.writeWhen(member, actor)) === 'auto', { creates: op.object })
      return sendNewRecord(member, actor, plugin, operation, op, input, precheck, { note: noted.note, approvedBy: null })
    },

    /**
     * Similar existing records before a create of a record (design §6-3,
     * plugins.md "Similar records"; `plugin-operation-similar.ts`): by the
     * operation's `similar` — the same 相手 in ACB, the connector's search, the
     * title's words — only records the member may read, at most SIMILAR_MAX.
     */
    similarRecords: (member: Member, pluginId: string, operation: string, input: { title: string; meetingId: string | null }): Promise<Outcome<SimilarRecords>> =>
      similar(member, pluginId, operation, input),

    /** The operation (only for someone who may read its record). */
    async get(member: Member, pluginId: string, operationId: string): Promise<Outcome<{ operation: OperationView }>> {
      const op = await opFor(member, pluginId, operationId)
      return op ? ok({ operation: view(member.companyId, op) }) : opNotFound()
    },

    /**
     * The plugin's writes to the outside system on a record the member reads now (newest first, at most
     * `OPERATIONS_ON_RECORD_MAX`), and the outside system's display name. No await: read and checked at once.
     */
    operationsOn(member: Member, pluginId: string, recordId: string): Outcome<{ operations: PluginOperationRow[]; outside: string }> {
      if (!checks.readable(member, recordId)) return opNotFound()
      return ok({
        operations: companyData.forCompany(member.companyId).plugins.operationsOn(pluginId, recordId, OPERATIONS_ON_RECORD_MAX),
        outside: plugins.outsideLabel(member.companyId, pluginId) ?? OUTSIDE_FALLBACK,
      })
    },


    undo: undoing.undo,
    undoableOn: undoing.undoableOn,

    /**
     * Read the outside system again for an operation whose answer was lost
     * (owner/admin or its actor). Allowed while the plugin is stopped or off
     * (collecting facts is not a new write, review §6.5). Never re-sends.
     */
    async reconcile(member: Member, pluginId: string, operationId: string): Promise<Outcome<{ operation: OperationView }>> {
      const op = await opFor(member, pluginId, operationId)
      if (!op) return opNotFound()
      if (op.actorId !== member.userId && !FULL_ACCESS_ROLES.has(member.role)) return refuse('forbidden', '自分の変更か、管理者だけが確かめられます', { code: 'NOT_ALLOWED' })
      const kind = kindOf(op)
      // An update left by a server that stopped, or one the record could not be written for: looked at too.
      const settledAlready = (o: PluginOperationRow) => (kind === 'create' ? o.state !== 'sent-unknown' : unsettledWrite(o.state) === null)
      if (settledAlready(op)) return ok({ operation: view(member.companyId, op) })
      const active = await plugins.active(member.companyId, pluginId, { collectingFacts: true })
      if (!active.ok) return conflict(words(member.companyId, pluginId).cannotRead, 'PLUGIN_NOT_ACTIVE', { problem: active.problem })
      if (active.plugin.connectionId !== op.connectionId) return conflict('この変更は別の接続でしたものです', 'ACCOUNT_CHANGED')
      const account = await importer.verifyAccount(member.companyId, active.plugin, async () => null)
      // A write already sent is looked up here: never said to be not sent.
      if (!account.ok && account.reason === VAULT_UNAVAILABLE) return refuse('unavailable', KEY_VAULT_BUSY.error, { code: KEY_VAULT_BUSY.code })
      if (!account.ok || account.accountId !== op.accountId) return conflict(words(member.companyId, pluginId).changeOfOtherAccount, 'ACCOUNT_CHANGED')
      const settled = kind === 'create' ? await reconcileCreate(member.companyId, active.plugin, op)
        : kind === 'undo' && op.previous === '{}' ? await reconcileArchive(member.companyId, active.plugin, op)
          // After any write on its way to the same object (the serialiser): the row is then as that write left it.
          : await serialised(`${member.companyId}|${op.connectionId}|${op.object}|${op.externalId}`, async () => {
            const now = companyData.forCompany(member.companyId).plugins.operation(op.id) ?? op
            return settledAlready(now) ? now : reconcileUpdate(member.companyId, active.plugin, now)
          })
      // Answered after the outside system: the operation's record is read as it is now (the facts are kept either way);
      // one on no record, by the same rule as before the awaits with the role now — its actor, or an owner / admin.
      if (settled.recordId === null) {
        const role = deps.roleOf(member.companyId, member.userId)
        if (role === null || (op.actorId !== member.userId && !FULL_ACCESS_ROLES.has(role))) return opNotFound()
      }
      const answer = records.refusalNow(member, settled.recordId, ok({ operation: view(member.companyId, settled) }), true)
      return answer.ok ? answer : opNotFound()
    },

    /**
     * 「もう一度作る」 (a person only, design §4-4): only for a create whose
     * answer was lost and which reconciling did not find (`not-found`), by its
     * actor or an owner / admin, with `{ confirm: true }` after
     * the warning (`recreateWarning`). Looks it up once more first; then runs the same
     * create as a NEW operation (new correlation value) with every check of a
     * direct run — a create needing approval stays refused (APPROVAL_REQUIRED).
     */
    async recreate(member: Member, pluginId: string, operationId: string, body: unknown): Promise<Outcome<RunAnswer>> {
      const op = await opFor(member, pluginId, operationId)
      if (!op) return opNotFound()
      if (op.actorId !== member.userId && !FULL_ACCESS_ROLES.has(member.role)) return refuse('forbidden', '自分の（自分の AI の）操作か、管理者だけがもう一度作れます', { code: 'NOT_ALLOWED' })
      if (kindOf(op) !== 'create' || op.state !== 'sent-unknown' || op.reason !== 'not-found' || op.replacedBy !== null) {
        return conflict(words(member.companyId, pluginId).notRecreatable, 'NOT_RECREATABLE', { state: op.state, reason: op.reason })
      }
      const warning = words(member.companyId, pluginId).recreateWarning
      if (!isObj(body) || body.confirm !== true) return conflict(warning, 'RECREATE_NEEDS_CONFIRMATION', { warning })
      const human: OperationActor = { kind: 'human', ...(typeof body.conversationId === 'string' ? { conversationId: body.conversationId.slice(0, 200) } : {}) }
      // Look once more (the first answer may have been "not yet").
      const facts = await plugins.active(member.companyId, pluginId, { collectingFacts: true })
      if (facts.ok && facts.plugin.connectionId === op.connectionId) {
        const again = await reconcileCreate(member.companyId, facts.plugin, op)
        if (again.state !== 'sent-unknown' || again.reason !== 'not-found') return answerFor(member, again)
      }
      const asked = JSON.parse(op.fields) as Record<string, AcbValue>
      let result: Outcome<RunAnswer>
      if (op.recordId === null) {
        const { title, ...fields } = asked
        result = await service.createRecord(member, human, pluginId, op.operation, { title, fields })
      } else {
        result = await service.run(member, human, pluginId, op.recordId, op.operation, asked)
      }
      // The replacement is recorded whenever one was sent — also when its answer is withheld from someone who lost the
      // record meanwhile (`effect`): the original is then no longer recreatable, so it is never sent a third time.
      const replacement = result.ok ? result.value.operation?.id ?? null : result.effect?.ref.kind === 'plugin-operation' ? result.effect.ref.id : null
      if (replacement) companyData.forCompany(member.companyId).plugins.updateOperation(op.id, { replacedBy: replacement }, clock.now())
      return result
    },

    /** Who sees a record this plugin makes now (plugins.md "Who sees its records"); null = its folder alone decides. */
    newRecordAudience: (companyId: string, pluginId: string) => pluginAudience(companyData.forCompany(companyId), pluginId),
    prepareApproval: approvals.prepareApproval,
    executeApproved: approvals.executeApproved,
    /** Business roles in an operation's `who` (plan C3): bound once by the plugins lane. */
    useRoles: checks.useRoles,
    usePinnedSteps: checks.usePinnedSteps,
    /** What a contract-3 call shares with an operation (services/plugins/plugin-calls.ts). */
    gate: { callStepRefusal: checks.callStepRefusal, mayRunAt: checks.mayRunAt, precheckFor: checks.precheckFor },
  }
  return service
}

export type PluginOperationService = ReturnType<typeof createPluginOperationService>
