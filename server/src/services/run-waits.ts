/**
 * A run whose turn ends to wait for something outside it, and goes on once when it is there. This side knows nothing of
 * what is waited for (「人に聞いて続ける」: services/run-questions.ts names the wait, never the other way round): it only
 *
 * - `enter`s: the holder's turn ends and the wait is written, together (the caller's transaction);
 * - `goOn`s: the wait is resolved and the run given back to the AI, once — only while the run stands exactly where that
 *   wait left it (its generation and its code), so an answer to a run that went on without it starts nothing;
 * - `cancel`s: nothing to go on with; the run stays stopped with its person.
 *
 * And it keeps what the run read (`run_reading`, shared/core/run-reads.ts): from its first claim, whole only while every
 * generation of it was followed by this server and its app said nothing was read elsewhere. What is not known stays so.
 */
import { claimedInConversation, isWaiting, nextRun } from '../../shared/core/ai-run-machine'
import { aiStopCovers } from '../../shared/core/agent-stop'
import { isTracedRoute, recordsInAnswer, saysOnlyWhy } from '../../shared/core/run-reads'
import { RECORD_ID_RE } from '../../shared/core/records'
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

/** Records remembered per run: past this what it read is not known. */
export const RUN_OPENED_MAX = 500

const NOT_WAITABLE = { error: 'この仕事では、AI は人に質問できません', code: 'RUN_CANNOT_WAIT' }
const ALREADY = { error: 'この仕事には、答えを待っている質問がもうあります', code: 'WORK_WAITS' }

