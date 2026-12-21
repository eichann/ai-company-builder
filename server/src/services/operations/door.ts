// これを外すと起きる事故：入口ごとに判定を持ち、1つの入口だけが、取り消した後の記録・渡していない記録やつながり・承認の要る操作の実行を通してしまう（#455・#1210・#1211）
/**
 * The door: the one function every entrance calls to reach the company's business operations (design
 * 「業務の操作の口をひとつに」 12/20, reshaped 「入口 → 本人と範囲 → 出どころごとの道具」 12/21; plan 4b B6 「橋の関所」 for
 * the bridge). It does five things only, each in one place whichever entrance calls:
 *
 * 1. who calls, through which entrance, as what (`Caller`: one small function per entrance, which builds nothing else);
 * 2. whether the operation is listed for that entrance (registry.ts, the operation's `surfaces`) and its arguments
 *    have the operation's shape (`call`);
 * 3. the call's scope (`scopeOf`), put into the tools of the operation's source and kind (operation.ts), each source's
 *    tools written once (`recordsTools`, `worksTools`). The records are reached only through a grant; for the bridge
 *    the scope is the overlap of
 *    - what the company granted the plugin: the version the frame runs is one the agent policy lists now (contract-2
 *      business plugin, turned on, on the shelf for this company, not stopped by the operator, the fingerprint the
 *      company chose — `pluginsFor`, the same list the app keeps packages by) and its package declares a screen with
 *      this bridge version (`ui.bridge`);
 *    - the plugin's own types, as it hands them to this entrance (`hands`, shared/core/plugin-hands-declaration.ts:
 *      the types and fields; without it every type and field, as before) — a read answers with records built from
 *      the handed fields only (handed.ts), and a field not handed is never searched or sorted by;
 *    - an action only when its type says `via: [… plugin …]` (the engine's rule), a plugin operation only when the
 *      business plugin's use says so — and then only as an approval request;
 *    - the person's own rights: every call runs as the member (their session), through the same services as the
 *      core's screens (read filters, `who`…);
 * 4. that this still holds: after any await, before anything is answered, the grant, the membership and the record
 *    are asked again (`stillNow` / `holdsNow`, authorization review follow-ups #1210・#1211);
 * 5. the one refusal (`PLUGIN_BRIDGE_REFUSED`) that tells nothing apart — another company's plugin, one turned off,
 *    a type that is not the plugin's, a record the person cannot read and a missing one look the same.
 *
 * What a record shows, an action's rules, an approval's conditions stay in their own areas (records, record engine,
 * approvals), reached through `deps`. A change made through the bridge is recorded as the person's, with `via` =
 * the plugin and version (ledger cause `plugin`).
 */
import { PLUGIN_BRIDGE_VERSION, bridgeVersionOf, type PluginBridgeOp } from '../../../shared/types/plugin-bridge'
import type { DistributedPlugin } from '../../../shared/types/plugins'
import type { RecordDetail, RecordQueryResult, RecordSummary } from '../../../shared/types/records'
import { callOf, isMoneyField, reaches, type TypeDefinition } from '../../../shared/core/record-types'
import { handedTypes, type HandedCreate } from '../../../shared/core/plugin-hands-declaration'
import { countRows, sumRows } from '../../../shared/core/record-aggregates'
import { COMPUTE_LIMITS, computeInputOf, computeInputProblem, runTable, type ComputeInput, type ComputeRows, type PluginCompute } from '../../../shared/core/plugin-compute-declaration'
import { runCompute } from '../../../shared/core/plugin-compute-run'
import { canonicalJson } from '../../../shared/core/fixed-content'
import type { ComputeConfirmation, ComputeConfirmations, ComputeSandbox } from '../../ports/compute'
import { newRecordId } from '../../../shared/core/records'
import { sha256Hex } from '../../lib/content-hash'
import type { WorkSource } from '../../../shared/core/works'
import type { Member } from '../access'
import type { HeldInWrite } from '../../ports/transactions'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import type { PluginShelf } from '../plugins'
import type { ActorInput } from '../record-engine'
import { handedLink, handedRecord, isHanded, type HandedFields, type HandedRecord } from './handed'
import type { ZodType } from 'zod'
import { refused, type AnyOperation, type ApprovalRequestTools, type ComputeTools, type DeclaredActionTools, type KindOf, type Operation, type OperationSource, type ReadTools, type Surface, type ToolsOf } from './operation'
import { OPERATIONS } from './registry'

