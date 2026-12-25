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
import { AI_RUN_STOPPED } from '../services/ai-runs'
import { pluginStepWrite } from '../../shared/core/ai-turn-routes'
import { NOT_IN_STEP } from '../services/not-in-step'
import type { Refusal } from '../services/outcome'
import type { RecordTokenHolder } from '../services/record-ai-tokens'
import { noteRequestUser } from '../lib/request-log'
import { logError } from '../lib/error-log'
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

/** The AI route this request asks, as shared/core/ai-turn-routes.ts lists it, and its path's parameters. */
export const aiRouteOf = (c: Context) => [`${c.req.method} ${c.req.routePath.replace(/^\/api\/records-ai(?=\/)/, '')}`, c.req.param()] as const

/**
 * The answer about to leave is noted as read by the token's run (services/run-waits.ts `noteAnswer`), for every AI route
 * — the one guard calls it, so a new route is followed too, as one whose answer is not known. It could not be kept →
 * a 503 to answer instead. A refusal by the guards' own shapes (401 / 403 / 404) shows nothing and never comes here.
 */
export async function followRun(c: Context, h: RecordTokenHolder, [route, params]: ReturnType<typeof aiRouteOf>, answer: Response): Promise<Response | null> {
  try {
    await aiRuns.waits.noteAnswer(h.member, { runId: h.run?.id ?? null, conversationId: h.conversationId }, { route, recordId: params.recordId }, answer.status, () => answer.clone().json())
    return null
  } catch (error) {
    logError('ai-runs', 'what a run read could not be kept', error)
    return c.json({ error: 'いまは読めません。少し待ってから、もう一度お試しください', code: 'READ_NOT_KEPT' }, 503)
  }
}

/**
 * An act route asked by a run of a business plugin's step (nobody there): only what the step may write
 * (`runWriteRefusal`). Asked by the act guard for every route, so a new act route starts refused.
 */
export async function stepRunRefusal(c: Context, h: RecordTokenHolder): Promise<Response | null> {
  const write = pluginStepWrite(...aiRouteOf(c))
  const refused = write && await pluginRunGate.runWriteRefusal(h.member, { runId: h.run?.id ?? null, conversationId: h.conversationId }, write)
  return refused ? refusal(c, refused) : null
}

/** The same for a create, whose type is in the body (`POST /item`). A body with no type is left to the create's own answer. */
export async function stepRunCreateRefusal(c: Context, h: RecordTokenHolder, type: unknown): Promise<Response | null> {
  const refused = typeof type === 'string' ? await pluginRunGate.runWriteRefusal(h.member, { runId: h.run?.id ?? null, conversationId: h.conversationId }, { kind: 'create', type }) : null
  return refused ? refusal(c, refused) : null
}

// The conversation and the execution run come from the token, never the body (a body's proposedBy / conversationId is ignored here).
// The run's generation rides along so the engine and the Drive put fence the run again at the write (records.md "Execution runs").
// `askedTurn`: only a member's turn's token, never one bound to a run (records.md "The AI at the member's request").
// `held`: the token as it is now (`tokenHeld`), asked by a service right before anything leaves for the outside and
// after its last await before a write (record-engine/types.ts `ActorInput.held`; authorization review follow-up round 3).
export const aiActor = (c: Context, h: RecordTokenHolder) => ({
  kind: 'ai' as const, source: h.agent, conversationId: h.conversationId, runId: h.run?.id ?? null, runGeneration: h.run?.generation ?? null,
  askedTurn: h.memberTurn && !h.run ? { tokenId: h.tokenId } : null,
  held: () => tokenHeld(c, h),
})

/** Who asks at the door (services/operations/door.ts) as the token `h` says, and the member as it is then. */
export const aiAsker = (c: Context, h: RecordTokenHolder) => ({
  who: { kind: 'ai' as const, agent: h.agent, conversationId: h.conversationId, runId: h.run?.id ?? null },
  now: () => { const now = holderAgain(c, h, 'read'); return now instanceof Response ? null : now.member },
})

/**
 * Whether the token `h` still holds now — the same token, not revoked, its run not fenced or stopped, the route still
 * in its run's grant, its member still a member (`holderAgain`, the one re-read). Synchronous: a service asks it after its awaits.
 */
