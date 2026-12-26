import crypto from 'node:crypto'
import { createTurnSteering, memberSteerStatus, type TurnSteering } from './agents/steering'
import type { ChunkInjector } from './ui-stream-limits'
import { STEER_PART_TYPE, canSteerText, type SteerRecord, type SteerResponse } from '../shared/steer'
import { SUGGESTION_WAIT_MS, normalizeSuggestion } from '../shared/prompt-suggestion'
import { TURN_STOPPED_PART_TYPE, type TurnStopReason } from '../shared/agent-events'
import { AGENT_STOP_MESSAGES } from '../shared/agent-stop'
import { relayMessageId, relaySteerPartId, type RelayMark, type RelaySteerStatus } from '../shared/relay'
import { logError, logInfo } from './app-log'

interface Turn {
  steering: ReturnType<typeof createTurnSteering>
  inject: Pick<ChunkInjector, 'push'>
  /** Words another consultation passed in are about to reach this turn: its private-read mark comes along (chat-server.ts). */
  wordsArrived?: () => void
}
interface SuggestionSlot { value: Promise<string | null>; settle: (value: string | null) => void }

/** What `abort` can select a running turn by. */
export interface TurnInfo {
  appSessionId?: string
  companyId?: string
}
interface RunningTurn {
  info: TurnInfo
  controller: AbortController
  inject?: Pick<ChunkInjector, 'push'>
}

export interface ChatTurnsOptions {
  /** Cancel the conversation's pending tool approvals and choice cards (agent-interactions). */
  cancelInteractions?: (appSessionId: string) => void
  /**
   * A response of the conversation ended and none of it runs now (asked after it left the running ones; must not throw).
   * `said`: what it said, when the AI finished it by itself (`track`'s `end`); null otherwise.
   */
  responseEnded?: (appSessionId: string, said: string | null) => void
  /** Keeps this PC from sleeping while a response runs; returns its release (electron-adapter.ts). Absent: nothing kept awake. */
  keepAwake?: () => () => void
}

/**
 * The chat server's per-conversation state for a running turn:
 * - steering: `POST /api/steer` pushes the member's extra instruction into the
 *   running agent and shows it in the reply (`data-steer` part) once accepted;
 * - prompt suggestions: `GET /api/prompt-suggestion/:id` waits (bounded) for
 *   the suggestion of the conversation's latest turn, which arrives after
 *   that turn's response stream has closed;
 * - abort handles: every response (any agent) runs under an AbortController
 *   that follows the request's signal (the renderer's stop) and that the main
 *   process can trigger with `abort` / `abortAll` (monitoring M2). The signal
 *   goes into streamText, so each agent stops the way it stops on the
 *   renderer's stop (Claude: the provider kills the CLI; Codex: turn/interrupt).
 */
