// これを外すと起きる事故：だれも見ていない自動の実行が、手順に書かれていない記録の操作や作成をしてしまう（#1429）
/**
 * The AI's plugin tools (P7, plugins.md "The app (P7)"): which connector
 * operations of the running business plugins the member's AI may call, with
 * the fields it may write now or a create's policy and content slots. What
 * the member may do on a record is still decided per call (P6).
 */
import { effectiveFieldPolicy, effectiveOperationPolicy } from '../../../shared/core/plugins'
import type { PluginCall, PluginCallRequest, PluginManifest, PluginStep } from '../../../shared/core/plugins'
import type { PluginAiCall, PluginAiCompute, PluginAiProgram, PluginAiField, PluginAiOperation, PluginAiTools } from '../../../shared/types/plugins'
import { RECORD_ID_RE } from '../../../shared/core/records'
import { readableRows } from '../readable-row'
import { recordReader } from '../record-access'
import type { Member } from '../access'
import { stepAllowsCall, stepAllowsConnectorRole, stepAllowsOperation } from '../../../shared/core/plugin-step-connector'
import { stepMayCompute, stepMayRunProgram, stepRunMayRunProgram, stepRunMayWrite, type StepRunWrite } from '../../../shared/core/plugin-step-runs'
import { notInStep } from '../not-in-step'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import type { PluginEvaluation } from './plugin-evaluation'
import { boundStepOf, parsePluginRunStep, runClaimedIn, stepOf, type RunStepOf } from '../plugin-operation-checks'
import type { Clock } from '../../ports/clock'
import type { PluginServiceDeps } from './plugin-service-common'
import type { PluginShelf } from './plugin-shelf'
import type { PluginStepOf } from './plugin-step-jobs'
import { movingAction } from './plugin-steps'

/**
 * The connector-role half of the business × operation gate (plan C4,
 * plugins.md "The gate of a step's run"): an AI whose token is bound to a run
 * of a business plugin's step may use only the connector roles (`mail.read`,
 * `calendar.read`…) that step declares, and only while the plugin is installed
 * here, on, on the shelf and not stopped by the operator. A consultation (no
 * run) or a core step (minutes reading) keeps what it had. Fails closed: a
 * run that cannot be read, or anything unknown, is refused. Lanes A / B call
 * it through `routes/record-ai-auth.ts` `connectorRoleRefusal` before an AI
 * route uses a role.
 */
/**
 * A run of a business plugin's step started by `when:` (a scheduled job's occurrence, services/jobs/step-jobs.ts): its step
 * now, false when it may not run, null when the run is not one.
 */
export type OccurrenceStepOf = (companyId: string, runId: string) => Promise<PluginStepOf | false | null>

const MOVES_BY_RESULT = {
  error: 'この件は、サイトでの作業の結果で次へ進みます。AI からは進められません。進まなかった時は、本人が元の仕事の画面で進めます。もう一度は試さないでください', code: 'STEP_MOVES_BY_RESULT',
} as const

