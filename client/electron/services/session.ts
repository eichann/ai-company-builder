// The signed-in member's session with the ACB server: the cookies from
// sign-in, kept in memory only (never written to disk, never sent to the
// renderer). Every server client (sync, write access, private folders,
// company files, git's credentials) reads them from here.

export interface Session {
  /** The session cookies as the server set them ([] when signed out). */
  cookies(): string[]
  /** After sign-in / sign-up: the response's Set-Cookie values (ignored when there are none). */
  update(cookies: string[]): void
  clear(): void
  /**
   * The account these cookies belong to, once the server confirmed it
   * (/api/me answered); null while signed out or not confirmed yet. New
   * cookies (another sign-in) forget it until the next confirmation.
   */
  userId(): string | null
  setUserId(id: string): void
  /** The Better Auth session token for git's HTTPS credentials ('' when none). */
  gitToken(): string
  /**
   * The sign-in's generation: a new one at every sign-in and sign-out (new cookies, or none). What was asked
   * under one generation is not used under another (electron/account-scope.ts).
   */
  generation(): number
}

/**
 * Extract the Better Auth session token from the session cookies.
 */
export function extractSessionToken(cookies: string[]): string {
  for (const cookie of cookies) {
    // Better Auth session cookie (with or without __Secure- prefix)
    const match = cookie.match(/(?:__Secure-)?better-auth\.session_token=([^;]+)/)
    if (match) {
      let token = match[1]
      try {
        token = decodeURIComponent(token)
      } catch { /* use as-is */ }
      // Better Auth signed cookies: "token.signature" — extract token part only
      const dotIndex = token.indexOf('.')
      if (dotIndex > 0) {
        token = token.slice(0, dotIndex)
      }
      return token
    }
  }
  return ''
}

export function createSession(): Session {
  // Session cookie storage (in-memory for the session)
  let authCookies: string[] = []
  let user: string | null = null
  let generation = 0
  return {
    cookies: () => authCookies,
    update(cookies) {
      if (cookies.length > 0) {
        authCookies = cookies
        user = null
        generation++
      }
    },
    clear() {
      authCookies = []
      user = null
      generation++
    },
    userId: () => user,
    setUserId(id) {
      if (authCookies.length > 0 && id) user = id
    },
    gitToken: () => extractSessionToken(authCookies),
    generation: () => generation,
  }
}
