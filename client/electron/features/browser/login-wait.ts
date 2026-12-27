// A run stopped at a site's sign-in while its member is away: after five minutes without them at ACB, main tells the server
// which run it is, and the server — from its own record of that run — tells the member outside ACB, once
// (server/src/services/browser-runs.ts `loginWaits`). Nothing but the run's id is sent: no person, no words, no site.
//
// It listens to the runs from outside (`watching` wraps the runs' HTTP client), so the browse and work wirings know nothing
// of it. A wait ends when the member answers a card of that consultation, a run starts on that site again, the account
// signs out, or the card's own time is over. Kept in memory only, as the cards are: after a restart there is no card to go
// on from, so nobody is told. Asked again only while the server cannot be reached (it tells once per run, whoever asks).
import { BROWSER_LOGIN_WAIT } from '../../../../shared/core/browser-login-wait'
import type { BrowserLinesAnswer, BrowserRunsApi } from './lines-api'

const LOOK_EVERY_MS = 30_000

/** The member at this PC, as the shell knows it. */
export interface PersonAtApp {
  /** One of ACB's windows (a site's window too) is in front. */
  inFront(): boolean
  /** How long nobody has touched this PC's keyboard or mouse. */
  idleMs(): number
}

export interface LoginWaitsDeps {
  userId: () => string | null
  person: PersonAtApp
  tell(companyId: string, runId: string): Promise<BrowserLinesAnswer>
  now?: () => number
  /** Runs `look` again and again until the returned function is called. */
  every?: (look: () => void, ms: number) => () => void
}

interface Run {
  companyId: string
  host: string
  conversationId: string | null
}

interface Wait extends Run {
  userId: string
  stoppedAt: number
  /** The member's last touch while ACB was in front (from the stop on). */
  seenAt: number
  telling: boolean
}

function timer(look: () => void, ms: number): () => void {
  const t = setInterval(look, ms)
  t.unref?.()
  return () => clearInterval(t)
}

export function createLoginWaits(deps: LoginWaitsDeps) {
  const now = deps.now ?? Date.now
  const every = deps.every ?? timer
  const waits = new Map<string, Wait>()
  /** Runs whose end the server has not answered yet; `over` once it was sent (it may be sent again for minutes). */
  const running = new Map<string, Run & { over: boolean }>()
  /** Runs the server answered about: their person was told (or it said there is nothing to tell). */
  const told = new Set<string>()
  let stopLooking: (() => void) | null = null

  const settle = () => {
    if (waits.size === 0) { stopLooking?.(); stopLooking = null } else stopLooking ??= every(look, LOOK_EVERY_MS)
  }
  /** These stops are waited for no more — nor will they be when a late answer to their end arrives. */
  const drop = (which: (r: Run) => boolean) => {
    for (const [runId, w] of waits) if (which(w)) waits.delete(runId)
    for (const [runId, r] of running) if (r.over && which(r)) running.delete(runId)
    settle()
  }

  function look(): void {
    const at = now()
    const touchedAt = deps.person.inFront() ? at - deps.person.idleMs() : 0
    for (const [runId, w] of waits) {
      w.seenAt = Math.max(w.seenAt, touchedAt)
      if (deps.userId() !== w.userId || at - w.stoppedAt > BROWSER_LOGIN_WAIT.goneAfterMs) { waits.delete(runId); continue }
      if (w.telling || at - w.seenAt < BROWSER_LOGIN_WAIT.tellAfterMs) continue
      w.telling = true
      void deps.tell(w.companyId, runId).catch((): BrowserLinesAnswer => ({ kind: 'no-answer' })).then((a) => {
        w.telling = false
        if (a.kind === 'no-answer') return
        told.add(runId)
        if (waits.get(runId) === w) { waits.delete(runId); settle() }
      })
    }
    settle()
  }

  return {
    /** The same client; the runs that start and end through it are followed. */
    watching<A extends Pick<BrowserRunsApi, 'runStart' | 'runFinish'>>(api: A): A {
      return {
        ...api,
        runStart: async (companyId, body) => {
          const answer = await api.runStart(companyId, body)
          const runId = answer.kind === 'ok' ? (answer.value as { runId?: unknown } | null)?.runId : null
          if (typeof runId === 'string') {
            drop(r => r.companyId === companyId && r.host === body.host)
            running.set(runId, { companyId, host: body.host, conversationId: body.conversationId ?? null, over: false })
          }
          return answer
        },
        runFinish: async (companyId, runId, body) => {
          const userId = deps.userId()
          const ending = running.get(runId)
          if (ending) ending.over = true
          const answer = await api.runFinish(companyId, runId, body)
          const run = running.get(runId)
          if (answer.kind === 'no-answer' || !run) return answer
          running.delete(runId)
          if (answer.kind === 'ok' && body.reason === 'need-login' && userId !== null && deps.userId() === userId) {
            const at = now()
            waits.set(runId, { userId, companyId, host: run.host, conversationId: run.conversationId, stoppedAt: at, seenAt: at, telling: false })
            settle()
          }
          return answer
        },
      }
    },
    /** Whether the person will still be, or was, told of this run's stop. */
    settled: (runId: string): 'waiting' | 'told' | 'no' => (waits.has(runId) || running.has(runId) ? 'waiting' : told.has(runId) ? 'told' : 'no'),
    /** The member answered a stopped card of this consultation: they are there. */
    answered(companyId: string, conversationId: string | null): void {
      drop(r => r.companyId === companyId && r.conversationId === conversationId)
    },
    /** Sign-out: the previous account's waits go. */
    clear(): void { drop(() => true); told.clear() },
  }
}

export type LoginWaits = ReturnType<typeof createLoginWaits>