export function tokenHeld(c: Context, h: RecordTokenHolder): boolean {
  return !(holderAgain(c, h, 'read') instanceof Response)
}

/**
 * An outside operation (or a create) made within an execution run (S10b,
 * records.md "Execution runs"): it needs an `Idempotency-Key` header, and the
 * same key never repeats the effect (services/ai-runs.ts `keyed`). A
 * consultation's token (no run) is unchanged.
 */
/**
 * The record token's holder as it is now — the token, its run's fence and stop, its member, the run's route grant —
 * or the refusal. The guard asks it at the start; a handler that awaited something outside asks it again before
 * handing anything out (second authorization review #1), so access taken away meanwhile is seen.
 */
export function recordTokenNow(c: Context, needs: 'read' | 'act'): RecordTokenHolder | Response {
  const holder = holderOf(c, needs)
  if (holder instanceof Response) return holder
  // A built-in 「AI の番」 step's token: only its routes (shared/core/ai-turn-routes.ts, ai-turns.md).
  if (holder.run) {
    const refused = aiRuns.routeRefusal(holder.member, holder.run.id, ...aiRouteOf(c))
    if (refused) return c.json(refused.body, 403)
  }
  return holder
}

/** What a keyed write's refused answer did outside (`Refusal.effect`), noted by the route for `keyedWrite`; never answered. */
const effects = new WeakMap<Context, NonNullable<Refusal['effect']>>()
export function noteEffect(c: Context, outcome: { ok: boolean; effect?: Refusal['effect'] }): void {
  if (!outcome.ok && outcome.effect) effects.set(c, outcome.effect)
}

/**
 * The holder read again after an await inside a write route (the body, a place check): the same token, or the refusal.
 * A run stopped meanwhile answers as the write fence does (403 `AI_STOPPED`, records.md "Fenced at the write": a 4xx,
 * so a keyed write's key stays free), not the guard's 503 at the door.
 */
export function holderAgain(c: Context, h: RecordTokenHolder, needs: 'read' | 'act' = 'act'): RecordTokenHolder | Response {
  const auth = recordAiTokens.authenticate(c.req.header('Authorization'))
  if (!auth.ok && auth.body.code === AI_RUN_STOPPED.code) return c.json(auth.body, 403)
  const now = recordTokenNow(c, needs)
  if (now instanceof Response) return now
  if (now.tokenId !== h.tokenId) return c.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401)
  return now
}

export async function keyedWrite(c: Context, h: RecordTokenHolder, kind: Parameters<typeof aiRuns.keyed>[3], body: unknown, write: (now: RecordTokenHolder) => Promise<Response>): Promise<Response> {
  // The holder read again now — the token, its member and role, the run's fence and its route grant (`routeRefusal`, the
  // job's hard deadline included) — since the body was awaited after the guard (authorization review follow-up): a replay
  // answers in `keyed`'s first synchronous stretch for the holder as it is now, and the write gets that holder.
  // A consultation's token (no run) is read again the same way, then writes with no key (Codex follow-up round 1).
  const now = holderAgain(c, h)
  if (now instanceof Response) return now
  if (!h.run) return now.run ? c.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401) : write(now)
  if (!now.run || now.run.id !== h.run.id || now.run.generation !== h.run.generation) {
    return c.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401)
  }
  const run = now.run
  const answer = await aiRuns.keyed(
    {
      companyId: now.member.companyId, userId: now.member.userId, role: now.member.role, runId: run.id, generation: run.generation,
      // The record the URL acts on (an action's, a plugin operation's, a draft's): a replay checks it is still readable.
      target: c.req.param('recordId') ?? c.req.param('messageId') ?? null,
    },
    c.req.header('Idempotency-Key'), { method: c.req.method, path: c.req.path, body }, kind,
    async () => {
      const res = await write(now)
      const effect = effects.get(c)
      return { status: res.status, body: await res.json().catch(() => null), ...(effect ? { effect } : {}) }
    },
  )
  return c.json(answer.body as object, answer.status as ContentfulStatusCode)
}
