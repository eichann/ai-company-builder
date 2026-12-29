/**
 * A run whose turn ends to wait for something outside it, and goes on once when it is there. This side knows nothing of
 * what is waited for (「人に聞いて続ける」: services/run-questions.ts names the wait, never the other way round): it only
 *
 * - `enter`s: the holder's turn ends and the wait is written, together (the caller's transaction);
 * - `goOn`s: the wait is resolved and the run given back to the AI, once — only while the run stands exactly where that
 *   wait left it (its generation and its code), so an answer to a run that went on without it starts nothing;
 * - ends with the turn it belongs to: the work left the state it waited at (`workMoved`), or what the run was started by is over (`turnOver`);
 * - `cancel`s: nothing to go on with; the run stays stopped with its person — until another takes the work up (`passOn`).
 */
import { isWaiting, nextRun } from '../../shared/core/ai-run-machine'
import { aiStopCovers } from '../../shared/core/agent-stop'
import { runMayAsk, WAITING_ANSWER_CODE } from '../../shared/core/run-questions'
import type { AgentStopPolicy } from '../../shared/types/agent-stop'
import type { AiRunRow } from '../ports/ai-runs'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { RunWaitRow } from '../ports/run-waits'
import type { Member } from './access'
import { ok, refuse, type Outcome } from './outcome'

export interface RunWaitDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  aiStops: (member: Member) => AgentStopPolicy
}

/** No question of this run is ever kept. */
export const NOT_WAITABLE = { error: 'この仕事では、AI は人に質問できません', code: 'RUN_CANNOT_WAIT' }
const ALREADY = { error: 'この仕事には、答えを待っている質問がもうあります', code: 'WORK_WAITS' }

