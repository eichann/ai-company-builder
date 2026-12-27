/**
 * The AI's credential for the company map (`.claude/rules/records.md` "Who
 * is acting"). Whether an action was taken by a person or by their AI is
 * decided by the server from HOW the call was authenticated, never from what
 * the app says:
 *
 * - the member's session (their app's screens) → actor kind `human`;
 * - a record token (the AI's record tools) → actor kind `ai`.
 *
 * The member's app (main process) asks for a token per chat turn with the
 * member's session and hands only the token to its AI tools; the AI process
 * never receives the session. A token is scoped to one company and member,
 * `read` (look up) or `act` (also run actions: only agents in
 * RECORD_ACTION_AGENTS — Claude Code, 0.3-3; any other agent asking for `act`
 * gets `read`, and the answer says so), lives at
 * most RECORD_TOKEN_TTL_MINUTES and is revoked when the turn ends. Only its
 * sha256 is stored.
 *
 * Token: `acb_rec_<company id>.<64 hex>`. The company id in it only says
 * which company's handle to look in: a token is valid only if its digest is
 * found there (another company's id finds nothing), and the holder must
 * still be a member. While the member's whole AI is stopped (the company's
 * emergency stop or their own) a consultation's token is refused; a run's token
 * is refused by its run's stop (`runStopped`).
 *
 * A new token not bound to a run ends the member's earlier live tokens of the same consultation that are
 * not bound to one either: one turn runs at a time in a consultation, and a token whose end the app could
 * not report (offline) no longer counts against RECORD_TOKENS_PER_MEMBER (records.md "When the record
 * tools are missing").
 *
 * `memberTurn` (records.md "The AI at the member's request", owner decision 2026-11-26): the app says the
 * token is for a turn the member started with their own message. Kept only for an `act` token **not bound
 * to a run** — a run (「AI の番」, a plugin step's, a scheduled job's) has nobody present, so it never
 * carries it, whatever the app asked — and only with it may the AI run an action at the member's request
 * (`ai_on_request`). An app that does not send it (every released build) never gets it. Like the agent
 * name, it is the app's word: it stops a mistaken app, not a forged one; the member's own setting and the
 * record's assignee are the server's.
 */
import { RECORD_ACTION_AGENTS } from '../../shared/types/records'
import { AI_STOPPED_WORDS, aiStopCovers } from '../../shared/core/agent-stop'
import type { AgentStopPolicy } from '../../shared/types/agent-stop'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { TokenDigest } from '../ports/key-broker'
import type { Handed } from '../ports/records'
import type { Member } from './access'
import { AI_RUN_STOPPED } from './ai-runs'
import { ok, refuse, type Outcome } from './outcome'

export const RECORD_TOKEN_PREFIX = 'acb_rec_'
export const RECORD_TOKEN_TTL_MINUTES = 120
export const RECORD_TOKENS_PER_MEMBER = 50
const TOKEN_RE = /^acb_rec_([A-Za-z0-9_-]{1,100})\.([0-9a-f]{64})$/
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/

export interface RecordTokenIssued {
  token: string
  tokenId: string
  scope: 'read' | 'act'
  expiresAt: string
  /** The token is a member's turn's (see above): what the app may offer. Absent from an older server. */
  memberTurn: boolean
}

/** Who a valid token acts for. */
export interface RecordTokenHolder {
  member: Member
  scope: 'read' | 'act'
  /** The AI's agent id as the app said when asking (recorded as the actor's source). */
  agent: string
  /** The consultation the token was issued for (recorded in the ledger; informational). */
  conversationId: string
  tokenId: string
  /** The execution run the token is bound to (S10b), checked current on every call; null for a consultation. */
  run: { id: string; generation: number } | null
  /** Issued for a turn the member started with their own message, never with a run (see above). */
  memberTurn: boolean
}

export interface RecordAiTokenDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  tokenDigest: TokenDigest
  memberOf: (companyId: string, userId: string) => Member | null
  /** The emergency stop in force for the member (the company's and their own, merged: `agentStops.policyFor`). */
  aiStops: (member: Member) => AgentStopPolicy
  /** Execution runs (services/ai-runs.ts): binding a token to one, and fencing an older generation. */
  runs: {
    bindable(member: Member, run: unknown, conversationId: string): Outcome<{ runId: string; generation: number }>
    fence(companyId: string, userId: string, runId: string, generation: number): boolean
    /** The whole AI is stopped for this member (agent-stop.md "Runs with no person present"); the run keeps that it was refused. */
    runStopped(member: Member, run?: { id: string; generation: number }): boolean
  }
}

/** How long what an AI was handed is kept to be counted (`noteHanded`). */
export const HANDED_KEPT_DAYS = 90

const UNAUTHORIZED = { error: 'Unauthorized', code: 'RECORD_TOKEN_INVALID' }

