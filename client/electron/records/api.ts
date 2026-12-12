/**
 * The company map for the chat AI (`.claude/rules/records.md` "Who is
 * acting"), main process. Per chat turn the app asks the server — with the
 * member's session, which only main holds — for a **record token** scoped to
 * this company and member (`read`, or `act` for agents that may change state:
 * registry `recordActions`). The AI's record tools then call the server's AI
 * routes (`/api/records-ai/*`) with that token only: the server records what
 * they do as the AI's, and the AI process never sees the session. The token is
 * revoked when the turn ends (and expires on its own).
 *
 * Execution runs (S10b, records.md "Execution runs"): when the consultation
 * runs a claimed 「AI の番」 (`runOf`), its token is bound to the run — the
 * server refuses it once another PC claims the run again — and every write
 * carries an `Idempotency-Key` derived from the request itself, so the same
 * request sent again (a retry, or the next PC redoing the step) never repeats
 * the effect: the server answers what the first one made, which is read back
 * here so the AI's tools see the same answer.
 */
import { pinAccount, stillCurrent, type AccountPin, type AccountSource } from '../account-scope'
import { createHash } from 'crypto'
import type { BoundRun } from './runs'
import type { RecordToolsMissingReason } from '../../shared/record-tools-missing'
import { APPROVAL_KINDS_HEADER, APPROVAL_KIND_SKILL_SHARE } from '../../../shared/types/approvals'

export class RecordsApiError extends Error {
  /** The refusal's other fields (a plugin operation's `operation`, `current`, `fields`…); never a session or token. */
  constructor(readonly code: string, message: string, readonly details: Record<string, unknown> = {}) {
    super(message)
  }
}

export const RECORDS_OFFLINE_MESSAGE = 'サーバーに接続できないため、会社の記録を参照・変更できません（オフラインの可能性があります）。'

export interface RecordsApiDeps {
  baseUrl: () => string
  cookies: () => string[]
  /**
   * The signed-in account and its sign-in (services/session.ts): a turn's token is asked, renewed and ended with the
   * sign-in the turn began under, and never renewed once another one came (electron/account-scope.ts).
   */
  userId?: () => string | null
  generation?: () => number
  fetch?: typeof fetch
  /** The execution run a consultation runs, if any (records/runs.ts). */
  runOf?: (companyId: string, conversationId: string) => BoundRun | null
  /**
   * Before the AI writes in a consultation: wait for the Skill uses it reported and still has
   * in flight (services/skill-use-reporter.ts), so the server copies them onto the write
   * (records.md "Which Skill"). Bounded by the reporter; never throws.
   */
  beforeWrite?: (conversationId: string) => Promise<void>
  /**
   * A call of a run-bound token answered a refusal (4xx; stage 4b-2): main tells the AI-turn claims, which stop a
   * scheduled job's AI when the refusal says its run may not go on (`claims.ts` `runRefused`). Never the body.
   */
  onRunRefused?: (companyId: string, conversationId: string, run: BoundRun, status: number, code: string | undefined) => void
  /** Per request (default 20 s). */
  timeoutMs?: number
  /** The pause before asking for a turn's token once more after a failure that may pass (default 500 ms). */
  retryDelayMs?: number
  log?: Pick<Console, 'warn'>
}

/** One turn's access for the AI: calls with the token, never the session. */
export interface RecordTurnAccess {
  scope: 'read' | 'act'
  /**
   * The token is bound to an execution run (a scheduled job's, an 「AI の番」, a plugin step's): nobody watches it, so tools
   * a person must be present for (a member's proposal of a job) are not offered. Absent = not bound.
   */
  boundToRun?: boolean
  /**
   * The server marked the token a turn the member started (records.md "The AI at the member's request"): the AI may
   * be offered the actions the type lets it run at the member's request. Absent = not marked (an older server, a run).
   * Reads false once the turn's token was issued again (the new one is never marked).
   */
  readonly memberTurn?: boolean
  /** `timeoutMs`: this request's own limit (default the API's; a Drive upload takes longer). */
  call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal, opts?: { timeoutMs?: number }): Promise<unknown>
  /** Revoke the token (the turn ended). */
  close(): Promise<void>
}

export interface OpenTurnOptions {
  conversationId: string; agent: string; scope: 'read' | 'act'; requireRun?: boolean; memberTurn?: boolean
  /**
   * The turn has the member present (a consultation, never an unattended step or run): an expired token may be issued
   * again once. Absent = never (records.md "When the record tools are missing").
   */
  renewExpired?: boolean
}

/** How close to its end a token counts as expired for a renewal (the app's clock may be off from the server's). */
export const RENEW_SKEW_MS = 5 * 60_000