export function createRunWaits(deps: RunWaitDeps) {
  const { companyData, clock, ids } = deps

  /** Whether the wait is what holds its run now: a wait an older server's 「もう一度」 went past is not. */
  function holds(wait: RunWaitRow, run: AiRunRow | null): boolean {
    return wait.state === 'waiting' && run !== null && run.id === wait.runId && isWaiting(run, wait.generation, WAITING_ANSWER_CODE)
  }

  /** The run is the AI's again, from this very wait; false: it stands elsewhere by now, nothing is done. */
  function giveBack(companyId: string, wait: RunWaitRow, code: string, at: string): boolean {
    const { aiRuns } = companyData.forCompany(companyId)
    const run = aiRuns.byId(wait.runId)
    const moved = run ? nextRun(run, { kind: 'waited', generation: wait.generation, at, code: WAITING_ANSWER_CODE }) : null
    if (!moved?.ok || !aiRuns.update(moved.move)) return false
    aiRuns.appendEvent({ runId: wait.runId, event: 'given_back', generation: wait.generation, stateAfter: 'open', code, at })
    return true
  }

  /** The record a run works on: its subject, or the one what happened was about; null: none, also once that is over (no answer would start it again). */
  function workOf(companyId: string, run: AiRunRow): string | null {
    const { aiRuns, stepArrivals } = companyData.forCompany(companyId)
    if (run.subject.kind === 'step-arrival' && stepArrivals.byId(run.subject.id)?.state !== 'waiting') return null
    return aiRuns.recordOf(run)
  }

  return {
    /** Whether the work stands still for this wait now. */
    holding: (companyId: string, wait: RunWaitRow): boolean => holds(wait, companyData.forCompany(companyId).aiRuns.byId(wait.runId)),

    /** The holder's turn ends here, to wait. In the caller's transaction, with whatever names the wait. */
    enter(member: Member, at: { id: string; generation: number }, w: { soFar: string | null }): Outcome<RunWaitRow> {
      const { aiRuns, runWaits } = companyData.forCompany(member.companyId)
      const run = aiRuns.byId(at.id)
      if (!run || run.userId !== member.userId || !runMayAsk(run)) return refuse('forbidden', NOT_WAITABLE.error, { code: NOT_WAITABLE.code })
      if (aiStopCovers(deps.aiStops(member), 'unattended-run')) return refuse('unavailable', '管理者が AI の利用を一時停止しています', { code: 'AI_STOPPED' })
      const recordId = workOf(member.companyId, run)
      if (recordId === null) return refuse('forbidden', NOT_WAITABLE.error, { code: NOT_WAITABLE.code })
      const now = clock.now()
      const other = runWaits.waitingOn(recordId)
      if (other) {
        if (holds(other, aiRuns.byId(other.runId))) return refuse('conflict', ALREADY.error, { code: ALREADY.code })
        runWaits.end(other.id, 'cancelled', now)
      }
      const unsettled = aiRuns.operations(run.id).some(o => o.state === 'unknown' || o.state === 'in_progress')
      const moved = nextRun(run, { kind: 'wait', generation: at.generation, nowMs: clock.nowMs(), at: now, unsettled, code: WAITING_ANSWER_CODE })
      if (!moved.ok && moved.refused === 'needs_reconcile') return refuse('conflict', '外への操作の結果が分からないものがあります。人が確かめるまで質問は出せません', { code: 'RUN_NEEDS_RECONCILE' })
      if (!moved.ok || !aiRuns.update(moved.move)) return refuse('conflict', 'この実行はほかの PC が引き受け直したか、もう終わっています', { code: 'RUN_SUPERSEDED' })
      aiRuns.appendEvent({ runId: run.id, event: 'finished', generation: run.generation, stateAfter: moved.move.after.state, code: WAITING_ANSWER_CODE, at: now })
      const wait: RunWaitRow = {
        id: ids.newId(), recordId, runId: run.id, generation: run.generation, userId: run.userId, state: 'waiting', soFar: w.soFar, createdAt: now, endedAt: null,
      }
      runWaits.insert(wait)
      return ok(wait)
    },

    /** What was waited for is there: the run is the AI's again. false: the run went on without it (nothing starts). */
    goOn(companyId: string, waitId: string): boolean {
      const { runWaits } = companyData.forCompany(companyId)
      const wait = runWaits.byId(waitId)
      if (!wait || wait.state !== 'waiting') return false
      const at = clock.now()
      const goes = giveBack(companyId, wait, 'ANSWERED', at)
      runWaits.end(wait.id, goes ? 'resolved' : 'cancelled', at)
      return goes
    },

    /**
     * The record left the state its AI waited at: what it asked was of that turn, and is waited for no more — also should
     * the record come back, which is a new turn. Its run is no stopped work either, so it can be taken up then. The wait
     * that ended; null: none did — the wait of a run started by what happened is not the state's (`turnOver`). In the caller's transaction.
     */
    workMoved(companyId: string, entry: { recordId: string; fromState: string | null; toState: string | null }): RunWaitRow | null {
      if (entry.fromState === entry.toState) return null
      const { runWaits } = companyData.forCompany(companyId)
      const wait = runWaits.waitingOn(entry.recordId)
      if (!wait || companyData.forCompany(companyId).aiRuns.byId(wait.runId)?.subject.kind === 'step-arrival') return null
      const at = clock.now()
      giveBack(companyId, wait, 'WORK_MOVED', at)
      runWaits.end(wait.id, 'cancelled', at)
      return wait
    },

    /** What the run was started by is over: what it asked is waited for no more, and nothing goes on. The wait that ended; null: none did. In the caller's transaction. */
    turnOver(companyId: string, runId: string): RunWaitRow | null {
      const { runWaits } = companyData.forCompany(companyId)
      const wait = runWaits.ofRun(runId).find(w => w.state === 'waiting')
      return wait && runWaits.end(wait.id, 'cancelled', clock.now()) ? wait : null
    },

    /** Nothing to go on with: the run stays stopped, its person's 「もう一度」 as for any other. */
    cancel(companyId: string, waitId: string): boolean {
      return companyData.forCompany(companyId).runWaits.end(waitId, 'cancelled', clock.now())
    },

    /**
     * Another than the member it stopped for takes the work up: a stop whose wait was cancelled was that member's, and the
     * run is the AI's again. null: it does not stand so (still waiting, or stopped by something else), nothing is done.
     */
    passOn(companyId: string, runId: string): AiRunRow | null {
      const { aiRuns, runWaits } = companyData.forCompany(companyId)
      const run = aiRuns.byId(runId)
      if (!run || runWaits.ofRun(runId).some(w => w.state === 'waiting')) return null
      const at = clock.now()
      const moved = nextRun(run, { kind: 'waited', generation: run.generation, at, code: WAITING_ANSWER_CODE })
      if (!moved.ok || !aiRuns.update(moved.move)) return null
      aiRuns.appendEvent({ runId, event: 'given_back', generation: run.generation, stateAfter: 'open', code: 'PASSED_ON', at })
      return moved.move.after
    },

    /** The run left its stop another way (a person's 「もう一度」): what it waited for is no longer waited for. In that change's transaction. */
    left(companyId: string, runId: string): void {
      const { runWaits } = companyData.forCompany(companyId)
      for (const w of runWaits.ofRun(runId)) if (w.state === 'waiting') runWaits.end(w.id, 'cancelled', clock.now())
    },

    /** Whether the run went on from a wait before: only an app that hands the AI what came may take it up. */
    hasGoneOn(companyId: string, runId: string): boolean {
      return companyData.forCompany(companyId).runWaits.ofRun(runId).some(w => w.state === 'resolved')
    },

    /**
     * A step on its subject as the turns ask it: is it waiting now, whom did it last wait for, answered or not (`goesOnWith`), and
     * which wait does it go on from (`goesOnFrom`: the last one it left, by an answer or a person's 「もう一度」; not one taken
     * back while the run still stands where it stopped)? The record does not change by it: this is what makes it a new turn.
     */
    standing(companyId: string, subject: AiRunRow['subject'], step: string): { waiting: boolean; waitedFor: string | null; goesOnFrom: string | null } {
      const { aiRuns, runWaits } = companyData.forCompany(companyId)
      const run = aiRuns.openRun(subject, step)
      const waits = run ? runWaits.ofRun(run.id) : []
      const ended = waits.filter(w => w.state !== 'waiting')
      return {
        waiting: waits.some(w => holds(w, run)), waitedFor: ended.at(-1)?.userId ?? null,
        goesOnFrom: ended.filter(w => run === null || !isWaiting(run, w.generation, WAITING_ANSWER_CODE)).at(-1)?.id ?? null,
      }
    },
  }
}

export type RunWaits = ReturnType<typeof createRunWaits>
