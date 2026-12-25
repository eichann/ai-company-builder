/**
 * A business plugin's step started by a time of day (`when:`) as a scheduled job (design memo 「きっかけで動く手順」, the
 * server's PR): the owner / admin chooses the step's one responsible person, and the server makes — and keeps up to date with
 * the installed plugin — the schema-7 job `triggeredStepJob` describes. The clock, the occurrence made once, the acceptance,
 * the claim and the missed policy are the jobs' own (services/jobs.ts `saveServerMade`); running it is the next PR's.
 *
 * - One job per company × plugin × step (`ai_job_plugin_steps`); choosing someone else is a new version of it (they accept).
 * - A version is added only when the definition changed, so a plugin update that keeps the step as it was stops nothing.
 * - The step gone, no longer started by `when`, or its plugin taken out: the job is retired (a later choice makes a new one).
 * - A company Skill used as the step's procedure is not offered yet (its fingerprint is the shared folder's): refused in words.
 */
import { subjectUserIds, type WhoSubject } from '../../../shared/core/who-subjects'
import { isTriggeredStep, PLUGIN_CONTRACT_V2, type PluginStep } from '../../../shared/core/plugins'
import { jobStepCeiling, triggeredStepJob } from '../../../shared/core/plugin-step-jobs'
import { storedJobDefinition, type JobDefinition } from '../../../shared/core/jobs'
import type { JobState } from '../../../shared/types/jobs'
import { inAudience } from '../record-access'
import { pluginAudience } from './plugin-audience'
import type { CompanyDataSource } from '../../ports/company-data'
import { hasFullAccess, type Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import type { PluginShelf } from './plugin-shelf'
import { sha256Hex } from '../../lib/content-hash'

export interface StepJobDeps {
  companyData: CompanyDataSource
  shelf: Pick<PluginShelf, 'find' | 'stoppedNow' | 'refreshStops'>
  /** The jobs' own writes of a step's job (services/jobs.ts `saveStepJob` / `retireStepJob`): one transaction each. */
  jobs: {
    saveStepJob(companyId: string, by: string, at: { pluginId: string; step: string }, definition: JobDefinition, fits: (person: Member) => boolean): Outcome<{ jobId: string; state: JobState }>
    retireStepJob(companyId: string, by: string, at: { pluginId: string; step: string }): boolean
  }
  /** The company's members now: who may be chosen (and suggested from a step's `runs_as`). Absent → none listed. */
  membersOf?: (companyId: string) => Member[]
}

/** One triggered step of an installed plugin, as the admin console lists it. */
/** The wire shape the admin console reads (`shared/types/plugins.ts`). */
export type { StepJobView } from '../../../shared/types/plugins'
import type { StepJobView } from '../../../shared/types/plugins'

/** A plugin's step, and whose it is. */
export interface PluginStepOf { pluginId: string; step: PluginStep }

const FORBIDDEN = () => refuse('forbidden', '業務の手順を動かす人は、管理者が決めます。', { code: 'STEP_JOB_FORBIDDEN' })
const NO_STEP = () => refuse('not-found', 'その手順は、自動の仕事として入っていません。', { code: 'STEP_JOB_NOT_FOUND' })
const SKILL_NOT_YET = () => refuse('conflict', '会社の Skill に置き換えた手順は、まだ時刻で動かせません。置き換えを外すと動かせます。', { code: 'STEP_JOB_COMPANY_SKILL' })
const NOT_INSTALLED = () => refuse('not-found', 'その業務プラグインは入っていません。', { code: 'PLUGIN_NOT_INSTALLED' })
const PLUGIN_OFF = () => refuse('conflict', 'その業務プラグインはいま止めています。動かしてから選んでください。', { code: 'PLUGIN_OFF' })
const BAD_BODY = () => refuse('bad-request', '{ userId } を送ってください。', { code: 'BAD_BODY' })

/** The procedure's text pinned by content (64 hex): a new text is a new version of the job, for its person to accept. */
const sha256 = (text: string) => sha256Hex(new TextEncoder().encode(text))

export function createStepJobs(deps: StepJobDeps) {
  const { companyData, shelf } = deps

  /** The installed, enabled business plugin's triggered steps with their procedures' text, or null. */
  function installed(companyId: string, pluginId: string): { enabled: boolean; steps: Record<string, PluginStep>; files: Record<string, string>; skills: Record<string, string> } | null {
    const handle = companyData.forCompany(companyId)
    const install = handle.plugins.install(pluginId)
    if (!install) return null
    const found = shelf.find(companyId, pluginId, install.version)
    const m = found?.pkg.manifest
    if (!found || !m || m.role !== 'business' || m.contract < PLUGIN_CONTRACT_V2) return null
    const steps = Object.fromEntries(Object.entries(m.steps).filter(([, s]) => isTriggeredStep(s)))
    return { enabled: install.enabled, steps, files: found.steps, skills: handle.pluginSteps.stepSkills(pluginId) }
  }

  /** The definition the step makes for `userId`, or why not. */
  function definitionFor(companyId: string, pluginId: string, stepName: string, userId: string): Outcome<JobDefinition> {
    const inst = installed(companyId, pluginId)
    const step = inst && Object.prototype.hasOwnProperty.call(inst.steps, stepName) ? inst.steps[stepName] : null
    if (!inst || !step) return NO_STEP()
    if (!inst.enabled) return PLUGIN_OFF()
    if (Object.prototype.hasOwnProperty.call(inst.skills, stepName)) return SKILL_NOT_YET()
    const text = Object.prototype.hasOwnProperty.call(inst.files, step.procedure.default) ? inst.files[step.procedure.default] : null
    if (text === null) return NO_STEP()
    const made = triggeredStepJob({ pluginId, stepName, step, procedure: { source: 'plugin', fingerprint: sha256(text) }, actingUser: userId })
    return made.ok ? ok(made.definition) : NO_STEP()
  }

  /** Whether a job chosen for the step now could run: the plugin on and not stopped, no company Skill given to it, its text there. */
  function choosable(companyId: string, pluginId: string, version: string, stepName: string): boolean {
    const inst = installed(companyId, pluginId)
    const step = inst && Object.prototype.hasOwnProperty.call(inst.steps, stepName) ? inst.steps[stepName] : null
    if (!inst || !step || !inst.enabled || shelf.stoppedNow(pluginId, version)) return false
    return !Object.prototype.hasOwnProperty.call(inst.skills, stepName) && Object.prototype.hasOwnProperty.call(inst.files, step.procedure.default)
  }

  /** The step's job, unless retired (a retired one is replaced on the next choice). */
  function liveJob(companyId: string, pluginId: string, stepName: string): { jobId: string; actingUser: string; state: JobState } | null {
    const handle = companyData.forCompany(companyId)
    const jobId = handle.jobs.stepJob(pluginId, stepName)
    const job = jobId ? handle.jobs.find(jobId) : null
    return job && jobId && job.state !== 'retired' ? { jobId, actingUser: job.actingUserId, state: job.state } : null
  }

  /** The step runs as its person and reads the plugin's records: they must be one who sees them (`plugin-audience.ts`). */
  const seesRecords = (pluginId: string) => (person: Member): boolean =>
    inAudience(pluginAudience(companyData.forCompany(person.companyId), pluginId), person)

  /**
   * Who the admin may choose for a plugin's steps: the members now who see its records — exactly whom `choose` accepts (the
   * screen lists only these; the server still decides on the press).
   */
  const choosableOf = (companyId: string, pluginId: string): string[] => {
    const fits = seesRecords(pluginId)
    return (deps.membersOf?.(companyId) ?? []).filter(fits).map(m => m.userId)
  }

  /**
   * Who the admin's choice starts with (the step's `runs_as`, design memo 12-23 PR 11): the people its subjects name now — a
   * role's holders in this company (resolved here, as the "who" vocabulary asks of its caller), a person by id — who may be
   * chosen. A hint, never a choice: nothing is saved until the admin presses. No hint, or nobody fits → none.
   */
  function suggested(companyId: string, runsAs: readonly WhoSubject[] | undefined, pluginId: string, choosable: readonly string[]): string[] {
    if (!runsAs) return []
    const held = companyData.forCompany(companyId).pluginRoles.assignments(pluginId)
    return subjectUserIds(runsAs.map(s => (s.type === 'role' ? { ...s, memberIds: held[s.id] ?? [] } : s))).filter(u => choosable.includes(u))
  }

  const save = (member: Member, pluginId: string, step: string, def: JobDefinition) =>
    deps.jobs.saveStepJob(member.companyId, member.userId, { pluginId, step }, def, seesRecords(pluginId))

  /**
   * The step a schema-7 definition runs as now (the C4 gate's ceiling), or null when it may not run now: the plugin not
   * installed, off or stopped by the operator, the step gone or no longer started by `when`, a company Skill given to it, or
   * its procedure's text not the one the person accepted (a resync that never ran leaves nothing stale running).
   * The one check every entrance asks — the clock making an occurrence, the turns, the claim, every call, the renew and the
   * gate's writes: the operator's stop is the shelf's `stoppedNow`, which needs no read before it (never read or too old
   * answers stopped), so no caller has an order to keep.
   */
  function stepNow(companyId: string, definition: JobDefinition): PluginStep | null {
    return stepAt(companyId, definition)?.step ?? null
  }

  /** `stepNow` with where its procedure's text is: the installed version and the step's file (the app reads it there). */
  function stepAt(companyId: string, definition: JobDefinition): { step: PluginStep; version: string; file: string } | null {
    if (definition.run.kind !== 'plugin_step') return null
    const { plugin, step: stepName, procedure } = definition.run
    const handle = companyData.forCompany(companyId)
    const install = handle.plugins.install(plugin)
    if (!install || !install.enabled || shelf.stoppedNow(plugin, install.version)) return null
    const inst = installed(companyId, plugin)
    const step = inst && Object.prototype.hasOwnProperty.call(inst.steps, stepName) ? inst.steps[stepName] : null
    if (!inst || !step || Object.prototype.hasOwnProperty.call(inst.skills, stepName) || procedure.source !== 'plugin') return null
    const text = Object.prototype.hasOwnProperty.call(inst.files, step.procedure.default) ? inst.files[step.procedure.default] : null
    if (text === null || sha256(text) !== procedure.fingerprint) return null
    return { step: jobStepCeiling(step, definition.run), version: install.version, file: step.procedure.default }
  }

  /**
   * Whether a schema-7 definition may not run for a reason the company itself made and the server knows for sure: its plugin
   * turned off, its step gone or no longer started by `when`, a company Skill given to it, or its procedure's text changed.
   * Never for what may only be a read not done yet (the operator's stop list unread or old, the shelf not loaded): the clock
   * then makes nothing yet, and the slot is made once it reads (UX review 12/23, independent review of the stop reasons).
   */
  function blockedByCompany(companyId: string, definition: JobDefinition): boolean {
    if (definition.run.kind !== 'plugin_step') return false
    const { plugin, step: stepName, procedure } = definition.run
    const install = companyData.forCompany(companyId).plugins.install(plugin)
    if (!install) return false
    if (!install.enabled) return true
    const inst = installed(companyId, plugin)
    if (!inst) return false
    const step = Object.prototype.hasOwnProperty.call(inst.steps, stepName) ? inst.steps[stepName] : null
    if (!step || Object.prototype.hasOwnProperty.call(inst.skills, stepName) || procedure.source !== 'plugin') return true
    const text = Object.prototype.hasOwnProperty.call(inst.files, step.procedure.default) ? inst.files[step.procedure.default] : null
    return text === null || sha256(text) !== procedure.fingerprint
  }

  return {
    stepNow,
    blockedByCompany,
    /** Where a timed step's procedure text is now (its turn names it; the app checks the text against the fingerprint). */
    procedureOf(companyId: string, definition: JobDefinition): { version: string; file: string } | null {
      const at = stepAt(companyId, definition)
      return at ? { version: at.version, file: at.file } : null
    },

    /**
     * The C4 gate's step for an AI run (services/plugins/plugin-ai-tools.ts): a run of a schema-7 job's occurrence → its
     * step now with its plugin, or false (it may not run: nothing passes); null → not such a run (the gate decides as before).
     */
    stepOfRun(companyId: string, runId: string): PluginStepOf | false | null {
      const handle = companyData.forCompany(companyId)
      const run = handle.aiRuns.byId(runId)
      if (!run || run.subject.kind !== 'occurrence') return null
      const occ = handle.jobs.occurrence(run.subject.id)
      const version = occ ? handle.jobs.version(occ.jobId, occ.jobVersion) : null
      // An occurrence's run whose version cannot be read here: refused, never "not a step".
      if (!occ || !version) return false
      const definition = storedJobDefinition(version)
      if (definition === null) return false
      if (definition.run.kind !== 'plugin_step') return null
      const step = stepNow(companyId, definition)
      return step ? { pluginId: definition.run.plugin, step } : false
    },

    /** `stepOfRun` with the operator's stops read this moment, not within their allowed age: the C4 gate's (every write). */
    async stepOfRunNow(companyId: string, runId: string): Promise<PluginStepOf | false | null> {
      await shelf.refreshStops()
      return this.stepOfRun(companyId, runId)
    },

    /**
     * Every triggered step of the company's installed business plugins, for 「自動の仕事」's 準備の答え (services/job-automations.ts):
     * the plugin's display name, the step's live job (null: nobody chosen yet) and whether the step's gate lets that job run
     * now (`stepNow` over its approved version, else its newest) — with no job, whether a job chosen now could run. Read only;
     * the caller decides who may see a step.
     */
    automationSteps(companyId: string): Array<{ pluginId: string; pluginLabel: string; step: string; label: string; jobId: string | null; runs: boolean }> {
      const handle = companyData.forCompany(companyId)
      const out: Array<{ pluginId: string; pluginLabel: string; step: string; label: string; jobId: string | null; runs: boolean }> = []
      for (const install of handle.plugins.installs()) {
        const m = shelf.find(companyId, install.pluginId, install.version)?.pkg.manifest
        if (!m || m.role !== 'business' || m.contract < PLUGIN_CONTRACT_V2) continue
        for (const [step, s] of Object.entries(m.steps)) {
          if (!isTriggeredStep(s)) continue
          const live = liveJob(companyId, install.pluginId, step)
          const job = live ? handle.jobs.find(live.jobId) : null
          const version = job ? handle.jobs.version(job.id, job.approvedVersion ?? job.latestVersion) : null
          const definition = version ? storedJobDefinition(version) : null
          // No job yet: whether choosing someone could make one that runs (the plugin on and not stopped, the step's own text).
          const runs = definition !== null ? stepNow(companyId, definition) !== null : live === null && choosable(companyId, install.pluginId, install.version, step)
          out.push({ pluginId: install.pluginId, pluginLabel: m.label, step, label: s.label, jobId: live?.jobId ?? null, runs })
        }
      }
      return out
    },

    /** `GET /plugins/:pluginId/step-jobs` (owner / admin): the plugin's steps started by `when`, and who runs each. */
    list(member: Member, pluginId: string): Outcome<{ steps: StepJobView[] }> {
      if (!hasFullAccess(member.role)) return FORBIDDEN()
      const inst = installed(member.companyId, pluginId)
      // Installed but of a kind that has no timed steps (contract 1, a connector): none, not "not installed".
      if (!inst) return companyData.forCompany(member.companyId).plugins.install(pluginId) ? ok({ steps: [] }) : NOT_INSTALLED()
      const choosable = choosableOf(member.companyId, pluginId)
      return ok({
        steps: Object.entries(inst.steps).map(([step, s]) => {
          const live = liveJob(member.companyId, pluginId, step)
          return { step, label: s.label, responsible: live?.actingUser ?? null, jobId: live?.jobId ?? null, state: live?.state ?? null,
            choosable, suggested: suggested(member.companyId, s.runsAs, pluginId, choosable) }
        }),
      })
    },

    /** `PUT /plugins/:pluginId/step-jobs/:step { userId }` (owner / admin): the step's responsible person; they accept it. */
    choose(member: Member, pluginId: string, stepName: string, body: unknown): Outcome<StepJobView> {
      if (!hasFullAccess(member.role)) return FORBIDDEN()
      const b = body as { userId?: unknown } | null
      if (!b || typeof b !== 'object' || Object.keys(b).some(k => k !== 'userId') || typeof b.userId !== 'string' || b.userId.length === 0) return BAD_BODY()
      const def = definitionFor(member.companyId, pluginId, stepName, b.userId)
      if (!def.ok) return def
      const saved = save(member, pluginId, stepName, def.value)
      if (!saved.ok) return saved
      const runsAs = installed(member.companyId, pluginId)?.steps[stepName]?.runsAs
      const choosable = choosableOf(member.companyId, pluginId)
      return ok({ step: stepName, label: def.value.name, responsible: b.userId, jobId: saved.value.jobId, state: saved.value.state, choosable, suggested: suggested(member.companyId, runsAs, pluginId, choosable) })
    },

    /** `DELETE /plugins/:pluginId/step-jobs/:step` (owner / admin): nobody runs it any more (its job is retired). */
    clear(member: Member, pluginId: string, stepName: string): Outcome<{ cleared: boolean }> {
      if (!hasFullAccess(member.role)) return FORBIDDEN()
      if (!installed(member.companyId, pluginId)) return NOT_INSTALLED()
      return ok({ cleared: deps.jobs.retireStepJob(member.companyId, member.userId, { pluginId, step: stepName }) })
    },

    /**
     * After the company's plugins changed (installed, another version, turned on or off): each step's job follows what is
     * installed now — a new version when its definition changed (the same person; they accept again when what they agreed
     * to changed), retired when the step is gone. A plugin turned off keeps its jobs (their runs are refused while it is off).
     */
    refresh(member: Member): void {
      const handle = companyData.forCompany(member.companyId)
      for (const { pluginId, step } of handle.jobs.stepJobs()) {
        const live = liveJob(member.companyId, pluginId, step)
        if (!live) continue
        const install = handle.plugins.install(pluginId)
        if (install && !install.enabled) continue
        const def = definitionFor(member.companyId, pluginId, step, live.actingUser)
        // The step gone, or not one the job can run any more, or its person no longer one who may run it: stopped for good,
        // visibly (an owner / admin chooses again), never left running what was approved for another version.
        const saved = def.ok ? save(member, pluginId, step, def.value) : def
        if (!saved.ok) deps.jobs.retireStepJob(member.companyId, member.userId, { pluginId, step })
      }
    },
  }
}

export type StepJobs = ReturnType<typeof createStepJobs>
