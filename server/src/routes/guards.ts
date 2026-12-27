/**
 * The way into a route (server.md "Route guards"). Every endpoint of
 * src/routes names, as its first handler, one guard from this module:
 *
 *   route.get('/things', companyMember, (c) => { const { member } = c.var; … })
 *   route.put('/things', companyMember, body(ThingInput), (c) => { c.var.body … })
 *   route.post('/things', companyMember, serviceBody, (c) => things.create(c.var.member, c.var.body))
 *   route.get('/', signedIn, (c) => { const { user } = c.var; … })
 *   route.post('/hook', publicRoute('why no session is needed'), (c) => …)
 *
 * - `companyMember`: a session (else 401) and membership of the URL's
 *   `:companyId` (else 404 `Company not found or access denied`, the same
 *   answer as a company that does not exist). The handler reads `c.var.member`
 *   (company id, user id, role, all from the server) and `c.var.user`; it never
 *   reads `companyId` from the URL itself.
 * - `signedIn`: a session only (routes without a company: /api/me, …);
 *   `signedInElse(refuse)` the same with the endpoint's own refusal (the manual's);
 *   `fullAccessSomewhereElse(signedOut, refuse)` a session of an owner / admin of any
 *   company (the administrator guide's).
 * - `publicRoute(reason)`: no ACB session on purpose; the handler checks its own
 *   proof (a signature, an OAuth state, an invitation token). Each one is also
 *   listed in tests/security/auth-guards.test.ts PUBLIC_ENDPOINTS.
 * - `body(schema, error?)` / `query(schema, error?)`: zod-parsed input in
 *   `c.var.body` / `c.var.query`; anything else → 400 with a fixed plain
 *   message (never the request's values or zod's text, which can quote them).
 *   They run after the guard, so a caller who may not be there never learns
 *   what a valid body looks like. Role checks that must come before the body
 *   (a member's 403 rather than 400) stay in the service with `serviceBody`.
 * - `serviceBody`: the JSON body as `unknown` (null when it is not JSON) for a
 *   service that validates its own input (most newer services do).
 *
 * tests/security/auth-guards.test.ts fails for an endpoint whose first handler
 * is not one of these guards; eslint.config.js forbids `getUserFromRequest`,
 * `c.req.json()` and `c.req.param('companyId')` in routes outside this file.
 */
import { createMiddleware } from 'hono/factory'
import type { Context } from 'hono'
import type { z } from 'zod'
import { getUserFromRequest, type AuthUser } from '../lib/auth'
import { services } from '../composition'
import { hasFullAccess, NOT_MEMBER_ERROR, roleLowered, type Member } from '../services/access'
import type { RecordTokenHolder } from '../services/record-ai-tokens'
import { tagged } from './guard-tags'
import { handedBy } from './ai-handed'
import { aiRouteOf, holderAgain, recordTokenNow, stepRunRefusal } from './record-ai-auth'
import { logError } from '../lib/error-log'

export { guardKind, ownCredential, publicRoute } from './guard-tags'

export type SignedInEnv = { Variables: { user: AuthUser } }
export type CompanyEnv = { Variables: { user: AuthUser; member: Member } }

const unauthorized = { error: 'Unauthorized' }

function memberGuard(notMember: (c: Context) => Response, role?: { error: string }) {
  return tagged('company', createMiddleware<CompanyEnv>(async (c, next) => {
    const user = await getUserFromRequest(c.req.raw)
    if (!user) return c.json(unauthorized, 401)
    const companyId = c.req.param('companyId')
    if (!companyId) return c.json({ error: 'Company ID is required' }, 400)
    // Whether a membership lets the caller in; `was`: the role at the door, which must not have been taken down since.
    const stands = (now: Member | null, was?: string): now is Member => !!now && (!role || hasFullAccess(now.role)) && !(was && roleLowered(was, now.role))
    // Endpoints that never told a non-member from a member without the role: one 403 for both. A member whose role was
    // taken down meanwhile: 403 with the same text (not the non-member's 404: they are still a member).
    const refusal = (now: Member | null) => (role ? c.json({ error: role.error }, 403) : now ? c.json({ error: NOT_MEMBER_ERROR }, 403) : notMember(c))
    const member = services.access.memberOf(companyId, user.id)
    if (!stands(member)) return refusal(member)
    c.set('user', user)
    c.set('member', member)
    // `door`: the role the handler acts on — the role at the door, or as read again after the body (never taken down since).
    let door = member.role
    // After the body read: the same session, still a member, the role not taken down, and `c.var.member` with the role now.
    afterAwait.set(c, async () => {
      if ((await getUserFromRequest(c.req.raw, { fresh: true }))?.id !== user.id) return c.json(unauthorized, 401)
      const now = services.access.memberOf(companyId, user.id)
      if (!stands(now, door)) return refusal(now)
      c.set('member', now)
      door = now.role
      return null
    })
    const standsNow = () => stands(services.access.memberOf(companyId, user.id), door)
    memberStandsNow.set(c, standsNow)
    await next()
    // The answer gate: the same session, still a member, the role not taken down — asked again now.
    await answerGate(c, async () => {
      if ((await getUserFromRequest(c.req.raw, { fresh: true }))?.id !== user.id) return c.json(unauthorized, 401)
      if (ownStandingChanged.has(c)) return null
      const now = services.access.memberOf(companyId, user.id)
      return stands(now, door) ? null : refusal(now)
    }, standsNow)
  }))
}

