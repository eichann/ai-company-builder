/**
 * Records as the subjects of execution runs (ports/run-subjects.ts; B PR 1): the one resolver
 * today. A core step's run is claimable when the record is in the member's 「AI の番」
 * (`records.aiTurnOf`); a business plugin's step (`<pluginId>__<step>`, plan C5) when the record is
 * at the step for the member (`pluginSteps.turnOf`), and its claim carries the procedure the work
 * is pinned to. The answers (codes, texts, order) are the ones `POST /ai-run-claims` always gave
 * (records.md "Execution runs", plugin-steps.md).
 */
import type { PluginStepProcedurePin } from '../../shared/core/plugins'
import type { RunSubjectRun, RunSubjects } from '../ports/run-subjects'
import type { Member } from './access'
import { notInStep } from './not-in-step'
import { ok, refuse, type Outcome, type Refusal } from './outcome'

/** Whether a record is in the member's 「AI の番」 now (services/records.ts `aiTurnOf`). */
export type AiTurnCheck = 'yes' | 'not-ai-turn' | 'not-found' | 'disabled'

/**
 * A business plugin's steps as runs (plan C5, services/plugins/plugin-steps.ts; bound
 * once by the plugins lane): a run named `<pluginId>__<step>` is claimable
 * when the record is at the step for the member (instead of a type's AI-only
 * action), and its claim carries the procedure the work is pinned to.
 */
export interface PluginStepRuns {
  isPluginStep(step: string): boolean
  /** `correcting`: 「直す」 of what the member's earlier run of the step prepared — the record's state is not asked. */
  turnOf(member: Member, recordId: string, step: string, correcting: boolean): AiTurnCheck
  pinForRun(member: Member, recordId: string, step: string): Promise<Outcome<PluginStepProcedurePin>>
  /**
   * Asked inside the claim's transaction (4b-4 §3 ④): a refusal when the work's Skill is one a scheduled job takes over now;
   * the claim is rolled back.
   */
  claimRefusal(member: Member, recordId: string, step: string): Refusal | null
  /** `RunSubjects.endsHere` of a plugin step's run. */
  endsHere(member: Member, run: { id: string; recordId: string; step: string }): boolean
  /** A plugin step's run finished as done (a person's step started by itself answers what asked for it). */
  afterDoneRun(member: Member, run: { recordId: string; step: string; createdAt: string }): void
}

export interface RecordRunSubjectDeps {
  aiTurnOf: (member: Member, recordId: string, step: string) => AiTurnCheck
  /**
   * A business plugin's step ended, done or not: what it prepared is a set to press from now on, or rows of their own again
   * (決めること, `prepared-press.ts`), and no record changed with it — the run's person is told to read again, once.
   */
  stepEnded?: (member: Member) => void
  /**
   * A run finished as failed: its step may give the record back to 「AI の番」 (minutes reading:
   * still 「読んでいる」 → 「届いた」), recorded as caused by the run, not by the member.
   */
  afterFailedRun?: (member: Member, run: { id: string; recordId: string; step: string; state?: string }) => void
}

const NOT_AI_TURN = { error: 'この記録はいま AI の番ではありません', code: 'NOT_AI_TURN' }
/** What a run of another kind gets from the records (B PR 2): nothing — the same as a record that does not exist. */
const NOT_A_RECORD = { error: '記録が見つかりません', code: 'RECORD_NOT_FOUND' }