export function createChatTurns(waitMs = SUGGESTION_WAIT_MS, hooks: ChatTurnsOptions = {}) {
  const turns = new Map<string, Turn>()
  const suggestions = new Map<string, SuggestionSlot>()
  const running = new Set<RunningTurn>()
  /** The last `abortAll`, as a new object each time: a request that arrived before it does not run after it. */
  let stopOfAll: { reason: TurnStopReason } | null = null
  const preparingCounts = new Map<string, number>()
  const isRunning = (appSessionId: string): boolean => [...running].some(turn => turn.info.appSessionId === appSessionId && !turn.controller.signal.aborted)

  const stop = (turn: RunningTurn, reason: TurnStopReason) => {
    if (turn.controller.signal.aborted) return
    // The reason first, while the response is still open (transient: the
    // renderer reads it in onData, history never stores it); the stream then
    // ends with an `abort` chunk carrying the same reason.
    try {
      // An administrator's stop is said in the reply itself (kept with the conversation).
      if (reason === 'stopped-by-admin') {
        const id = `turn-stopped-${crypto.randomUUID()}`
        turn.inject?.push({ type: 'text-start', id })
        turn.inject?.push({ type: 'text-delta', id, delta: `\n\n※ ${AGENT_STOP_MESSAGES.turnStopped}` })
        turn.inject?.push({ type: 'text-end', id })
      }
      // A scheduled job's run stopped by the app (its time, or the server took the run away): said in the reply.
      if (reason === 'job-ended') {
        const id = `turn-stopped-${crypto.randomUUID()}`
        turn.inject?.push({ type: 'text-start', id })
        turn.inject?.push({ type: 'text-delta', id, delta: '\n\n※ 自動の仕事の時間が来たか、仕事が止められたため、AI を止めました。' })
        turn.inject?.push({ type: 'text-end', id })
      }
      // A hand-off とまり had given up on (its AI began too late): said in the reply, and the member may go on here.
      if (reason === 'handoff-given-up') {
        const id = `turn-stopped-${crypto.randomUUID()}`
        turn.inject?.push({ type: 'text-start', id })
        turn.inject?.push({ type: 'text-delta', id, delta: '\n\n※ 始まるのが遅れたため、とまりがこの相談の作業を止めました。続けるときは、ここに書いて送ってください。' })
        turn.inject?.push({ type: 'text-end', id })
      }
      // An automatic run that wrote a question to a colleague ends there.
      if (reason === 'asked-person') {
        const id = `turn-stopped-${crypto.randomUUID()}`
        turn.inject?.push({ type: 'text-start', id })
        turn.inject?.push({ type: 'text-delta', id, delta: '\n\n※ 分からないことがあり、質問を書いて止まりました。担当者が確かめて送り、答えが来たら、続きを進めます。' })
        turn.inject?.push({ type: 'text-end', id })
      }
      // A business plugin's run stopped from its screen, or its question went unanswered: said in the reply.
      if (reason === 'run-stopped') {
        const id = `turn-stopped-${crypto.randomUUID()}`
        turn.inject?.push({ type: 'text-start', id })
        turn.inject?.push({ type: 'text-delta', id, delta: '\n\n※ 業務の画面で止めたか、質問に答えがなかったため、AI を止めました。続けるときは、ここに書いて送ってください。' })
        turn.inject?.push({ type: 'text-end', id })
      }
      // Its person signed out, or another person signed in: said for when they come back to the consultation.
      if (reason === 'signed-out') {
        const id = `turn-stopped-${crypto.randomUUID()}`
        turn.inject?.push({ type: 'text-start', id })
        turn.inject?.push({ type: 'text-delta', id, delta: '\n\n※ ログアウトしたか、ログインする人が変わったため、AI を止めました。続けるときは、ここに書いて送ってください。' })
        turn.inject?.push({ type: 'text-end', id })
      }
      turn.inject?.push({ type: TURN_STOPPED_PART_TYPE, data: { reason }, transient: true })
    } catch { /* stream already over */ }
    if (turn.info.appSessionId) {
      try { hooks.cancelInteractions?.(turn.info.appSessionId) } catch (error) { logError('chat-server', 'cancelling pending questions failed', error) }
    }
    turn.controller.abort(reason)
  }

  const abort = (filter: (info: TurnInfo) => boolean, reason: TurnStopReason = 'stopped-by-admin'): number => {
    let stopped = 0
    for (const turn of [...running]) {
      if (!filter(turn.info) || turn.controller.signal.aborted) continue
      stop(turn, reason)
      stopped++
    }
    return stopped
  }

  const slot = (): SuggestionSlot => {
    let settle!: (value: string | null) => void
    let settled = false
    const value = new Promise<string | null>(resolve => { settle = resolve })
    return { value, settle: next => { if (!settled) { settled = true; settle(next) } } }
  }

  return {
    /**
     * A turn starts in `appSessionId`. Returns what the agent connection
     * receives, and `end()` for when the response is over.
     */
    open(appSessionId: string, inject: Pick<ChunkInjector, 'push'>, options: { suggestions: boolean; wordsArrived?: () => void }) {
      turns.get(appSessionId)?.steering.close()
      const turn: Turn = { steering: createTurnSteering(), inject, ...(options.wordsArrived ? { wordsArrived: options.wordsArrived } : {}) }
      turns.set(appSessionId, turn)
      suggestions.get(appSessionId)?.settle(null)
      const suggestion = options.suggestions ? slot() : undefined
      if (suggestion) suggestions.set(appSessionId, suggestion)
      else suggestions.delete(appSessionId)
      let timer: ReturnType<typeof setTimeout> | undefined
      return {
        steering: turn.steering as TurnSteering,
        onPromptSuggestion: suggestion ? (value: string | null) => {
          // Content stays out of the log; whether one came is what we need.
          logInfo('chat-server', 'prompt suggestion', { received: normalizeSuggestion(value) !== null })
          suggestion.settle(normalizeSuggestion(value))
          clearTimeout(timer)
        } : undefined,
        /** The response ended: no more steering; a suggestion may still come (not after a failure/stop). */
        end(outcome: 'finished' | 'failed') {
          turn.steering.close()
          if (turns.get(appSessionId) === turn) turns.delete(appSessionId)
          if (!suggestion) return
          if (outcome === 'failed') { suggestion.settle(null); return }
          clearTimeout(timer)
          timer = setTimeout(() => {
            logInfo('chat-server', 'prompt suggestion: none (timed out)')
            suggestion.settle(null)
          }, waitMs)
          timer.unref?.()
        },
      }
    },

    /** Taken when a request arrives and handed to `track`: a stop of everything meanwhile holds for it too. */
    arrived: (): object | null => stopOfAll,

    /**
     * A response starts (any agent). `signal` replaces the request's signal
     * everywhere the turn uses one; call `end()` when the response is over.
     */
    track(info: TurnInfo, requestSignal: AbortSignal, inject?: Pick<ChunkInjector, 'push'>, arrived: object | null = stopOfAll) {
      const controller = new AbortController()
      const turn: RunningTurn = { info, controller, inject }
      if (stopOfAll && arrived !== stopOfAll) stop(turn, stopOfAll.reason)
      const follow = () => controller.abort(requestSignal.reason)
      if (requestSignal.aborted) follow()
      else requestSignal.addEventListener('abort', follow, { once: true })
      running.add(turn)
      // Of this response alone, so one that ends never lets the PC sleep under another. Not kept awake: the turn runs all the same.
      let mayRest: (() => void) | undefined
      try { mayRest = hooks.keepAwake?.() } catch (error) { logError('chat-server', 'could not keep the PC awake', error) }
      return {
        signal: controller.signal,
        /** `said`: the words of a reply the AI ended by itself; null for a stop, an error or a limit. */
        end(said: string | null = null) {
          if (!running.delete(turn)) return
          requestSignal.removeEventListener('abort', follow)
          try { mayRest?.() } catch (error) { logError('chat-server', 'could not let the PC sleep again', error) }
          const id = info.appSessionId
          if (id && hooks.responseEnded && !isRunning(id)) {
            try { hooks.responseEnded(id, controller.signal.aborted ? null : said) } catch (error) { logError('chat-server', 'a turn\'s end listener failed', error) }
          }
        },
      }
    },

    /** Stop every running turn `filter` selects; returns how many were stopped. */
    abort,

    /** Every turn, those whose request is still being prepared included (`arrived`). */
    abortAll(reason: TurnStopReason = 'stopped-by-admin'): number {
      stopOfAll = { reason }
      return abort(() => true, reason)
    },

    /** Turns currently running (for tests and diagnostics). */
    runningCount: () => running.size,

    /** A response of this conversation is running and not stopped. */
    isRunning,

    /**
     * A request of this conversation is being prepared (from its arrival until its response runs or it was refused):
     * held from the start, so words relayed here meanwhile wait (relay.ts). Returns the release (once).
     */
    preparing(appSessionId: string): () => void {
      preparingCounts.set(appSessionId, (preparingCounts.get(appSessionId) ?? 0) + 1)
      let released = false
      return () => {
        if (released) return
        released = true
        const left = (preparingCounts.get(appSessionId) ?? 1) - 1
        if (left > 0) preparingCounts.set(appSessionId, left)
        else preparingCounts.delete(appSessionId)
      }
    },

    /** Prepared or running: words relayed here are not taken now (relay.ts, the chat server's 409). */
    isBusy: (appSessionId: string): boolean => (preparingCounts.get(appSessionId) ?? 0) > 0 || isRunning(appSessionId),

    async steer(appSessionId: string, text: string): Promise<SteerResponse> {
      const turn = turns.get(appSessionId)
      if (!turn || !canSteerText(text)) return { status: 'unavailable' }
      const record: SteerRecord = { id: crypto.randomUUID(), text: text.trim() }
      const outcome = await turn.steering.send(record.text, () => {
        turn.inject.push({ type: STEER_PART_TYPE, id: `steer-${record.id}`, data: record })
      })
      return { status: memberSteerStatus(outcome), id: record.id }
    },

    /**
     * Words the relay mouth may push into this consultation's running turn (owner decision 2026-12-17 A,
     * `shared/relay.ts` `relayMaySteer`). Only a turn of that company's consultation that runs now and is not stopped;
     * the record's id is the relay's message id (`relayMessageId`), so the reply shows it as 「とまりから」 and "never
     * twice" finds it. The main process calls it, never a request: no window can make words look relayed.
     */
    async steerRelay(appSessionId: string, companyId: string, text: string, mark: RelayMark): Promise<{ status: RelaySteerStatus; id?: string }> {
      const turn = turns.get(appSessionId)
      const live = [...running].some(r => r.info.appSessionId === appSessionId && r.info.companyId === companyId && !r.controller.signal.aborted)
      if (!turn || !live || !canSteerText(text)) return { status: 'unavailable' }
      const record: SteerRecord = { id: relayMessageId(mark), text }
      // Before the words reach the agent: a later call of this very turn is decided with the mark (a throw: the turn
      // takes no words it could not mark).
      try { turn.wordsArrived?.() } catch { return { status: 'unavailable' } }
      const outcome = await turn.steering.send(record.text, () => {
        turn.inject.push({ type: STEER_PART_TYPE, id: relaySteerPartId(mark), data: record })
      })
      // The agent could not tell whether it read them: never counted either way (never sent twice, never lost silently).
      const status: RelaySteerStatus = outcome === 'delivered-unconfirmed' || outcome === 'not-delivered-unconfirmed' ? 'unsure' : outcome
      return { status, id: record.id }
    },

    /** The latest turn's suggestion (null: none, or none coming). */
    async suggestion(appSessionId: string): Promise<string | null> {
      const current = suggestions.get(appSessionId)
      if (!current) return null
      let timer: ReturnType<typeof setTimeout> | undefined
      const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), waitMs) })
      try { return await Promise.race([current.value, timeout]) } finally { clearTimeout(timer) }
    },

    forget(appSessionId: string) {
      turns.get(appSessionId)?.steering.close()
      turns.delete(appSessionId)
      suggestions.get(appSessionId)?.settle(null)
      suggestions.delete(appSessionId)
    },
  }
}

export type ChatTurns = ReturnType<typeof createChatTurns>
