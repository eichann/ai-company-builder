// これを外すと起きる事故：確かめた値と実際に送る中身がずれて、許していない書き込みが Google に届く（#1279）
/**
 * The Google client (milestone 4 G3, `.claude/rules/google-connector.md`):
 * the ONE place in the server that talks to Google — the OAuth token,
 * revoke and userinfo endpoints for the connection (services/google-connector.ts)
 * and every API call made on a member's behalf (`request`: Calendar, Meet and
 * Drive for the minutes, Gmail for mail, Sheets for the relay — google-relay.ts).
 *
 * Every call re-checks every switch, so each stop works from the next call:
 * the operator's stop file (`<PLUGINS_DIR>/stopped` naming `google` or `*`),
 * the company's client present and on, the vault on, the caller still a
 * member, the member's grant active (an admin's stop, 「すべての鍵を止める」
 * and the member's own 「許可をやめる」 all end it), the scope granted, and the
 * scope's feature not turned off by the member (`features_off`; for 受信を読む, the member's
 * own switch within the company's: shared/core/work-switches.ts).
 *
 * Secrets: the client secret and the refresh token come out of the vault
 * just before they are sent; the access token lives only in this module's
 * memory, at most until Google's expiry and never more than 1 hour. None of
 * them is returned, logged, stored or put in an error. Google's error bodies
 * are not passed on (only its short reason code).
 *
 * Gmail (owner decision 2026-11-05): before anything else, a Gmail call must be one ACB makes
 * (`gmailCallAllowed`): reads with `gmail.readonly`, a send with `gmail.send`, and with
 * `gmail.modify` only one message's INBOX label off or back on — never a thread, trash, delete, a
 * draft or a read.
 *
 * Retries: reads (GET) after a 429, a 5xx or a failure before sending — wait
 * (Retry-After, else 1 s, 2 s), at most 2 retries. Writes (Gmail send) are
 * never retried here; a connection lost after sending is `unknown`.
 *
 * Staging (`practiceGoogle`): every Google host goes to the fake Google
 * (adapters/upstream-practice.ts); a client secret or token that is not a
 * practice value is never sent (`practice-real-secret`).
 */
import type { SendFailureKind } from '../../shared/core/send-outcome'
import { checkUpstreamPath } from '../../shared/core/upstream-path'
import { GOOGLE_API_HOSTS, GOOGLE_AUTHORIZE_PATH, GOOGLE_SCOPE, calendarCallAllowed, docsCallAllowed, driveMetadataCallAllowed, gmailCallAllowed, googleCallFeature, googleCompanyFeatureOn, isPracticeGoogleSecret, type GoogleApi, type GoogleFeature } from '../../shared/core/google'
import { isDriveId, isDrivePickerTokenScope } from '../../shared/core/google-drive'
import type { CompanyDataSource } from '../ports/company-data'
import type { ConnectorGrantRow, ConnectorRepository } from '../ports/connectors'
import type { Clock } from '../ports/clock'
import { openedNow, type VAULT_UNAVAILABLE } from '../ports/secret-cipher'
import type { UpstreamClient, UpstreamFailure, UpstreamResponse } from '../ports/upstream'
import { googleClientSealContext, grantSealContext, type BrokerVault } from './broker-vault'
import { formWithSecrets, isPracticeKeyOf, secretNotYetSealed, withSecretHeader, type OpenedSecret } from '../ports/opened-secret'
import { logError, logId, logCode } from '../lib/error-log'
import { readLimited } from '../lib/read-limited'

const HEADERS_TIMEOUT_MS = 30_000
/** The rest of an answer read whole must arrive within this after its headers; then the connection is closed. */
export const ANSWER_TIMEOUT_MS = 60_000
/** A video range's whole answer (headers and body) must arrive within this; then the call is aborted. */
const MEDIA_DEADLINE_MS = 120_000
/** An error answer of a media call is read only this far (for Google's short reason). */
const MEDIA_ERROR_BYTES = 64 * 1024
const MAX_READ_RETRIES = 2
const RETRY_AFTER_CAP_MS = 10_000
/**
 * Google answers its short-term usage limits as 403 with these reasons as well as 429 (Drive's, Gmail's and Calendar's
 * "Resolve errors": back off and try again). Only these: `dailyLimitExceeded` (a day's quota), Calendar's `quotaExceeded`
 * and `sharingRateLimitExceeded` are not helped by a retry within seconds, and every other 403 is a refusal.
 */
const GOOGLE_RATE_LIMIT_REASONS: readonly string[] = ['userRateLimitExceeded', 'rateLimitExceeded']

/** Google asks to slow down: 429, or a 403 whose reason is a short-term usage limit (never another 403). */
function isRateLimited(status: number, googleReason: string | undefined): boolean {
  return status === 429 || (status === 403 && googleReason !== undefined && GOOGLE_RATE_LIMIT_REASONS.includes(googleReason))
}
/** Drive's export limit is 10 MB; a little room for JSON around it. */
const MAX_ANSWER_BYTES = 12 * 1024 * 1024
/** An access token is kept at most this long (and never past Google's expiry minus a minute). */
const ACCESS_TOKEN_MAX_MS = 60 * 60 * 1000
const ACCESS_TOKEN_MARGIN_MS = 60 * 1000
/** Failures of the way out that certainly happen before the request leaves. */
const BEFORE_SENDING: readonly UpstreamFailure[] = ['private-address', 'dns', 'tls', 'practice-real-secret']