export function createRecordAiTokenService(deps: RecordAiTokenDeps) {
  const { companyData, clock, ids, tokenDigest } = deps
  return {
    /**
     * POST …/me/record-tokens { conversationId, agent, scope, run? } — with the member's session.
     * `run: { id, generation }` binds the token to an execution run the member's app has claimed
     * for this consultation (S10b): from then on, every call with it is refused once the run is
     * claimed again (another generation) or no longer running.
     */
    issue(member: Member, body: unknown): Outcome<RecordTokenIssued> {
      const b = body as Record<string, unknown> | null
      if (typeof b !== 'object' || b === null || Array.isArray(b)) return refuse('bad-request', 'Body must be a JSON object')
      const { conversationId, agent, scope } = b
      if (typeof conversationId !== 'string' || !conversationId || conversationId.length > 200 || CONTROL.test(conversationId)) {
        return refuse('bad-request', 'conversationId is required (1–200 characters)')
      }
      if (typeof agent !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(agent)) return refuse('bad-request', 'agent is a short name')
      if (scope !== 'read' && scope !== 'act') return refuse('bad-request', 'scope is read or act')
      if (b.memberTurn !== undefined && typeof b.memberTurn !== 'boolean') return refuse('bad-request', 'memberTurn is true or false')
      let run: { runId: string; generation: number } | null = null
      if (b.run !== undefined && b.run !== null) {
        const bound = deps.runs.bindable(member, b.run, conversationId)
        if (!bound.ok) return bound
        run = bound.value
      }
      const records = companyData.forCompany(member.companyId).records
      if (!records.settings().enabled) return refuse('not-found', 'この会社では記録の機能が有効になっていません', { code: 'RECORDS_DISABLED' })
      const now = clock.nowMs()
      records.pruneAiTokens(new Date(now - 86_400_000).toISOString())
      records.pruneHanded(new Date(now - HANDED_KEPT_DAYS * 86_400_000).toISOString())
      // A consultation's new turn ends its earlier turns' tokens (one whose end was never heard — the app offline
      // then — would otherwise count against the member for its two hours). A run's tokens are its run's.
      if (run === null) records.revokeConversationAiTokens(member.userId, conversationId, new Date(now).toISOString())
      if (records.liveAiTokens(member.userId, new Date(now).toISOString()) >= RECORD_TOKENS_PER_MEMBER) {
        return refuse('rate-limited', 'Too many live record tokens', { code: 'TOO_MANY_TOKENS', retryAfterSeconds: 60 })
      }
      // Codex (or any agent not listed) never gets an act token, whatever the app asked.
      const granted: 'read' | 'act' = scope === 'act' && RECORD_ACTION_AGENTS.includes(agent) ? 'act' : 'read'
      // A run has nobody present: never a member's turn, whatever the app said (records.md "The AI at the member's request").
      const memberTurn = b.memberTurn === true && run === null && granted === 'act'
      const secret = ids.newToken()
      const token = `${RECORD_TOKEN_PREFIX}${member.companyId}.${secret}`
      const tokenId = ids.newId()
      const expiresAt = new Date(now + RECORD_TOKEN_TTL_MINUTES * 60_000).toISOString()
      records.insertAiToken({
        id: tokenId, userId: member.userId, tokenHash: tokenDigest.digest(token), scope: granted, agent, conversationId,
        createdAt: new Date(now).toISOString(), expiresAt, revokedAt: null, runId: run?.runId ?? null, runGeneration: run?.generation ?? null,
        memberTurn,
      })
      return ok({ token, tokenId, scope: granted, expiresAt, memberTurn })
    },

    /** DELETE …/me/record-tokens/:tokenId — the member's own token only. */
    revoke(member: Member, tokenId: string): Outcome<{ revoked: true }> {
      const done = companyData.forCompany(member.companyId).records.revokeAiToken(member.userId, tokenId, clock.now())
      return done ? ok({ revoked: true }) : refuse('not-found', 'Token not found')
    },

    /** What an answer to this token handed its AI (routes/ai-handed.ts), kept for its consultation to be counted. */
    noteHanded(holder: Pick<RecordTokenHolder, 'member' | 'conversationId'>, handed: readonly Handed[]): void {
      if (handed.length > 0) companyData.forCompany(holder.member.companyId).records.noteHanded(holder.member.userId, holder.conversationId, handed, clock.now())
    },

    /** The holder of `Authorization: Bearer <token>`, or the 401 / 403 answer. */
    authenticate(header: string | undefined): Outcome<RecordTokenHolder> {
      const m = /^Bearer (.+)$/.exec(header ?? '')
      const parsed = m ? TOKEN_RE.exec(m[1]) : null
      if (!m || !parsed) return refuse('unauthorized', UNAUTHORIZED.error, { code: UNAUTHORIZED.code })
      const companyId = parsed[1]
      const row = companyData.forCompany(companyId).records.aiTokenByHash(tokenDigest.digest(m[1]))
      if (!row || row.revokedAt !== null || Date.parse(row.expiresAt) <= clock.nowMs()) return refuse('unauthorized', UNAUTHORIZED.error, { code: UNAUTHORIZED.code })
      const member = deps.memberOf(companyId, row.userId)
      if (!member) return refuse('unauthorized', UNAUTHORIZED.error, { code: UNAUTHORIZED.code })
      const run = row.runId && row.runGeneration ? { id: row.runId, generation: row.runGeneration } : null
      // A consultation's token stops with the member's whole AI — the company's stop or their own (F3). A run's token
      // is the run's: refused below with the claim's 503, after the fence.
      if (run === null && aiStopCovers(deps.aiStops(member), 'consultation-token')) {
        return refuse('forbidden', AI_STOPPED_WORDS, { code: 'ACB_STOPPED' })
      }
      // Fencing (S10b): a token of a run claimed again since (or no longer running) reaches nothing.
      if (run && !deps.runs.fence(companyId, row.userId, run.id, run.generation)) {
        return refuse('conflict', 'この実行はほかの PC が引き受け直したか、もう終わっています。ここからの続きは書き込めません。', { code: 'RUN_SUPERSEDED' })
      }
      // A run with nobody present stops with the member's AI (a consultation's token is refused above).
      // 503 like the claim: the app's tool fails; nothing reaches the handler, so no operation key is taken.
      if (run && deps.runs.runStopped(member, run)) return refuse('unavailable', AI_RUN_STOPPED.error, { code: AI_RUN_STOPPED.code })
      return ok({ member, scope: row.scope, agent: row.agent, tokenId: row.id, conversationId: row.conversationId, run, memberTurn: row.memberTurn === true && run === null })
    },
  }
}

export type RecordAiTokenService = ReturnType<typeof createRecordAiTokenService>
