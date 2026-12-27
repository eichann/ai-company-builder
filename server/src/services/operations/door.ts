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
 *    tools written once (records-tools.ts, `worksTools`). The records are reached only through a grant; for the bridge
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
 *    are asked again (records-tools.ts `stillNow` / `holdsNow`, authorization review follow-ups #1210・#1211);
 * 5. the one refusal (`PLUGIN_BRIDGE_REFUSED`) that tells nothing apart (but an op the bridge does not have, and
 *    arguments of another shape: the call alone shows them) — another company's plugin, one turned off,
 *    a type that is not the plugin's, a record the person cannot read and a missing one look the same.
 *
 * What a record shows, an action's rules, an approval's conditions stay in their own areas (records, record engine,
 * approvals), reached through `deps`. A change made through the bridge is recorded as the person's, with `via` =
 * the plugin and version (ledger cause `plugin`).
 */
import { PLUGIN_BRIDGE_VERSION, PRESS_NEEDS_UI_APP, bridgeSpeaks, type PluginBridgeOp } from '../../../shared/types/plugin-bridge'
import { bridgeArgsProblem, bridgeArgsRefusal } from '../../../shared/types/plugin-bridge-args'
import type { DistributedPlugin } from '../../../shared/types/plugins'
import { handedTypes, type HandedCreate } from '../../../shared/core/plugin-hands-declaration'
import type { WorkSource } from '../../../shared/core/works'
import type { WorkListAnswer, WorkView } from '../../../shared/types/works'
import type { Member } from '../access'
import { ok, type Outcome, type Refusal } from '../outcome'
import type { PluginShelf } from '../plugins'
import type { HandedFields } from './handed'
import { createComputeLine } from '../../lib/compute-line'
import { createRecordsTools, type RecordsToolsDeps } from './records-tools'
import { createMailTools, type MailToolsDeps } from './mail-tools'
import type { ZodType } from 'zod'
import { logCode, logId, safeLog, type SafeLog } from '../../lib/error-log'
import { needsPress, notPressed, refused, unknownOp, type AnyOperation, type KindOf, type Operation, type OperationSource, type Surface, type ToolsOf } from './operation'
import { OPERATIONS } from './registry'

export interface OperationsDoorDeps extends Omit<RecordsToolsDeps, 'line'> {
  /** What the company's apps may keep now (services/plugins/plugin-distribution.ts `pluginsFor`). */
  listed: (companyId: string) => Promise<DistributedPlugin[]>
  shelf: Pick<PluginShelf, 'find'>
  /** 任せた仕事 (services/works): the member's own, through its own rules (who sees what, the moves at the version shown). */
  works: {
    list(member: Member, view: 'mine' | 'check'): Outcome<WorkListAnswer>
    create(member: Member, body: unknown): Promise<Outcome<WorkView>>
    confirm(member: Member, workId: string, body: unknown): Promise<Outcome<WorkView>>
    drop(member: Member, workId: string, body: unknown): Outcome<WorkView>
    stop(member: Member, workId: string): Outcome<WorkView>
    followUp(member: Member, workId: string, body: unknown): Promise<Outcome<WorkView>>
  }
  /**
   * The C4 gate (services/plugins/plugin-ai-tools.ts `allowsConnectorRole`): null when the member's AI may read with `role`
   * now — always outside a run of a business plugin's step, inside one only when the step declares it; else the gate's
   * own refusal (`NOT_IN_STEP`).
   */
  runRoleRefusal(member: Member, runId: string | null, role: string, conversationId: string | null): Promise<Refusal | null>
  /** The member's AI may not ask this 業務の関数 of the plugin now (services/plugins/plugin-ai-tools.ts `mayCompute`), or null. */
  computeRefusal(member: Member, actor: { runId: string | null; conversationId: string | null }, pluginId: string, name: string): Promise<Refusal | null>
  /** Nobody is there now: the AI works in a run, not a consultation (services/plugins/plugin-ai-tools.ts `nobodyThere`). */
  nobodyThere(member: Member, actor: { runId: string | null; conversationId: string | null }): boolean
  /** メールを読む for the member's AI (mail-tools.ts): the reader, a record's counterparts, the server's clock. */
  mail: MailToolsDeps<Member>
  /** Where the trace of the AI's calls goes (the server's log by default; never an argument or an answer). */
  log?: SafeLog
}

/**
 * Where a 任せた仕事 asked through each entrance was asked from (shared/core/works.ts `WORK_SOURCES`): the door's to set,
 * never the operation's. null: that entrance makes no draft (its source is not one a work can keep yet).
 */
const WORK_SOURCE_OF: { readonly [S in Surface]: WorkSource | null } = { bridge: null, phone: 'phone', ai: null, outboundMail: null, aiRecords: null }

/**
 * Who is acting: the person themself. An AI acting for them (the consultation AI, the AI of a plugin's step, the
 * person's own AI over MCP) joins as another member of this union, naming which AI — added, never by rewriting
 * an entrance; the tools then see it (the engine's actor) and the scope can narrow on it.
 */
type Who = { kind: 'human' }
const HUMAN: Who = { kind: 'human' }
/**
 * The member's AI, as its record token says (routes/record-ai-auth.ts): which agent, in which conversation, bound to
 * which run (null: a consultation's turn). The token, never the request body, is where these come from.
 */
export interface AiWho { kind: 'ai'; agent: string; conversationId: string | null; runId: string | null }
/**
 * Who came, through which entrance, as what: all an entrance hands the door. One call is one request and one answer:
 * a run that streams progress or waits for a person's press sits beside the door, never inside it.
 */
type Caller =
  | { surface: 'bridge'; member: Member; who: Who; plugin: { id: string; version: string }; pressed: boolean }
  | { surface: 'phone'; member: Member; who: Who }
  /** The member's own mail draft, inside the server: a record's document, from a plugin granted exactly as for its screen. */
  | { surface: 'outboundMail'; member: Member; who: Who; plugin: { id: string; version: string } }
  /**
   * The member's AI. `now`: its entrance's own reading of the token as it is now (revoked, its run fenced or stopped, the
   * member removed → null; demoted → the member with the role they have now), asked after the door's last await and
   * again right before the answer leaves. `pluginId`: whose 業務の関数 it asks (the version is the one the company runs now,
   * never the caller's word); null: no plugin's.
   */
  | { surface: 'ai'; member: Member; who: AiWho; now: () => Member | null; pluginId: string | null }
  /** The same AI, inside the server: an answer of that plugin's 業務の関数 on its way into a record it writes (routes/record-ai-computed.ts). */
  | { surface: 'aiRecords'; member: Member; who: AiWho; now: () => Member | null; pluginId: string }
type AiCaller = Extract<Caller, { surface: 'ai' | 'aiRecords' }>
const byAi = (caller: Caller): caller is AiCaller => caller.surface === 'ai' || caller.surface === 'aiRecords'
/** Each source's tools for one call; null: the caller has no scope in that source (the one refusal). */
type SourceTools = { [S in keyof ToolsOf]: ToolsOf[S] | null }

/** An operation with its own source's tools, the kind read off the operation: it cannot be handed another kind's. */
function runWith<S extends OperationSource, K extends KindOf<S>>(op: Operation<S, K, ZodType>, tools: ToolsOf[S], input: unknown) {
  return op.run(tools[op.kind], input)
}
/** The same person of the same company (the role may have changed meanwhile). */
const sameMember = (asked: Member, now: Member | null): now is Member => now !== null && now.companyId === asked.companyId && now.userId === asked.userId
const unreachable = (x: never): never => { throw new Error(`unknown source: ${String((x as { source?: unknown }).source)}`) }


export function createOperationsDoor(deps: OperationsDoorDeps, operations: readonly AnyOperation[] = OPERATIONS) {
  // Asked only on the AI's calls (an entrance that is refused asks nothing of the deps).
  const log = (): SafeLog => deps.log ?? safeLog
  // One line for the door's 業務の関数 (compute-line.ts): the server builds one door.
  const withLine: RecordsToolsDeps = { ...deps, line: createComputeLine() }
  /** The listed operation an entrance may call by this name, else null. */
  const listedFor = (surface: Surface, name: string): AnyOperation | null =>
    operations.find(o => o.name === name && (o.surfaces as readonly Surface[]).includes(surface)) ?? null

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
      id: pluginId, version, manifest: m, functions: found.pkg.functions ?? {}, templates: found.pkg.templates ?? {}, types: new Set(handed.keys()), fields, creates, narrowed: m.hands?.bridge !== undefined, fingerprint: listed.fingerprint,
      speaks: (op: AnyOperation) => bridgeSpeaks(bridge, op.name),
    }
  }
  type Grant = NonNullable<Awaited<ReturnType<typeof granted>>>
  interface Scope { member: Member; records: Grant | null; workSource: WorkSource | null }

  /** The version of the plugin the company runs now (not one some work is pinned to), else null. */
  async function runningOf(member: Member, pluginId: string): Promise<{ id: string; version: string } | null> {
    const running = (await deps.listed(member.companyId)).find(p => p.id === pluginId && p.use === 'current')
    return running ? { id: running.id, version: running.version } : null
  }

  /** What the caller came with is granted now (awaited: the one await before an operation runs); null: refused. */
  async function grantOf(caller: Caller): Promise<{ records: Grant | null } | null> {
    const plugin = 'plugin' in caller ? caller.plugin : byAi(caller) && caller.pluginId !== null ? await runningOf(caller.member, caller.pluginId) : undefined
    if (plugin === undefined) return { records: null }
    const records = plugin && await granted(caller.member, plugin.id, plugin.version)
    return records ? { records } : null
  }

  /**
   * Who calls, as they are now: the AI's entrance reads its token again (a member gone, a token revoked, a run fenced or
   * stopped, what the run is kept to); the others, the membership. Null: no more, or not the one who came.
   */
  function memberAgain(caller: Caller): Member | null {
    const now = byAi(caller) ? caller.now() : deps.memberNow(caller.member.companyId, caller.member.userId)
    return sameMember(caller.member, now) ? now : null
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
    // An answer on its way into a record is the AI's `compute.run` once more: a plugin that lets one be asked lets it be put there.
    const spoken = caller.surface === 'aiRecords' ? listedFor('ai', 'compute.run') : op
    if (g !== null && (!spoken || !g.speaks(spoken) || !deps.listedNow(caller.member.companyId, g.id, g.version, g.fingerprint))) return null
    const member = memberAgain(caller)
    if (!member) return null
    return { member, records: grant.records, workSource: WORK_SOURCE_OF[caller.surface] }
  }

  /** The records tools for this caller, with the way to ask the same grant again after an await (records-tools.ts). */
  function recordsTools(caller: Extract<Caller, { plugin: unknown }>, member: Member, plugin: Grant): Pick<ToolsOf, 'records' | 'compute' | 'approvals'> & { runs: ToolsOf['runs'] | null } {
    const { member: asked, who } = caller
    return createRecordsTools(withLine, { asked, who, member, plugin, memberAgain: () => memberAgain(caller), grantedAgain: () => granted(asked, plugin.id, plugin.version) })
  }

  /**
   * The compute tools for the member's AI, and nothing else of the grant: the records a function reads are what the plugin's
   * screen would be handed, as the member. Asked again after an await: the step gate too, so an answer never leaves for a
   * step that no longer names the function.
   */
  function aiComputeTools(caller: AiCaller, op: AnyOperation, input: unknown, member: Member, plugin: Grant): ToolsOf['compute'] {
    const grantedAgain = async () => ((await aiMay(caller, op, input)).ok ? granted(caller.member, plugin.id, plugin.version) : null)
    return createRecordsTools(withLine, { asked: caller.member, who: { kind: 'ai', unattended: deps.nobodyThere(member, caller.who) }, member, plugin, memberAgain: () => memberAgain(caller), grantedAgain }).compute
  }

  /** The people tools: the caller's own id and name, nobody else's. */
  function peopleTools(member: Member): ToolsOf['people'] {
    return {
      read: {
        me() {
          const names = deps.names(member, [member.userId])
          return ok({ id: member.userId, name: Object.prototype.hasOwnProperty.call(names, member.userId) ? names[member.userId] : '' })
        },
      },
    }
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
        followUp: (workId, body) => deps.works.followUp(member, workId, body),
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
      case 'approvals': if (tools.approvals === null) return refused(); ran = runWith(op, tools.approvals, input); break
      case 'people': if (tools.people === null) return refused(); ran = runWith(op, tools.people, input); break
      case 'runs': if (tools.runs === null) return refused(); ran = runWith(op, tools.runs, input); break
      case 'mail': if (tools.mail === null) return refused(); ran = runWith(op, tools.mail, input); break
      default: return unreachable(op)
    }
    const r = ran instanceof Promise ? await ran : ran
    return r.ok ? ok({ status: op.output.status, value: r.value }) : r
  }

  /**
   * One call, whichever entrance it came through: the operation listed for that entrance with its arguments' shape,
   * the caller's scope, then the operation with its source's tools. A read's answer is handed back in the same
   * synchronous stretch as its read check (no await in between: records.ts `detailNow`); a write's tool asks
   * everything again after its last await.
   */
  /**
   * What the member's AI may call, before anything is read: a read that names its connector role, and that role allowed
   * now by the step gate (awaited), or — of a named plugin, and then nothing else — a 業務の関数 the same gate allows by
   * name. Anything else open to `ai` is refused: a write waits until the gate can judge it.
   */
  async function aiMay(caller: AiCaller, op: AnyOperation, input: unknown): Promise<Outcome<true>> {
    if (caller.pluginId !== null || op.kind === 'compute') {
      const name = (input as { name?: unknown }).name
      if (caller.pluginId === null || op.kind !== 'compute' || op.aiGate !== 'compute' || typeof name !== 'string') return refused()
      return (await deps.computeRefusal(caller.member, caller.who, caller.pluginId, name)) ?? ok(true)
    }
    if (op.kind !== 'read' || !op.role) return refused()
    return (await deps.runRoleRefusal(caller.member, caller.who.runId, op.role, caller.who.conversationId)) ?? ok(true)
  }

  /** The AI's call, traced once whatever its outcome: who, which AI and run, which operation — never its arguments or answer. */
  async function callAi(caller: AiCaller, name: string, args: unknown): Promise<Outcome<{ status: 200 | 202; value: unknown }>> {
    // The operation's name only when it is one of the list: the name comes from the AI, which outside text may steer.
    const fields = {
      op: logCode(listedFor(caller.surface, name)?.name ?? 'unlisted'), company: logId(caller.member.companyId), user: logId(caller.member.userId),
      agent: logCode(caller.who.agent), conversation: logId(caller.who.conversationId), run: logId(caller.who.runId),
    }
    let outcome: Outcome<{ status: 200 | 202; value: unknown }>
    try {
      outcome = await callOnce(caller, name, args)
      // Right before the answer leaves: the token as it is now, for the same member (taken away meanwhile → nothing leaves).
      if (outcome.ok && !sameMember(caller.member, caller.now())) outcome = refused()
    } catch (err) {
      log().warn('door', 'ai call failed', fields)
      throw err
    }
    const code = outcome.ok ? 'ok' : (outcome.body as { code?: unknown } | undefined)?.code
    // Which 業務の関数 answered: a declared name only (it answered), so nothing the AI made up is kept.
    const computed = outcome.ok && caller.pluginId !== null ? { compute: logCode(`${caller.pluginId}.${String((args as { name?: unknown }).name)}`) } : {}
    log().info('door', 'ai call', { ...fields, ...computed, outcome: logCode(typeof code === 'string' ? code : 'refused') })
    return outcome
  }

  async function call(caller: Caller, name: string, args: unknown): Promise<Outcome<{ status: 200 | 202; value: unknown }>> {
    return byAi(caller) ? callAi(caller, name, args) : callOnce(caller, name, args)
  }

  async function callOnce(caller: Caller, name: string, args: unknown): Promise<Outcome<{ status: 200 | 202; value: unknown }>> {
    const op = listedFor(caller.surface, name)
    if (caller.surface === 'bridge') {
      // Told apart, for a screen's author: only what the call itself shows, before the grant or a record is looked at.
      if (!op) return unknownOp()
      const problem = bridgeArgsProblem(op.name as PluginBridgeOp, args)
      if (problem) return { ok: false, ...bridgeArgsRefusal(problem) }
    }
    const parsed = op?.input.safeParse(args)
    if (!op || !parsed?.success) return refused()
    if (byAi(caller)) {
      const may = await aiMay(caller, op, parsed.data)
      if (!may.ok) return may
    }
    const grant = await grantOf(caller)
    // From here to the operation's first read, nothing is awaited (`run` calls it before its own first await).
    const scope = grant && scopeOf(caller, grant, op)
    if (!scope) return refused()
    // A screen's call that changes something comes from a person's press inside it (the app marks it on arrival), for a
    // screen written for an app that sends the mark. Told apart: the screen knows whether it was pressed.
    if (caller.surface === 'bridge' && !caller.pressed && needsPress(op.kind) && (scope.records?.manifest.ui?.app ?? 1) >= PRESS_NEEDS_UI_APP) return notPressed()
    return run(op, parsed.data, {
      // Only a call for a plugin holds a grant of records (the AI's are its operations' own sources).
      ...(scope.records && 'plugin' in caller ? recordsTools(caller, scope.member, scope.records) : { records: null, compute: null, approvals: null, runs: null }),
      ...(scope.records && byAi(caller) ? { compute: aiComputeTools(caller, op, parsed.data, scope.member, scope.records) } : {}),
      works: worksTools(scope.member, scope.workSource),
      people: peopleTools(scope.member),
      // The member's own mail, for their AI only (a screen gets it when a plugin can declare it: design §4-1).
      mail: caller.surface === 'ai' ? { read: createMailTools(deps.mail, scope.member) } : null,
    })
  }

  // The entrances: each says only who came, through which entrance, as what — never a tool or a scope
  // (tests/unit/door-paths.test.ts).
  return {
    /** A plugin screen's bridge call (POST /plugin-bridge): the member, as the plugin version the frame runs. */
    bridge(asked: Member, req: { pluginId: string; version: string; op: string; args?: unknown; pressed?: true }) {
      return call({ surface: 'bridge', member: asked, who: HUMAN, plugin: { id: req.pluginId, version: req.version }, pressed: req.pressed === true }, req.op, req.args)
    },
    /**
     * The phone page's call (POST /phone/ops/:name): the member's own browser session — never an AI's token. No grant
     * gives it the records; an approval is the member's own press on the approval card (routes/approvals.ts).
     */
    phone(asked: Member, req: { op: string; args: unknown }) {
      return call({ surface: 'phone', member: asked, who: HUMAN }, req.op, req.args ?? {})
    },
    /**
     * The mail service, for a record's document on the member's own draft (no route: composition.ts hands it over). The
     * one operation is named here, so no caller chooses another; the plugin's grant is the one its screen gets.
     */
    outboundMail(asked: Member, req: { pluginId: string; version: string; args: { recordId: string; document: string } }) {
      return call({ surface: 'outboundMail', member: asked, who: HUMAN, plugin: { id: req.pluginId, version: req.version } }, 'compute.document', req.args)
    },
    /**
     * The member's AI (its record token: routes/record-ai-auth.ts): `who` and `now` from the token, never the body. No
     * grant gives it a plugin's records; what it reads is its operations' own sources, as the member. `pluginId`: whose
     * 業務の関数 it asks.
     */
    ai(asked: Member, req: { who: AiWho; now: () => Member | null; op: string; args?: unknown; pluginId?: string }) {
      return call({ surface: 'ai', member: asked, who: req.who, now: req.now, pluginId: req.pluginId ?? null }, req.op, req.args ?? {})
    },
    /**
     * The member's AI again, for an answer that goes into a record it writes (no route: composition.ts hands it over to
     * routes/record-ai-computed.ts). The one operation is named here; the step gate and the grant are the ones of `ai`.
     */
    aiRecords(asked: Member, req: { who: AiWho; now: () => Member | null; pluginId: string; args: unknown }) {
      return call({ surface: 'aiRecords', member: asked, who: req.who, now: req.now, pluginId: req.pluginId }, 'compute.into', req.args)
    },
  }
}

export type OperationsDoor = ReturnType<typeof createOperationsDoor>
