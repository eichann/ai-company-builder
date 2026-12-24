/**
 * The Slack client (stage 3 A2, `.claude/rules/slack-connector.md`): the ONE
 * place in the server that talks to Slack — the OAuth endpoints for a
 * member's 「Slack で許可」 (services/slack-connector.ts), the Web API on a
 * member's behalf with their own user token (`userCall`: reading their DMs and
 * mentions, replying), the company bot's calls (`botCall`: notice DMs) and the
 * check of an event's signature (`checkSignature`).
 *
 * Every call re-checks every switch, so each stop works from the next call:
 * the operator's stop file (`slack` or `*`), the company's app present and on,
 * the vault on, the caller still a member, the member's grant active, the
 * scope granted. The client secret, signing secret, bot token and a member's
 * token come out of the vault just before they are used; none is returned,
 * logged, stored in plain text or put in an error. Slack's error bodies are
 * not passed on (only its short `error` code).
 *
 * Tokens: the company's app has token rotation off (the admin's guide says
 * so), so a member's user token (`xoxp-`) does not expire: it is what the
 * grant vault keeps in the refresh token's place. An answer with a
 * `refresh_token` (rotation on) is refused at the exchange; rotation support
 * is a later change of this file only.
 *
 * No retries here: a write (`chat.postMessage`) is never re-sent blindly — a
 * connection lost after sending is `unknown`; callers decide for reads.
 *
 * **What a member's token may call is decided by the method** (`USER_METHODS`, 2026-12-03, Codex design review): the
 * caller names the scope it relies on, and it must be one the method's own entry lists — the token carries every
 * scope the member granted, so a `search.messages` labelled `users:read` would otherwise pass. A method not listed is
 * refused (`bad-method`), nothing sent. `search.messages` is used for **one search only**: the member's own messages
 * after a date (`ownSearchProblem`): its feature `own_history` granted and not turned off, the query exactly
 * `from:<@that grant's Slack user> after:YYYY-MM-DD` within 92 days, and only `query`, `sort`, `sort_dir`, `count`,
 * `page` within their bounds; paced for the whole workspace and per member (`SEARCH_LIMITS`), Slack's own 429
 * honoured in full (`retryAfterSeconds`).
 */
import type { CompanyDataSource } from '../ports/company-data'
import type { ConnectorGrantRow } from '../ports/connectors'
import type { Clock } from '../ports/clock'
import type { HmacSigner, SlackDataSource } from '../ports/slack'
import { openedNow, VAULT_UNAVAILABLE } from '../ports/secret-cipher'
import type { UpstreamClient, UpstreamFailure } from '../ports/upstream'
import { grantSealContext, slackAppSealContext, type BrokerVault } from './broker-vault'
import { formWithSecrets, isPracticeKeyOf, secretNotYetSealed, withSecretHeader, type OpenedSecret } from '../ports/opened-secret'
import type { SendFailureKind } from '../../shared/core/send-outcome'
import { SLACK_FEATURES, SLACK_HOST, type SlackFeature } from '../../shared/core/slack'
import { readLimited } from '../lib/read-limited'

export { isSlackFeature, SLACK_FEATURES, SLACK_HOST, type SlackFeature } from '../../shared/core/slack'
export const SLACK_AUTHORIZE_PATH = '/oauth/v2/authorize'

/** The user scopes each member feature needs (always with the identity scopes). */
export const SLACK_IDENTITY_SCOPES = ['users:read', 'users:read.email'] as const
export const SLACK_FEATURE_SCOPES: Record<SlackFeature, readonly string[]> = {
  /** 自分あての DM とメンションを読む (channels are read, never kept). */
  read: ['im:history', 'mpim:history', 'channels:history', 'groups:history'],
  /** 返事を送る (as the member). */
  reply: ['chat:write'],
  /** 大事な知らせを Slack の DM で受け取る: sent by the company's bot, so nothing beyond who the member is. */
  notices: [],
  /** 自分が送ったメッセージを探す（書き方のため）: used for the member's own messages only (`ownSearchProblem`). */
  own_history: ['search:read'],
}

/**
 * What a member's token may call, and which granted scope each method may rely on (the caller's `scope` must be one
 * of them). Anything not here is never sent with a member's token.
 */
