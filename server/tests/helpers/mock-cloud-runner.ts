/**
 * A mock of the cloud runner (クラウド実行 段階0, owner decision 2026-12-19): the stand-in for a member's PC that will
 * run in a sandbox on the member's own subscription. No real cloud and no real AI here — the AI is a script the test
 * writes. What it proves is that a runner outside the server can use the existing contract as it is:
 *
 *   GET  /me/agent-policy            the stop in force (asked through the one judgement, `aiStopCovers`)
 *   POST /job-run-claims             claim ONE occurrence (the same claim as the PC's: stop, turn, pin, generation)
 *   POST /ai-runs/:runId/renew       keep the lease while the AI works (refused → the AI is stopped, nothing is sent)
 *   POST /ai-runs/:runId/finish      hand back the checked result (`parseJobRunResult`) at the claim's generation
 *   GET  /ai-runs/:runId             look a finish up when its answer was lost (never a second finish)
 *
 * and nothing else: not 「もう一度」 or a reconciliation (a person's), not the key broker, not a record token. The
 * server keeps "the server does not run AI" (11/20): this file talks to it only over HTTP (`AcbConnection`) and
 * imports from the server only the log-safe makers. Its rules, each in a test (mock-cloud-runner.test.ts):
 *
 * - the stop: asked before the claim, at every minute and right before the finish; stopped → the AI is ended and
 *   nothing is finished;
 * - the deadline: the approved minutes from the run's first claim (less a minute, as the PC's app); past it nothing is finished;
 * - a refused renew (another runner took the run over, a lease that ran out while the sandbox slept, a pause, the
 *   server's deadline) ends the AI, nothing is finished — and a renew goes right before the finish too;
 * - the finish's answer is read as a send (`sendOutcomeOf`): lost or a 5xx is 分からない — looked up at this generation,
 *   never sent again;
 * - only the checked result goes back (`parseJobRunResult`, not 「nothing」 when meetings were found, no sandbox secret in it);
 * - the AI gets the sandbox's environment minus the runner's pass to ACB; logs carry ids and codes only.
 */
import { aiStopCovers, type AiStopPolicyLike } from '../../../shared/core/agent-stop'
import { parseJobRunResult } from '../../../shared/core/jobs'
import { mayHaveLeft, sendOutcomeOf, type SendOutcome } from '../../../shared/core/send-outcome'
import { logCode, logId, type SafeLog } from '../../src/lib/error-log'

/** An answer of ACB's API. `send` throws when the answer is lost (the request may or may not have arrived). */
export interface AcbAnswer { status: number; body: unknown }
export interface AcbConnection {
  send(method: 'GET' | 'POST', path: string, body?: unknown): Promise<AcbAnswer>
}

/** What the AI is given: the meetings the server chose for this occurrence and the pinned procedure. Nothing else. */
export interface AiInput {
  meetings: Array<{ id: string; title: string }>
  procedure: unknown
}
/** The AI's work, a minute at a time (the real one is the official CLI in the sandbox). */
export interface AiWork {
  /** One more minute of work: the result when done, else null. */
  minute(): Promise<unknown | null>
  /** End it now (the real one kills the process). */
  stop(): void
}
export interface MockAi {
  start(input: AiInput, env: Readonly<Record<string, string>>): AiWork
}

export interface RunnerDeps {
  acb: AcbConnection
  ai: MockAi
  /** The sandbox's environment (its own secrets included: the AI's login lives there, never in ACB). */
  sandboxEnv: Readonly<Record<string, string>>
  /** The name of the variable that holds this runner's pass to ACB: never handed to the AI. */
  acbPassVariable: string
  /** This runner's id (one runner per member). */
  deviceId: string
  /** Let a minute pass (the test moves the clock). */
  waitMinute(): Promise<void>
  nowMs(): number
  log: SafeLog
}

export type RunnerEnd =
  | 'finished' // the result was handed back (or looked up as handed back)
  | 'nothing-found' // no meetings: finished `nothing` without starting the AI
  | 'stopped' // the stop covers this member: the AI ended, nothing finished
  | 'refused' // the claim was refused (not theirs, held elsewhere, stopped, out of time …)
  | 'lease-lost' // a renew was refused: the AI ended, nothing finished
  | 'out-of-time' // the approved minutes ran out: the AI ended, nothing finished
  | 'unknown' // the finish's answer was lost and the lookup could not settle it: a person looks