export function createPluginRunGate(deps: Pick<PluginServiceDeps, 'companyData' | 'usesPlugin'> & { shelf: Pick<PluginShelf, 'find' | 'isStopped'>; runStepOf?: RunStepOf; occurrenceStepOf: OccurrenceStepOf; clock: Clock }) {
  const { companyData, shelf, clock } = deps

  /** The step an AI's call is bound to, as it may run now: null = not a business plugin's step; false = it may not run (nothing passes). */
  async function stepNow(member: Member, actor: { runId: string | null; conversationId: string | null }): Promise<PluginStepOf | null | false> {
    const handle = companyData.forCompany(member.companyId)
    const run = boundStepOf(handle, member.userId, actor)
    if (run === null) return null
    if (run === 'missing') return false
    // A timed step's run is its scheduled job's (the job's step name): its step is the job's, read from the occurrence.
    if (actor.runId) {
      const timed = await deps.occurrenceStepOf(member.companyId, actor.runId)
      if (timed !== null) return timed
    }
    const bound = parsePluginRunStep(run.step)
    if (!bound) return null
    const install = handle.plugins.install(bound.pluginId)
    if (!install?.enabled) return false
    const manifest = shelf.find(member.companyId, bound.pluginId, install.version)?.pkg.manifest
    if (!manifest || manifest.role !== 'business' || await shelf.isStopped(bound.pluginId, install.version)) return false
    const installed = stepOf(manifest, bound.step)
    if (!installed) return false
    // The work's pinned version narrows the step (C5); its stop refuses everything.
    const step = deps.runStepOf ? await deps.runStepOf(member.companyId, run) : installed
    return step ? { pluginId: bound.pluginId, step } : false
  }

  /** The type a record the member reads is stored under (a record from a file need not be named by its type); null = not theirs to know. */
  function typeOf(member: Member, recordId: string | undefined): string | null {
    const handle = companyData.forCompany(member.companyId)
    const rows = recordId && RECORD_ID_RE.test(recordId) ? handle.records.byIds([recordId]) : []
    return readableRows(recordReader(member, handle.scopes.listWithRules()), member, handle.records, rows)[0]?.type ?? null
  }

  async function roleAllowed(member: Member, runId: string | null, role: string, conversationId: string | null = null): Promise<boolean> {
    const at = await stepNow(member, { runId, conversationId })
    return at === null || (at !== false && stepAllowsConnectorRole(at.step, role))
  }

  /** The run the call belongs to: the one its token is bound to, or the one claimed now in its conversation; null: a consultation. */
  const runNow = (member: Member, actor: { runId: string | null; conversationId: string | null }): string | null =>
    actor.runId ?? runClaimedIn(companyData.forCompany(member.companyId), member.userId, actor.conversationId, clock.nowMs())

  /**
   * Which of a plugin's 業務の関数 the member's AI may ask now, by name — asked by the door for each call, before it
   * runs and again before its answer leaves, and by the tool list. In a run of a step, and in a consultation started
   * from one, only what that plugin's step names (`stepMayCompute`); in a core step's run none; in an ordinary
   * consultation, those of a plugin the member uses. A token without a run in a conversation whose run is claimed now is
   * that run's.
   */
  async function mayCompute(member: Member, actor: { runId: string | null; conversationId: string | null }, pluginId: string): Promise<(name: string) => boolean> {
    const runId = runNow(member, actor)
    const at = await stepNow(member, { runId, conversationId: actor.conversationId })
    if (at === false || (at === null && runId !== null) || (at !== null && at.pluginId !== pluginId)) return () => false
    if (at !== null) return name => stepMayCompute(at.step, name)
    const uses = deps.usesPlugin?.(member, pluginId) === true
    return () => uses
  }

  async function mayRunProgram(member: Member, actor: { runId: string | null; conversationId: string | null }, pluginId: string): Promise<(name: string) => boolean> {
    const runId = runNow(member, actor)
    const at = await stepNow(member, { runId, conversationId: actor.conversationId })
    if (at === false || (at === null && runId !== null) || (at !== null && at.pluginId !== pluginId)) return () => false
    if (at !== null) return name => (runId !== null ? stepRunMayRunProgram : stepMayRunProgram)(at.step, name)
    const uses = deps.usesPlugin?.(member, pluginId) === true
    return () => uses
  }

  /** The record the AI's step goes on with by result alone (`on_result`), while it stands there: never the AI's to move. */
  async function movedByResult(member: Member, token: { runId: string | null; conversationId: string }, recordId: string) {
    const { records, aiRuns, pluginSteps } = companyData.forCompany(member.companyId)
    const runId = runNow(member, token)
    const at = await stepNow(member, { runId, conversationId: token.conversationId })
    if (!at || !at.step.onResult) return null
    const run = runId === null ? null : aiRuns.byId(runId)
    const worksOn = run ? aiRuns.recordOf(run) : pluginSteps.consultationStep(member.userId, token.conversationId)?.recordId
    return recordId === worksOn && records.states([recordId])[0]?.state === at.step.for?.state ? { records } : null
  }
  const movesByResult = () => refuse('forbidden', MOVES_BY_RESULT.error, { code: MOVES_BY_RESULT.code })

  return {
    allowsConnectorRole: roleAllowed,

    mayCompute,

    /** A plugin's program (run on the member's PC; this decides only what is listed to their AI): as `mayCompute`. */
    mayRunProgram,

    /** Nobody is there: the call belongs to a run. */
    nobodyThere: (member: Member, actor: { runId: string | null; conversationId: string | null }): boolean => runNow(member, actor) !== null,

    /** The door's question about one call: `mayCompute`, or the step gate's one refusal. */
    async computeRefusal(member: Member, actor: { runId: string | null; conversationId: string | null }, pluginId: string, name: string): Promise<Refusal | null> {
      return (await mayCompute(member, actor, pluginId))(name) ? null : notInStep()
    },

    /** The same, as the gate's one answer (`NOT_IN_STEP`) or null: for a caller that hands the refusal on (the operations' door). */
    async connectorRoleRefusal(member: Member, runId: string | null, role: string, conversationId: string | null = null): Promise<Refusal | null> {
      return (await roleAllowed(member, runId, role, conversationId)) ? null : notInStep()
    },

    /**
     * The records half of the gate: a run of a business plugin's step — nobody is there, and text from outside may
     * steer it — writes only what `stepRunMayWrite` allows. Both are the server's own records, never the caller's
     * word: the run the token is bound to, or — a token issued without one — the run claimed now in its conversation.
     * A consultation, also one a person started from a step or goes on with once the run waits for them, has neither
     * and passes — but for the record of a step with `on_result`, which goes on by how the work on the site ended, never by
     * the AI's word (`movedByResult`). Asked for every act route (`routes/guards.ts`).
     */
    async runWriteRefusal(member: Member, token: { runId: string | null; conversationId: string }, write: StepRunWrite): Promise<Refusal | null> {
      const runId = token.runId ?? runClaimedIn(companyData.forCompany(member.companyId), member.userId, token.conversationId, clock.nowMs())
      const at = await stepNow(member, { runId, conversationId: runId === null ? token.conversationId : null })
      const held = write.kind === 'action' && write.recordId ? await movedByResult(member, token, write.recordId) : null
      if (held && write.kind === 'action' && movingAction(held.records, typeOf(member, write.recordId) ?? '', write.action)) return movesByResult()
      if (at === null || runId === null) return null
      // A route that answers for itself (a plugin's create, a Drive put) is never a `when` step's — a timed one's or an
      // arrival's: nobody is there to see it.
      if (write.kind === 'own-gate' && (companyData.forCompany(member.companyId).aiRuns.byId(runId)?.subject.kind === 'step-arrival'
        || await deps.occurrenceStepOf(member.companyId, runId) !== null)) return notInStep('write')
      return at !== false && stepRunMayWrite(at.step, write.kind === 'action' ? { ...write, type: typeOf(member, write.recordId) ?? write.type } : write) ? null : notInStep('write')
    },

    /** The same for an undo, whose entry is in the body (`version`): one that takes back a move of that record moves it too. */
    async undoRefusal(member: Member, token: { runId: string | null; conversationId: string }, recordId: string, version: unknown): Promise<Refusal | null> {
      const held = await movedByResult(member, token, recordId)
      const entry = held?.records.ledger(recordId).find(e => e.version === version)
      return entry && entry.fromState !== entry.toState ? movesByResult() : null
    },
  }
}
export type PluginRunGate = ReturnType<typeof createPluginRunGate>

