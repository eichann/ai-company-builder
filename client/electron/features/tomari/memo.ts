// 「とまりのメモ」 made at fixed times (とまり design 2026-11-30 §4-1 ②, §4-3, §4-4; rules client/shared/tomari-memo.ts):
// apart from the agent's own re-summary — a handed consultation finished, the first look on a new day, the member's
// 「覚えておいて」. The member's own agent, as a tool-less one-shot (agents/registry.ts `runOneShotText`, like the
// writing-style summary), reads the memo, the open requests by id and the words since the memo (as data).
//
// - Written through the handle taken when the work started (`forSignedIn`): a sign-in that changed meanwhile writes
//   nothing. One making at a time per person × company.
// - Records by id only: every title of a record the memo or the open requests name is read with the member's session
//   now; a line about one the member cannot read now, or holding a title, is dropped. Titles that cannot be read now
//   (offline): nothing is kept (never unchecked). Only the member's own words go to the AI — とまり's replies carry titles
//   its tools read.
// - The member fixed or forgot a line, or forgot everything, meanwhile: the result is dropped (theirs wins). A failure
//   keeps the earlier memo; an administrator's stop before it is written drops it.
// - Shown in T10's 「とまりが覚えていること」; a new session's brief and the turn after a re-summary carry it (never handed as
//   the member's own fix).
import fs from 'fs'
import type { AuthMode } from '../../../shared/agent'
import { isAgentId, type AgentId } from '../../../shared/agents/registry'
import { oneShotUnavailable, runOneShotText, type OneShotTextRequest } from '../../agents/registry'
import { tomariWordsSinceMemo } from '../../../shared/tomari-session'
import {
  readTomariMemoAnswer, TOMARI_MEMO_DEVELOPER_INSTRUCTIONS, TOMARI_MEMO_SYSTEM_PROMPT, tomariMemoInput, tomariMemoWithoutTitles, type TomariMemoReason,
} from '../../../shared/tomari-memo'
import type { TomariMemberStore } from './store'
import { safeLog, logCode, type SafeLog } from '../../app-log'

export const TOMARI_MEMO_TIMEOUT_MS = 120_000

export interface TomariMemosDeps {
  settings: () => { authMode: AuthMode; apiKey?: string }
  claudeInstalled: () => boolean
  getCli: () => string
  getEnv: () => Record<string, string>
  /** A neutral, empty working directory (never the company folder). */
  cwd: () => string
  /** Titles of these records as the member may read them now (null each: not readable), or null when nothing was read. */
  titles: (companyId: string, recordIds: string[]) => Promise<Record<string, string | null> | null>
  /** The AI may run one-shot jobs now (an administrator's stop: nothing is made). */
  aiAllowed?: () => boolean
  /** とまり's screen should read its memo again. */
  changed?: (companyId: string) => void
  adapter?: (agent: AgentId, request: OneShotTextRequest) => Promise<string>
  newId?: () => string
  log?: Pick<SafeLog, 'warn'>
}

const CLI_MESSAGES = {
  cancelled: 'cancelled', timedOut: 'timed out', spawnFailed: 'the CLI could not be started',
  stdinFailed: 'stdin failed', tooLong: 'output too long', exitFailed: 'the CLI exited with an error', invalid: 'no usable result',
}

export type TomariMemoOutcome = 'made' | 'nothing' | 'failed' | 'busy'

