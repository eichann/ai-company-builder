/**
 * The cloud runner on Cloudflare (クラウド実行 Level 1): a Worker in front of one Durable Object per member
 * (`MemberRunner`, named by the runner id, owning that member's one sandbox) and one account-wide cap (`RunnerCaps`).
 *
 *   POST /start                 { token, pass, delivery }  ACB's dispatch: run the reserved delivery (signed, one-time; `pass` the
 *                                                         delivery's one-time pass for ACB's runner route — never logged)
 *   POST /status                { token }               ACB's screen: connected / until when (signed)
 *   POST /revoke                { token }               ACB: forget the member's login, end the sandbox (signed, one-time)
 *   GET  /connect                                       the member's page (token in the URL fragment)
 *   POST /connect/claude        { token, login }        the member's long-lived Claude token (signed connect, one-time)
 *   POST /connect/codex/start   { token }               device login in the member's sandbox (signed connect, one-time)
 *   POST /connect/codex/finish  { runner, loginId }     the device login finished? (the id start handed back, 15 min)
 *
 * Every token is ACB's Ed25519 signature over its claims (runner/src/token.ts), checked by the member's Durable Object
 * with ACB's public key; there is no shared password. Nothing here logs a body: only the route and a code.
 */
import { RUNNER_ID_RE, RUNNER_TOKEN_PREFIX } from '../../../shared/core/cloud-runs'
import { fromBase64, fromUtf8 } from '../../src/bytes'
import { CONNECT_PAGE } from './connect-page'
import type { RunnerEnv } from './env'

export { MemberRunner } from './member-runner'
export { RunnerCaps } from './caps'

const BODY_MAX = 16 * 1024
const PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

/** The runner a token names, read WITHOUT trusting it: only to find its Durable Object, which checks everything. */
function runnerNamed(token: unknown): string | null {
  if (typeof token !== 'string') return null
  const [prefix, body] = token.split('.')
  const bytes = prefix === RUNNER_TOKEN_PREFIX && body ? fromBase64(body) : null
  if (!bytes) return null
  try {
    const runner = (JSON.parse(fromUtf8(bytes)) as { runner?: unknown }).runner
    return typeof runner === 'string' && RUNNER_ID_RE.test(runner) ? runner : null
  } catch {
    return null
  }
}

async function bodyOf(req: Request): Promise<Record<string, unknown> | null> {
  const text = await req.text()
  if (text.length > BODY_MAX) return null
  try {
    const v: unknown = JSON.parse(text)
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : null
  } catch {
    return null
  }
}

export default {
  async fetch(req: Request, env: RunnerEnv): Promise<Response> {
    const url = new URL(req.url)
    if (req.method === 'GET' && url.pathname === '/connect') return new Response(CONNECT_PAGE, { headers: PAGE_HEADERS })
    if (req.method !== 'POST') return json({ ok: false, code: 'NOT_FOUND' }, 404)
    const body = await bodyOf(req)
    if (!body) return json({ ok: false, code: 'BAD_REQUEST' }, 400)
    try {
      if (url.pathname === '/connect/codex/finish') {
        const runner = typeof body.runner === 'string' && RUNNER_ID_RE.test(body.runner) ? body.runner : null
        if (!runner) return json({ ok: false, code: 'BAD_REQUEST' }, 400)
        return json(await env.MEMBER_RUNNER.getByName(runner).codexLoginFinish(runner, body.loginId))
      }
      const runner = runnerNamed(body.token)
      if (!runner) return json({ ok: false, code: 'TOKEN_SHAPE' }, 403)
      const stub = env.MEMBER_RUNNER.getByName(runner)
      const token = body.token as string
      switch (url.pathname) {
        case '/start': return json(await stub.start(runner, token, body.pass))
        case '/status': return json(await stub.status(runner, token))
        case '/revoke': return json(await stub.revoke(runner, token))
        case '/connect/claude': return json(await stub.connectClaude(runner, token, body.login))
        case '/connect/codex/start': {
          const a = await stub.codexLoginStart(runner, token)
          return json(a.ok ? { ...a, runner } : a)
        }
        default: return json({ ok: false, code: 'NOT_FOUND' }, 404)
      }
    } catch (cause) {
      console.error(JSON.stringify({ event: 'runner.request-failed', route: /^[a-z/]{1,40}$/.test(url.pathname) ? url.pathname : '(other)', error: cause instanceof Error ? cause.name : 'unknown' }))
      return json({ ok: false, code: 'RUNNER_ERROR' }, 500)
    }
  },
} satisfies ExportedHandler<RunnerEnv>