export interface OperationsDoorDeps {
  /** What the company's apps may keep now (services/plugins/plugin-distribution.ts `pluginsFor`). */
  listed: (companyId: string) => Promise<DistributedPlugin[]>
  /** The same list's answer for one version now, with no await (plugin-distribution.ts `listedNow`). */
  listedNow: (companyId: string, pluginId: string, version: string, fingerprint: string) => boolean
  shelf: Pick<PluginShelf, 'find'>
  records: {
    query(member: Member, body: unknown): Outcome<RecordQueryResult>
    /**
     * The record and its record links, read with no await between the read check and the answer (records.ts
     * `detailNow`, second authorization review #3): a frame never gets what was read before a revocation.
     */
    get(member: Member, recordId: string): Outcome<RecordDetail>
    /** Every record of a query the member reads now, not a page, for a count or a sum (records.ts `queryAll`). */
    all(member: Member, body: unknown): Outcome<{ records: RecordSummary[]; complete: boolean }>
    /** A type's definition now in the member's company (records.ts `typeOf`): its field kinds and money. */
    typeOf(member: Member, type: string): TypeDefinition | null
  }
  /** The display names of the company's members among `ids` (services/people-names.ts `namesIn`). */
  names(member: Member, ids: string[]): Record<string, string>
  /** Whether the member holds a role of `pluginId` by the company's assignment (services/plugins/plugin-roles.ts `holders`). */
  holdsRole(companyId: string, pluginId: string, role: string, userId: string): boolean
  /** The core's place check before a create (record-engine/create.ts `checkPlace`: a folder that is there and placeable). */
  checkPlace(member: Member, body: unknown): Promise<Outcome<null>>
  /** The core's create as `member`, with the id chosen here (record-engine/create.ts `create`). */
  create(member: Member, actor: ActorInput, body: unknown, chosen: { id: string }, held?: HeldInWrite<Refusal>): Outcome<{ record: RecordSummary }>
  /** The membership now (null = no longer a member): read again after the grant's await (second authorization review #3). */
  memberNow: (companyId: string, userId: string) => Member | null
  /** `held`: checked right before the action's write and kept right after it, in its own transaction (ports/transactions.ts). */
  act(member: Member, actor: ActorInput, recordId: string, action: string, body: unknown, held?: HeldInWrite<Refusal>): Promise<Outcome<unknown>>
  /** Make (never run) an approval request for a plugin operation (services/approvals.ts `request`). */
  requestApproval(member: Member, actor: ActorInput, pluginId: string, recordId: string | null, operation: string, body: unknown, held?: HeldInWrite<Refusal>): Promise<Outcome<unknown>>
  /** An approval request's card as `member` sees it now (services/approvals.ts `get`): the card answered after a request. */
  approvalCard(member: Member, approvalId: string): Promise<Outcome<{ approval: unknown }>>
  /** Where a 業務の関数's file runs (adapters/compute-sandbox.ts: QuickJS, no host functions, limits). */
  compute: ComputeSandbox
  /** A confirmed answer, kept with what it was confirmed for (append-only; never logged). */
  confirmations: ComputeConfirmations
  now: () => string
  /** 任せた仕事 (services/works): the member's own, through its own rules (who sees what, the moves at the version shown). */
  works: {
    list(member: Member, view: 'mine' | 'check'): Outcome<unknown>
    create(member: Member, body: unknown): Promise<Outcome<unknown>>
    confirm(member: Member, workId: string, body: unknown): Promise<Outcome<unknown>>
    drop(member: Member, workId: string, body: unknown): Outcome<unknown>
    stop(member: Member, workId: string): Outcome<unknown>
  }
}

/**
 * Where a 任せた仕事 asked through each entrance was asked from (shared/core/works.ts `WORK_SOURCES`): the door's to set,
 * never the operation's. null: that entrance makes no draft (its source is not one a work can keep yet).
 */
const WORK_SOURCE_OF: { readonly [S in Surface]: WorkSource | null } = { bridge: null, phone: 'phone' }

/**
 * Who is acting: the person themself. An AI acting for them (the consultation AI, the AI of a plugin's step, the
 * person's own AI over MCP) joins as another member of this union, naming which AI — added, never by rewriting
 * an entrance; the tools then see it (the engine's actor) and the scope can narrow on it.
 */
type Who = { kind: 'human' }
const HUMAN: Who = { kind: 'human' }
/**
 * Who came, through which entrance, as what: all an entrance hands the door. One call is one request and one answer:
 * a run that streams progress or waits for a person's press sits beside the door, never inside it.
 */
type Caller =
  | { surface: 'bridge'; member: Member; who: Who; plugin: { id: string; version: string } }
  | { surface: 'phone'; member: Member; who: Who }
/** Each source's tools for one call; null: the caller has no scope in that source (the one refusal). */
type SourceTools = { [S in keyof ToolsOf]: ToolsOf[S] | null }

/** An operation with its own source's tools, the kind read off the operation: it cannot be handed another kind's. */
function runWith<S extends OperationSource, K extends KindOf<S>>(op: Operation<S, K, ZodType>, tools: ToolsOf[S], input: unknown) {
  return op.run(tools[op.kind], input)
}
const unreachable = (x: never): never => { throw new Error(`unknown source: ${String((x as { source?: unknown }).source)}`) }