/** Why a call was refused before anything left ACB. */
export type GoogleStopReason =
  | 'operator-stopped' | 'not-configured' | 'off' | 'vault-off' | typeof VAULT_UNAVAILABLE | 'not-member'
  | 'no-grant' | 'grant-revoked' | 'grant-stopped' | 'scope-not-granted'
  /** The member turned this feature off (`features_off`; 受信を読む: their own switch is off). */
  | 'feature-off'
  | 'practice-real-secret' | 'bad-path' | 'token-refused' | 'token-unavailable'
  /** Google answered the Picker's token with more than `drive.file`: it is not handed out. */
  | 'picker-scope-too-wide'
  /**
   * A Gmail call ACB never makes (shared/core/google.ts `gmailCallAllowed`): anything with
   * `gmail.modify` but the INBOX label on a thread or message, and any Gmail write but a send;
   * with `drive.metadata.readonly`, anything but one file's owner lookup (`driveMetadataCallAllowed`);
   * with `documents`, anything but the relay's two Docs calls, and any Docs write under another scope
   * (`docsCallAllowed`); a shared scope whose call names no feature that holds it (`googleCallFeature`).
   */
  | 'call-not-allowed'
  /** A video's bytes (`streamMedia`): the member's grant is no longer the one the caller checked (a re-consent, another account). */
  | 'grant-changed'

export interface GoogleRequest {
  api: Exclude<GoogleApi, 'oauth' | 'userinfo'>
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** Google's path (`/calendar/v3/calendars/primary/events`), without the query. */
  path: string
  query?: Record<string, string | string[]>
  /** JSON body (writes). */
  body?: unknown
  /** A body that is not JSON (Drive's multipart upload): sent as is with this content type. */
  rawBody?: { contentType: string; bytes: Uint8Array }
  /** The answer is a file (Drive `alt=media`): `bytes` is set and nothing is decoded. */
  binary?: boolean
  /** The scope this call needs; the call is refused unless the member granted it. */
  scope: string
  /**
   * The feature this call is made for, when its scope is shared by two (`drive.metadata.readonly`:
   * the relay's owner lookup of a sheet or of a Doc). Its switches decide the call; a shared scope
   * without it, or a feature that does not hold the scope, is refused (`call-not-allowed`).
   */
  feature?: GoogleFeature
  /** A short name for the record (`calendar.events.list`, `gmail.send`); never content. */
  operation: string
  /**
   * The caller files the call's AI-action-log line itself (the relay, google-relay.ts: one line
   * per relayed call with its conversation, refusals included), so this client adds none.
   */
  recordedByCaller?: boolean
  /**
   * The caller's last check, right before the call leaves (after every switch and the access token, nothing awaited
   * in between): false → not sent (`call-not-allowed`). A Drive put inside an execution run fences the run here
   * (google-drive.md), so a stop or a re-claim during the token's refresh still stops the upload.
   */
  beforeSend?: () => boolean
  /**
   * The caller's end (optional; absent = as before): aborting it aborts the call — its headers and its body — and no retry
   * follows (`not-sent` `aborted`). The streaming route's metadata read uses it, so a body that stalls never holds a slot.
   */
  signal?: AbortSignal
}

export type GoogleResult =
  | {
    ok: true
    status: number
    /** The answer as JSON (null when empty or not JSON). */
    json: unknown
    /** The answer as text when it is not JSON (Drive export). */
    text: string | null
    /** The answer's bytes, only for a `binary` request. */
    bytes?: Uint8Array
  }
  | {
    ok: false
    /**
     * not-sent: nothing left ACB (a switch is off, no grant, …);
     * refused: Google answered 4xx (`status`, `googleReason`);
     * rate-limited / server-error: 429 (or a 403 usage limit, `GOOGLE_RATE_LIMIT_REASONS`) / 5xx after the retries a read gets;
     * unknown: a write whose answer was lost — it may have been applied (never re-send blindly).
     */
    kind: SendFailureKind
    reason: GoogleStopReason | UpstreamFailure | 'answer-too-large' | 'refused' | 'rate-limited' | 'server-error'
    status?: number
    /** Google's short error code (`insufficientPermissions`, `notFound`, `PERMISSION_DENIED`), never its message. */
    googleReason?: string
  }

/**
 * One range of a picked Drive video's bytes (`streamMedia`, google-drive.md "Streaming a picked video"): `files.get` with
 * `alt=media` and a `Range` header, the answer streamed, never buffered.
 */
export interface GoogleMediaRequest {
  /** A Drive id (the caller checked its shape and the member's view pick). */
  fileId: string
  /** The first and the last byte asked (inclusive); the caller keeps `end - start + 1` within its per-answer ceiling. */
  start: number
  end: number
  /** The grant the caller's check saw: another grant now (a re-consent, another Google account) → not sent. */
  grantId: string
  /** The viewer's request: aborting it aborts the call to Google (headers or body). */
  signal: AbortSignal
  /** A short name for the caller's record (`drive.view.media`); this client files no line for it. */
  operation: string
}

export type GoogleMediaResult =
  | {
    ok: true
    /** 200 or 206, as Google answered. */
    status: number
    /** Google's `Content-Range` and `Content-Length`, as sent (the caller checks them against what it asked). */
    contentRange: string | null
    contentLength: number | null
    /** The bytes as they arrive (iterate once). Ends early when aborted. */
    body: AsyncIterable<Uint8Array>
    /** Ends the call to Google (the viewer left, the caller stopped reading); safe to call more than once. */
    abort(): void
  }
  | {
    ok: false
    kind: Exclude<SendFailureKind, 'unknown'>
    reason: GoogleStopReason | UpstreamFailure | 'refused' | 'rate-limited' | 'server-error'
    status?: number
    googleReason?: string
  }