const USER_METHODS: Record<string, readonly string[]> = {
  'conversations.history': SLACK_FEATURE_SCOPES.read,
  'conversations.replies': SLACK_FEATURE_SCOPES.read,
  'chat.postMessage': SLACK_FEATURE_SCOPES.reply,
  'users.info': ['users:read'],
  // Who has a colleague's company address (a first message to them): https://docs.slack.dev/reference/methods/users.lookupByEmail
  'users.lookupByEmail': ['users:read.email'],
  'search.messages': SLACK_FEATURE_SCOPES.own_history,
}

/** How far back the one search may look (3 months and a little: the clock's day boundary). */
export const SLACK_OWN_SEARCH_DAYS = 92
/** The pages of one making: ≤ 20 of 100. */
export const SLACK_OWN_SEARCH_PAGES = 20
/**
 * The pace of the one search (Slack's `search.messages` is Tier 2, about 20 a minute per app and workspace): at most
 * 12 a minute for the whole workspace (the inbox never searches), and 40 a day per member (two makings).
 */
export const SEARCH_LIMITS = { perWorkspaceMinute: 12, perMemberDay: 40 } as const
const SEARCH_PARAMS = new Set(['query', 'sort', 'sort_dir', 'count', 'page'])
const OWN_QUERY = /^from:<@([UW][A-Z0-9]{2,30})> after:(\d{4}-\d{2}-\d{2})$/
const DAY_MS = 24 * 60 * 60 * 1000

/** Why a `search.messages` is not the one allowed search (null: it is). `me`: the grant's own Slack user. */
export function ownSearchProblem(params: Record<string, string>, me: string | null, nowMs: number): string | null {
  for (const k of Object.keys(params)) if (!SEARCH_PARAMS.has(k)) return 'param'
  const m = OWN_QUERY.exec(params.query ?? '')
  if (!m || !me || m[1] !== me) return 'query'
  const day = Date.parse(`${m[2]}T00:00:00Z`)
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== m[2]) return 'query'
  // UTC on purpose, as the query is built (slack-writing.ts `historyPage`): a bound on the search window, shown to no one.
  const today = Date.parse(`${new Date(nowMs).toISOString().slice(0, 10)}T00:00:00Z`)
  if (day < today - SLACK_OWN_SEARCH_DAYS * DAY_MS || day > today) return 'date'
  if (params.sort !== 'timestamp' || params.sort_dir !== 'desc') return 'sort'
  if (!/^(?:[1-9]|[1-9]\d|100)$/.test(params.count ?? '')) return 'count'
  const page = Number(params.page)
  if (!/^[1-9]\d?$/.test(params.page ?? '') || page > SLACK_OWN_SEARCH_PAGES) return 'page'
  return null
}
const ALLOWED_SCOPES = new Set<string>([...SLACK_IDENTITY_SCOPES, ...Object.values(SLACK_FEATURE_SCOPES).flat()])

export function slackScopesFor(features: readonly SlackFeature[]): string[] {
  return [...new Set([...SLACK_IDENTITY_SCOPES, ...features.flatMap(f => SLACK_FEATURE_SCOPES[f])])]
}
/** Slack's report (comma- or space-separated) → the allowed scopes only. */
export function normalizeSlackScopes(granted: string): string[] {
  return [...new Set(granted.split(/[\s,]+/).filter(s => ALLOWED_SCOPES.has(s)))].sort()
}
/** A feature counts only when all its scopes (and the identity scopes) are granted. */
export function slackFeaturesOf(scopes: readonly string[]): SlackFeature[] {
  const has = (s: string) => scopes.includes(s)
  if (!SLACK_IDENTITY_SCOPES.every(has)) return []
  return SLACK_FEATURES.filter(f => SLACK_FEATURE_SCOPES[f].every(has))
}

const HEADERS_TIMEOUT_MS = 30_000
const MAX_ANSWER_BYTES = 4 * 1024 * 1024
/** Slack's own rule: a request older (or newer) than 5 minutes is refused (replay). */
export const SLACK_SIGNATURE_WINDOW_SECONDS = 5 * 60
const BEFORE_SENDING: readonly UpstreamFailure[] = ['private-address', 'dns', 'tls', 'practice-real-secret']

export type SlackStopReason =
  | 'operator-stopped' | 'not-configured' | 'off' | 'vault-off' | typeof VAULT_UNAVAILABLE | 'not-member'
  | 'no-grant' | 'grant-revoked' | 'grant-stopped' | 'scope-not-granted' | 'feature-off' | 'no-bot' | 'bad-method' | 'bad-search' | 'call-not-allowed'