export function createRunWaits(deps: RunWaitDeps) {
  const { companyData, clock, ids } = deps

  /** Whether the wait is what holds its run now: a wait an older server's 「もう一度」 went past is not. */
  function holds(wait: RunWaitRow, run: AiRunRow | null): boolean {
    return wait.state === 'waiting' && run !== null && run.id === wait.runId && isWaiting(run, wait.generation, WAITING_ANSWER_CODE)
  }

  return {
    /** The holder's turn ends here, to wait. In the caller's transaction, with whatever names the wait. */
    enter(member: Member, at: { id: string; generation: number }, w: { soFar: string | null; onlyHere: boolean }): Outcome<RunWaitRow> {
      const { aiRuns, runWaits } = companyData.forCompany(member.companyId)
      const run = aiRuns.byId(at.id)
      if (!run || run.userId !== member.userId || !runMayAsk(run)) return refuse('forbidden', NOT_WAITABLE.error, { code: NOT_WAITABLE.code })
      if (aiStopCovers(deps.aiStops(member), 'unattended-run')) return refuse('unavailable', '管理者が AI の利用を一時停止しています', { code: 'AI_STOPPED' })
      const now = clock.now()
      const other = runWaits.waitingOn(run.subject.id)
      if (other) {
        if (holds(other, aiRuns.byId(other.runId))) return refuse('conflict', ALREADY.error, { code: ALREADY.code })
        runWaits.end(other.id, 'cancelled', now)
      }
      const unsettled = aiRuns.operations(run.id).some(o => o.state === 'unknown' || o.state === 'in_progress')
      const moved = nextRun(run, { kind: 'wait', generation: at.generation, nowMs: clock.nowMs(), at: now, unsettled, code: WAITING_ANSWER_CODE })
      if (!moved.ok && moved.refused === 'needs_reconcile') return refuse('conflict', '外への操作の結果が分からないものがあります。人が確かめるまで質問は出せません', { code: 'RUN_NEEDS_RECONCILE' })
      if (!moved.ok || !aiRuns.update(moved.move)) return refuse('conflict', 'この実行はほかの PC が引き受け直したか、もう終わっています', { code: 'RUN_SUPERSEDED' })
      aiRuns.appendEvent({ runId: run.id, event: 'finished', generation: run.generation, stateAfter: moved.move.after.state, code: WAITING_ANSWER_CODE, at: now })
      if (w.onlyHere && runWaits.reading(run.id)?.generation === run.generation) runWaits.sayReading(run.id)
      else runWaits.forgetReading(run.id)
      const wait: RunWaitRow = {
        id: ids.newId(), recordId: run.subject.id, runId: run.id, generation: run.generation, userId: run.userId, state: 'waiting', soFar: w.soFar, createdAt: now, endedAt: null,
      }
      runWaits.insert(wait)
      return ok(wait)
    },

    /** What was waited for is there: the run is the AI's again. false: the run went on without it (nothing starts). */
    goOn(companyId: string, waitId: string): boolean {
      const { aiRuns, runWaits } = companyData.forCompany(companyId)
      const wait = runWaits.byId(waitId)
      if (!wait || wait.state !== 'waiting') return false
      const at = clock.now()
      const run = aiRuns.byId(wait.runId)
      const moved = run ? nextRun(run, { kind: 'waited', generation: wait.generation, at, code: WAITING_ANSWER_CODE }) : null
      const goes = !!moved?.ok && aiRuns.update(moved.move)
      if (goes) aiRuns.appendEvent({ runId: wait.runId, event: 'given_back', generation: wait.generation, stateAfter: 'open', code: 'ANSWERED', at })
      runWaits.end(wait.id, goes ? 'resolved' : 'cancelled', at)
      return goes
    },

    /** Nothing to go on with: the run stays stopped, its person's 「もう一度」 as for any other. */
    cancel(companyId: string, waitId: string): boolean {
      return companyData.forCompany(companyId).runWaits.end(waitId, 'cancelled', clock.now())
    },

    /** The run left its stop another way (a person's 「もう一度」): what it waited for is no longer waited for. In that change's transaction. */
    left(companyId: string, runId: string): void {
      const { runWaits } = companyData.forCompany(companyId)
      for (const w of runWaits.ofRun(runId)) if (w.state === 'waiting') runWaits.end(w.id, 'cancelled', clock.now())
    },

    /** A claim of the run, in its transaction: a new one starts being followed, a later one keeps what is still known. */
    claimed(companyId: string, run: AiRunRow, created: boolean): void {
      if (!runMayAsk(run)) return
      const { runWaits } = companyData.forCompany(companyId)
      if (created) { runWaits.startReading(run.id, run.generation); return }
      const before = runWaits.reading(run.id)
      // A generation this server did not follow, or one that ended without its app's word (a crash), is not known.
      if (before) runWaits.nextReading(run.id, run.generation, before.said && before.generation === run.generation - 1)
    },

    /** Whether the run went on from a wait before: only an app that hands the AI what came may take it up. */
    hasGoneOn(companyId: string, runId: string): boolean {
      return companyData.forCompany(companyId).runWaits.ofRun(runId).some(w => w.state === 'resolved')
    },

    /** A record's step as the turns ask it: is it waiting now, and whom did it last wait for (`goesOnWith`)? */
    standing(companyId: string, recordId: string, step: string): { waiting: boolean; waitedFor: string | null } {
      const { aiRuns, runWaits } = companyData.forCompany(companyId)
      const run = aiRuns.openRun({ kind: 'record', id: recordId }, step)
      const waits = run ? runWaits.ofRun(run.id) : []
      return { waiting: waits.some(w => holds(w, run)), waitedFor: waits.filter(w => w.state === 'resolved').at(-1)?.userId ?? null }
    },

    /** Everything the run read is known, records it was shown included, and its app said so for this generation. */
    known(companyId: string, runId: string): boolean {
      return companyData.forCompany(companyId).runWaits.reading(runId)?.known === true
    },

    /**
     * An answer about to leave to a run's AI (the AI routes' one guard): the records in it are remembered first, or — for
     * a route or a shape not known (`TRACED_ANSWERS`) — that the run read something nobody can name. A token of the
     * conversation the run is held in counts as the run's. Throws when it cannot be kept: then the answer does not leave.
     */
    async noteAnswer(member: Member, token: { runId: string | null; conversationId: string }, asked: { route: string; recordId?: string }, status: number, body: () => Promise<unknown>): Promise<void> {
      const handle = companyData.forCompany(member.companyId)
      const runId = token.runId ?? claimedInConversation(handle.aiRuns.openOf(member.userId), token.conversationId, clock.nowMs())?.id ?? null
      if (runId === null || !handle.runWaits.reading(runId)) return
      const good = status >= 200 && status < 300
      const read = good && !isTracedRoute(asked.route) ? null : await body().catch(() => null)
      const shown = good ? recordsInAnswer(asked.route, read) : { ids: [], whole: saysOnlyWhy(read) }
      const found = [...new Set([...shown.ids, ...(good && asked.recordId && RECORD_ID_RE.test(asked.recordId) ? [asked.recordId] : [])])]
      const had = new Set(handle.runWaits.opened(runId))
      const more = found.filter(id => !had.has(id))
      const fits = had.size + more.length <= RUN_OPENED_MAX
      if (more.length > 0 && fits) handle.runWaits.openedMore(runId, more)
      if (!shown.whole || !fits) handle.runWaits.forgetReading(runId)
    },
  }
}

export type RunWaits = ReturnType<typeof createRunWaits>