export interface GoogleTokens {
  accessToken: OpenedSecret
  refreshToken: OpenedSecret | null
  scopes: string
  expiresInSeconds: number
}

export interface GoogleUserInfo {
  email: string | null
  emailVerified: boolean
  hd: string | null
}

export interface GoogleClientDeps {
  companyData: CompanyDataSource
  brokerVault: BrokerVault
  upstream: UpstreamClient
  clock: Clock
  isMember(companyId: string, userId: string): boolean
  /** The operator's stop file names `google` or `*` (read on every call). */
  operatorStopped(): Promise<boolean>
  /** One AI-action-log line per call (operation name, status; never content). */
  record(companyId: string, userId: string, e: { operation: string; api: string; host: string; status: number | null; ok: boolean }): void
  /** Staging: the fake Google answers every Google host (only practice values are sent). */
  practiceGoogle: boolean
  /** Where the browser signs in (https://accounts.google.com, or the fake Google's origin). */
  authorizeOrigin: string
  sleep(ms: number): Promise<void>
  /**
   * 受信を読む (the `inbox` feature): the company's 使ってよいか and the member's own switch
   * (services/work-switches.ts), read on every call.
   */
  readIncoming: { allowed(companyId: string): boolean; on(companyId: string, userId: string): boolean }
}

/** The first `limit` bytes of an answer (the rest is not read). */
async function readSome(body: AsyncIterable<Uint8Array>, limit: number): Promise<Uint8Array> {
  const out = new Uint8Array(limit)
  let at = 0
  for await (const chunk of body) {
    const part = chunk.subarray(0, Math.min(chunk.byteLength, limit - at))
    out.set(part, at)
    at += part.byteLength
    if (at >= limit) break
  }
  return out.subarray(0, at)
}

/**
 * An answer read whole: null when it is too long or broke off, `timeout` when it stopped coming (`connection` is then
 * closed). Without the limit one silent answer holds its caller for good, and the server's clock with it.
 */
async function readAnswer(answer: UpstreamResponse, connection: AbortController): Promise<Uint8Array | 'timeout' | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'timeout'>(resolve => { timer = setTimeout(() => { resolve('timeout'); connection.abort() }, ANSWER_TIMEOUT_MS) })
  try { return await Promise.race([readLimited(answer.body, MAX_ANSWER_BYTES).catch(() => null), late]) } finally { clearTimeout(timer) }
}

function parseJson(bytes: Uint8Array): unknown {
  if (bytes.byteLength === 0) return null
  try { return JSON.parse(new TextDecoder().decode(bytes)) as unknown } catch { return undefined }
}

/** Google's short error code of an answer, never its message. */
function googleReasonOf(json: unknown): string | undefined {
  if (!json || typeof json !== 'object') return undefined
  const err = (json as { error?: unknown }).error
  if (typeof err === 'string') return /^[A-Za-z_]{1,60}$/.test(err) ? err : undefined
  if (!err || typeof err !== 'object') return undefined
  const first = (err as { errors?: Array<{ reason?: unknown }> }).errors?.[0]?.reason
  const status = (err as { status?: unknown }).status
  const pick = typeof first === 'string' ? first : typeof status === 'string' ? status : undefined
  return pick && /^[A-Za-z_]{1,60}$/.test(pick) ? pick : undefined
}