export function createRecordRunSubjects(deps: RecordRunSubjectDeps) {
  let pluginSteps: PluginStepRuns | null = null

  const subjects: RunSubjects<Refusal> = {
    resolve(member, subject, step) {
      // Only a record is a record: another kind's id never reaches aiTurnOf or the plugin steps.
      if (subject.kind !== 'record') return refuse('not-found', NOT_A_RECORD.error, { code: NOT_A_RECORD.code })
      const recordId = subject.id
      // A plugin step's name (`<pluginId>__<step>`) is never a core step's: unbound, it is nobody's turn.
      const steps = step.includes('__') ? pluginSteps : null
      if (step.includes('__') && !steps?.isPluginStep(step)) return refuse('conflict', NOT_AI_TURN.error, { code: NOT_AI_TURN.code })
      // Only a business plugin's step prepares a set to correct.
      if (subject.correcting && !steps) return refuse('conflict', NOT_AI_TURN.error, { code: NOT_AI_TURN.code })
      const turn = steps ? steps.turnOf(member, recordId, step, subject.correcting === true) : deps.aiTurnOf(member, recordId, step)
      if (turn === 'disabled') return refuse('not-found', 'この会社では記録の機能が有効になっていません', { code: 'RECORDS_DISABLED' })
      if (turn === 'not-found') return refuse('not-found', '記録が見つかりません', { code: 'RECORD_NOT_FOUND' })
      if (turn === 'not-ai-turn') return refuse('conflict', NOT_AI_TURN.error, { code: NOT_AI_TURN.code })
      // The procedure the work runs: pinned at its first run (the operator's stop refuses here).
      if (!steps) return ok({ pin: null })
      return steps.pinForRun(member, recordId, step).then(pinned => (pinned.ok ? ok({ pin: pinned.value }) : pinned))
    },

    claimed(member, run) {
      if (run.subject.kind !== 'record' || !pluginSteps?.isPluginStep(run.step)) return null
      return pluginSteps.claimRefusal(member, run.subject.id, run.step)
    },

    endsHere: (member, run) => pluginSteps?.isPluginStep(run.step) === true && pluginSteps.endsHere(member, { id: run.id, recordId: run.subject.id, step: run.step }),

    afterDone(member, run: RunSubjectRun) {
      if (run.subject.kind !== 'record') return
      if (!pluginSteps?.isPluginStep(run.step)) return
      // A correction answers no request for the step: one made meanwhile (a later meeting's) still waits for its own run.
      try { if (!run.corrects) pluginSteps.afterDoneRun(member, { recordId: run.subject.id, step: run.step, createdAt: run.createdAt }) } finally { deps.stepEnded?.(member) }
    },

    afterFailed(member, run: RunSubjectRun) {
      // The minutes' read-back puts a record back to 「AI の番」: never for a run of another kind.
      if (run.subject.kind !== 'record') return
      try {
        deps.afterFailedRun?.(member, { id: run.id, recordId: run.subject.id, step: run.step, ...(run.state ? { state: run.state } : {}) })
      } finally { if (pluginSteps?.isPluginStep(run.step)) deps.stepEnded?.(member) }
    },
  }

  return {
    ...subjects,
    /** Bound once by the plugins lane (composition/plugins.ts): runs of business plugins' steps. */
    usePluginSteps(r: PluginStepRuns) { pluginSteps = r },
  }
}

export type RecordRunSubjects = ReturnType<typeof createRecordRunSubjects>

/**
 * The run's subjects by kind (B PR 5a): a record's run asks the records' resolver, a job occurrence's
 * the jobs' (services/job-runs.ts), an outside work's, a 任せた仕事's and a step's arrival's their own services'. A kind with no resolver is not found, and its hooks do nothing —
 * except `routeRefusal`, which refuses (a run of an unknown kind reaches no route).
 */
export function runSubjectsByKind(byKind: { record: RunSubjects<Refusal>; occurrence?: RunSubjects<Refusal>; outsideWork?: RunSubjects<Refusal>; work?: RunSubjects<Refusal>; stepArrival?: RunSubjects<Refusal> }): RunSubjects<Refusal> {
  const of = (kind: string): RunSubjects<Refusal> | undefined => (kind === 'record' ? byKind.record : kind === 'occurrence' ? byKind.occurrence
    : kind === 'outside-work' ? byKind.outsideWork : kind === 'work' ? byKind.work : kind === 'step-arrival' ? byKind.stepArrival : undefined)
  return {
    resolve(member, subject, step) {
      const s = of(subject.kind)
      return s ? s.resolve(member, subject, step) : refuse('not-found', NOT_A_RECORD.error, { code: NOT_A_RECORD.code })
    },
    afterDone(member, run) { of(run.subject.kind)?.afterDone(member, run) },
    afterFailed(member, run) { of(run.subject.kind)?.afterFailed(member, run) },
    claimed(member, run, asked) { return of(run.subject.kind)?.claimed?.(member, run, asked) ?? null },
    claiming(member, subject) { return of(subject.kind)?.claiming?.(member, subject) ?? null },
    finishing(member, run, body) { return of(run.subject.kind)?.finishing?.(member, run, body) ?? null },
    beforeFinish(member, run, body) { return of(run.subject.kind)?.beforeFinish?.(member, run, body) ?? null },
    routeRefusal(member, run, route, params) {
      const s = of(run.subject.kind)
      return s?.routeRefusal ? s.routeRefusal(member, run, route, params) : notInStep()
    },
    recordsWithin(member, run) { return of(run.subject.kind)?.recordsWithin?.(member, run) ?? null },
    writeRefusal(member, run, writing) { return of(run.subject.kind)?.writeRefusal?.(member, run, writing) ?? null },
    renewRefusal(member, run) { return of(run.subject.kind)?.renewRefusal?.(member, run) ?? null },
    hides(member, run) {
      if (run.subject.kind === 'record') return false
      // A run of a kind with no resolver (or one that says nothing) shows nothing it cannot vouch for.
      return of(run.subject.kind)?.hides?.(member, run) ?? true
    },
    endsHere(member, run) { return of(run.subject.kind)?.endsHere?.(member, run) ?? false },
    bindsTokens(run) {
      if (run.subject.kind === 'record') return true
      return of(run.subject.kind)?.bindsTokens?.(run) ?? false
    },
  }
}
