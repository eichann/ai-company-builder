/**
 * Where sign-in is trusted from: Better Auth's base URL and trusted origins, and the API's CORS
 * origins (server.md "Sign-in (Better Auth)"). Pure: read from the environment it is given, so
 * tests pin the production list without opening auth.sqlite.
 *
 * Who sends which Origin:
 *   - the desktop app (every released build): `Origin: app://` on sign-in, sign-up and sign-out,
 *     from the main process (client/electron/features/auth/ipc.ts); other requests carry no
 *     Origin and never reach Better Auth's origin check (only /api/auth/** does).
 *   - the admin console: the browser's own origin. In production Caddy serves /api/* and the
 *     admin on one origin, PUBLIC_URL; without Caddy the admin's /api/* proxy (admin/src/proxy.ts,
 *     a transparent rewrite) passes the browser's Origin through unchanged — it never sends
 *     http://admin:3100 or http://api:3001.
 *   - `pnpm dev` / `pnpm dev:admin`: http://localhost:5173 and http://localhost:3100.
 */

/** What every released desktop app sends as Origin on /api/auth/** (main process). */
import { logError } from './error-log'
export const DESKTOP_APP_ORIGIN = 'app://'

/** Origins trusted only outside production: the dev servers and the compose network's names. */
export const DEV_ONLY_ORIGINS: readonly string[] = [
  'http://localhost:5173',
  'http://localhost:3100',
  'http://api:3001',
  'http://admin:3100',
]

/**
 * Sign-in attempts per client address (Better Auth's rate limiter, memory storage: one server
 * process). Better Auth's own default is 3 per 10 s; a minute's window of 10 is stricter over
 * time (10 rather than 18 a minute) while letting an office behind one address sign in a few
 * people at once.
 */
export const SIGN_IN_RATE_LIMIT = { window: 60, max: 10 } as const

export interface AuthSettings {
  production: boolean
  /** PUBLIC_URL's origin; undefined outside production without PUBLIC_URL (taken from each request, as before). */
  baseURL: string | undefined
  /** Better Auth's trustedOrigins and the API's CORS origins. */
  trustedOrigins: string[]
}

/** Why the settings cannot start a server: one of these fixed sentences (printed on the shared log). */
export type AuthSettingsProblem =
  | 'PUBLIC_URL is not a URL (e.g. https://your-domain.com).'
  | 'PUBLIC_URL must start with https:// (or http:// on this machine).'
  | 'PUBLIC_URL environment variable is not set (e.g. https://your-domain.com).'
export type AuthSettingsResult = { ok: true; settings: AuthSettings } | { ok: false; error: AuthSettingsProblem }

export function authSettingsFrom(env: Readonly<Record<string, string | undefined>>): AuthSettingsResult {
  const production = env.NODE_ENV?.trim().toLowerCase() === 'production'
  const raw = env.PUBLIC_URL?.trim() ?? ''
  let origin: string | undefined
  if (raw) {
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      return { ok: false, error: 'PUBLIC_URL is not a URL (e.g. https://your-domain.com).' }
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return { ok: false, error: 'PUBLIC_URL must start with https:// (or http:// on this machine).' }
    }
    origin = url.origin
  } else if (production) {
    // Without it Better Auth takes the address from each request's Host header.
    return { ok: false, error: 'PUBLIC_URL environment variable is not set (e.g. https://your-domain.com).' }
  }
  const trustedOrigins = [
    ...(origin ? [origin] : []),
    DESKTOP_APP_ORIGIN,
    ...(production ? [] : DEV_ONLY_ORIGINS),
  ]
  return { ok: true, settings: { production, baseURL: origin, trustedOrigins } }
}

let processSettings: AuthSettings | undefined

/**
 * This process's settings (read once; lib/auth.ts and the API's CORS in app.ts). A server that
 * cannot start says why and stops, like a missing AUTH_SECRET.
 */
export function serverAuthSettings(): AuthSettings {
  if (processSettings) return processSettings
  const result = authSettingsFrom(process.env)
  if (!result.ok) {
    logError('auth', result.error)
    process.exit(1)
  }
  processSettings = result.settings
  return processSettings
}

/** Methods that only read: never refused for where they came from. */
const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * A request that may change something, carries a cookie and names a page sign-in does not trust (audit 2026-12-05
 * 中2, server.md "Requests from another page"). The session cookie is SameSite=Lax, so a page on another subdomain
 * of the same site still gets it sent with a form post — and a `text/plain` form body reaches a route as JSON.
 * Browsers name the page on such a post (`Origin`; a sandboxed frame says `null`), so it is refused unless that is
 * a trusted origin. Without a cookie there is no sign-in to borrow (the relay's tokens, the webhooks' signatures),
 * and without an Origin it is no browser page (the desktop app's main process, git, Slack): both pass.
 */
export function crossSiteRefused(
  request: { method: string; origin: string | undefined; cookie: string | undefined },
  trustedOrigins: readonly string[],
): boolean {
  if (READ_METHODS.has(request.method.toUpperCase())) return false
  if (!request.cookie) return false
  if (request.origin === undefined) return false
  return !trustedOrigins.includes(request.origin)
}