export function createGoogleClient(deps: GoogleClientDeps) {
  /** company|user|grantId → access token (memory only). */
  const accessTokens = new Map<string, { token: OpenedSecret; expiresAtMs: number; scopes: string }>()
  const cacheKey = (companyId: string, userId: string, grantId: string) => `${companyId}|${userId}|${grantId}`

  /** The company's client id and secret, or why not (practice: never a real secret). */
  async function clientCredentials(companyId: string): Promise<{ clientId: string; secret: OpenedSecret } | { stop: GoogleStopReason }> {
    if (!deps.brokerVault.status().enabled) return { stop: 'vault-off' }
    const handle = deps.companyData.forCompany(companyId).connectors
    const client = handle.client()
    const sealed = handle.clientSecret()
    if (!client || !sealed) return { stop: 'not-configured' }
    const opened = await openedNow(deps.brokerVault.openConnector(googleClientSealContext(companyId), sealed))
    if ('stop' in opened) return opened
    const secret = opened.value
    if (deps.practiceGoogle && !isPracticeKeyOf('google', secret)) return { stop: 'practice-real-secret' }
    return { clientId: client.clientId, secret }
  }

  /** POST to Google's token / revoke endpoint (form body; never retried; nothing logged). */
  async function postForm(path: '/token' | '/revoke', values: Record<string, string>, secrets: Record<string, OpenedSecret>): Promise<{ status: number; json: unknown } | { failure: UpstreamFailure | 'answer-too-large' }> {
    // The client secret and the tokens go in the form body, each written down where it went.
    const { body, secrets: placed } = formWithSecrets(values, secrets)
    const connection = new AbortController()
    const sent = await deps.upstream.send({
      host: GOOGLE_API_HOSTS.oauth, method: 'POST', path,
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'content-length': String(body.byteLength), accept: 'application/json', 'accept-encoding': 'identity' },
      secrets: placed,
      body: (async function* () { yield body })(),
      allowPrivateHosts: [], signal: connection.signal, headersTimeoutMs: HEADERS_TIMEOUT_MS,
    })
    if (!sent.ok) return { failure: sent.reason }
    const bytes = await readAnswer(sent.response, connection)
    if (bytes === 'timeout') return { failure: 'timeout' }
    if (!bytes) return { failure: 'answer-too-large' }
    return { status: sent.response.status, json: parseJson(bytes) ?? null }
  }

  /** The token endpoint's answer, as text (the picker's token is handed to the member's app as it is). */
  function answeredTokens(json: unknown): { accessToken: string; refreshToken: string | null; scopes: string; expiresInSeconds: number } | null {
    if (!json || typeof json !== 'object') return null
    const j = json as Record<string, unknown>
    if (typeof j.access_token !== 'string' || j.access_token === '') return null
    return {
      accessToken: j.access_token,
      refreshToken: typeof j.refresh_token === 'string' && j.refresh_token !== '' ? j.refresh_token : null,
      scopes: typeof j.scope === 'string' ? j.scope : '',
      expiresInSeconds: typeof j.expires_in === 'number' && j.expires_in > 0 ? j.expires_in : 3600,
    }
  }

  /** The token endpoint's answer, its tokens as credentials that go into requests only through ports/opened-secret.ts. */
  function tokensOf(json: unknown): GoogleTokens | null {
    const t = answeredTokens(json)
    return t && { ...t, accessToken: secretNotYetSealed(t.accessToken), refreshToken: t.refreshToken === null ? null : secretNotYetSealed(t.refreshToken) }
  }

  /** The switches that apply to every member call, in order; null when all are on. */
  async function switchesOff(companyId: string, userId: string): Promise<GoogleStopReason | null> {
    if (await deps.operatorStopped()) return 'operator-stopped'
    const client = deps.companyData.forCompany(companyId).connectors.client()
    if (!client) return 'not-configured'
    if (!client.enabled) return 'off'
    if (!deps.brokerVault.status().enabled) return 'vault-off'
    if (!deps.isMember(companyId, userId)) return 'not-member'
    return null
  }

  function grantStop(grant: ConnectorGrantRow | null): GoogleStopReason | null {
    if (!grant) return 'no-grant'
    if (grant.status === 'revoked') return 'grant-revoked'
    if (grant.status === 'stopped') return 'grant-stopped'
    return null
  }

  /**
   * A scope the call needs: granted, its feature not turned off for the company
   * by the admin (answered like the company switch, `off`), nor by the member
   * (member-oauth.md "Feature toggles": refused like a scope not granted).
   */
  function scopeStop(companyId: string, connectors: ConnectorRepository, grant: ConnectorGrantRow, scope: string, named?: GoogleFeature): GoogleStopReason | null {
    if (!grant.scopes.includes(scope)) return 'scope-not-granted'
    const feature = googleCallFeature(scope, named)
    if (feature === 'unclear') return 'call-not-allowed'
    if (feature === 'inbox') {
      // 受信を読む: the company's and the member's own switch (work-switches.ts), not Google's.
      if (!deps.readIncoming.allowed(companyId)) return 'off'
      return deps.readIncoming.on(companyId, grant.userId) ? null : 'feature-off'
    }
    const client = connectors.client()
    if (feature !== null && client && !googleCompanyFeatureOn(feature, { ...client, readIncomingAllowed: false })) return 'off'
    if (feature !== null && grant.featuresOff.includes(feature)) return 'feature-off'
    return null
  }

  /** A usable access token for the member's active grant (refreshing it when needed). */
  async function accessTokenFor(companyId: string, userId: string, grant: ConnectorGrantRow): Promise<{ token: OpenedSecret } | { stop: GoogleStopReason } | { failure: UpstreamFailure | 'answer-too-large' }> {
    const key = cacheKey(companyId, userId, grant.grantId)
    const cached = accessTokens.get(key)
    if (cached && cached.expiresAtMs > deps.clock.nowMs()) return { token: cached.token }
    accessTokens.delete(key)
    const connectors = deps.companyData.forCompany(companyId).connectors
    const stored = connectors.refreshToken('google', userId)
    if (!stored || stored.grantId !== grant.grantId) return { stop: 'grant-revoked' }
    const creds = await clientCredentials(companyId)
    if ('stop' in creds) return creds
    const opened = await openedNow(deps.brokerVault.openConnector(grantSealContext('google', companyId, stored.grantId), stored.sealed))
    if ('stop' in opened) return opened
    const refreshToken = opened.value
    if (deps.practiceGoogle && !isPracticeKeyOf('google', refreshToken)) return { stop: 'practice-real-secret' }
    const answer = await postForm('/token', { grant_type: 'refresh_token', client_id: creds.clientId }, { refresh_token: refreshToken, client_secret: creds.secret })
    if ('failure' in answer) return answer
    if (answer.status === 400 || answer.status === 401) {
      const reason = googleReasonOf(answer.json)
      if (reason === 'invalid_grant') {
        // Google no longer honours the token (revoked in the Google account, 6 months unused,
        // the 100-token limit…): the grant ends; the member is asked to allow again.
        connectors.endGrant('google', userId, 'revoked', 'invalid_grant', deps.clock.now(), {
          id: `${grant.grantId}-ended`, provider: 'google', action: 'grant-revoked', userId, at: deps.clock.now(), by: 'google',
          change: JSON.stringify({ reason: 'invalid_grant' }),
        }, grant.grantId)
        return { stop: 'grant-revoked' }
      }
      return { stop: 'token-refused' }
    }
    if (answer.status < 200 || answer.status >= 300) return { stop: 'token-unavailable' }
    const tokens = tokensOf(answer.json)
    if (!tokens) return { stop: 'token-unavailable' }
    const lifetime = Math.min(tokens.expiresInSeconds * 1000 - ACCESS_TOKEN_MARGIN_MS, ACCESS_TOKEN_MAX_MS)
    if (lifetime > 0) accessTokens.set(key, { token: tokens.accessToken, expiresAtMs: deps.clock.nowMs() + lifetime, scopes: tokens.scopes })
    return { token: tokens.accessToken }
  }

  function pathWithQuery(req: GoogleRequest): string | null {
    const checked = checkUpstreamPath(req.path)
    if (!checked || req.path.includes('?') || req.path.includes('#')) return null
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(req.query ?? {})) for (const one of Array.isArray(v) ? v : [v]) q.append(k, one)
    const qs = q.toString()
    return qs ? `${req.path}?${qs}` : req.path
  }

  function forget(companyId: string, userId: string): void {
    const prefix = `${companyId}|${userId}|`
    for (const k of [...accessTokens.keys()]) if (k.startsWith(prefix)) accessTokens.delete(k)
  }

  async function revoke(token: OpenedSecret): Promise<boolean> {
    if (deps.practiceGoogle && !isPracticeKeyOf('google', token)) return false
    const answer = await postForm('/revoke', {}, { token })
    return !('failure' in answer) && answer.status === 200
  }

  return {
    /** Forget every cached access token of a member (a grant ended or was replaced). */
    forget,

    /**
     * Whether a member call needing `scope` could go out now, read with no await: the company's client on, the member a
     * member, their grant active and the scope granted and not turned off (`grantStop`, `scopeStop`: the same checks as
     * every call). For a caller that read something with the member's own permission and answers after another await
     * (authorization review follow-up round 3: a meeting's attendees offered after the calendar grant was revoked).
     * The operator's stop (read from a file, awaited) is not asked here.
     */
    callableNow(companyId: string, userId: string, scope: string): boolean {
      const connectors = deps.companyData.forCompany(companyId).connectors
      const client = connectors.client()
      if (!client || !client.enabled || !deps.isMember(companyId, userId)) return false
      const grant = connectors.grant('google', userId)
      return grantStop(grant) === null && scopeStop(companyId, connectors, grant!, scope) === null
    },

    /** Forget every cached access token of a company (the client changed, stop-all). */
    forgetCompany(companyId: string): void {
      const prefix = `${companyId}|`
      for (const k of [...accessTokens.keys()]) if (k.startsWith(prefix)) accessTokens.delete(k)
    },

    /** The URL the member's browser opens (Google's sign-in, or the fake Google's on staging). */
    authorizeUrl(params: Record<string, string>): string {
      return `${deps.authorizeOrigin}${GOOGLE_AUTHORIZE_PATH}?${new URLSearchParams(params).toString()}`
    },

    clientCredentials,

    /** Exchanges an authorization code (PKCE). Nothing logged; the tokens go straight to the caller. */
    async exchangeCode(companyId: string, code: string, verifier: string, redirectUri: string): Promise<{ ok: true; tokens: GoogleTokens } | { ok: false; reason: string }> {
      const creds = await clientCredentials(companyId)
      if ('stop' in creds) return { ok: false, reason: creds.stop }
      if (deps.practiceGoogle && !isPracticeGoogleSecret(code)) return { ok: false, reason: 'practice-real-secret' }
      // The one-time code from the member's browser and ACB's own verifier go as they are (the code was checked above).
      const answer = await postForm('/token', {
        grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, client_id: creds.clientId,
      }, { client_secret: creds.secret })
      if ('failure' in answer) return { ok: false, reason: answer.failure }
      if (answer.status < 200 || answer.status >= 300) return { ok: false, reason: googleReasonOf(answer.json) ?? `status-${answer.status}` }
      const tokens = tokensOf(answer.json)
      return tokens ? { ok: true, tokens } : { ok: false, reason: 'unreadable-answer' }
    },

    /** Which account an access token belongs to (OpenID userinfo). */
    async userInfo(accessToken: OpenedSecret): Promise<GoogleUserInfo | null> {
      if (deps.practiceGoogle && !isPracticeKeyOf('google', accessToken)) return null
      const { headers, secrets } = withSecretHeader({ accept: 'application/json', 'accept-encoding': 'identity' }, 'authorization', accessToken, 'Bearer {key}')
      const connection = new AbortController()
      const sent = await deps.upstream.send({
        host: GOOGLE_API_HOSTS.userinfo, method: 'GET', path: '/oauth2/v3/userinfo', headers, secrets,
        body: null, allowPrivateHosts: [], signal: connection.signal, headersTimeoutMs: HEADERS_TIMEOUT_MS,
      })
      if (!sent.ok || sent.response.status !== 200) return null
      const bytes = await readAnswer(sent.response, connection)
      const json = bytes && bytes !== 'timeout' ? parseJson(bytes) : null
      if (!json || typeof json !== 'object') return null
      const j = json as Record<string, unknown>
      return {
        email: typeof j.email === 'string' ? j.email : null,
        emailVerified: j.email_verified === true || j.email_verified === 'true',
        hd: typeof j.hd === 'string' ? j.hd : null,
      }
    },

    /** Revokes a token at Google (best effort: false when it could not be confirmed). */
    revoke,

    /**
     * Google Picker's token (google-drive.md): a fresh access token from the
     * member's refresh token, asked for `drive.file` only (a subset of the
     * grant: RFC 6749 §6) and handed out only when Google's answer carries
     * exactly that scope — never the cached token, which holds every granted
     * scope (Calendar, Gmail…). Every switch, the grant and `drive.file`
     * first. Not cached, not logged; one AI-action-log line without it.
     */
    async pickerToken(companyId: string, userId: string): Promise<{ ok: true; accessToken: string; expiresAtMs: number } | { ok: false; reason: GoogleStopReason | UpstreamFailure | 'answer-too-large' }> {
      const off = await switchesOff(companyId, userId)
      if (off) return { ok: false, reason: off }
      const connectors = deps.companyData.forCompany(companyId).connectors
      const grant = connectors.grant('google', userId)
      const stop = grantStop(grant)
      if (stop) return { ok: false, reason: stop }
      const scoped = scopeStop(companyId, connectors, grant!, GOOGLE_SCOPE.driveFile)
      if (scoped) return { ok: false, reason: scoped }
      const stored = connectors.refreshToken('google', userId)
      if (!stored || stored.grantId !== grant!.grantId) return { ok: false, reason: 'grant-revoked' }
      const creds = await clientCredentials(companyId)
      if ('stop' in creds) return { ok: false, reason: creds.stop }
      const opened = await openedNow(deps.brokerVault.openConnector(grantSealContext('google', companyId, stored.grantId), stored.sealed))
      if ('stop' in opened) return { ok: false, reason: opened.stop }
      const refreshToken = opened.value
      if (deps.practiceGoogle && !isPracticeKeyOf('google', refreshToken)) return { ok: false, reason: 'practice-real-secret' }
      const answer = await postForm('/token', {
        grant_type: 'refresh_token', client_id: creds.clientId, scope: GOOGLE_SCOPE.driveFile,
      }, { refresh_token: refreshToken, client_secret: creds.secret })
      const host = GOOGLE_API_HOSTS.oauth
      if ('failure' in answer) {
        deps.record(companyId, userId, { operation: 'drive.picker.token', api: 'oauth', host, status: null, ok: false })
        return { ok: false, reason: answer.failure }
      }
      connectors.touchGrant('google', userId, deps.clock.now())
      // Handed to the member's app as text (the Picker in the app sends it to Google itself), never put into a request here.
      const tokens = answer.status >= 200 && answer.status < 300 ? answeredTokens(answer.json) : null
      const narrow = tokens !== null && isDrivePickerTokenScope(tokens.scopes)
      deps.record(companyId, userId, { operation: 'drive.picker.token', api: 'oauth', host, status: answer.status, ok: narrow })
      if (!tokens) return { ok: false, reason: answer.status === 400 || answer.status === 401 ? 'token-refused' : 'token-unavailable' }
      if (!narrow) return { ok: false, reason: 'picker-scope-too-wide' }
      if (deps.practiceGoogle && !isPracticeGoogleSecret(tokens.accessToken)) return { ok: false, reason: 'practice-real-secret' }
      const lifetime = Math.min(tokens.expiresInSeconds * 1000 - ACCESS_TOKEN_MARGIN_MS, ACCESS_TOKEN_MAX_MS)
      return { ok: true, accessToken: tokens.accessToken, expiresAtMs: deps.clock.nowMs() + Math.max(lifetime, 0) }
    },

    /**
     * A range of a picked Drive video's bytes, streamed (google-drive.md "Streaming a picked video"). The buffered
     * `request` stays as it was (its 12 MB answer limit, its retries); this path never holds the answer in memory. Every
     * switch, the grant (and that it is still `grantId`), `drive.file` and the `drive` feature are checked as for any
     * Drive call, before every attempt and again after the access token (refreshed as there, which can take seconds; from
     * that last check to the request leaving nothing is awaited); a 401 drops it and tries once more. Not
     * retried otherwise (the player asks again). The viewer's `signal` and a deadline abort the call to Google, its body
     * included. Files no action-log line: the caller records one line per viewing session.
     */
    async streamMedia(companyId: string, userId: string, req: GoogleMediaRequest): Promise<GoogleMediaResult> {
      const host = GOOGLE_API_HOSTS.drive
      const notSent = (reason: GoogleStopReason | UpstreamFailure): GoogleMediaResult => ({ ok: false, kind: 'not-sent', reason })
      if (!Number.isSafeInteger(req.start) || !Number.isSafeInteger(req.end) || req.start < 0 || req.end < req.start) return notSent('bad-path')
      if (!isDriveId(req.fileId)) return notSent('bad-path')
      const path = pathWithQuery({ api: 'drive', method: 'GET', path: `/drive/v3/files/${req.fileId}`, query: { alt: 'media', supportsAllDrives: 'true' }, scope: GOOGLE_SCOPE.driveFile, operation: req.operation })
      if (!path) return notSent('bad-path')
      let retriedAfter401 = false
      for (;;) {
        // Every switch, before every attempt (as `request`), and the grant the caller checked.
        const off = await switchesOff(companyId, userId)
        if (off) return notSent(off)
        const connectors = deps.companyData.forCompany(companyId).connectors
        const grant = connectors.grant('google', userId)
        const stop = grantStop(grant)
        if (stop) return notSent(stop)
        if (grant!.grantId !== req.grantId) return notSent('grant-changed')
        const scoped = scopeStop(companyId, connectors, grant!, GOOGLE_SCOPE.driveFile)
        if (scoped) return notSent(scoped)
        const token = await accessTokenFor(companyId, userId, grant!)
        if ('stop' in token) return notSent(token.stop)
        if ('failure' in token) return notSent(token.failure === 'answer-too-large' ? 'token-unavailable' : token.failure)
        // A refresh can take seconds: every switch and the grant once more after it, and from this last check to the
        // request leaving nothing is awaited (the call "in flight" of google-drive.md "Streaming a picked video").
        const offAfter = await switchesOff(companyId, userId)
        if (offAfter) return notSent(offAfter)
        const grantNow = connectors.grant('google', userId)
        const stopNow = grantStop(grantNow)
        if (stopNow) return notSent(stopNow)
        if (grantNow!.grantId !== req.grantId) return notSent('grant-changed')
        const scopedNow = scopeStop(companyId, connectors, grantNow!, GOOGLE_SCOPE.driveFile)
        if (scopedNow) return notSent(scopedNow)
        if (req.signal.aborted) return notSent('aborted')

        // One controller for the call: the viewer leaving, the deadline, or the caller's abort() end it.
        const controller = new AbortController()
        const onViewerGone = () => controller.abort()
        req.signal.addEventListener('abort', onViewerGone, { once: true })
        const deadline = setTimeout(() => controller.abort(), MEDIA_DEADLINE_MS)
        deadline.unref?.()
        let ended = false
        const end = () => {
          if (ended) return
          ended = true
          clearTimeout(deadline)
          req.signal.removeEventListener('abort', onViewerGone)
        }
        const abort = () => { controller.abort(); end() }

        const sent = await deps.upstream.send({
          host, method: 'GET', path,
          ...withSecretHeader({ accept: '*/*', 'accept-encoding': 'identity', range: `bytes=${req.start}-${req.end}` }, 'authorization', token.token, 'Bearer {key}'),
          body: null, allowPrivateHosts: [], signal: controller.signal, headersTimeoutMs: HEADERS_TIMEOUT_MS,
        })
        connectors.touchGrant('google', userId, deps.clock.now())
        if (!sent.ok) {
          end()
          return { ok: false, kind: BEFORE_SENDING.includes(sent.reason) || sent.reason === 'aborted' ? 'not-sent' : 'server-error', reason: sent.reason }
        }
        const { status, headers } = sent.response
        if (status === 200 || status === 206) {
          const header = (name: string) => headers.find(([n]) => n === name)?.[1] ?? null
          const lengthText = header('content-length')
          const length = Number(lengthText)
          const upstreamBody = sent.response.body
          return {
            ok: true, status,
            contentRange: header('content-range'),
            contentLength: lengthText !== null && /^\d{1,15}$/.test(lengthText) ? length : null,
            body: (async function* () {
              try {
                for await (const chunk of upstreamBody) yield chunk
              } finally {
                end()
              }
            })(),
            abort,
          }
        }
        const bytes = await readSome(sent.response.body, MEDIA_ERROR_BYTES).catch(() => new Uint8Array(0))
        abort()
        if (status === 401 && !retriedAfter401) {
          // The access token stopped working (revoked, expired early): nothing was done, so drop it and try once more.
          forget(companyId, userId)
          retriedAfter401 = true
          continue
        }
        const googleReason = googleReasonOf(parseJson(bytes))
        logError('google', 'call refused', undefined, { companyId: logId(companyId), operation: logCode(req.operation), status, reason: logCode(googleReason ?? 'none') })
        const why = googleReason ? { googleReason } : {}
        if (isRateLimited(status, googleReason)) return { ok: false, kind: 'rate-limited', reason: 'rate-limited', status, ...why }
        if (status >= 500) return { ok: false, kind: 'server-error', reason: 'server-error', status, ...why }
        return { ok: false, kind: 'refused', reason: 'refused', status, ...why }
      }
    },

    /**
     * One API call on a member's behalf — the entry point for later features
     * (minutes: Calendar / Meet / Drive; mail: Gmail). Every switch is checked
     * first; then the access token; then the call through the way out.
     */
    async request(companyId: string, userId: string, req: GoogleRequest): Promise<GoogleResult> {
      const host = GOOGLE_API_HOSTS[req.api]
      const notSent = (reason: GoogleStopReason): GoogleResult => ({ ok: false, kind: 'not-sent', reason })
      if (!host) return notSent('bad-path')
      const path = pathWithQuery(req)
      if (!path) return notSent('bad-path')
      // The guards read the JSON that will be sent, not the value handed in (a value's `toJSON` could make it say
      // something else once written out).
      const jsonText = req.rawBody || req.body === undefined ? undefined : JSON.stringify(req.body)
      const sentBody: unknown = jsonText === undefined ? undefined : JSON.parse(jsonText)
      // The one place every Gmail call passes (owner decision 2026-11-05): `gmail.modify` only ever
      // takes a thread out of the inbox or puts it back; no other Gmail write but a send.
      if (!gmailCallAllowed({ api: req.api, method: req.method, path: req.path, scope: req.scope, body: sentBody, query: req.query, rawContentType: req.rawBody?.contentType })) {
        return notSent('call-not-allowed')
      }
      // `drive.metadata.readonly` (the relay's owner lookup, B-H1) reads one file's owners, nothing else.
      if (!driveMetadataCallAllowed({ api: req.api, method: req.method, path: req.path, scope: req.scope, query: req.query })) return notSent('call-not-allowed')
      // `documents` (the relay's Docs calls, U2') reads one Doc or sends one batchUpdate; no Docs write under another scope.
      if (!docsCallAllowed({ api: req.api, method: req.method, path: req.path, scope: req.scope })) return notSent('call-not-allowed')
      // `calendar.events` (予定を入れる) creates or deletes one event of ACB's own, never a guest; no calendar write under another scope.
      if (!calendarCallAllowed({ api: req.api, method: req.method, path: req.path, scope: req.scope, body: req.rawBody ? null : sentBody, query: req.query })) return notSent('call-not-allowed')
      const isRead = req.method === 'GET'
      const body = req.rawBody ? req.rawBody.bytes : jsonText === undefined ? null : new TextEncoder().encode(jsonText)
      const contentType = req.rawBody ? req.rawBody.contentType : 'application/json'
      let retriedAfter401 = false
      for (let attempt = 0; ; attempt++) {
        // Every switch, before every attempt (a stop during a wait applies to the retry too).
        if (req.signal?.aborted) return { ok: false, kind: 'not-sent', reason: 'aborted' }
        const off = await switchesOff(companyId, userId)
        if (off) return notSent(off)
        const connectors = deps.companyData.forCompany(companyId).connectors
        const grant = connectors.grant('google', userId)
        const stop = grantStop(grant)
        if (stop) return notSent(stop)
        const scoped = scopeStop(companyId, connectors, grant!, req.scope, req.feature)
        if (scoped) return notSent(scoped)
        const token = await accessTokenFor(companyId, userId, grant!)
        if ('stop' in token) return notSent(token.stop)
        if ('failure' in token) return { ok: false, kind: 'not-sent', reason: token.failure }

        if (req.beforeSend && !req.beforeSend()) return notSent('call-not-allowed')
        const plain: Record<string, string> = { accept: 'application/json', 'accept-encoding': 'identity' }
        if (body) { plain['content-type'] = contentType; plain['content-length'] = String(body.byteLength) }
        const { headers, secrets } = withSecretHeader(plain, 'authorization', token.token, 'Bearer {key}')
        const connection = new AbortController()
        const sent = await deps.upstream.send({
          host, method: req.method, path, headers, secrets,
          body: body ? (async function* () { yield body })() : null,
          allowPrivateHosts: [], signal: req.signal ? AbortSignal.any([req.signal, connection.signal]) : connection.signal, headersTimeoutMs: HEADERS_TIMEOUT_MS,
          // The caller's last check once more after the host was resolved (no await between it and the request).
          ...(req.beforeSend ? { beforeRequest: () => (req.beforeSend!() ? null : 'call-not-allowed') } : {}),
        })
        // Refused by that check: nothing left ACB, the same answer as the check before (not recorded, not touched).
        if (!sent.ok && sent.reason === 'stopped') return notSent('call-not-allowed')
        connectors.touchGrant('google', userId, deps.clock.now())
        let failure: GoogleResult
        let retryAfterMs: number | null = null
        if (!sent.ok) {
          if (!req.recordedByCaller) deps.record(companyId, userId, { operation: req.operation, api: req.api, host, status: null, ok: false })
          const before = BEFORE_SENDING.includes(sent.reason)
          failure = { ok: false, kind: before || isRead ? 'not-sent' : 'unknown', reason: sent.reason }
          if (!isRead || before) return failure
        } else {
          const { status } = sent.response
          const bytes = await readAnswer(sent.response, connection)
          if (!req.recordedByCaller) deps.record(companyId, userId, { operation: req.operation, api: req.api, host, status, ok: status >= 200 && status < 300 })
          if (!bytes && req.signal?.aborted) return { ok: false, kind: isRead ? 'not-sent' : 'unknown', reason: 'aborted', status }
          if (!bytes || bytes === 'timeout') return { ok: false, kind: isRead ? 'server-error' : 'unknown', reason: bytes ?? 'answer-too-large', status }
          const json = parseJson(bytes)
          if (status >= 200 && status < 300) {
            if (req.binary) return { ok: true, status, json: null, text: null, bytes }
            return { ok: true, status, json: json === undefined ? null : json, text: json === undefined ? new TextDecoder().decode(bytes) : null }
          }
          if (status === 401 && !retriedAfter401) {
            // The access token stopped working (revoked, expired early): nothing was done, so drop it
            // and try once more with a fresh one (also a write: Google refused it before acting).
            forget(companyId, userId)
            retriedAfter401 = true
            attempt--
            continue
          }
          const googleReason = googleReasonOf(json)
          // Google's short code is the only way to see in production why a call was refused: the action
          // log keeps the operation and status, the message is never kept (it can quote a file's name).
          logError('google', 'call refused', undefined, { companyId: logId(companyId), operation: logCode(req.operation), status, reason: logCode(googleReason ?? 'none') })
          if (isRateLimited(status, googleReason)) {
            failure = { ok: false, kind: 'rate-limited', reason: 'rate-limited', status, ...(googleReason ? { googleReason } : {}) }
            const ra = Number(sent.response.headers.find(([n]) => n === 'retry-after')?.[1])
            if (Number.isFinite(ra) && ra >= 0) retryAfterMs = Math.min(ra * 1000, RETRY_AFTER_CAP_MS)
          } else if (status >= 500) {
            failure = { ok: false, kind: 'server-error', reason: 'server-error', status, ...(googleReason ? { googleReason } : {}) }
          } else {
            return { ok: false, kind: 'refused', reason: 'refused', status, ...(googleReason ? { googleReason } : {}) }
          }
          // Writes are never retried here: the caller decides (re-reading, asking the person).
          if (!isRead) return failure
        }
        if (attempt >= MAX_READ_RETRIES || req.signal?.aborted) return failure
        await deps.sleep(retryAfterMs ?? 1000 * 2 ** attempt)
      }
    },
  }
}

export type GoogleClient = ReturnType<typeof createGoogleClient>
