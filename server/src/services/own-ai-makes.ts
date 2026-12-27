/**
 * What a member's AI, working by itself, may not make because the member turned that kind off in 「使う記録」
 * (`.claude/rules/tasks.md` "Each member's record switches"): the one check, asked where an AI's record is made (the
 * engine's create, a decision, the inbox's judgement).
 *
 * - **By itself** = in a built-in 「AI の番」 step's run, or a business plugin step's run (owner decision 2026-12-17, F20:
 *   unless the company marked that step as required — record-switch-work.ts `decide`). A consultation's token is bound to
 *   none: there the app only tells the AI (`records/tools.ts`), since nothing here could tell what the member asked for.
 *   A scheduled job's run never creates through this path (its one やること comes with its finish: job-runs.ts).
 * - **Nobody else loses anything**: what is for another member — someone else's task, or what comes from a meeting other
 *   members are on, or from a department's message — is made as before.
 */
import { coreStepCreateTypes } from '../../shared/core/ai-runs'
import { isAiMadeRecordSwitch, recordSwitchOfType, type AutomaticWork, type RecordSwitch } from '../../shared/core/record-switches'
import type { CompanyDataSource } from '../ports/company-data'
import { recordOfRun } from './run-record'
import type { Member } from './access'
import { refuse, type Refusal } from './outcome'

/** To the AI: not a failure — the run goes on without it. */
export const OWN_AI_MAKES_OFF = {
  error: 'メンバーが「使う記録」でこの種類をオフにしているため、AI が自分から作ることはできません。失敗ではありません。作らずに、残りを続けてください（来た連絡の判断なら、task の代わりに unsure にしてください）。',
  code: 'RECORD_SWITCH_OFF',
}

export interface OwnAiMakesDeps {
  companyData: CompanyDataSource
  /** The one judgement (record-switch-work.ts `stops`): this work does not run for the member while `which` is as it is. */
  stops: (companyId: string, userId: string, which: RecordSwitch, work: AutomaticWork) => boolean
}

export interface OwnAiMakes {
  (member: Member, actor: { kind: string; runId?: string | null }, made: { type: unknown; assignee?: unknown; meetingId?: unknown; interactionId?: unknown }): Refusal | null
}

/** The automatic work a run is (built-in step, plugin step), or null: a run of anything else is not gated here. */
export function workOfRun(companyData: CompanyDataSource, companyId: string, runId: string): AutomaticWork | null {
  const handle = companyData.forCompany(companyId)
  const run = handle.aiRuns.byId(runId)
  if (!run) return null
  return coreStepCreateTypes(run.step) !== undefined ? { kind: 'built-in' }
    : recordOfRun(handle, run) !== null && run.step.includes('__') ? { kind: 'plugin-step', id: run.step } : null
}

export function createOwnAiMakes(deps: OwnAiMakesDeps): OwnAiMakes {
  /** A meeting other members are on too (a missing one counts as none). */
  function sharedMeeting(companyId: string, member: Member, meetingId: unknown): boolean {
    if (typeof meetingId !== 'string') return false
    const row = deps.companyData.forCompany(companyId).records.byIds([meetingId])[0]
    if (!row || row.type !== 'meeting' || row.personalOwner !== null) return false
    return row.members === null || (row.memberSets?.length ?? 0) > 0 || row.members.some(u => u !== member.userId)
  }

  /** A department's message (来た連絡): its work is the department's, whoever took it. */
  function departmentMessage(companyId: string, interactionId: unknown): boolean {
    if (typeof interactionId !== 'string') return false
    const row = deps.companyData.forCompany(companyId).records.byIds([interactionId])[0]
    return row !== undefined && row.type === 'interaction' && row.personalOwner === null
  }

  return (member, actor, made) => {
    const which = recordSwitchOfType(made.type)
    if (which === null || !isAiMadeRecordSwitch(which) || actor.kind !== 'ai' || !actor.runId) return null
    const work = workOfRun(deps.companyData, member.companyId, actor.runId)
    if (work === null || !deps.stops(member.companyId, member.userId, which, work)) return null
    if (departmentMessage(member.companyId, made.interactionId)) return null
    const forSomeone = typeof made.assignee === 'string' && made.assignee !== ''
    if (forSomeone ? made.assignee !== member.userId : sharedMeeting(member.companyId, member, made.meetingId)) return null
    return refuse('conflict', OWN_AI_MAKES_OFF.error, { code: OWN_AI_MAKES_OFF.code })
  }
}
