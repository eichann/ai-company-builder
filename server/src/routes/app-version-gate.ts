import type { MiddlewareHandler } from 'hono'
import { APP_UPDATE_REQUIRED, APP_UPDATE_REQUIRED_STATUS, meetsMinimumAppVersion } from '../../shared/core/client-version'
import { CLIENT_VERSION_HEADER } from '../lib/client-activity'
import { appDownloadUrl, minAppVersion } from '../lib/config'

/** The refusal's words: an app from before the banner shows them as an ordinary error (its company list does). */
export const APP_UPDATE_REQUIRED_TEXT = 'このアプリは古いため、もう使えません。アプリを新しくしてください。新しいアプリは管理者から受け取れます。'

/** The emergency stop's delivery (agent-stop.md): an old app that is still running must keep hearing 「止める」. */
const STOP_DELIVERY = /^\/api\/companies\/[^/]+\/me\/(events|agent-policy)$/

/**
 * What an app older than the minimum still reaches (`app-version-gate.test.ts` NOT_GATED has the reasons): the server
 * check, who is signed in, sign-in / sign-out — so an old app stays signed in and its company list shows the words —
 * and the AI policy with its push channel, so raising the minimum never cuts an emergency stop.
 */
function notGated(path: string): boolean {
  return path === '/api/config' || path === '/api/me' || path.startsWith('/api/auth/') || STOP_DELIVERY.test(path)
}

/** Routes the app never calls: an outside service's event, a provider sending the browser back, the key broker's relay. */
const OUTSIDE_CALLERS = ['/api/webhooks/', '/api/oauth/', '/api/broker/']
const SESSION_COOKIE = /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=/

/**
 * An app from before the version header (before 15a4a52a9, 2026-10-21) still speaks in one recognisable way: its API
 * calls are Node's fetch from the main process (User-Agent `node`; `undici` from older Node) carrying the session
 * cookie, and its git sends the session token as Basic auth (User-Agent `git/…`). A browser (the admin console) says
 * `Mozilla/…`; an outside service, a script or the relay has no session cookie or calls a route the app never calls.
 */
function appWithoutVersion(path: string, header: (name: string) => string | undefined): boolean {
  if (OUTSIDE_CALLERS.some(prefix => path.startsWith(prefix))) return false
  const agent = (header('user-agent') ?? '').trim().toLowerCase()
  if (path.startsWith('/api/git-http/')) return agent.startsWith('git/') && /^basic\s/i.test(header('authorization') ?? '')
  return (agent === 'node' || agent === 'undici') && SESSION_COOKIE.test(header('cookie') ?? '')
}

/**
 * The minimum app version (server.md "The minimum app version"), one check at the entrance of /api: with
 * `MIN_APP_VERSION` set, a request of the desktop app with an older version, one that does not parse, or none at all
 * (`appWithoutVersion`: a build from before the header) gets 426 before any route runs. Every build since sends
 * `X-ACB-Client-Version` on every API, AI-token and git request. Anything else — the admin console in a browser, an
 * outside service's event or OAuth callback, a Skill's tool on the key broker's relay — is never judged here. Not a
 * permission: the routes decide who may do what; this only stops builds the owner no longer supports.
 */
export const appVersionGate: MiddlewareHandler = async (c, next) => {
  const minimum = minAppVersion()
  if (!minimum) return next()
  const version = c.req.header(CLIENT_VERSION_HEADER)
  if (notGated(c.req.path)) return next()
  if (version === undefined ? !appWithoutVersion(c.req.path, (name) => c.req.header(name)) : meetsMinimumAppVersion(version, minimum)) {
    return next()
  }
  // git shows a text/plain error body to the member's app as "remote: …".
  if (c.req.path.startsWith('/api/git-http/')) return c.text(APP_UPDATE_REQUIRED_TEXT, APP_UPDATE_REQUIRED_STATUS)
  return c.json({
    success: false,
    error: APP_UPDATE_REQUIRED_TEXT,
    code: APP_UPDATE_REQUIRED,
    minVersion: minimum,
    appDownloadUrl: appDownloadUrl(),
  }, APP_UPDATE_REQUIRED_STATUS)
}