/** The PC's app stops its AI a minute before the approved minutes run out; the runner does the same. */
const DEADLINE_MARGIN_MS = 60_000
/** The AI's minutes the runner allows at most, whatever the grant says (a stuck CLI never runs for ever). */
const MAX_MINUTES = 120
/** A sandbox value this long or longer counts as a secret an answer must not repeat. */
const MIN_SECRET_LENGTH = 12

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const dataOf = (a: AcbAnswer): Record<string, unknown> => (isObj(a.body) && isObj(a.body.data) ? a.body.data : {})
const codeOf = (a: AcbAnswer): string | null => (isObj(a.body) && typeof a.body.code === 'string' ? a.body.code : null)

/** What a call to ACB's API did, as a send: 2xx took it, 4xx refused it, 5xx or a lost answer: 分からない. */
async function asSend(call: () => Promise<AcbAnswer>): Promise<{ outcome: SendOutcome; answer: AcbAnswer | null }> {
  try {
    const answer = await call()
    if (answer.status >= 200 && answer.status < 300) return { outcome: sendOutcomeOf({ ok: true }), answer }
    if (answer.status >= 500) return { outcome: sendOutcomeOf({ ok: false, kind: 'server-error' }), answer }
    return { outcome: sendOutcomeOf({ ok: false, kind: 'refused' }), answer }
  } catch {
    return { outcome: sendOutcomeOf({ ok: false, kind: 'unknown' }), answer: null }
  }
}