/**
 * The answer gate (the one copy; every guard here but `publicRoute` and `ownCredential` runs it after its handler,
 * tests/security/auth-guards.test.ts): an answer — a success, or a refusal that may name something (a Drive 409
 * naming a file) — leaves only while the caller's standing still holds, read again after every await of the handler
 * (`refusalNow`: its last await comes before the synchronous reads it decides on). Lost → the guard's own refusal
 * (401 / 403 / 404), nothing of the answer: neither its body nor any header the handler set (an ETag, a range's size).
 * A write the handler already did stays done (a run's key was settled inside it). An event stream is also cut at the
 * first chunk after the standing is lost (`heldNow`, synchronous: no session re-read per chunk). The handler's own
 * refusal (401 / 403 / 404, the guards' shapes) leaves as it is: it is already a refusal, and the more specific one
 * (a reviewer demoted under the lock gets that endpoint's 404, not the guard's 403).
 */
async function answerGate(c: Context, refusalNow: () => Promise<Response | null> | Response | null, heldNow?: () => boolean): Promise<void> {
  if (OWN_REFUSALS.has(c.res.status)) return
  // Taken off first, an empty answer in its place: Hono copies the installed answer's headers onto any new one, and a
  // refusal built with `c` would otherwise start from the handler's prepared headers (Codex follow-up round 2).
  const answer = c.res
  c.res = undefined
  c.res = new Response(null)
  const refused = await refusalNow()
  c.res = undefined
  if (!refused) { c.res = heldNow && answer.body && isEventStream(answer) ? cutWhenLost(answer, heldNow) : answer; return }
  void answer.body?.cancel().catch(() => {})
  // The app-wide CORS headers (set before any guard, app.ts) stay, so a trusted origin still reads the refusal.
  for (const [name, value] of answer.headers) if (name.startsWith('access-control-')) refused.headers.set(name, value)
  c.res = refused
}

const OWN_REFUSALS = new Set([401, 403, 404])
const isEventStream = (r: Response) => (r.headers.get('Content-Type') ?? '').startsWith('text/event-stream')

/** The stream passed chunk by chunk while `heldNow()`; ended (its source cancelled) at the first chunk after. */
function cutWhenLost(answer: Response, heldNow: () => boolean): Response {
  const body = answer.body!.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, out) {
      // A check that throws ends the stream as a lost hold does: its error would reach the HTTP adapter, which prints it.
      let held = false
      try { held = heldNow() } catch { held = false }
      if (held) out.enqueue(chunk)
      else out.terminate()
    },
  }))
  return new Response(body, { status: answer.status, headers: answer.headers })
}

/**
 * Whether the session member of this request still stands — still a member, the role not taken down — read now with
 * no await (the company guards' own rule): for a service's last synchronous step before something leaves after its
 * awaits (a Drive press's upload, `beforeSend`). The session itself is asked by the answer gate. Outside a company guard: false.
 */
const memberStandsNow = new WeakMap<Context, () => boolean>()
export function stillStanding(c: Context): boolean {
  return memberStandsNow.get(c)?.() ?? false
}

/**
 * The request changed its caller's own membership or role (an admin leaving the company, an owner stepping down):
 * that change is its answer, so the answer gate asks only the session. Called by the route on success, target = caller.
 */
const ownStandingChanged = new WeakSet<Context>()
export function changedOwnStanding(c: Context): void {
  ownStandingChanged.add(c)
}

const notMemberAnswer = (c: Context) => c.json({ error: NOT_MEMBER_ERROR }, 404)