/** A turn's token, or why there is none (records.md "When the record tools are missing"). */
export type RecordTurnOpening =
  | { access: RecordTurnAccess }
  /** `no-run`: a job's run asked with `requireRun` and its run is gone (no token on purpose). */
  | { missing: RecordToolsMissingReason | 'no-run' }

export interface RecordsApi {
  /**
   * A token for one turn, or why not (the company map off for the company, the member signed out,
   * offline, …). A failure that may pass (no answer, the server's own error) is asked once more.
   * `requireRun`: only with a run this app holds for the consultation (a scheduled job's): none → no token at all.
   * `memberTurn`: the turn was started by the member's own message — asked for an `act` token only, never with a run.
   */
  openTurnFor(companyId: string, opts: OpenTurnOptions): Promise<RecordTurnOpening>
  /** `openTurnFor` without the reason: null when there is no token. */
  openTurn(companyId: string, opts: OpenTurnOptions): Promise<RecordTurnAccess | null>
}

/** The token was refused as invalid (expired, revoked): records-ai answers 401 with this code. */
const TOKEN_INVALID = 'RECORD_TOKEN_INVALID'
export const RECORD_TOKEN_EXPIRED_MESSAGE = '記録の道具の期限が切れました。もう一度送ってください。'

/**
 * Ask once more when the first try failed in a way that may pass, and failed fast: a try that already
 * used most of its time limit is not doubled (the member waits for the turn to start).
 */
export async function onceMore<T>(attempt: () => Promise<T>, mayPass: (outcome: T | Error) => boolean, opts: { quickMs: number; delayMs?: number }): Promise<T> {
  const started = Date.now()
  let first: T | Error
  try { first = await attempt() } catch (error) { first = error instanceof Error ? error : new Error(String(error)) }
  if (!mayPass(first) || Date.now() - started > opts.quickMs) {
    if (first instanceof Error) throw first
    return first
  }
  if (opts.delayMs) await new Promise(resolve => setTimeout(resolve, opts.delayMs))
  return attempt()
}

/** Why a turn's tools could not be made from the error a read threw (`createRecordTools`). */
export function missingReasonOf(error: unknown): RecordToolsMissingReason {
  if (!(error instanceof RecordsApiError)) return 'unknown'
  if (error.code === 'OFFLINE') return 'offline'
  if (error.code === 'SERVER_ERROR') return 'server-error'
  // The turn's own new token refused at once (ended by a newer turn of the consultation, or past its life).
  if (error.code === TOKEN_INVALID) return 'try-again'
  if (error.code === 'RECORDS_DISABLED') return 'disabled'
  // A server without the AI's types route.
  if (error.code === 'HTTP_404') return 'old-server'
  return 'unknown'
}

/** The request as one text, keys sorted: what its idempotency key is made from. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical)
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical((v as Record<string, unknown>)[k])]))
  return v
}

/** The same request within a run → the same key (`acb-` + 40 hex of sha256). */
export function operationKeyOf(method: string, path: string, body: unknown): string {
  return `acb-${createHash('sha256').update(`${method} ${path}\n${JSON.stringify(canonical(body ?? null))}`).digest('hex').slice(0, 40)}`
}

/** Where to read back what a replayed operation made, as the first answer showed it. */
function replayReadPath(path: string, ref: { kind?: unknown; id?: unknown } | null): string | null {
  if (!ref || typeof ref.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(ref.id)) return null
  const id = encodeURIComponent(ref.id)
  if (ref.kind === 'outbound') return `/outbound/${id}`
  if (ref.kind === 'record') return `/item/${id}`
  if (ref.kind === 'approval') return `/approvals/${id}`
  if (ref.kind === 'drive-put') return `/google/drive/puts/${id}`
  const plugin = /^\/plugins\/([^/]+)\//.exec(path)
  if (ref.kind === 'plugin-operation' && plugin) return `/plugins/${plugin[1]}/operations/${id}`
  return null
}

