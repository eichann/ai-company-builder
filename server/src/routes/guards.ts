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
import { hasFullAccess, NOT_MEMBER_ERROR, type Member } from '../services/access'
import type { RecordTokenHolder } from '../services/record-ai-tokens'
import { tagged } from './guard-tags'
import { recordTokenNow } from './record-ai-auth'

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
    const member = services.access.memberOf(companyId, user.id)
    if (role) {
      // Endpoints that never told a non-member from a member without the role: one 403 for both.
      if (!member || !hasFullAccess(member.role)) return c.json({ error: role.error }, 403)
    } else if (!member) {
      return notMember(c)
    }
    c.set('user', user)
    c.set('member', member)
    await next()
  }))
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
    c.set('holder', holder)
    tokenNeeds.set(c, needs)
    await next()
    answeredWhileHeld(c, needs, holder)
  }))
}

/** What the record-token guard of this request asked for (`aiReads` / `aiActs`); none for any other guard. */
const tokenNeeds = new WeakMap<Context, 'read' | 'act'>()

/**
 * After a guard-side await (the body read): the record token read again (`recordTokenNow`: the token, its member and
 * role, the run's fence and route grant) and `c.var.holder` replaced by it, so a handler never acts for a holder of
 * before the await (authorization review follow-up round 3: /query, /actions, /undo, /file-links used the holder the
 * guard read before the body). Revoked, fenced, demoted out of the route, or another token → the guard's own answer.
 * A request without a record token: nothing to do. The one place every body guard asks (inventory-tested).
 */
function holderAfterAwait(c: Context): Response | null {
  const needs = tokenNeeds.get(c)
  if (!needs) return null
  const before = c.get('holder') as RecordTokenHolder | undefined
  const now = recordTokenNow(c, needs)
  if (now instanceof Response) return now
  if (!before || now.tokenId !== before.tokenId) return c.json(unauthorized, 401)
  c.set('holder', now)
  return null
}

/**
 * The answer gate (authorization review follow-up round 3, Codex round 1): a success answered after the handler's
 * awaits (the outside read, the recipients' sources, an approval's card) leaves only while the same token still holds
 * — read again here with no await; else the token's own refusal (401, a stopped run's 503) replaces it, nothing of the
 * answer. A refusal passes as it is. A write already done stays done (a run's key was settled inside the handler).
 */
function answeredWhileHeld(c: Context, needs: 'read' | 'act', guarded: RecordTokenHolder): void {
  if (c.res.status < 200 || c.res.status >= 300) return
  // Taken off first: Hono copies the installed answer's headers onto any new one (a file's name in Content-Disposition),
  // and the re-read may build its refusal (Codex follow-up round 2).
  const answer = c.res
  c.res = undefined
  const now = recordTokenNow(c, needs)
  if (!(now instanceof Response) && now.tokenId === guarded.tokenId) { c.res = answer; return }
  c.res = now instanceof Response ? now : c.json(unauthorized, 401)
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
    const gone = holderAfterAwait(c)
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

/** The JSON body as `unknown` (null when it is not JSON), for a service that validates its own input. */
export const serviceBody = createMiddleware<{ Variables: { body: unknown } }>(async (c, next) => {
  const parsed = await jsonOrNull(c.req)
  const gone = holderAfterAwait(c)
  if (gone) return gone
  c.set('body', parsed)
  await next()
})