/**
 * The `companyMember` check run again, now: the same session still signed in (a revoked session → null) and the same
 * account still a member of the company, with its role now. For a handler that awaited something outside before it
 * answers (second authorization review #1). The last await of the check is the session's: the membership is read after it.
 */
export async function sessionMemberNow(c: Context, asked: { companyId: string; userId: string }): Promise<Member | null> {
  const user = await getUserFromRequest(c.req.raw, { fresh: true })
  if (!user || user.id !== asked.userId) return null
  return services.access.memberOf(asked.companyId, user.id)
}

export const companyMember = memberGuard(notMemberAnswer)

/**
 * `companyMember` whose non-member answer is the endpoint's own 404 body (one
 * that has always read differently, e.g. /api/git's `Repository not found`),
 * the same for every company id.
 */
export function companyMemberNotFound(body: Record<string, unknown>) {
  return memberGuard((c) => c.json(body, 404))
}

/**
 * Owners and admins of `:companyId` only; anyone else signed in (a member with
 * another role or a non-member alike) gets 403 `{ error }`, the endpoint's own
 * text. For endpoints that always answered that way.
 */
export function companyAdmin(error: string) {
  return memberGuard(notMemberAnswer, { error })
}

/**
 * A session only; `refuse` builds the answer without one (always a refusal: a 401, or for a
 * browser opening a page, the way to the sign-in page — `routes/manual.ts`).
 */
export function signedInElse(refuse: (c: Context) => Response) {
  return tagged('signed-in', createMiddleware<SignedInEnv>(async (c, next) => {
    const user = await getUserFromRequest(c.req.raw)
    if (!user) return refuse(c)
    c.set('user', user)
    await next()
    await answerGate(c, async () => ((await getUserFromRequest(c.req.raw, { fresh: true }))?.id === user.id ? null : refuse(c)))
  }))
}

/**
 * A session of an owner or admin of at least one company on this server, whichever (the
 * administrator guide: `routes/manual.ts`; server.md "The administrator guide"), checked on
 * every request. `signedOut` answers without a session (as `signedInElse`), `refuse` a signed-in
 * account that is owner / admin nowhere (the guide answers its plain 404, so a member cannot
 * tell it exists). No company is asked or set: the guide is the same for every company.
 */
export function fullAccessSomewhereElse(signedOut: (c: Context) => Response, refuse: (c: Context) => Response) {
  return tagged('full-access-somewhere', createMiddleware<SignedInEnv>(async (c, next) => {
    const user = await getUserFromRequest(c.req.raw)
    if (!user) return signedOut(c)
    if (!services.access.hasFullAccessSomewhere(user.id)) return refuse(c)
    c.set('user', user)
    await next()
    await answerGate(c, async () => {
      if ((await getUserFromRequest(c.req.raw, { fresh: true }))?.id !== user.id) return signedOut(c)
      return services.access.hasFullAccessSomewhere(user.id) ? null : refuse(c)
    })
  }))
}

/** A session only. `error` is the endpoint's own 401 text when it always had one. */
export function signedInOr(error: string) {
  return signedInElse((c) => c.json({ error }, 401))
}

export const signedIn = signedInOr('Unauthorized')

export type RecordTokenEnv = { Variables: { holder: RecordTokenHolder } }

/**
 * The member's AI on /api/records-ai (records.md "Who is acting"): a record
 * token, never a session (401 without one; 403 `READ_ONLY_TOKEN` for `act`
 * with a read token). The handler reads `c.var.holder` (member, scope, run).
 */