export function createRecordsApi(deps: RecordsApiDeps): RecordsApi {
  const doFetch = deps.fetch ?? fetch
  const timeoutMs = deps.timeoutMs ?? 20_000
  const base = () => deps.baseUrl().replace(/\/+$/, '')
  const source: AccountSource = { serverUrl: deps.baseUrl, cookies: deps.cookies, userId: deps.userId, generation: deps.generation }

  async function request(url: string, init: RequestInit, signal?: AbortSignal, ownTimeoutMs?: number): Promise<{ status: number; body: { data?: unknown; error?: string; code?: string; [extra: string]: unknown } }> {
    const timeout = AbortSignal.timeout(ownTimeoutMs ?? timeoutMs)
    let res: Response
    try {
      res = await doFetch(url, { ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    } catch (error) {
      if (signal?.aborted) throw error
      deps.log?.warn(`[records] request failed: ${error instanceof Error ? error.name : 'unknown'}`)
      throw new RecordsApiError('OFFLINE', RECORDS_OFFLINE_MESSAGE)
    }
    let body: { data?: unknown; error?: string; code?: string; [extra: string]: unknown } = {}
    try { body = await res.json() as typeof body } catch { /* not JSON */ }
    return { status: res.status, body }
  }

  type Issued = { ok: true; token: string; tokenId: string; scope: 'read' | 'act'; memberTurn: boolean; expiresAtMs: number } | { ok: false; missing: RecordToolsMissingReason }

  /** POST …/me/record-tokens with the member's session. */
  async function issue(companyId: string, ask: Record<string, unknown>, pin: AccountPin): Promise<Issued> {
    const root = pin.server
    const cookies = pin.cookies
    if (!root || cookies.length === 0) return { ok: false, missing: 'signed-out' }
    let issued: { status: number; body: { data?: unknown; code?: string } }
    try {
      issued = await request(`${root}/api/companies/${encodeURIComponent(companyId)}/me/record-tokens`, {
        method: 'POST',
        headers: { Cookie: cookies.join('; '), 'Content-Type': 'application/json' },
        body: JSON.stringify(ask),
      })
    } catch {
      return { ok: false, missing: 'offline' }
    }
    const data = issued.body.data as { token?: string; tokenId?: string; scope?: 'read' | 'act'; memberTurn?: unknown; expiresAt?: unknown } | undefined
    if (issued.status === 201 && data?.token && data.tokenId) {
      // Unknown expiry (NaN) = never renewed.
      const expiresAtMs = typeof data.expiresAt === 'string' ? Date.parse(data.expiresAt) : NaN
      return { ok: true, token: data.token, tokenId: data.tokenId, scope: data.scope === 'act' ? 'act' : 'read', memberTurn: data.memberTurn === true, expiresAtMs }
    }
    if (issued.status === 401) return { ok: false, missing: 'signed-out' }
    if (issued.status === 429) return { ok: false, missing: 'too-many' }
    // The company map off for the company; a 404 without the code is a server without the route.
    if (issued.status === 404) return { ok: false, missing: issued.body.code === 'RECORDS_DISABLED' ? 'disabled' : 'old-server' }
    return { ok: false, missing: issued.status >= 500 ? 'server-error' : 'unknown' }
  }

  async function openTurnFor(companyId: string, opts: OpenTurnOptions): Promise<RecordTurnOpening> {
    // The sign-in this turn begins under: its token is asked, renewed and ended with it alone.
    const pin = pinAccount(source)
    const root = base()
    const run = deps.runOf?.(companyId, opts.conversationId) ?? null
    // A job's run without its run (taken away just now): never an ordinary token.
    if (opts.requireRun && !run) return { missing: 'no-run' }
    // A run has nobody present: never asked as a member's turn (the server drops it there too).
    const ask = { conversationId: opts.conversationId, agent: opts.agent, scope: opts.scope, ...(opts.memberTurn === true && !run && opts.scope === 'act' ? { memberTurn: true } : {}) }
    const first = await onceMore(() => issue(companyId, run ? { ...ask, run } : ask, pin),
      outcome => !(outcome instanceof Error) && !outcome.ok && (outcome.missing === 'offline' || outcome.missing === 'server-error'),
      { quickMs: timeoutMs / 2, delayMs: deps.retryDelayMs ?? 500 })
    if (!first.ok) return { missing: first.missing }
    // Answered after a sign-out or another sign-in: the token is the earlier sign-in's, used by nobody.
    if (!stillCurrent(source, pin)) {
      void request(`${root}/api/companies/${encodeURIComponent(companyId)}/me/record-tokens/${encodeURIComponent(first.tokenId)}`, {
        method: 'DELETE', headers: { Cookie: pin.cookies.join('; ') },
      }).catch(() => undefined)
      return { missing: 'signed-out' }
    }
    const conversationId = opts.conversationId
    let token = first.token
    let tokenId = first.tokenId
    let expiresAtMs = first.expiresAtMs
    let renewed = false
    const revoke = async (id: string) => {
      try {
        await request(`${root}/api/companies/${encodeURIComponent(companyId)}/me/record-tokens/${encodeURIComponent(id)}`, {
          method: 'DELETE', headers: { Cookie: pin.cookies.join('; ') },
        })
      } catch { /* it expires on its own */ }
    }
    let closed = false
    // An expired token is issued again once per turn (a turn longer than the token's life), only where the member is
    // present (`renewExpired`) and never for a run's token (it ends with its run). Only a token past its expiry (within
    // RENEW_SKEW_MS): one refused before it — ended because a newer turn of the consultation started — is never
    // renewed, which would end that newer turn's token in turn. The new one never carries the member's-turn mark, so
    // the AI's actions at the member's request stop for the rest of the turn (`memberTurn` reads false). Calls running
    // side by side (the AI's parallel tool calls) share the one renewal: each repeats itself with the new token.
    const renewable = opts.renewExpired === true && run === null
    let renewal: Promise<boolean> | null = null
    const renewedFrom = (used: string): Promise<boolean> => {
      // Another sign-in since the turn began (a sign-out, another account): the turn's token is never renewed.
      if (!renewable || closed || !stillCurrent(source, pin)) return Promise.resolve(false)
      if (token !== used) return Promise.resolve(true)
      if (renewal) return renewal.then(() => token !== used)
      if (!(Date.now() >= expiresAtMs - RENEW_SKEW_MS)) return Promise.resolve(false)
      renewal = issue(companyId, { conversationId: ask.conversationId, agent: ask.agent, scope: ask.scope }, pin).then(next => {
        if (!next.ok) return false
        // Closed meanwhile, or answered after another sign-in: never used.
        if (closed || !stillCurrent(source, pin)) { void revoke(next.tokenId); return false }
        token = next.token
        tokenId = next.tokenId
        expiresAtMs = next.expiresAtMs
        renewed = true
        return true
      })
      return renewal
    }
    const send = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body: unknown, signal?: AbortSignal, ownTimeoutMs?: number, used = token) => request(`${root}/api/records-ai${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${used}`,
        // The approval cards this app shows (a Skill asked to be shared: approvals.md "Skills asked to be shared").
        [APPROVAL_KINDS_HEADER]: APPROVAL_KIND_SKILL_SHARE,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(run && method !== 'GET' ? { 'Idempotency-Key': operationKeyOf(method, path, body) } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }, signal, ownTimeoutMs)
    return {
      access: {
        scope: first.scope,
        boundToRun: run !== null,
        get memberTurn() { return first.memberTurn && run === null && !renewed },
        async call(method, path, body, signal, opts) {
          if (closed) throw new RecordsApiError('TURN_ENDED', 'この会話のターンは終わりました。')
          // The turn began under a sign-in that is over (a sign-out, another account): nothing more goes out with it.
          if (!stillCurrent(source, pin)) throw new RecordsApiError('TURN_ENDED', 'ログインし直したため、この会話のターンは終わりました。')
          const ended = () => new RecordsApiError('TURN_ENDED', 'ログインし直したため、この会話のターンは終わりました。')
          if (method !== 'GET' && deps.beforeWrite) await deps.beforeWrite(conversationId).catch(() => undefined)
          // The sign-in may have changed while waiting (Codex review 2026-12-13 round 2 #5): checked again just before sending.
          if (closed || !stillCurrent(source, pin)) throw ended()
          const used = token
          let r = await send(method, path, body, signal, opts?.timeoutMs, used)
          if (r.status === 401 && r.body.code === TOKEN_INVALID && await renewedFrom(used)) {
            if (!stillCurrent(source, pin)) throw ended()
            r = await send(method, path, body, signal, opts?.timeoutMs)
          }
          // Done before with the same request: read back what it made instead of doing it again.
          const replay = r.status === 200 && (r.body.data as { replayed?: unknown } | undefined)?.replayed === true
            ? replayReadPath(path, (r.body.data as { ref?: { kind?: unknown; id?: unknown } | null }).ref ?? null) : null
          if (replay && !stillCurrent(source, pin)) throw ended()
          if (replay) r = await send('GET', replay, undefined, signal)
          if (run && (r.status < 200 || r.status >= 300)) {
            const code = typeof r.body.code === 'string' && /^[A-Z_]{1,60}$/.test(r.body.code) ? r.body.code : undefined
            try { deps.onRunRefused?.(companyId, conversationId, run, r.status, code) } catch { /* the tool's answer goes on */ }
          }
          if (r.status >= 500) throw new RecordsApiError('SERVER_ERROR', `サーバーでエラーが起きました（HTTP ${r.status}）。`)
          // The token's own refusal in the member's words (the code stays: a job's run stops on it).
          if (r.status === 401 && r.body.code === TOKEN_INVALID) throw new RecordsApiError(TOKEN_INVALID, RECORD_TOKEN_EXPIRED_MESSAGE)
          if (r.status < 200 || r.status >= 300) {
            const { error, code, ...details } = r.body
            throw new RecordsApiError(code || `HTTP_${r.status}`, error || `HTTP ${r.status}`, details)
          }
          // An answer that came back under another sign-in is not handed to this turn.
          if (!stillCurrent(source, pin)) throw ended()
          return r.body.data
        },
        async close() {
          if (closed) return
          closed = true
          await revoke(tokenId)
        },
      },
    }
  }

  return {
    openTurnFor,
    async openTurn(companyId, opts) {
      const opened = await openTurnFor(companyId, opts)
      return 'access' in opened ? opened.access : null
    },
  }
}
