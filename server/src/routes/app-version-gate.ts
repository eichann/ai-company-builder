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

/**
 * The minimum app version (server.md "The minimum app version"), one check at the entrance of /api: with
 * `MIN_APP_VERSION` set, a request that says it is the desktop app (`X-ACB-Client-Version`, sent by every build on
 * every API, AI-token and git request) with an older version, or one that does not parse, gets 426 before any route
 * runs. A request without the header is not the app — the admin console in a browser, an outside service's event or
 * OAuth callback, a Skill's tool on the key broker's relay — and is never judged here. Not a permission: the routes
 * decide who may do what; this only stops builds the owner no longer supports.
 */
export const appVersionGate: MiddlewareHandler = async (c, next) => {
  const minimum = minAppVersion()
  if (!minimum) return next()
  const version = c.req.header(CLIENT_VERSION_HEADER)
  if (version === undefined || notGated(c.req.path)) return next()
  if (meetsMinimumAppVersion(version, minimum)) return next()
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