function recordToken(needs: 'read' | 'act') {
  return tagged('record-token', createMiddleware<RecordTokenEnv>(async (c, next) => {
    const holder = recordTokenNow(c, needs)
    if (holder instanceof Response) return holder
    // A run of a business plugin's step writes only what its step may.
    const outOfStep = needs === 'act' ? await stepRunRefusal(c, holder) : null
    if (outOfStep) return outOfStep
    c.set('holder', holder)
    // `door`: the role the handler acts on (at the door, or as read again after the body).
    let door = holder.member.role
    // The token read again (`holderAgain`, the one re-read: the token, its member, the run's fence and route grant), its
    // member's role not taken down since the door.
    const tokenNow = (): RecordTokenHolder | Response => {
      const now = holderAgain(c, holder, needs)
      if (now instanceof Response) return now
      return roleLowered(door, now.member.role) ? c.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, 401) : now
    }
    // After the body read: `c.var.holder` replaced by the token as it is now (authorization review follow-up round 3:
    // /query, /actions, /undo, /file-links used the holder the guard read before the body).
    afterAwait.set(c, async () => {
      // The plugin may have been stopped, or its step narrowed, while the body came in.
      const out = needs === 'act' ? await stepRunRefusal(c, holder) : null
      if (out) return out
      const now = tokenNow()
      if (now instanceof Response) return now
      c.set('holder', now)
      door = now.member.role
      return null
    })
    const route = aiRouteOf(c)
    await next()
    // The answer gate for the token, with no await; lost → the token's own refusal (401, a stopped run's 403). A
    // refusal is gated too (it may name what it refused).
    await answerGate(c, () => { const now = tokenNow(); return now instanceof Response ? now : null })
    if (!c.res.ok) return
    // What the answer hands the AI, from a copy and never waited for: nothing may stand between the gate and the answer's
    // leaving. A count's material, not a guard: one that cannot be kept is logged.
    void handedBy(c, route).then(handed => services.recordAiTokens.noteHanded(holder, handed))
      .catch((error: unknown) => logError('record-tokens', 'what the AI was handed could not be kept', error))
  }))
}

/**
 * The caller's standing read again after a guard-side await (the body read), set by the guard of this request: a
 * session member's membership and role (and `c.var.member` with the role now), a record token's holder (and
 * `c.var.holder` replaced). Lost → the guard's own answer. None (`signedIn`, …): nothing to do. Every body guard asks
 * it (`standingAfterAwait`, inventory-tested), so no handler acts on a check made before the body was awaited.
 */
const afterAwait = new WeakMap<Context, () => Promise<Response | null>>()
export async function standingAfterAwait(c: Context): Promise<Response | null> {
  return (await afterAwait.get(c)?.()) ?? null
}

/** The record token's holder as it is now, or the refusal (record-ai-auth.ts `recordTokenNow`: one copy). */
export { recordTokenNow }

/** A record token of either scope (a read token or an act token). */
export const aiReads = recordToken('read')
/** An act record token only. */
export const aiActs = recordToken('act')

const INVALID_BODY = 'Invalid request body'

async function jsonOrNull(req: { json(): Promise<unknown> }): Promise<unknown> {
  try { return await req.json() } catch { return null }
}

/** The JSON body parsed by `schema` into `c.var.body`; otherwise 400 `{ error }` (a fixed text). */
export function body<S extends z.ZodType>(schema: S, error = INVALID_BODY) {
  return createMiddleware<{ Variables: { body: z.output<S> } }>(async (c, next) => {
    const parsed = schema.safeParse(await jsonOrNull(c.req))
    const gone = await standingAfterAwait(c)
    if (gone) return gone
    if (!parsed.success) return c.json({ error }, 400)
    c.set('body', parsed.data)
    await next()
  })
}

/** The query string parsed by `schema` into `c.var.query`; otherwise 400 `{ error }` (a fixed text). */
export function query<S extends z.ZodType>(schema: S, error = 'Invalid query') {
  return createMiddleware<{ Variables: { query: z.output<S> } }>(async (c, next) => {
    const parsed = schema.safeParse(c.req.query())
    if (!parsed.success) return c.json({ error }, 400)
    c.set('query', parsed.data)
    await next()
  })
}

/**
 * A body that may be left out: none (zero length) → `undefined`; JSON of at most `maxChars` characters → its value; anything
 * else (not JSON, too long) → 400 `{ error }` here, so a broken body is never read as an absent one (Codex review of
 * 気づき's tuning: a malformed review POST ran a default review).
 */
export function optionalServiceBody(maxChars: number, error = INVALID_BODY) {
  return createMiddleware<{ Variables: { body: unknown } }>(async (c, next) => {
    let text: string | null
    try { text = await c.req.text() } catch { text = null }
    const gone = await standingAfterAwait(c)
    if (gone) return gone
    if (text === null || text.length > maxChars) return c.json({ error }, 400)
    if (text === '') c.set('body', undefined)
    else {
      try { c.set('body', JSON.parse(text) as unknown) } catch { return c.json({ error }, 400) }
    }
    await next()
  })
}

/** The JSON body as `unknown` (null when it is not JSON), for a service that validates its own input. */
export const serviceBody = createMiddleware<{ Variables: { body: unknown } }>(async (c, next) => {
  const parsed = await jsonOrNull(c.req)
  const gone = await standingAfterAwait(c)
  if (gone) return gone
  c.set('body', parsed)
  await next()
})