const inputsOf = (r: PluginCallRequest): PluginAiCall['inputs'] =>
  Object.entries(r.inputs).map(([name, i]) => ({ name, kind: i.kind, required: i.required, label: i.label }))

const toolsOfCall = (name: string, c: PluginCall): PluginAiCall[] => {
  if (c.kind === 'act') return []
  if (c.kind === 'read') return [{ name, part: null, label: c.label, inputs: inputsOf(c), cursor: false }]
  if (c.kind === 'search') return [{ name, part: null, label: c.label, inputs: inputsOf(c), cursor: c.cursor !== null }]
  return [
    { name, part: 'page' as const, label: c.label, inputs: inputsOf(c.page), cursor: false },
    ...(c.list ? [{ name, part: 'list' as const, label: c.label, inputs: inputsOf(c.list), cursor: c.list.cursor !== null }] : []),
    ...(c.search ? [{ name, part: 'search' as const, label: c.label, inputs: inputsOf(c.search), cursor: c.search.cursor !== null }] : []),
  ]
}

/**
 * The calls the member's AI may ask now: `mayCall` (the gate's own `who`, bound once), and
 * inside a consultation of a step `stepAllowsCall`, the gate's own rule. The gate still
 * decides each call.
 */
function aiCallsOf(manifest: Pick<PluginManifest, 'calls'>, step: PluginStep | null, mayCall: (who: string[]) => boolean): PluginAiCall[] {
  return Object.entries(manifest.calls ?? {})
    .filter(([name, c]) => mayCall(c.who) && (!step || stepAllowsCall(step, manifest, name)))
    .flatMap(([name, c]) => toolsOfCall(name, c))
}