const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)
/** A 業務の関数's answer now; for a function, the rows it ran on (canonical JSON) — null for a table, which reads none. */
type Computed = { name: string; c: PluginCompute; input: ComputeInput; answer: Record<string, unknown>; rows: string | null }
/** Ids asked per query when looking for names (the records query's `in` takes 50). */
const NAMES_PER_QUERY = 50

export function createOperationsDoor(deps: OperationsDoorDeps) {
  /** The listed operation an entrance may call by this name, else null. */
  const listedFor = (surface: Surface, name: string): AnyOperation | null =>
    OPERATIONS.find(o => o.name === name && o.surfaces.includes(surface)) ?? null

  /**
   * The records a plugin's screen is granted now: the package the frame runs, when the company grants it a bridge now;
   * else null. `speaks`: the screen's own bridge version has the op (an op newer than it is not its to call: its app
   * may not show it otherwise).
   */
  async function granted(member: Member, pluginId: string, version: string) {
    const listed = (await deps.listed(member.companyId)).find(p => p.id === pluginId && p.version === version)
    // The list was awaited: turned off, moved on or unpinned meanwhile → not granted.
    if (!listed || !deps.listedNow(member.companyId, pluginId, version, listed.fingerprint)) return null
    const found = deps.shelf.find(member.companyId, pluginId, version)
    if (!found) return null
    const m = found.pkg.manifest
    // A screen of any bridge version this server speaks (an op only from its own version on: `bridge` below).
    if (m.role !== 'business' || m.ui === null || !Number.isInteger(m.ui.bridge) || m.ui.bridge < 1 || m.ui.bridge > PLUGIN_BRIDGE_VERSION) return null
    const handed = handedTypes(m, 'bridge')
    // The fields handed of each type handed (null: every field).
    const fields = new Map<string, HandedFields>([...handed].map(([t, h]) => [t, h.fields === null ? null : new Set(h.fields)]))
    // `hands.bridge` written: the screen is held to it in full (links and approval cards too, below).
    // The creates the plugin declares for its screen, by type.
    const creates = new Map<string, HandedCreate>([...handed].flatMap(([t, h]) => (h.create ? [[t, h.create] as [string, HandedCreate]] : [])))
    const bridge = m.ui.bridge
    return {
      id: pluginId, version, manifest: m, functions: found.pkg.functions ?? {}, types: new Set(handed.keys()), fields, creates, narrowed: m.hands?.bridge !== undefined, fingerprint: listed.fingerprint,
      speaks: (op: AnyOperation) => bridgeVersionOf(op.name as PluginBridgeOp) <= bridge,
    }
  }
  type Grant = NonNullable<Awaited<ReturnType<typeof granted>>>
  interface Scope { member: Member; records: Grant | null; workSource: WorkSource | null }

  /** What the caller came with is granted now (awaited: the one await before an operation runs); null: refused. */
  async function grantOf(caller: Caller): Promise<{ records: Grant | null } | null> {
    if (caller.surface !== 'bridge') return { records: null }
    const records = await granted(caller.member, caller.plugin.id, caller.plugin.version)
    return records ? { records } : null
  }

  /**
   * The call's scope, for every entrance in one place, with no await (the operation runs in the same synchronous
   * stretch): the operation is one the grant speaks, who calls now (the membership read again after the grant's
   * await: a member removed or demoted meanwhile reads with what they have now), and what each source lets them
   * reach — the records only through a grant (today a plugin's screen: its types and fields, `hands`), the 任せた仕事
   * always (their own, by the works' rules), a draft marked with where it was asked from. Null: the one refusal.
   */
  function scopeOf(caller: Caller, grant: { records: Grant | null }, op: AnyOperation): Scope | null {
    const g = grant.records
    if (g !== null && (!g.speaks(op) || !deps.listedNow(caller.member.companyId, g.id, g.version, g.fingerprint))) return null
    const member = deps.memberNow(caller.member.companyId, caller.member.userId)
    if (!member) return null
    return { member, records: grant.records, workSource: WORK_SOURCE_OF[caller.surface] }
  }

  /**
   * The 任せた仕事 tools, written once: the member's own, through the works' rules. A draft is marked with where it was
   * asked from (the scope's, from the entrance; null: none is made).
   */
  function worksTools(member: Member, from: WorkSource | null): ToolsOf['works'] {
    return {
      read: { list: view => deps.works.list(member, view) },
      'declared-action': {
        draft: async d => (from === null ? refused() : deps.works.create(member, { ...d, source: from, conversationId: null, confirm: false })),
        confirm: (workId, body) => deps.works.confirm(member, workId, body),
        drop: async (workId, body) => deps.works.drop(member, workId, body),
        stop: async workId => deps.works.stop(member, workId),
      },
    }
  }

  /**
   * Run one listed operation with the tools of its source and kind (no other way to call `run`). A source the caller
   * has no scope in (null) is the one refusal. A read answers with no await.
   */
  async function run(op: AnyOperation, input: unknown, tools: SourceTools): Promise<Outcome<{ status: 200 | 202; value: unknown }>> {
    let ran: Outcome<unknown> | Promise<Outcome<unknown>>
    // One case per source (a new source fails to compile until it has one); the kind is read off the operation.
    switch (op.source) {
      case 'records': if (tools.records === null) return refused(); ran = runWith(op, tools.records, input); break
      case 'compute': if (tools.compute === null) return refused(); ran = runWith(op, tools.compute, input); break
      case 'works': if (tools.works === null) return refused(); ran = runWith(op, tools.works, input); break
      default: return unreachable(op)
    }
    const r = ran instanceof Promise ? await ran : ran
    return r.ok ? ok({ status: op.output.status, value: r.value }) : r
  }

  /**
   * The records tools, and the plugin's 業務の関数 on what the same grant hands it, written once: every tool keeps to the grant's scope itself (an operation cannot reach past it
   * by leaving a check out), and after any await asks the grant, the membership and the record again (`stillNow` /
   * `holdsNow`). `asked`: who the entrance said came; `member`: that membership as the scope read it.
   */
  function recordsTools({ member: asked, who }: Caller, member: Member, plugin: Grant): Pick<ToolsOf, 'records' | 'compute'> {
    const caller: { member: Member; actor: ActorInput } = { member, actor: { kind: who.kind, via: { plugin: plugin.id, version: plugin.version } } }
    /** A record of the plugin's types the person can read, else null (one answer for all the rest). */
    const recordOf = (recordId: unknown, as: Member = caller.member) => {
      if (typeof recordId !== 'string') return null
      const got = deps.records.get(as, recordId)
      return got.ok && plugin.types.has(got.value.record.type) ? got.value : null
    }
    type Held = { member: Member; record: RecordDetail['record'] | null }
    /**
     * After a write's await (the engine, an approval request): the grant, the membership and the record asked again
     * before anything is answered (authorization review follow-up) — the plugin stopped, turned off or moved on, the
     * person removed, or the record taken from them meanwhile → the one refusal, nothing of it handed out.
     */
    const stillNow = async (recordId: string | null): Promise<Held | null> => {
      if (!(await granted(asked, plugin.id, plugin.version))) return null
      return holdsNow(recordId)
    }
    /**
     * The synchronous part of `stillNow` (no await): the grant as listed now, the membership (with `role`, unchanged
     * since it was read) and the record. Asked last, after any await that builds what is answered (authorization review
     * follow-up round 3: the card of a request, built after `stillNow`).
     */
    const holdsNow = (recordId: string | null, role?: string): Held | null => {
      if (!deps.listedNow(asked.companyId, plugin.id, plugin.version, plugin.fingerprint)) return null
      const now = deps.memberNow(asked.companyId, asked.userId)
      if (now === null || (role !== undefined && now.role !== role)) return null
      if (recordId === null) return { member: now, record: null }
      const fresh = recordOf(recordId, now)
      return fresh ? { member: now, record: fresh.record } : null
    }
    /** A ledger line of record links (`links.*`, ids comma-joined) only when every record it names is one the screen may read now. */
    const linksShown = (value: unknown, as: Member): boolean => {
      if (value === null || value === undefined || value === '') return true
      if (typeof value !== 'string') return false
      return value.split(',').every(id => recordOf(id, as) !== null)
    }
    /** The handed fields of a type of the scope (null: every field). */
    const fieldsOf = (type: string): HandedFields => {
      const f = plugin.fields.get(type)
      return f === undefined ? new Set() : f
    }
    /**
     * A query names only handed fields: to filter by, or to sort by (else its matches or their order would tell). With
     * `hands.bridge` written, it starts only from a record the screen may read (`linkedTo`, `link`), one step away:
     * whether another kind of record is there, or reaches further, is not the screen's to learn.
     */
    const asksHandedOnly = (body: Record<string, unknown>): boolean => {
      if (plugin.narrowed) {
        const from = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as { id?: unknown }).id : undefined)
        if (body.linkedTo !== undefined && (recordOf(from(body.linkedTo)) === null || ![undefined, 1].includes((body.linkedTo as { hops?: unknown }).hops as number))) return false
        if (body.link !== undefined && recordOf(from(body.link)) === null) return false
      }
      const fields = fieldsOf(String(body.type))
      if (fields === null) return true
      const named = [
        ...(body.fields && typeof body.fields === 'object' && !Array.isArray(body.fields) ? Object.keys(body.fields) : []),
        ...(body.sort && typeof body.sort === 'object' && typeof (body.sort as { field?: unknown }).field === 'string' ? [(body.sort as { field: string }).field] : []),
      ]
      return named.every(n => isHanded(fields, n))
    }
    /**
     * The records of one handed type the caller reads now, as handed — for a count, a sum or names. Every field it
     * filters or groups by (`also`) is a handed one; `complete` false when not all could be read.
     */
    const handedRows = (body: { type: string; state?: unknown; fields?: unknown }, also: readonly string[], as: Member = caller.member): Outcome<{ rows: HandedRecord[]; complete: boolean }> => {
      if (!plugin.types.has(body.type) || !asksHandedOnly(body) || !also.every(n => isHanded(fieldsOf(body.type), n))) return refused()
      const r = deps.records.all(as, { type: body.type, ...(body.state !== undefined ? { state: body.state } : {}), ...(body.fields !== undefined ? { fields: body.fields } : {}) })
      if (!r.ok) return r
      const fields = fieldsOf(body.type)
      return ok({ rows: r.value.records.map(x => handedRecord(x, fields)), complete: r.value.complete })
    }
    /** The handed fields of a type of the scope that hold people (`kind: person`), by its definition now. */
    const personFields = (type: string): string[] => {
      const def = deps.records.typeOf(caller.member, type)
      return def ? Object.entries(def.fields).filter(([n, f]) => f.kind === 'person' && f.source === 'server' && isHanded(fieldsOf(type), n)).map(([n]) => n) : []
    }
    /**
     * What a 業務の関数's function reads: of each type of its `reads`, every record the caller reads now, as handed to
     * this entrance (no await). More than one answer reads, or than a function may be given: refused, never a part.
     */
    const rowsFor = (c: PluginCompute, as: Member = caller.member): Outcome<ComputeRows> => {
      const rows: ComputeRows = {}
      for (const type of c.reads) {
        const r = handedRows({ type }, [], as)
        if (!r.ok) return refused()
        if (!r.value.complete || r.value.rows.length > COMPUTE_LIMITS.rowsPerType) {
          return refuse('conflict', `読む記録が多すぎます（1つの型につき ${COMPUTE_LIMITS.rowsPerType} 件まで）`, { code: 'COMPUTE_TOO_MANY' })
        }
        rows[type] = r.value.rows.map(x => ({ id: x.id, title: x.title, state: x.state, fields: { ...x.fields } }))
      }
      return ok(rows)
    }
    /**
     * The plugin's 業務の関数 `name` on the caller's values (each of its declared kind) and, for a function, the rows it
     * reads now — run in the sandbox. After the sandbox's await, the grant and the membership are asked again and the
     * rows read again with no await: the answer is only handed out when they are the ones it ran on.
     */
    const computeNow = async (name: unknown, input: unknown): Promise<Outcome<Computed>> => {
      const c = typeof name === 'string' && plugin.manifest.compute ? own(plugin.manifest.compute, name) : undefined
      if (!c) return refused()
      const problem = computeInputProblem(c, input)
      if (problem !== null) return refuse('bad-request', problem, { code: 'COMPUTE_INPUT' })
      const values = input as Record<string, unknown> | undefined
      const given = computeInputOf(c, values)
      if (c.rule.kind === 'table') return ok({ name: name as string, c, input: given, answer: runTable(c.rule, given), rows: null })
      const rows = rowsFor(c)
      if (!rows.ok) return rows
      const ran = await runCompute(c, values, rows.value, own(plugin.functions, c.rule.file) ?? null, deps.compute.run)
      if (!(await stillNow(null))) return refused()
      // The membership as it is now (a demotion meanwhile reads less): the rows read again as that member.
      const held = holdsNow(null)
      if (!held) return refused()
      const again = rowsFor(c, held.member)
      if (!again.ok) return again
      if (canonicalJson(again.value) !== canonicalJson(rows.value)) return refuse('conflict', '計算している間に記録が変わりました。もう一度確かめてください', { code: 'COMPUTE_CHANGED' })
      if (!ran.ok) return refuse('conflict', ran.message, { code: 'COMPUTE_FAILED' })
      return ok({ name: name as string, c, input: given, answer: ran.answer, rows: canonicalJson(rows.value) })
    }
    const changedAnswer = (c: PluginCompute) => refuse('conflict', `「${c.label}」の答えが、確かめた時と変わりました。画面でもう一度確かめてから押してください`, { code: 'COMPUTE_CHANGED' })
    /**
     * A confirmation (`computed: { name, input?, answer }` on an action, a create or an approval request): the answer
     * the screen showed must be the one computed now, else nothing is done and the caller is told why (with the answer
     * now, to show).
     */
    const confirm = async (computed: unknown): Promise<Outcome<Computed>> => {
      if (computed === null || typeof computed !== 'object' || Array.isArray(computed)) return refused()
      const { name, input, answer, ...rest } = computed as Record<string, unknown>
      if (Object.keys(rest).length > 0 || answer === undefined) return refused()
      const now = await computeNow(name, input)
      if (!now.ok) return now
      let same = false
      try { same = canonicalJson(answer) === canonicalJson(now.value.answer) } catch { same = false }
      return same ? now : changedAnswer(now.value.c)
    }
    /**
     * What a confirmation holds in the write's own transaction (owner decision 12/21): right before the write, the
     * answer is still the one confirmed — a table answers again from the same values; a function (pure) answers the
     * same while the rows it ran on are still what the caller reads — else nothing is written; right after it, the
     * answer is kept with what was written. So neither is ever there without the other.
     */
    const heldFor = (done: Computed | null, op: ComputeConfirmation['op']): HeldInWrite<Refusal> | undefined => {
      if (done === null) return undefined
      const { c, name, input, answer, rows } = done
      return {
        check() {
          const as = deps.memberNow(caller.member.companyId, caller.member.userId)
          if (!as) return refused()
          const now = c.rule.kind === 'table' ? null : rowsFor(c, as)
          const same = c.rule.kind === 'table' ? canonicalJson(runTable(c.rule, input)) === canonicalJson(answer) : now !== null && now.ok && canonicalJson(now.value) === rows
          return same ? null : changedAnswer(c)
        },
        keep(target) {
          const { companyId, userId } = caller.member
          const written = op === 'approval' ? null : deps.records.get(caller.member, target)
          deps.confirmations.keep({
            companyId, pluginId: plugin.id, pluginVersion: plugin.version, name, input: canonicalJson(input), answer: canonicalJson(answer),
            userId, op, target, targetVersion: written?.ok ? written.value.record.version : null, at: deps.now(),
          })
        },
      }
    }
    // Every tool keeps to the call's scope itself: an operation cannot reach past it by leaving a check out.
    const read: ReadTools = {
      query(body) {
        if (!plugin.types.has(body.type) || !asksHandedOnly(body)) return refused()
        const r = deps.records.query(caller.member, body)
        if (!r.ok) return r
        const fields = fieldsOf(body.type)
        return ok({ ...r.value, records: r.value.records.map(x => handedRecord(x, fields)) })
      },
      // Only what the screen's scope covers: links to records of the handed types (no files), each as handed.
      record(recordId) {
        const detail = recordOf(recordId)
        if (!detail) return null
        const links = detail.links.flatMap(l => (l.record !== undefined && plugin.types.has(l.record.type)
          ? [handedLink({ ...l, record: l.record }, fieldsOf(l.record.type))] : []))
        return { record: handedRecord(detail.record, fieldsOf(detail.record.type)), links }
      },
      count(body) {
        const rows = handedRows(body, body.by !== undefined ? [body.by] : [])
        return rows.ok ? ok(countRows(rows.value.rows, rows.value.complete, body.by)) : rows
      },
      sum(body) {
        const rows = handedRows(body, [body.field, ...(body.by !== undefined ? [body.by] : [])])
        if (!rows.ok) return rows
        // Only a number field of the type (a money one adds whole yen): another kind has no total.
        const def = deps.records.typeOf(caller.member, body.type)
        const f = def && Object.prototype.hasOwnProperty.call(def.fields, body.field) ? def.fields[body.field] : undefined
        if (!def || !f || f.kind !== 'number' || f.source !== 'server') return refused()
        return ok(sumRows(rows.value.rows, rows.value.complete, body.field, isMoneyField(def, body.field), body.by))
      },
      // Names only for ids found in a handed person field of a record the caller reads now: never a member list.
      names(ids) {
        const wanted = [...new Set(ids)]
        const found = new Set<string>()
        for (const type of plugin.types) {
          for (const field of personFields(type)) {
            for (let i = 0; i < wanted.length; i += NAMES_PER_QUERY) {
              const rows = handedRows({ type, fields: { [field]: { in: wanted.slice(i, i + NAMES_PER_QUERY) } } }, [field])
              if (!rows.ok) continue
              for (const r of rows.value.rows) {
                const v = r.fields[field]
                if (typeof v === 'string') found.add(v)
              }
            }
          }
        }
        // Found by the query's `in` on the ids asked: only those, and only members of the company get a name.
        return ok({ people: deps.names(caller.member, [...found]) })
      },
      roles() {
        const { companyId, userId } = caller.member
        return ok({ roles: Object.keys(plugin.manifest.roles).filter(r => deps.holdsRole(companyId, plugin.id, r, userId)) })
      },
    }
    const act: DeclaredActionTools = {
      async act(recordId, action, withComputed) {
        const { computed, ...body } = withComputed
        // A 業務の関数's answer the screen showed: computed again now, and the same, or nothing is done.
        const confirmed = computed === undefined ? null : await confirm(computed)
        if (confirmed !== null && !confirmed.ok) return confirmed
        const detail = recordOf(recordId)
        if (!detail) return refused()
        // The action's `via` is the engine's to check (one rule for every caller); its refusal is the one answer here.
        const r = await deps.act(caller.member, caller.actor, detail.record.id, action, body, heldFor(confirmed?.ok ? confirmed.value : null, 'act'))
        if (!r.ok && (r.body.code === 'NOT_VIA' || r.body.code === 'ACTION_NOT_FOUND')) return refused()
        // Asked again after that await, then once more with no await before the answer is built from it (the links
        // checked below read records as this membership).
        const freshNow = (await stillNow(detail.record.id)) && holdsNow(detail.record.id)
        const freshRecord = freshNow?.record ?? null
        if (!freshNow || !freshRecord) return refused()
        if (!r.ok) return r
        // The engine's answer was projected before that await: the record is the one read now, and an entry line of
        // a field the fresh record no longer shows (a source value whose source was taken away) is left out — and a
        // line of record links naming a record the person no longer reads (or one outside the screen's types, or a
        // file link: the bridge opens no files) likewise (authorization review follow-up round 3).
        const v = r.value as { record?: { fields?: Record<string, unknown> }; entry?: { changes?: Array<{ field: string; before?: unknown; after?: unknown }> } }
        const before = Object.keys(v.record?.fields ?? {})
        const hidden = new Set(before.filter(k => !(k in (freshRecord.fields ?? {}))))
        // A field the plugin does not hand to the screen is left out of the answer too, before and after alike.
        const fields = fieldsOf(freshRecord.type)
        const shownLine = (ch: { field: string; before?: unknown; after?: unknown }) => !hidden.has(ch.field)
          && (ch.field.startsWith('links.')
            ? linksShown(ch.before, freshNow.member) && linksShown(ch.after, freshNow.member)
            : fields === null || ch.field === 'state' || ch.field === 'title' || fields.has(ch.field))
        const entry = v.entry && Array.isArray(v.entry.changes) ? { ...v.entry, changes: v.entry.changes.filter(shownLine) } : v.entry
        return ok({ ...v, record: handedRecord(freshRecord, fields), ...(entry !== undefined ? { entry } : {}) })
      },
      // The one way a screen makes a record: the create its plugin declares for the type, nothing more (a field, a link
      // or a place it does not declare is the one refusal), as the person, through the core's create.
      async create(withComputed) {
        const { computed, ...body } = withComputed
        const declared = plugin.creates.get(body.type)
        const def = deps.records.typeOf(caller.member, body.type)
        if (!declared || !def) return refused()
        const fields = body.fields ?? {}
        const links = body.links ?? {}
        if (!Object.keys(fields).every(f => declared.fields.includes(f)) || !Object.keys(links).every(l => declared.links.includes(l))) return refused()
        // Each link: records the screen may read, of the link's type, one for a link of one (the engine's rules for an action's links).
        for (const [name, v] of Object.entries(links)) {
          const l = Object.prototype.hasOwnProperty.call(def.links, name) ? def.links[name] : undefined
          const ids = v === null ? [] : Array.isArray(v) ? v : [v]
          if (!l || (l.cardinality === 'one' && ids.length > 1) || !ids.every(t => recordOf(t)?.record.type === l.target)) return refused()
        }
        const followed = def.placeFollows
        let place: Record<string, unknown>
        switch (declared.place) {
          case 'company': if (body.folder !== undefined) return refused(); place = { place: 'company' }; break
          case 'folder': if (body.folder === undefined) return refused(); place = { folder: body.folder }; break
          // Exactly one parent the screen reads: never none (the engine would fall back to another place).
          case 'parent': {
            const parent = followed ? links[followed] : undefined
            const one = Array.isArray(parent) ? (parent.length === 1 ? parent[0] : null) : parent
            if (body.folder !== undefined || typeof one !== 'string' || recordOf(one) === null) return refused()
            place = {}
            break
          }
        }
        // The record's id from the screen's request id: the same request again finds it instead of making another.
        const id = newRecordId(body.type, sha256Hex(new TextEncoder().encode([caller.member.companyId, caller.member.userId, plugin.id, body.type, body.requestId].join('\n'))).slice(0, 24))
        const before = recordOf(id)
        if (before) return ok({ record: handedRecord(before.record, fieldsOf(body.type)), reused: true as const })
        // The same request again found its record above, before anything is computed again (a retry stays a retry).
        const confirmed = computed === undefined ? null : await confirm(computed)
        if (confirmed !== null && !confirmed.ok) return confirmed
        const engineBody = { type: body.type, title: body.title, fields, links, ...place, ...(declared.state !== null ? { state: declared.state } : {}) }
        // The core's place check, as the core's create route does (a folder that is there and may hold records).
        const placed = await deps.checkPlace(caller.member, engineBody)
        // That was awaited: the grant asked again, then — with no await before the write — the grant as listed, the
        // membership and the same role (the place check depended on it).
        if (!(await stillNow(null))) return refused()
        const held = holdsNow(null, caller.member.role)
        if (!held) return refused()
        if (!placed.ok) return placed
        const again = recordOf(id, held.member)
        if (again) return ok({ record: handedRecord(again.record, fieldsOf(body.type)), reused: true as const })
        const made = deps.create(held.member, caller.actor, engineBody, { id }, heldFor(confirmed?.ok ? confirmed.value : null, 'create'))
        // Already there but not the screen's to read (or removed): nothing made, nothing told.
        if (!made.ok) return made.body.code === 'ID_TAKEN' ? refused() : made
        // Nothing was awaited since the grant and the membership were read again: the record as the person reads it now.
        const fresh = recordOf(id, held.member)
        if (!fresh) return refused()
        return ok({ record: handedRecord(fresh.record, fieldsOf(body.type)) })
      },
    }
    const ask: ApprovalRequestTools = {
      async request(recordId, operation, input, computed) {
        const confirmed = computed === undefined ? null : await confirm(computed)
        if (confirmed !== null && !confirmed.ok) return confirmed
        // The business plugin's use of the operation, in the version the frame runs: it must name `plugin` in `via`.
        const use = plugin.manifest.uses ? own(plugin.manifest.uses.operations, operation) : undefined
        if (!use || !reaches(use, callOf(caller.actor))) return refused()
        let target: string | null = null
        if (recordId !== null) {
          const detail = recordOf(recordId)
          if (!detail) return refused()
          target = detail.record.id
        }
        // Only ever a request: the checks there apply too (who, the installed version's `via`, the step gate, the policy must be prior).
        const r = await deps.requestApproval(caller.member, caller.actor, plugin.id, target, operation, input, heldFor(confirmed?.ok ? confirmed.value : null, 'approval'))
        if (!r.ok && (r.body.code === 'NOT_VIA' || r.body.code === 'OPERATION_NOT_FOUND')) return refused()
        const held = await stillNow(target)
        if (!held) return refused()
        if (!r.ok) return r
        // The card in the answer was built before that await: built again for the person as they are now, then the
        // grant, the membership (same role) and the record asked once more with no await (`holdsNow`).
        const made = r.value as { approval?: { id?: unknown } }
        if (!made.approval || typeof made.approval.id !== 'string') return refused()
        const card = await deps.approvalCard(held.member, made.approval.id)
        if (!card.ok || !holdsNow(target, held.member.role)) return refused()
        // With `hands.bridge` written, the card (the values before and after, precedents, similar records) is the core's
        // to show: the screen learns only that the request is there and its id.
        if (plugin.narrowed) return ok({ ...made, approval: { id: made.approval.id } })
        return ok({ ...made, approval: card.value.approval })
      },
    }
    const compute: ComputeTools = {
      async run({ name, input }) {
        const r = await computeNow(name, input)
        return r.ok ? ok({ answer: r.value.answer }) : r
      },
    }
    return { records: { read, 'declared-action': act, 'approval-request': ask }, compute: { compute } }
  }

  /**
   * One call, whichever entrance it came through: the operation listed for that entrance with its arguments' shape,
   * the caller's scope, then the operation with its source's tools. A read's answer is handed back in the same
   * synchronous stretch as its read check (no await in between: records.ts `detailNow`); a write's tool asks
   * everything again after its last await.
   */
  async function call(caller: Caller, name: string, args: unknown): Promise<Outcome<{ status: 200 | 202; value: unknown }>> {
    const op = listedFor(caller.surface, name)
    const parsed = op?.input.safeParse(args)
    if (!op || !parsed?.success) return refused()
    const grant = await grantOf(caller)
    // From here to the operation's first read, nothing is awaited (`run` calls it before its own first await).
    const scope = grant && scopeOf(caller, grant, op)
    if (!scope) return refused()
    return run(op, parsed.data, {
      ...(scope.records ? recordsTools(caller, scope.member, scope.records) : { records: null, compute: null }),
      works: worksTools(scope.member, scope.workSource),
    })
  }

  // The entrances: each says only who came, through which entrance, as what — never a tool or a scope
  // (tests/unit/door-paths.test.ts).
  return {
    /** A plugin screen's bridge call (POST /plugin-bridge): the member, as the plugin version the frame runs. */
    bridge(asked: Member, req: { pluginId: string; version: string; op: string; args: Record<string, unknown> }) {
      return call({ surface: 'bridge', member: asked, who: HUMAN, plugin: { id: req.pluginId, version: req.version } }, req.op, req.args)
    },
    /**
     * The phone page's call (POST /phone/ops/:name): the member's own browser session — never an AI's token. No grant
     * gives it the records; an approval is the member's own press on the approval card (routes/approvals.ts).
     */
    phone(asked: Member, req: { op: string; args: unknown }) {
      return call({ surface: 'phone', member: asked, who: HUMAN }, req.op, req.args ?? {})
    },
  }
}

export type OperationsDoor = ReturnType<typeof createOperationsDoor>