export type SlackResult =
  | { ok: true; json: Record<string, unknown> }
  | {
    ok: false
    /**
     * not-sent: nothing left ACB; refused: Slack answered `ok: false` or a 4xx
     * (`slackError`); rate-limited / server-error: 429 / 5xx; unknown: a write
     * whose answer was lost or was not Slack's own — it may have been applied (never re-send blindly).
     */
    kind: SendFailureKind
    reason: SlackStopReason | UpstreamFailure | 'answer-too-large' | 'unreadable-answer' | 'refused' | 'rate-limited' | 'server-error'
    status?: number
    /** Slack's short error code (`channel_not_found`, `invalid_auth`), never more. */
    slackError?: string
    /** A 429 (Slack's, or the search's own pace before sending): how long to wait, in seconds, never shortened. */
    retryAfterSeconds?: number
  }

export interface SlackCallRequest {
  /** A Web API method (`conversations.replies`, `chat.postMessage`). */
  method: string
  params: Record<string, string>
  /** A read (retry-safe) or a write (never re-sent). */
  write: boolean
  /** A short name for the record; never content. */
  operation: string
  /**
   * A write's last check, asked right before it leaves (after the token is opened, nothing awaited in between); false →
   * nothing is sent (`not-sent`, `call-not-allowed`). outbound-mail.md "A send left half-done", approved-content.ts.
   */
  beforeSend?: () => boolean
}

export interface SlackClientDeps {
  companyData: CompanyDataSource
  slackData: SlackDataSource
  brokerVault: BrokerVault
  upstream: UpstreamClient
  hmac: HmacSigner
  clock: Clock
  isMember(companyId: string, userId: string): boolean
  /** The operator's stop file names `slack` or `*` (read on every call). */
  operatorStopped(): Promise<boolean>
  /** One AI-action-log line per call (operation name, status; never content). */
  record(companyId: string, userId: string | null, e: { operation: string; host: string; status: number | null; ok: boolean }): void
  /** Where the browser signs in (https://slack.com, or the practice Slack's origin). */
  authorizeOrigin: string
  /**
   * The practice Slack is on (staging, `ACB_FAKE_SLACK_URL`): a client secret
   * that is not a practice value is never sent (also one saved before the
   * redirect was on). Tokens are checked by the practice upstream itself.
   */
  practiceSlack?: boolean
}

/** A signature as checked: Slack's own, not (or nothing to check it against), or not checkable now (the vault). */
export type SlackSignatureCheck = 'signed' | 'not-signed' | typeof VAULT_UNAVAILABLE

const METHOD_RE = /^[a-z]+(\.[a-zA-Z]+)+$/
const SLACK_ID_RE = /^[A-Z0-9]{2,32}$/
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function slackErrorOf(json: unknown): string | undefined {
  const e = isObj(json) ? json.error : undefined
  return typeof e === 'string' && /^[a-z_]{1,60}$/.test(e) ? e : undefined
}