export function createMockCloudRunner(deps: RunnerDeps) {
  const { acb, log } = deps

  /** The stop in force for this member, by the one judgement. A policy that cannot be read counts as stopped. */
  async function stopped(): Promise<boolean> {
    try {
      const a = await acb.send('GET', '/me/agent-policy')
      const stop = dataOf(a).stop as AiStopPolicyLike | undefined
      if (a.status !== 200 || !isObj(stop)) return true
      return aiStopCovers(stop, 'unattended-run')
    } catch {
      return true
    }
  }

  /** The AI's environment: the sandbox's, without the runner's pass to ACB (the AI calls nothing of ACB's itself). */
  function aiEnv(): Record<string, string> {
    return Object.fromEntries(Object.entries(deps.sandboxEnv).filter(([name]) => name !== deps.acbPassVariable))
  }

  /** Whether a text repeats one of the sandbox's values (its secrets: anything long enough to be one). */
  function carriesSecret(text: string): boolean {
    return Object.values(deps.sandboxEnv).some(v => v.length >= MIN_SECRET_LENGTH && text.includes(v))
  }

  function end(how: RunnerEnd, runId: string | null, code: string | null = null): RunnerEnd {
    log.info('cloud-runner', 'run ended', { end: logCode(how), run: logId(runId), code: logCode(code) })
    return how
  }

  return {
    /** Run ONE occurrence the dispatcher named, from the claim to the finish. */
    async runOccurrence(occurrenceId: string): Promise<RunnerEnd> {
      if (await stopped()) return end('stopped', null, 'AI_STOPPED')
      const claimed = await acb.send('POST', '/job-run-claims', {
        occurrenceId, deviceId: deps.deviceId, conversationId: `cloud-${deps.deviceId}`, checks: ['new_meetings'],
      }).catch(() => null)
      if (!claimed || (claimed.status !== 200 && claimed.status !== 201)) return end('refused', null, claimed ? codeOf(claimed) : 'NO_ANSWER')
      const run = dataOf(claimed).run as { id: string; generation: number; createdAt: string }
      const turn = dataOf(claimed).turn as { meetings?: Array<{ id: string; title: string }>; procedure?: unknown; grant?: { limits?: { minutes?: number } } } | null

      // The deadline: the approved minutes from the run's first claim (as the server's: a re-claim does not move it), less a minute.
      const minutes = Math.min(MAX_MINUTES, turn?.grant?.limits?.minutes ?? 0)
      const deadline = Date.parse(run.createdAt) + minutes * 60_000 - DEADLINE_MARGIN_MS
      const renew = () => acb.send('POST', `/ai-runs/${run.id}/renew`, { generation: run.generation }).catch(() => null)

      /**
       * The one way a finish leaves: the lease (a renew: the server's finish does not look at the lease, so a runner that
       * slept past it must find out here), the stop, and — with no await after them — the deadline and the lease the renew
       * answered; then one send,
       * read as a send. 分からない is looked up, never sent again: done at this generation is ours, anything else is not.
       */
      async function finishOnce(body: Record<string, unknown>, done: RunnerEnd): Promise<RunnerEnd> {
        const renewed = await renew()
        if (!renewed || renewed.status !== 200) return end('lease-lost', run.id, renewed ? codeOf(renewed) : 'NO_ANSWER')
        if (await stopped()) return end('stopped', run.id, 'AI_STOPPED')
        // No await from here to the send: the deadline, and the lease the renew answered (an answer that came late may
        // carry a lease already run out).
        const nowMs = deps.nowMs()
        if (nowMs >= deadline) return end('out-of-time', run.id, 'TIME_LIMIT')
        const lease = isObj(dataOf(renewed).run) ? Date.parse(String((dataOf(renewed).run as { claimExpiresAt?: unknown }).claimExpiresAt)) : NaN
        if (!(lease > nowMs)) return end('lease-lost', run.id, 'LEASE_RAN_OUT')
        const sent = await asSend(() => acb.send('POST', `/ai-runs/${run.id}/finish`, { generation: run.generation, ...body }))
        if (sent.outcome.state === 'sent') return end(done, run.id)
        if (!mayHaveLeft(sent.outcome)) return end('refused', run.id, sent.answer ? codeOf(sent.answer) : null)
        const looked = await acb.send('GET', `/ai-runs/${run.id}`).catch(() => null)
        const now = looked && looked.status === 200 && isObj(dataOf(looked).run) ? dataOf(looked).run as { state?: unknown; generation?: unknown } : null
        return now && now.generation === run.generation && now.state === 'done' ? end(done, run.id, 'LOOKED_UP') : end('unknown', run.id, 'FINISH_NOT_CONFIRMED')
      }
      const toPerson = (code: string) => finishOnce({ outcome: 'failed', failure: { class: 'bad-input', code } }, 'finished')

      const meetings = turn?.meetings ?? []
      if (meetings.length === 0) return finishOnce({ outcome: 'done', jobResult: 'nothing' }, 'nothing-found')
      // No time left to work in (a re-claim late in its minutes): the AI is not started.
      if (deps.nowMs() >= deadline) return end('out-of-time', run.id, 'TIME_LIMIT')

      const work = deps.ai.start({ meetings: meetings.map(m => ({ id: m.id, title: m.title })), procedure: turn?.procedure ?? null }, aiEnv())
      let raw: unknown = null
      for (;;) {
        raw = await work.minute()
        if (raw !== null) break
        await deps.waitMinute()
        if (deps.nowMs() >= deadline) { work.stop(); return end('out-of-time', run.id, 'TIME_LIMIT') }
        if (await stopped()) { work.stop(); return end('stopped', run.id, 'AI_STOPPED') }
        const renewed = await renew()
        if (!renewed || renewed.status !== 200) { work.stop(); return end('lease-lost', run.id, renewed ? codeOf(renewed) : 'NO_ANSWER') }
        // A renew that answered late may have crossed the deadline: not another minute of work then.
        if (deps.nowMs() >= deadline) { work.stop(); return end('out-of-time', run.id, 'TIME_LIMIT') }
      }
      // Only the checked shape goes back, and never with a secret of the sandbox in it (the AI's login is in its
      // environment: an answer that repeats it would put it into ACB). Meetings were found: 「nothing」 is not an answer.
      const result = parseJobRunResult(raw)
      if (result === null || result === 'nothing') return toPerson('RESULT_NOT_A_RESULT')
      if (carriesSecret(`${result.title}\n${result.summary ?? ''}`)) return toPerson('RESULT_HAS_SECRET')
      return finishOnce({ outcome: 'done', jobResult: result }, 'finished')
    },
  }
}
