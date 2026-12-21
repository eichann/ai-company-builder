/**
 * The member's own cloud runner on Cloudflare (runner/cloudflare, クラウド実行 Level 1–3), as ACB's server reaches it: one
 * Worker URL, and ACB's Ed25519 signing key (the Worker holds only the public key: nobody who reads its settings can make a
 * token). What goes out is a signed token (shared/core/cloud-runs.ts claims) and, for a start, the delivery's one-time pass —
 * never a meeting's text, a result, a member's session or their login (the runner keeps the login sealed in its own storage).
 *
 * - `start`: `POST <url>/start { token, pass, delivery }` → accepted, or a short code (`BUSY`, `QUOTA_WAIT`, `NOT_CONNECTED`, …).
 * - `connectLink`: the page where the member pastes their own subscription's login, opened in their browser (the token in the
 *   URL fragment: never sent to a server log). ACB never sees the login.
 * - `status`: whether the member's subscription is connected, and until when.
 *
 * - `remove`: `POST <url>/revoke { token }`: the runner forgets its member's record for good, and says so; asked again, the same.
 *
 * Which runner is a member's comes from `numbers` (ports/member-runners.ts). Nothing is logged but codes.
 */
import { createPrivateKey, randomBytes, sign, type KeyObject } from 'node:crypto'
import { RUNNER_TOKEN_MAX_LIFE_S, RUNNER_TOKEN_PREFIX, acbOriginOf, type RunnerTokenClaims, type RunnerTokenPurpose } from '../../shared/core/cloud-runs'
import type { RunnerRecordRemover } from '../ports/member-runners'
import type { CloudRunnerConnections, CloudRunnerStarter, CloudRunnerStartRequest, CloudRunnerStartAnswer } from '../ports/cloud-runner'

export interface CloudRunnerSetup {
  /** The Worker's origin (`https://acb-runner.<account>.workers.dev`). */
  url: string
  /** ACB's Ed25519 private key (PKCS#8 DER, base64). */
  signingKey: string
  /** ACB's own origin, the one the runner was set up with (`PUBLIC_URL`). */
  acbOrigin: string
}

const CALL_TIMEOUT_MS = 20_000
const CODE_RE = /^[A-Z0-9_]{1,60}$/

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

/** Which runner is a member's (ports/member-runners.ts): the one they have, and the one made when they first connect. */
export interface RunnerNumbers {
  of(companyId: string, userId: string): string | null
  make(companyId: string, userId: string): string
}
/** What a removal's token says where the others name the company and the member: the runner reads neither. */
const NOBODY = 'gone'

export function httpCloudRunner(setup: CloudRunnerSetup, numbers: RunnerNumbers, fetchFn: typeof fetch = fetch): CloudRunnerStarter & CloudRunnerConnections & RunnerRecordRemover {
  const origin = acbOriginOf(setup.acbOrigin)
  if (!origin) throw new Error('cloud runner: PUBLIC_URL is not an origin the runner accepts')
  let key: KeyObject
  try {
    key = createPrivateKey({ key: Buffer.from(setup.signingKey, 'base64'), format: 'der', type: 'pkcs8' })
  } catch {
    throw new Error('cloud runner: CLOUD_RUNNER_SIGNING_KEY is not an Ed25519 private key (PKCS#8, base64)')
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('cloud runner: CLOUD_RUNNER_SIGNING_KEY is not Ed25519')
  const base = setup.url.replace(/\/+$/, '')

  function token(purpose: RunnerTokenPurpose, runner: string, companyId: string, userId: string, extra: Partial<RunnerTokenClaims> = {}): string {
    const iat = Math.floor(Date.now() / 1000)
    const claims: RunnerTokenClaims = {
      v: 1, purpose, runner, company: companyId, member: userId, acb: origin as string,
      iat, exp: iat + RUNNER_TOKEN_MAX_LIFE_S[purpose] - 30, jti: b64url(randomBytes(24)), ...extra,
    }
    const head = `${RUNNER_TOKEN_PREFIX}.${b64url(Buffer.from(JSON.stringify(claims), 'utf8'))}`
    return `${head}.${b64url(sign(null, Buffer.from(head, 'utf8'), key))}`
  }

  async function post(path: string, body: unknown): Promise<Record<string, unknown> | null> {
    const res = await fetchFn(`${base}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    })
    if (res.status >= 500) return null
    const json = await res.json().catch(() => null) as unknown
    return typeof json === 'object' && json !== null && !Array.isArray(json) ? json as Record<string, unknown> : null
  }

  return {
    async start(request: CloudRunnerStartRequest): Promise<CloudRunnerStartAnswer> {
      const runnerId = numbers.of(request.companyId, request.userId)
      if (runnerId === null) return { accepted: false, code: 'NOT_CONNECTED' }
      const answer = await post('/start', {
        token: token('start', runnerId, request.companyId, request.userId, { occurrence: request.occurrenceId }),
        pass: request.pass, delivery: request.deliveryId,
      })
      // No answer, or one that does not say (a Worker that failed): no answer — the delivery stays as it is and lapses.
      if (!answer || typeof answer.accepted !== 'boolean') throw new Error('no answer')
      if (answer.accepted === true) return { accepted: true, runnerId, externalStartId: request.deliveryId }
      const code = typeof answer.code === 'string' && CODE_RE.test(answer.code) ? answer.code : 'START_REFUSED'
      const until = typeof answer.quotaWaitUntil === 'string' ? answer.quotaWaitUntil : null
      return { accepted: false, code, ...(until ? { quotaWaitUntil: until } : {}) }
    },

    async conversationKept(companyId, userId, workId, conversationId) {
      const runnerId = numbers.of(companyId, userId)
      if (runnerId === null) return false
      const a = await post('/status', { token: token('status', runnerId, companyId, userId), conversation: { work: workId, id: conversationId } }).catch(() => null)
      // A runner that does not know the question leaves it out.
      return typeof a?.conversationKept === 'boolean' ? a.conversationKept : null
    },

    async connectLink(companyId, userId, label) {
      const t = token('connect', numbers.make(companyId, userId), companyId, userId, { label: label.slice(0, 80) || 'あなた' })
      return `${base}/connect#t=${t}`
    },

    async status(companyId, userId) {
      const runnerId = numbers.of(companyId, userId)
      if (runnerId === null) return { connected: false, cli: null, expiresAt: null, quotaWaitUntil: null, lastRunAt: null }
      const a = await post('/status', { token: token('status', runnerId, companyId, userId) }).catch(() => null)
      if (!a || typeof a.logins !== 'object' || a.logins === null) return null
      const logins = a.logins as Record<string, { connected?: unknown; expiresAt?: unknown }>
      const cli = logins.claude?.connected === true ? 'claude' : logins.codex?.connected === true ? 'codex' : null
      const str = (v: unknown) => (typeof v === 'string' ? v : null)
      return {
        connected: cli !== null && a.revoked !== true, cli,
        expiresAt: cli ? str(logins[cli]?.expiresAt) : null,
        quotaWaitUntil: str(a.quotaWaitUntil), lastRunAt: str(a.lastRunAt),
      }
    },

    async remove(runnerId) {
      const a = await post('/revoke', { token: token('revoke', runnerId, NOBODY, NOBODY) }).catch(() => null)
      return a?.ok === true
    },
  }
}