/** The 業務の関数 this AI may ask, as its tools say them. */
function aiComputesOf(manifest: Pick<PluginManifest, 'compute'>, may: (name: string) => boolean): PluginAiCompute[] {
  return Object.entries(manifest.compute ?? {}).filter(([name]) => may(name)).map(([name, c]) => ({
    name, label: c.label,
    inputs: Object.entries(c.input).map(([n, i]) => ({ name: n, kind: i.kind, label: i.label })),
    outputs: Object.entries(c.output).map(([n, o]) => ({ name: n, kind: o.kind, ...(o.kind === 'list' ? { of: o.of } : {}), ...(o.label !== undefined ? { label: o.label } : {}) })),
    readsRecords: c.reads.length > 0,
    intoRecords: true as const,
  }))
}

/** The programs this AI may run, as its tools say them. A turn that only reads gets none: a program writes files. */
function aiProgramsOf(manifest: Pick<PluginManifest, 'programs'>, version: string, may: (name: string) => boolean): PluginAiProgram[] {
  return Object.entries(manifest.programs ?? {}).filter(([name]) => may(name)).map(([name, p]) => ({
    name, label: p.label, description: p.description, file: p.file, version,
    inputs: Object.entries(p.input).map(([n, i]) => ({ name: n, kind: i.kind, label: i.label })),
  }))
}

/** Whether this member's AI passes a call's `who`. Until bound, no call is listed. */
export type AiCallAccess = (member: Member, pluginId: string, who: string[]) => boolean

