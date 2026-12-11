/**
 * What a member's AI, working by itself, may not make because the member turned that kind off in 「使う記録」
 * (`.claude/rules/tasks.md` "Each member's record switches"): the one check, asked where an AI's record is made (the
 * engine's create, a decision, the inbox's judgement).
 *
 * - **By itself** = in a built-in 「AI の番」 step's run. A consultation's token is bound to none: there the app only tells
 *   the AI (`records/tools.ts`), since nothing here could tell what the member asked for. A business plugin's step and a
 *   scheduled job were set up by the company or the member, so they are untouched.
 * - **Nobody else loses anything**: what is for another member — someone else's task, or what comes from a meeting other
 *   members are on, or from a department's message — is made as before.
 */
import { coreStepCreateTypes } from '../../shared/core/ai-runs'
import type { RecordSwitch } from '../../shared/core/record-switches'
import type { CompanyDataSource } from '../ports/company-data'
import type { Member } from './access'
import { refuse, type Refusal } from './outcome'

/** To the AI: not a failure — the run goes on without it. */
export const OWN_AI_MAKES_OFF = {
  error: 'メンバーが「使う記録」でこの種類をオフにしているため、AI が自分から作ることはできません。失敗ではありません。作らずに、残りを続けてください（来た連絡の判断なら、task の代わりに unsure にしてください）。',
  code: 'RECORD_SWITCH_OFF',
}

const SWITCH_OF: Readonly<Record<string, RecordSwitch>> = { task: 'tasks', decision: 'decisions', project: 'projects', reply_request: 'replyRequests' }

export interface OwnAiMakesDeps {
  companyData: CompanyDataSource
  /** Does this kind run by itself for the member (record-switches.ts `answer`)? */
  runs: (companyId: string, userId: string, which: RecordSwitch) => boolean
}

export interface OwnAiMakes {
  (member: Member, actor: { kind: string; runId?: string | null }, made: { type: unknown; assignee?: unknown; meetingId?: unknown; interactionId?: unknown }): Refusal | null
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
    const which = typeof made.type === 'string' && Object.hasOwn(SWITCH_OF, made.type) ? SWITCH_OF[made.type] : null
    if (which === null || actor.kind !== 'ai' || !actor.runId) return null
    const run = deps.companyData.forCompany(member.companyId).aiRuns.byId(actor.runId)
    if (!run || coreStepCreateTypes(run.step) === undefined) return null
    if (deps.runs(member.companyId, member.userId, which)) return null
    if (departmentMessage(member.companyId, made.interactionId)) return null
    const forSomeone = typeof made.assignee === 'string' && made.assignee !== ''
    if (forSomeone ? made.assignee !== member.userId : sharedMeeting(member.companyId, member, made.meetingId)) return null
    return refuse('conflict', OWN_AI_MAKES_OFF.error, { code: OWN_AI_MAKES_OFF.code })
  }
}