export function createTomariMemos(deps: TomariMemosDeps) {
  const adapter = deps.adapter ?? runOneShotText
  const log = deps.log ?? safeLog
  const newId = deps.newId ?? (() => crypto.randomUUID())
  const running = new Set<string>()

  async function summarize(input: unknown): Promise<string | null> {
    const { authMode, apiKey } = deps.settings()
    const agent: AgentId = isAgentId(authMode) ? authMode : 'claude-code'
    const cwd = deps.cwd()
    fs.mkdirSync(cwd, { recursive: true })
    const host = { getCli: deps.getCli, cwd, env: deps.getEnv(), apiKey, claudeInstalled: deps.claudeInstalled }
    if (oneShotUnavailable(agent, host)) return null
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TOMARI_MEMO_TIMEOUT_MS)
    try {
      return await adapter(agent, {
        job: 'tomariMemo', system: TOMARI_MEMO_SYSTEM_PROMPT, input, signal: controller.signal, host,
        timeoutMs: TOMARI_MEMO_TIMEOUT_MS, maxOutputTokens: 2000, cliMessages: CLI_MESSAGES, instructions: TOMARI_MEMO_DEVELOPER_INSTRUCTIONS,
      })
    } catch {
      log.warn('[tomari] the memo could not be made', { agent: logCode(agent) })
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    /**
     * Makes the memo again from the words since it (nothing to read: nothing done). `reason` is for the log only: every
     * fixed time makes it the same way.
     */
    async make(handle: TomariMemberStore, reason: TomariMemoReason): Promise<TomariMemoOutcome> {
      const key = `${handle.userId}\u0000${handle.companyId}`
      if (running.has(key)) return 'busy'
      if (deps.aiAllowed && !deps.aiAllowed()) return 'nothing'
      running.add(key)
      try {
        const before = handle.read()
        if (!before || before.readOnly) return 'failed'
        // The member's own words only: とまり's replies carry titles its tools read (records the member may lose later).
        const own = before.messages.filter(m => m.role === 'user' && !(m.appLine || m.appSent || m.appInstruction || m.relay))
        const words = tomariWordsSinceMemo(own, before.state.memo, before.conversation.forgottenUpTo, null)
        const upTo = own.at(-1)?.id ?? null
        if (!words.length || !upTo || upTo === before.state.memo.madeUpTo) return 'nothing'
        const raw = await summarize(tomariMemoInput({ memo: before.state.memo, requests: before.state.requests, words }))
        let n = 0
        const lines = readTomariMemoAnswer(raw, () => `ml-${newId().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)}-${n++}`)
        if (!lines) { log.warn('[tomari] the memo had no usable answer; the earlier one stays', { reason: logCode(reason) }); return 'failed' }
        // Every record the new memo or the open requests name, read now with the member's session: their titles never stay.
        const ids = [...new Set([...lines.flatMap(l => l.recordIds), ...before.state.requests.flatMap(r => r.recordIds)])]
        const titles = ids.length ? await deps.titles(handle.companyId, ids) : {}
        if (!titles || ids.some(id => !(id in titles))) { log.warn('[tomari] record titles could not be read; the memo was not kept'); return 'failed' }
        // A line about a record the member cannot read now is not kept at all (its old title cannot be looked for).
        const readable = lines.filter(l => l.recordIds.every(id => typeof titles[id] === 'string'))
        const kept = tomariMemoWithoutTitles(readable, Object.values(titles).filter((t): t is string => typeof t === 'string'))
        const now = handle.read()
        // Changed meanwhile — a line fixed or forgotten, 「全部忘れる」 (a new forgetting point), the words it was made from
        // gone, a memo made elsewhere —, or the AI stopped since: theirs wins, nothing is written.
        if (!now || now.state.memo.madeAt !== before.state.memo.madeAt || JSON.stringify(now.state.memo.lines) !== JSON.stringify(before.state.memo.lines)
          || now.conversation.forgottenUpTo !== before.conversation.forgottenUpTo || !now.messages.some(m => m.id === upTo)
          || (deps.aiAllowed && !deps.aiAllowed())) return 'failed'
        // Not handed to the running session as the member's fix: a new session's brief and a re-summary carry it (§4-4).
        if (!handle.setMemo(kept, upTo, now.revision)) return 'failed'
        try { deps.changed?.(handle.companyId) } catch { /* the screen reads again when opened */ }
        return 'made'
      } catch {
        log.warn('[tomari] the memo could not be made; the earlier one stays', { reason: logCode(reason) })
        return 'failed'
      } finally {
        running.delete(key)
      }
    },
  }
}

export type TomariMemos = ReturnType<typeof createTomariMemos>