export function createSlackClient(deps: SlackClientDeps) {
  const appOf = (companyId: string) => deps.slackData.forCompany(companyId)
  /** The one search's pace (memory only): per workspace the last minute's calls and Slack's own wait; per member a day's. */
  const searchesOf = new Map<string, number[]>()
  const searchBlockedUntil = new Map<string, number>()
  const memberSearches = new Map<string, number[]>()

  /** Seconds to wait before this search may go (null: now), counted as sent when it may. */
  function searchPace(teamId: string, companyId: string, userId: string): number | null {
    const now = deps.clock.nowMs()
    const blocked = searchBlockedUntil.get(teamId) ?? 0
    if (blocked > now) return Math.ceil((blocked - now) / 1000)
    const recent = (searchesOf.get(teamId) ?? []).filter(t => now - t < 60_000)
    if (recent.length >= SEARCH_LIMITS.perWorkspaceMinute) return Math.max(1, Math.ceil((recent[0] + 60_000 - now) / 1000))
    const memberKey = `${companyId}\n${userId}`
    const day = (memberSearches.get(memberKey) ?? []).filter(t => now - t < DAY_MS)
    if (day.length >= SEARCH_LIMITS.perMemberDay) return Math.max(1, Math.ceil((day[0] + DAY_MS - now) / 1000))
    searchesOf.set(teamId, [...recent, now])
    memberSearches.set(memberKey, [...day, now])
    return null
  }

  async function openAppSecret(companyId: string, which: 'client-secret' | 'bot-token'): Promise<OpenedSecret | null> {
    if (!deps.brokerVault.status().enabled) return null
    const sealed = appOf(companyId).secret(which)
    return sealed ? deps.brokerVault.openConnector(slackAppSealContext(companyId, which), sealed) : null
  }

  /** The app's signing secret, as text: it never leaves the server (it checks Slack's signatures). */
  async function openSigningSecret(companyId: string): Promise<string | null> {
    if (!deps.brokerVault.status().enabled) return null
    const sealed = appOf(companyId).secret('signing-secret')
    return sealed ? deps.brokerVault.openSigningKey({ purpose: 'acb-slack-app', companyId, id: 'signing-secret' }, sealed) : null
  }

  /** POST a form to a Web API method (with a bearer token or none). Nothing logged. */
  async function post(method: string, form: Record<string, string>, token: OpenedSecret | null, formSecrets: Record<string, OpenedSecret> = {}):
  Promise<{ status: number; json: unknown; retryAfter?: string } | { failure: UpstreamFailure | 'answer-too-large' }> {
    const { body, secrets: inForm } = formWithSecrets(form, formSecrets)
    const plain: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded', 'content-length': String(body.byteLength), accept: 'application/json', 'accept-encoding': 'identity',
    }
    const { headers, secrets } = token ? withSecretHeader(plain, 'authorization', token, 'Bearer {key}', inForm) : { headers: plain, secrets: inForm }
    const sent = await deps.upstream.send({
      host: SLACK_HOST, method: 'POST', path: `/api/${method}`, headers, secrets,
      body: (async function* () { yield body })(),
      allowPrivateHosts: [], signal: new AbortController().signal, headersTimeoutMs: HEADERS_TIMEOUT_MS,
    })
    if (!sent.ok) return { failure: sent.reason }
    const bytes = await readLimited(sent.response.body, MAX_ANSWER_BYTES).catch(() => null)
    if (!bytes) return { failure: 'answer-too-large' }
    let json: unknown = null
    try { json = bytes.byteLength ? JSON.parse(new TextDecoder().decode(bytes)) as unknown : null } catch { json = null }
    const retryAfter = sent.response.headers.find(([n]) => n.toLowerCase() === 'retry-after')?.[1]
    return { status: sent.response.status, json, ...(retryAfter ? { retryAfter } : {}) }
  }

  /** The switches that apply to every call of the company, in order; null when all are on. */
  async function appSwitchesOff(companyId: string): Promise<SlackStopReason | null> {
    if (await deps.operatorStopped()) return 'operator-stopped'
    const app = appOf(companyId).app()
    if (!app) return 'not-configured'
    if (!app.enabled) return 'off'
    if (!deps.brokerVault.status().enabled) return 'vault-off'
    return null
  }

  function grantStop(grant: ConnectorGrantRow | null): SlackStopReason | null {
    if (!grant) return 'no-grant'
    if (grant.status === 'revoked') return 'grant-revoked'
    if (grant.status === 'stopped') return 'grant-stopped'
    return null
  }

  /** One sent call → the result, recorded once. */
  async function call(companyId: string, logUser: string | null, token: OpenedSecret, req: SlackCallRequest): Promise<SlackResult> {
    const answer = await post(req.method, req.params, token)
    if ('failure' in answer) {
      deps.record(companyId, logUser, { operation: req.operation, host: SLACK_HOST, status: null, ok: false })
      const before = (BEFORE_SENDING as readonly string[]).includes(answer.failure)
      return { ok: false, kind: before || !req.write ? 'not-sent' : 'unknown', reason: answer.failure }
    }
    const good = answer.status === 200 && isObj(answer.json) && answer.json.ok === true
    deps.record(companyId, logUser, { operation: req.operation, host: SLACK_HOST, status: answer.status, ok: good })
    if (good) return { ok: true, json: answer.json as Record<string, unknown> }
    // A write answered 2xx with something that is not Slack's own answer (no `ok`: a proxy's page, a cut body) may have
    // been done: it is `unknown`, never a refusal the person could press past and post again.
    if (req.write && answer.status >= 200 && answer.status < 300 && !(isObj(answer.json) && typeof answer.json.ok === 'boolean')) {
      return { ok: false, kind: 'unknown', reason: 'unreadable-answer', status: answer.status }
    }
    const slackError = slackErrorOf(answer.json)
    const extra = { status: answer.status, ...(slackError ? { slackError } : {}) }
    if (answer.status === 429) {
      const after = Number(answer.retryAfter)
      return { ok: false, kind: 'rate-limited', reason: 'rate-limited', ...extra, retryAfterSeconds: Number.isFinite(after) && after > 0 ? Math.ceil(after) : 60 }
    }
    if (answer.status >= 500) return { ok: false, kind: 'server-error', reason: 'server-error', ...extra }
    return { ok: false, kind: 'refused', reason: 'refused', ...extra }
  }

  return {
    /** The URL the member's browser opens (Slack's sign-in). */
    authorizeUrl(params: Record<string, string>): string {
      return `${deps.authorizeOrigin}${SLACK_AUTHORIZE_PATH}?${new URLSearchParams(params).toString()}`
    },

    /**
     * Exchanges an authorization code for the member's user token. With token
     * rotation on (a `refresh_token`), it is refused. The workspace is checked
     * by `identify` (so a refusal there revokes the token). Nothing logged.
     */
    async exchangeCode(companyId: string, code: string, redirectUri: string):
    Promise<{ ok: true; tokens: { accessToken: OpenedSecret; refreshToken: OpenedSecret; scopes: string } } | { ok: false; reason: string }> {
      const off = await appSwitchesOff(companyId)
      if (off) return { ok: false, reason: off }
      const app = appOf(companyId).app()!
      const opened = await openedNow(openAppSecret(companyId, 'client-secret'))
      if ('stop' in opened) return { ok: false, reason: opened.stop }
      const secret = opened.value
      if (!secret) return { ok: false, reason: 'not-configured' }
      if (deps.practiceSlack && !isPracticeKeyOf('slack', secret)) return { ok: false, reason: 'practice-real-secret' }
      const answer = await post('oauth.v2.access', { code, client_id: app.clientId, redirect_uri: redirectUri }, null, { client_secret: secret })
      if ('failure' in answer) return { ok: false, reason: answer.failure }
      const j = answer.json
      if (answer.status !== 200 || !isObj(j) || j.ok !== true) return { ok: false, reason: slackErrorOf(j) ?? `status-${answer.status}` }
      const user = isObj(j.authed_user) ? j.authed_user : null
      if (!user || typeof user.access_token !== 'string' || !user.access_token) return { ok: false, reason: 'no-user-token' }
      if (typeof user.refresh_token === 'string') return { ok: false, reason: 'token-rotation-on' }
      const token = secretNotYetSealed(user.access_token)
      return { ok: true, tokens: { accessToken: token, refreshToken: token, scopes: typeof user.scope === 'string' ? user.scope : '' } }
    },

    /** Which Slack account a user token belongs to: its workspace, its user and that user's address. */
    async identify(accessToken: OpenedSecret): Promise<{ teamId: string; slackUserId: string; email: string | null } | null> {
      const who = await post('auth.test', {}, accessToken)
      if ('failure' in who || !isObj(who.json) || who.json.ok !== true) return null
      const teamId = who.json.team_id
      const slackUserId = who.json.user_id
      if (typeof teamId !== 'string' || typeof slackUserId !== 'string' || !SLACK_ID_RE.test(slackUserId)) return null
      const info = await post('users.info', { user: slackUserId }, accessToken)
      if ('failure' in info || !isObj(info.json) || info.json.ok !== true || !isObj(info.json.user)) return { teamId, slackUserId, email: null }
      const profile = isObj(info.json.user.profile) ? info.json.user.profile : {}
      return { teamId, slackUserId, email: typeof profile.email === 'string' ? profile.email : null }
    },

    /** Revokes a token at Slack (best effort: false when it could not be confirmed). */
    async revoke(token: OpenedSecret): Promise<boolean> {
      const answer = await post('auth.revoke', {}, token)
      return !('failure' in answer) && isObj(answer.json) && answer.json.ok === true
    },

    /**
     * One Web API call with the member's own user token. Every switch, the
     * grant and the scope first; then the call.
     */
    async userCall(companyId: string, userId: string, req: SlackCallRequest & { scope: string }): Promise<SlackResult> {
      const notSent = (reason: SlackStopReason): SlackResult => ({ ok: false, kind: 'not-sent', reason })
      if (!METHOD_RE.test(req.method)) return notSent('bad-method')
      // The method decides which scope it may use: never the caller's label alone.
      const allowed = Object.prototype.hasOwnProperty.call(USER_METHODS, req.method) ? USER_METHODS[req.method] : null
      if (!allowed || !allowed.includes(req.scope)) return notSent('bad-method')
      const off = await appSwitchesOff(companyId)
      if (off) return notSent(off)
      if (!deps.isMember(companyId, userId)) return notSent('not-member')
      const connectors = deps.companyData.forCompany(companyId).connectors
      const grant = connectors.grant('slack', userId)
      const stop = grantStop(grant)
      if (stop) return notSent(stop)
      if (!grant!.scopes.includes(req.scope)) return notSent('scope-not-granted')
      const search = req.method === 'search.messages'
      if (search) {
        if (!slackFeaturesOf(grant!.scopes).includes('own_history')) return notSent('scope-not-granted')
        if (grant!.featuresOff.includes('own_history')) return notSent('feature-off')
        if (req.write || ownSearchProblem(req.params, appOf(companyId).slackUserOfEmail(grant!.accountEmail), deps.clock.nowMs()) !== null) return notSent('bad-search')
      }
      const stored = connectors.refreshToken('slack', userId)
      if (!stored || stored.grantId !== grant!.grantId) return notSent('grant-revoked')
      if (search) {
        const teamId = appOf(companyId).app()!.teamId
        const wait = searchPace(teamId, companyId, userId)
        if (wait !== null) return { ok: false, kind: 'rate-limited', reason: 'rate-limited', retryAfterSeconds: wait }
        const opened = await openedNow(deps.brokerVault.openConnector(grantSealContext('slack', companyId, stored.grantId), stored.sealed))
        if ('stop' in opened) return notSent(opened.stop)
        const result = await call(companyId, userId, opened.value, req)
        // Slack's own wait holds for every member of the workspace.
        // The longest wait asked holds: a shorter one answered to another member never ends it early.
        if (!result.ok && result.retryAfterSeconds) searchBlockedUntil.set(teamId, Math.max(searchBlockedUntil.get(teamId) ?? 0, deps.clock.nowMs() + result.retryAfterSeconds * 1000))
        connectors.touchGrant('slack', userId, deps.clock.now())
        return result
      }
      const opened = await openedNow(deps.brokerVault.openConnector(grantSealContext('slack', companyId, stored.grantId), stored.sealed))
      if ('stop' in opened) return notSent(opened.stop)
      if (req.beforeSend && !req.beforeSend()) return notSent('call-not-allowed')
      const result = await call(companyId, userId, opened.value, req)
      connectors.touchGrant('slack', userId, deps.clock.now())
      return result
    },

    /** One Web API call as the company's bot (notice DMs). `logUser`: whom it is for, in the record. */
    async botCall(companyId: string, logUser: string | null, req: SlackCallRequest): Promise<SlackResult> {
      if (!METHOD_RE.test(req.method)) return { ok: false, kind: 'not-sent', reason: 'bad-method' }
      const off = await appSwitchesOff(companyId)
      if (off) return { ok: false, kind: 'not-sent', reason: off }
      const opened = await openedNow(openAppSecret(companyId, 'bot-token'))
      if ('stop' in opened) return { ok: false, kind: 'not-sent', reason: opened.stop }
      if (!opened.value) return { ok: false, kind: 'not-sent', reason: 'no-bot' }
      return call(companyId, logUser, opened.value, req)
    },

    /**
     * Slack's request signature (`v0=` HMAC-SHA256 of `v0:<timestamp>:<body>`
     * with the company's signing secret), within 5 minutes of now. `not-signed`
     * when the company has no app; `vault-unavailable` when its secret cannot be
     * opened now, which says nothing of the signature.
     */
    async checkSignature(companyId: string, timestamp: string | undefined, signature: string | undefined, rawBody: string): Promise<SlackSignatureCheck> {
      if (!timestamp || !signature || !/^\d{1,12}$/.test(timestamp) || !/^v0=[0-9a-f]{64}$/.test(signature)) return 'not-signed'
      if (Math.abs(deps.clock.nowMs() / 1000 - Number(timestamp)) > SLACK_SIGNATURE_WINDOW_SECONDS) return 'not-signed'
      if (!deps.brokerVault.status().enabled && appOf(companyId).secret('signing-secret')) return VAULT_UNAVAILABLE
      const opened = await openedNow(openSigningSecret(companyId)).catch(() => null)
      if (!opened) return 'not-signed'
      if ('stop' in opened) return opened.stop
      const secret = opened.value
      if (!secret) return 'not-signed'
      return deps.hmac.same(`v0=${deps.hmac.sha256Hex(secret, `v0:${timestamp}:${rawBody}`)}`, signature) ? 'signed' : 'not-signed'
    },
  }
}

export type SlackClient = ReturnType<typeof createSlackClient>
