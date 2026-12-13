/**
 * The member's AI's credentials on the AI routes (`.claude/rules/records.md`
 * "Who is acting"): a record token, never a session, and — inside an
 * execution run — the idempotency key of every outside operation (S10b).
 * Shared by routes/records-ai.ts and the Google connector's AI routes
 * (routes/google-drive.ts), so each mounts under /api/records-ai alike.
 */
import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { services } from '../composition'
import { NOT_IN_STEP } from '../services/not-in-step'
import type { Refusal } from '../services/outcome'
import type { RecordTokenHolder } from '../services/record-ai-tokens'
import { noteRequestUser } from '../lib/request-log'
import { refusal } from './respond'

const { recordAiTokens, aiRuns, pluginRunGate } = services

/** The token's holder, or the refusal (401 without one; 403 `READ_ONLY_TOKEN` for an act route with a read token). */
export function holderOf(c: Context, needs: 'read' | 'act'): RecordTokenHolder | Response {
  const auth = recordAiTokens.authenticate(c.req.header('Authorization'))
  if (!auth.ok) return refusal(c, auth)
  noteRequestUser(c.req.raw, auth.value.member.userId)
  if (needs === 'act' && auth.value.scope !== 'act') {
    return c.json({ error: 'この AI は記録を読むことだけができます', code: 'READ_ONLY_TOKEN' }, 403)
  }
  return auth.value
}

/**
 * Before an AI route uses a connector role (`mail.read`, `calendar.read`…):
 * a token bound to a run of a business plugin's step may use only the roles
 * that step declares (plan C4, plugins.md "The gate of a step's run"); the
 * refusal is the gate's one answer (403 `NOT_IN_STEP`), naming nothing.
 */
export async function connectorRoleRefusal(c: Context, h: RecordTokenHolder, role: string): Promise<Response | null> {
  if (await pluginRunGate.allowsConnectorRole(h.member, h.run?.id ?? null, role, h.conversationId)) return null
  return c.json({ error: NOT_IN_STEP.error, code: NOT_IN_STEP.code }, 403)
}

// The conversation and the execution run come from the token, never the body (a body's proposedBy / conversationId is ignored here).
// The run's generation rides along so the engine and the Drive put fence the run again at the write (records.md "Execution runs").
// `askedTurn`: only a member's turn's token, never one bound to a run (records.md "The AI at the member's request").
export const aiActor = (h: RecordTokenHolder) => ({
  kind: 'ai' as const, source: h.agent, conversationId: h.conversationId, runId: h.run?.id ?? null, runGeneration: h.run?.generation ?? null,
  askedTurn: h.memberTurn && !h.run ? { tokenId: h.tokenId } : null,
})

/**
 * An outside operation (or a create) made within an execution run (S10b,
 * records.md "Execution runs"): it needs an `Idempotency-Key` header, and the
 * same key never repeats the effect (services/ai-runs.ts `keyed`). A
 * consultation's token (no run) is unchanged.
 */
/** What a keyed write's refused answer did outside (`Refusal.effect`), noted by the route for `keyedWrite`; never answered. */
const effects = new WeakMap<Context, NonNullable<Refusal['effect']>>()
export function noteEffect(c: Context, outcome: { ok: boolean; effect?: Refusal['effect'] }): void {
  if (!outcome.ok && outcome.effect) effects.set(c, outcome.effect)
}

export async function keyedWrite(c: Context, h: RecordTokenHolder, kind: string, body: unknown, write: () => Promise<Response>): Promise<Response> {
  if (!h.run) return write()
  // The token and the member read again now (the body was awaited since the guard): a replay answers in `keyed`'s first
  // synchronous stretch, for the role as it is now; a revoked token or a member removed meanwhile reaches nothing.
  const now = recordAiTokens.authenticate(c.req.header('Authorization'))
  if (!now.ok) return refusal(c, now)
  if (now.value.tokenId !== h.tokenId) return c.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401)
  const answer = await aiRuns.keyed(
    {
      companyId: h.member.companyId, userId: h.member.userId, role: now.value.member.role, runId: h.run.id, generation: h.run.generation,
      // The record the URL acts on (an action's, a plugin operation's, a draft's): a replay checks it is still readable.
      target: c.req.param('recordId') ?? c.req.param('messageId') ?? null,
    },
    c.req.header('Idempotency-Key'), { method: c.req.method, path: c.req.path, body }, kind,
    async () => {
      const res = await write()
      const effect = effects.get(c)
      return { status: res.status, body: await res.json().catch(() => null), ...(effect ? { effect } : {}) }
    },
  )
  return c.json(answer.body as object, answer.status as ContentfulStatusCode)
}