export function createPluginAiTools(deps: Pick<PluginServiceDeps, 'companyData' | 'usesPlugin' | 'clock'> & { evaluation: Pick<PluginEvaluation, 'evaluate' | 'packageProblem'> }) {
  const { companyData, evaluation } = deps
  let callAccess: AiCallAccess = () => false
  let mayCompute: PluginRunGate['mayCompute'] = async () => () => false
  let mayRunProgram: PluginRunGate['mayRunProgram'] = async () => () => false

  return {
    useCallAccess(f: AiCallAccess) { callAccess = f },
    /** The gate's own answer for 業務の関数, so what is listed is what the door lets through. Until bound, none is listed. */
    useComputeGate(f: PluginRunGate['mayCompute']) { mayCompute = f },
    /** The same for programs. Until bound, none is listed. */
    useProgramGate(f: PluginRunGate['mayRunProgram']) { mayRunProgram = f },

    /**
     * GET /api/records-ai/plugins (P7) — the operations of the running business
     * plugins' connector use the member's AI may call (the tool is named by the
     * business plugin, labelled by the outside system): only operations whose
     * `who` lists `ai`, and with a `read` token (Codex) no write at all. An
     * update lists the fields it may write now (`off` left out); a create
     * (milestone 4) its policy now (an `off` create is left out) and its
     * content slots, or — creating a record — the fields it may fill. Any
     * member: what they may do on a record is decided per call (P6).
     *
     * A token bound to a run of a business plugin's step (`runId`, plan C4)
     * sees only that plugin's operations its step allows (`stepAllowsOperation`,
     * the gate's own rule — the gate still decides each call); a run that
     * cannot be read sees none. A core step's run: reads only. An ordinary consultation: as before.
     * A contract-3 call is listed only where a person is there: never for a run. A 業務の関数 by its own gate (`mayCompute`).
     */
    async aiTools(member: Member, scope: 'read' | 'act', runId: string | null = null, conversationId: string | null = null): Promise<Outcome<PluginAiTools>> {
      const out: PluginAiTools['plugins'] = []
      const handle = companyData.forCompany(member.companyId)
      let bound: { pluginId: string; step: string } | null = null
      const run = boundStepOf(handle, member.userId, { runId, conversationId })
      if (run === 'missing') return ok({ plugins: [] })
      if (run) bound = parsePluginRunStep(run.step)
      // A core step's run lists a business plugin's reads only (the gate refuses the rest).
      const coreStep = run !== null && bound === null
      const nobodyThere = !!runId || runClaimedIn(handle, member.userId, conversationId, deps.clock.nowMs()) !== null
      for (const install of handle.plugins.installs()) {
        if (bound && install.pluginId !== bound.pluginId) continue
        // The 業務の関数 first: they need the plugin on, not a connector or its mapping (a plugin inside ACB has neither).
        const { problem, found } = await evaluation.packageProblem(member.companyId, install, false)
        const own = problem ? null : found.pkg.manifest
        const computes = own?.role === 'business' && own.compute ? aiComputesOf(own, await mayCompute(member, { runId, conversationId }, install.pluginId)) : []
        const programs = scope === 'act' && own?.role === 'business' && own.programs ? aiProgramsOf(own, install.version, await mayRunProgram(member, { runId, conversationId }, install.pluginId)) : []
        const evaluated = await evaluation.evaluate(member.companyId, install)
        if (!evaluated.active) {
          if (own && computes.length + programs.length > 0) out.push({ id: install.pluginId, label: own.label, operations: [], computes, ...(programs.length > 0 ? { programs } : {}) })
          continue
        }
        const { manifest, mapping, types } = evaluated.active
        const step = bound ? stepOf(manifest, bound.step) : null
        if (bound && !step) continue
        // Not theirs to use: nothing that writes is put before their AI unasked. Work handed to them (a run) keeps its own.
        const used = run !== null || (deps.usesPlugin?.(member, install.pluginId) ?? true)
        // Nobody there (as the write will judge it, `writeWhen`): what is automatic for a person is said as asked for
        // (prepared) unless the company chose otherwise. A person's consultation of a step is not; a run's turn is.
        // A field the AI never writes by itself (`ai_prior`) is said as asked for in both.
        const when = { ai: true, unattended: nobodyThere }
        const operations: PluginAiOperation[] = []
        for (const [name, op] of Object.entries(manifest.operations)) {
          if (!op.who.includes('ai')) continue
          if (step && !stepAllowsOperation(step, manifest, name)) continue
          if (op.kind !== 'read' && (scope !== 'act' || coreStep || !used)) continue
          if (op.kind === 'create') {
            const policy = effectiveOperationPolicy(manifest, name, mapping, when)
            if (policy !== 'auto' && policy !== 'prior') continue
            const recordType = manifest.objects[op.attachTo ?? op.object]?.recordType
            const def = recordType ? types[recordType] : undefined
            if (!recordType || !def) continue
            const fields: PluginAiField[] = []
            if (op.createsRecord) {
              for (const [field, rule] of Object.entries(mapping.objects[op.object]?.fields ?? {})) {
                const f = def.fields[field]
                if (!rule.write || !f || f.onCreate) continue
                fields.push({ name: field, label: f.label, kind: f.kind, ...(f.options ? { options: [...f.options] } : {}), ...(f.optionLabels ? { optionLabels: { ...f.optionLabels } } : {}), policy: 'prior' })
              }
            }
            operations.push({
              name, label: op.label, kind: 'create', recordType, decision: op.decision, fields,
              policy: op.createsRecord ? 'prior' : policy, content: Object.keys(op.content), createsRecord: op.createsRecord,
            })
            continue
          }
          const recordType = manifest.objects[op.object]?.recordType
          const def = recordType ? types[recordType] : undefined
          if (!recordType || !def) continue
          const fields: PluginAiField[] = []
          if (op.kind === 'update') {
            for (const [field, rule] of Object.entries(mapping.objects[op.object]?.fields ?? {})) {
              const f = def.fields[field]
              if (!rule.write || !f) continue
              const policy = effectiveFieldPolicy({ manifest, types }, mapping, name, field, when)
              if (policy !== 'auto' && policy !== 'prior') continue
              fields.push({ name: field, label: f.label, kind: f.kind, ...(f.options ? { options: [...f.options] } : {}), ...(f.optionLabels ? { optionLabels: { ...f.optionLabels } } : {}), policy })
            }
            if (fields.length === 0) continue
          }
          operations.push({ name, label: op.label, kind: op.kind, recordType, decision: op.decision, fields })
        }
        // An execution run is automatic: no person is there, so no call is listed (the gate refuses them too).
        const calls = nobodyThere ? [] : aiCallsOf(manifest, step, who => callAccess(member, install.pluginId, who))
        if (operations.length + calls.length + computes.length + programs.length > 0) {
          out.push({ id: install.pluginId, label: manifest.label, operations, ...(calls.length > 0 ? { calls } : {}), ...(computes.length > 0 ? { computes } : {}), ...(programs.length > 0 ? { programs } : {}) })
        }
      }
      return ok({ plugins: out })
    },
  }
}
