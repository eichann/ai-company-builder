import { betterAuth } from 'better-auth'
import Database from 'better-sqlite3'
import fs from 'fs'
import { AUTH_DB_PATH, DATA_DIR } from './config'
import { serverAuthSettings, SIGN_IN_RATE_LIMIT } from './auth-settings'
import { noteRequestUser } from './request-log'
import { CLIENT_ADDRESS_HEADER } from './address-limit'
import { logCode, logError, logWarn } from './error-log'

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true })
}

// One connection to auth.sqlite for the whole process (Better Auth, user
// lookups, /api/config, the sign-up check), in WAL mode so the many readers
// (every request's session lookup) never wait behind a sign-in's write.
export const authDb = new Database(AUTH_DB_PATH)
authDb.pragma('journal_mode = WAL')
authDb.pragma('busy_timeout = 5000')

// Base URL, trusted origins (lib/auth-settings.ts; server.md "Sign-in (Better Auth)").
const AUTH_SETTINGS = serverAuthSettings()

export const auth = betterAuth({
  database: authDb,
  // Better Auth's own lines quote what a request carried (a callback URL with its query, an error's text): only its
  // level reaches the shared log (#1278). Its messages are not printed.
  // No `level`: with one set, Better Auth also prints an API error's message through its own global logger.
  logger: {
    log: level => logWarn('auth', 'Better Auth reported a problem (its message is not printed)', { level: logCode(level) }),
  },
  // PUBLIC_URL (required in production): never derived from a request's Host header.
  baseURL: AUTH_SETTINGS.baseURL,
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
  },
  session: {
    expiresIn: 60 * 60 * 24 * 7, // 7 days
    updateAge: 60 * 60 * 24, // 1 day
    cookieCache: {
      enabled: true,
      maxAge: 60 * 5, // 5 minutes
    },
  },
  secret: (() => {
    const secret = process.env.AUTH_SECRET
    if (!secret) {
      logError('auth', 'AUTH_SECRET environment variable is not set. Generate one with: openssl rand -base64 32')
      process.exit(1)
    }
    return secret
  })(),
  trustedOrigins: AUTH_SETTINGS.trustedOrigins,
  // Stated rather than left to Better Auth's defaults: on in production (per client address
  // from the socket's peer or, behind a trusted proxy, X-Forwarded-For: advanced.ipAddress below), in memory
  // (one server process).
  rateLimit: {
    enabled: AUTH_SETTINGS.production,
    storage: 'memory',
    customRules: { '/sign-in/*': { ...SIGN_IN_RATE_LIMIT } },
  },
  advanced: {
    // Production: the __Secure- cookie with Secure; always HttpOnly and SameSite=Lax (Better
    // Auth's defaults). The desktop app reads the token with or without the prefix
    // (client/electron/services/session.ts).
    useSecureCookies: AUTH_SETTINGS.production,
    // The client's address for the per-address limit: only the server's own answer (app.ts sets it from the socket's
    // peer and TRUSTED_PROXIES, lib/address-limit.ts), never a forwarded header as the client sent it (audit #10).
    ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
    // The origin check is on everywhere, also under NODE_ENV=test (Better Auth skips it there by
    // default), so tests/security/auth-origins.test.ts runs the check production runs.
    disableOriginCheck: false,
  },
})

// User type for the application
export interface AuthUser {
  id: string
  email: string
  name: string | null
  image: string | null
  emailVerified: boolean
}

/** Look up users by IDs from auth.sqlite. Returns a map of userId -> { email, name } */
export function getUsersByIds(userIds: string[]): Map<string, { email: string; name: string | null }> {
  const result = new Map<string, { email: string; name: string | null }>()
  if (userIds.length === 0) return result

  const placeholders = userIds.map(() => '?').join(',')
  const rows = authDb.prepare(
    `SELECT id, email, name FROM user WHERE id IN (${placeholders})`
  ).all(...userIds) as Array<{ id: string; email: string; name: string | null }>

  for (const row of rows) {
    result.set(row.id, { email: row.email, name: row.name })
  }
  return result
}

// Helper to get user from session
/**
 * The signed-in account of a request. `fresh`: read from the session table, not from the five-minute cookie cache —
 * for a check made again before answering what was read meanwhile (routes/guards.ts `sessionMemberNow`: a session
 * revoked during the read counts at once; Codex round 2).
 */
export async function getUserFromRequest(request: Request, options: { fresh?: boolean } = {}): Promise<AuthUser | null> {
  const session = await auth.api.getSession({
    headers: request.headers,
    ...(options.fresh ? { query: { disableCookieCache: true } } : {}),
  })
  if (!session?.user) return null
  noteRequestUser(request, session.user.id) // the request log prints the id (lib/request-log.ts)

  return {
    id: session.user.id,
    email: session.user.email,
    name: session.user.name ?? null,
    image: session.user.image ?? null,
    emailVerified: session.user.emailVerified,
  }
}
