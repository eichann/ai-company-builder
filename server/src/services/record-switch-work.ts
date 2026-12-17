/**
 * Automatic work and a member's 「使う記録」 (owner decision 2026-12-17, F20; `.claude/rules/tasks.md` "Each member's
 * record switches" → "Automatic work"). When a member turns a kind off, the automatic work that would make or act on
 * that kind **for them** stops too — unless the company marked that work as required (必須). The rule is
 * shared/core/record-switches.ts `automaticWorkAnswer`; this is the one place it is asked on the server (`decide`), and
 * the company's marks (`required_work`, behind the handle's `tasks`) are read only here.
 *
 * Every automatic path that makes or acts on a record for a member asks `decide` (`AUTOMATIC_WORK_PATHS`; the test
 * `record-switch-work.test.ts` walks each): the AI's create in a built-in step's or a plugin step's run (own-ai-makes.ts),
 * a plugin step's automatic turn and claim (plugin-steps.ts), a scheduled job's やること made by the server, a PC job's
 * claim, an event job's condition (job-occurrences.ts, job-runs.ts) and a set watch's meeting (job-events.ts).
 * Whose work it is stays the caller's to say: another member's record that merely names this member is never stopped.
 */
import { automaticWorkAnswer, isRequiredWorkKind, type AutomaticWork, type AutomaticWorkAnswer, type RecordSwitch, type RequiredWorkKind } from '../../shared/core/record-switches'
import { PLUGIN_CONTRACT_V2 } from '../../shared/core/plugins'
import { isSetTrigger, storedJobDefinition } from '../../shared/core/jobs'
import type { RequiredWorkItem, RequiredWorkView } from '../../shared/types/record-switches'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import { requireFullAccess, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import type { PluginShelf } from './plugin-shelf'

/** Every automatic path that makes or acts on a record for a member — each asks `decide` (the enumerating test's keys). */
export const AUTOMATIC_WORK_PATHS = [
  /** The AI's create in a built-in 「AI の番」 step's run (own-ai-makes.ts). */
  'built-in-run-create',
  /** The AI's create in a business plugin step's run (own-ai-makes.ts). */
  'plugin-step-run-create',
  /** A plugin step's automatic turn: listed and claimed (plugin-steps.ts `turns`, `claimRefusal`). */
  'plugin-step-turn',
  /** The server's やること of a scheduled job, time or event (job-occurrences.ts `runOccurrence`). */
  'job-server-task',
  /** A time job run by the responsible person's PC: its claim (job-runs.ts). */
  'job-pc-claim',
  /** An event job run by the PC: its conditions before the run starts (job-occurrences.ts `eventCondition`). */
  'job-pc-event',
  /** A set watch's meeting of the responsible person (job-events.ts). */
  'job-set-watch-meeting',
] as const
export type AutomaticWorkPath = typeof AUTOMATIC_WORK_PATHS[number]

export const REQUIRED_WORK_FORBIDDEN = 'Only owners and admins can choose required work'
const NOT_FOUND = { error: 'その仕事は見つかりません', code: 'REQUIRED_WORK_NOT_FOUND' }
const BAD_BODY = 'Body must be { kind, id, required }'

export interface RecordSwitchWorkDeps {
  companyData: CompanyDataSource
  clock: Clock
  /** Does this kind run by itself for the member (record-switches.ts `answer().runs`)? */
  runs: (companyId: string, userId: string, which: RecordSwitch) => boolean
  /** The plugins' shelf: the names of the steps a company may mark (business plugins on, contract 2). */
  shelf: Pick<PluginShelf, 'find'>
}

export type RecordSwitchWork = ReturnType<typeof createRecordSwitchWork>

export function createRecordSwitchWork(deps: RecordSwitchWorkDeps) {
  const handle = (companyId: string) => deps.companyData.forCompany(companyId)

  /** The company's marks; unreadable → none (not required: the safe side). */
  function marks(companyId: string): Array<{ kind: RequiredWorkKind; id: string }> {
    try { return handle(companyId).tasks.requiredWork().filter(m => isRequiredWorkKind(m.kind)) } catch { return [] }
  }

  function isRequired(companyId: string, work: AutomaticWork): boolean {
    if (work.kind === 'built-in') return false
    return marks(companyId).some(m => m.kind === work.kind && m.id === work.id)
  }

  /** The one judgement: does `work` run for `userId` while their switch `which` is as it is? */
  function decide(companyId: string, userId: string, which: RecordSwitch, work: AutomaticWork): AutomaticWorkAnswer {
    const kindRuns = deps.runs(companyId, userId, which)
    return automaticWorkAnswer(kindRuns, work, !kindRuns && isRequired(companyId, work))
  }

  /** `decide` said `stopped`. */
  const stops = (companyId: string, userId: string, which: RecordSwitch, work: AutomaticWork): boolean =>
    decide(companyId, userId, which, work) === 'stopped'

  /** The automatic plugin steps of the company's business plugins that are on: `<pluginId>__<step>` and its label. */
  function pluginSteps(companyId: string): Array<{ id: string; name: string; byItself: boolean }> {
    const out: Array<{ id: string; name: string; byItself: boolean }> = []
    for (const i of handle(companyId).plugins.installs()) {
      if (!i.enabled) continue
      const m = deps.shelf.find(companyId, i.pluginId, i.version)?.pkg.manifest
      if (!m || m.role !== 'business' || m.contract < PLUGIN_CONTRACT_V2) continue
      const settings = handle(companyId).pluginSteps.stepSettings(i.pluginId)
      for (const [name, step] of Object.entries(m.steps)) {
        // Runs by itself now (an AI's turn, or a person's step the company starts by itself: plugin-steps.ts); a person's
        // button may still be marked ahead of its automatic start, but no member is told it runs.
        const byItself = step.start === 'ai_turn' || (step.start === 'person' && settings[name]?.autoStart === true)
        out.push({ id: `${i.pluginId}__${name}`, name: `${m.label}：${step.label}`, byItself })
      }
    }
    return out
  }

  function jobs(companyId: string): Array<{ id: string; name: string }> {
    return handle(companyId).jobs.list().filter(j => j.state !== 'retired').map(j => ({ id: j.id, name: j.name }))
  }

  function view(companyId: string): RequiredWorkView {
    const marked = marks(companyId)
    const on = (kind: RequiredWorkKind, id: string) => marked.some(m => m.kind === kind && m.id === id)
    const work: RequiredWorkItem[] = [
      ...jobs(companyId).map(j => ({ kind: 'job' as const, id: j.id, name: j.name, required: on('job', j.id) })),
      ...pluginSteps(companyId).map(s => ({ kind: 'plugin-step' as const, id: s.id, name: s.name, required: on('plugin-step', s.id) })),
    ]
    return { work }
  }

  /**
   * The kinds the member turned off for which required work still runs for them (no names: the member may not read a
   * job's places). A required job they are responsible for: やること (and 会議 for a set watch); a required plugin step:
   * やること (it may become anyone's turn).
   */
  function requiredKindsFor(companyId: string, userId: string): Set<RecordSwitch> {
    const kinds = new Set<RecordSwitch>()
    const marked = marks(companyId)
    if (marked.length === 0) return kinds
    const h = handle(companyId)
    for (const m of marked) {
      if (m.kind === 'plugin-step') {
        if (pluginSteps(companyId).some(s => s.id === m.id && s.byItself)) kinds.add('tasks')
        continue
      }
      const job = h.jobs.find(m.id)
      if (!job || job.state !== 'active' || job.approvedVersion === null) continue
      const version = h.jobs.version(job.id, job.approvedVersion)
      if (!version || version.actingUserId !== userId) continue
      kinds.add('tasks')
      const def = storedJobDefinition(version)
      if (def && isSetTrigger(def.trigger)) kinds.add('meetings')
    }
    return kinds
  }

  return {
    decide,
    stops,
    requiredKindsFor,

    /** GET /required-work (owner / admin). */
    list(member: Member): Outcome<RequiredWorkView> {
      const denied = requireFullAccess(member, REQUIRED_WORK_FORBIDDEN)
      if (!denied.ok) return denied
      return ok(view(member.companyId))
    },

    /** PUT /required-work { kind, id, required } (owner / admin; who → body → rules). */
    set(member: Member, body: unknown): Outcome<RequiredWorkView> {
      const denied = requireFullAccess(member, REQUIRED_WORK_FORBIDDEN)
      if (!denied.ok) return denied
      if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse('bad-request', BAD_BODY)
      const { kind, id, required } = body as Record<string, unknown>
      if (!isRequiredWorkKind(kind) || typeof id !== 'string' || id.length === 0 || id.length > 200 || typeof required !== 'boolean') return refuse('bad-request', BAD_BODY)
      // Only work of this company can be marked (another company's id is one that exists nowhere); unmarking always works.
      const exists = kind === 'job' ? jobs(member.companyId).some(j => j.id === id) : pluginSteps(member.companyId).some(s => s.id === id)
      if (required && !exists) return refuse('not-found', NOT_FOUND.error, { code: NOT_FOUND.code })
      handle(member.companyId).tasks.setRequiredWork(kind, id, required, member.userId, deps.clock.now())
      return ok(view(member.companyId))
    },
  }
}
