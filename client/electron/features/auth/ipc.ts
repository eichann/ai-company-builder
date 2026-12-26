// Signing in to the ACB server and the server calls the renderer makes
// directly. The session (cookies, and the token in the sign-in / sign-up
// answer) stays in the main process (services/session.ts): sign-in and sign-up
// answer the renderer only { success, error? }. Sign-in names the server its screen showed:
// main sends the password only when that is still this computer's server (never without one)
// (ipc-and-main-process.md "The invitation's 「アプリを開く」").
//   auth:signUp, auth:signIn, auth:signInAgain, auth:isEnded, auth:signOut, auth:getSession,
//   api:getCompanies, api:createCompany, api:getDepartments

import type { IpcRegistrar } from '../../ipc/registrar'
import type { Session } from '../../services/session'
import type { SignInEnded } from './sign-in-ended'
import { pinAccount, stillCurrent, type AccountPin } from '../../account-scope'
import { logError, logWarn } from '../../app-log'
import { SIGN_IN_WORDS, signInRefusalText } from '../../../shared/sign-in-words'

export interface AuthDeps {
  session: Session
  /** The server's base URL ('' when not configured). */
  serverUrl: () => string
  /**
   * A sign-out begins; this sign-in still holds until it answers. The work done for this person stops here, before the
   * server is told: one that cannot be reached is waited for up to `SIGN_OUT_TIMEOUT_MS`.
   */
  onLeaving: () => void | Promise<void>
  /** After sign-out (also offline): drop everything cached for the old session. */
  onSignedOut: () => void
  /** The server confirmed who is signed in (/api/me, after sign-in and when the session is restored). */
  onSignedIn?: (userId: string, email: string | null) => void
  /** Whether the server ended this sign-in (sign-in-ended.ts): told of every sign-in and sign-out. */
  signInEnded?: SignInEnded
}

// Pressing again would be refused the same way (the screen keeps its address): opening the app again shows the saved one.
export const AUTH_SERVER_CHANGED = 'つなぎ先が変わったため、ログインしませんでした。アプリをいったん閉じて開き直し、表示されるつなぎ先を確かめてからログインしてください。'

/** The address a screen showed is the configured server (trailing slashes aside; '' is never one). */
function sameServer(shown: unknown, configured: string): boolean {
  const bare = (url: string) => url.replace(/\/+$/, '')
  return typeof shown === 'string' && bare(shown) !== '' && bare(shown) === bare(configured)
}

function extractResponseMessageFromJson(data: unknown): string | undefined {
  if (!data || typeof data !== 'object') return undefined
  const record = data as Record<string, unknown>
  const message = record.message
  const error = record.error
  if (typeof message === 'string' && message) return message
  if (typeof error === 'string' && error) return error
  return undefined
}

export interface AuthControls {
  /** The same as auth:signOut: tell the server (best effort), then forget the session here. */
  signOut(): Promise<unknown>
}

const SIGN_OUT_TIMEOUT_MS = 5_000

export function registerAuthIpc(ipc: IpcRegistrar, { session, serverUrl, onLeaving, onSignedOut, onSignedIn, signInEnded }: AuthDeps): AuthControls {
  // A sign-in or sign-up answer is kept only for the sign-in it was asked in (electron/account-scope.ts, one rule):
  // after a sign-out — also before this computer's server changes — or on another server, its cookies are not kept.
  // No account in the pin: an /api/me confirming the earlier sign-in meanwhile does not end this one.
  const source = { serverUrl, cookies: session.cookies, generation: session.generation }
  // `userId`: whose they are, as the server said (null: not said, or a new account). Over a sign-in that ended without a
  // sign-out, another person's first clears what is kept for the one before, as a sign-out does.
  const keepCookies = (asked: AccountPin, cookies: string[], userId: unknown): boolean => {
    if (!stillCurrent(source, asked)) return false
    if (cookies.length > 0 && session.userId() !== null && session.userId() !== userId) onSignedOut()
    session.update(cookies)
    signInEnded?.changed()
    return true
  }
  const confirmed = (userId: string, email: unknown) => {
    try { onSignedIn?.(userId, typeof email === 'string' ? email : null) } catch (error) { logError('auth', 'after sign-in failed', error) }
  }
  async function parseJsonResponseSafe(response: Response): Promise<{
    json: unknown | null
    nonJsonError?: string
  }> {
    const text = await response.text()
    if (!text) {
      return { json: null }
    }

    try {
      return { json: JSON.parse(text) }
    } catch {
      const preview = text.replace(/\s+/g, ' ').slice(0, 120)
      return {
        json: null,
        nonJsonError: `API returned non-JSON response (status ${response.status}) from ${serverUrl()}. Preview: ${preview}`,
      }
    }
  }

  // Auth API handlers
  ipc.handle('auth:signUp', async (_, email: string, password: string, name?: string) => {
    const asked = pinAccount(source)
    const target = serverUrl()
    try {
      const response = await fetch(`${target}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Origin': 'app://',
        },
        body: JSON.stringify({ email, password, name: name || email.split('@')[0] }),
      })

      // Store cookies from response (not when signed out or the server changed meanwhile)
      if (!keepCookies(asked, response.headers.getSetCookie(), null)) return { success: false, error: AUTH_SERVER_CHANGED }

      const { json, nonJsonError } = await parseJsonResponseSafe(response)
      if (nonJsonError) {
        return { success: false, error: nonJsonError }
      }

      const data = json as Record<string, unknown> | null
      if (!response.ok) {
        return { success: false, error: extractResponseMessageFromJson(data) || 'Sign up failed' }
      }
      // Nothing of the answer crosses: better-auth's body carries the session
      // token, and the renderer learns who is signed in from auth:getSession.
      return { success: true }
    } catch (error) {
      logError('auth', 'sign-up failed', error)
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' }
    }
  })

  /** The answer of one sign-in at the server this computer is set to; nothing of it is kept here. */
  async function askSignIn(email: string, password: string, server: unknown): Promise<
    { error: string } | { asked: AccountPin; cookies: string[]; user: { id?: unknown; email?: unknown } | null }
  > {
    // One read: the password goes to exactly the server compared here.
    const target = serverUrl()
    const asked = pinAccount(source)
    // The screen names the server it showed: none, anything saved since, or not a string sends nothing.
    if (!sameServer(server, target)) {
      logWarn('auth', 'sign-in refused: the server on screen is not this computer\'s server')
      return { error: AUTH_SERVER_CHANGED }
    }
    try {
      const response = await fetch(`${target}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Origin': 'app://',
        },
        body: JSON.stringify({ email, password }),
      })
      const { json, nonJsonError } = await parseJsonResponseSafe(response)
      // Signed out or the server changed meanwhile: not this sign-in's answer any more.
      if (!stillCurrent(source, asked)) return { error: AUTH_SERVER_CHANGED }
      if (nonJsonError) {
        // The answer's own text stays here: it is a proxy's page, not words for the member.
        logWarn('auth', 'sign-in answered with something other than JSON', { status: response.status })
        return { error: SIGN_IN_WORDS.serverTrouble }
      }
      const data = json as { code?: unknown; user?: { id?: unknown; email?: unknown } } | null
      if (!response.ok) return { error: signInRefusalText(response.status, data?.code) }
      return { asked, cookies: response.headers.getSetCookie(), user: data?.user ?? null }
    } catch (error) {
      logError('auth', 'sign-in failed', error)
      return { error: SIGN_IN_WORDS.offline }
    }
  }

  // Nothing of the answer crosses: better-auth's body carries the session
  // token (`token`), which stays in main with the cookies.
  ipc.handle('auth:signIn', async (_, email: string, password: string, server: unknown) => {
    const answer = await askSignIn(email, password, server)
    if ('error' in answer) return { success: false, error: answer.error }
    if (!keepCookies(answer.asked, answer.cookies, answer.user?.id)) return { success: false, error: AUTH_SERVER_CHANGED }
    return { success: true }
  })

  // The screen stays as it is, so only the person it belongs to may go on with it: the account the server confirmed for
  // the sign-in that ended. Anyone else's answer is dropped here; they sign in the ordinary way, after a sign-out.
  ipc.handle('auth:signInAgain', async (_, email: string, password: string, server: unknown) => {
    const account = session.userId()
    if (account === null) return { success: false, error: SIGN_IN_WORDS.other }
    const answer = await askSignIn(email, password, server)
    if ('error' in answer) return { success: false, error: answer.error }
    if (answer.user?.id !== account || answer.cookies.length === 0) return { success: false, error: SIGN_IN_WORDS.otherPerson }
    if (!keepCookies(answer.asked, answer.cookies, account)) return { success: false, error: AUTH_SERVER_CHANGED }
    session.setUserId(account)
    confirmed(account, answer.user.email)
    return { success: true }
  })
  ipc.handle('auth:isEnded', () => signInEnded?.ended() ?? false)

  // Signed out on this computer even when the server cannot be told (offline): nothing here may
  // keep using the old session. Also run before this computer's server changes (server-address-ipc.ts).
  async function signOut(): Promise<{ success: boolean; error?: string }> {
    // Whatever fails here, the sign-out goes on.
    try { await onLeaving() } catch (error) { logError('auth', 'stopping what was at work failed', error) }
    try {
      await fetch(`${serverUrl()}/api/auth/sign-out`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Origin': 'app://',
          'Cookie': session.cookies().join('; '),
        },
        signal: AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS),
      })
      return { success: true }
    } catch (error) {
      logError('auth', 'sign-out failed', error)
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' }
    } finally {
      session.clear()
      onSignedOut()
      signInEnded?.changed()
    }
  }

  ipc.handle('auth:signOut', () => signOut())

  ipc.handle('auth:getSession', async () => {
    try {
      const cookies = session.cookies()
      if (cookies.length === 0) {
        return { success: false, user: null }
      }

      const response = await fetch(`${serverUrl()}/api/me`, {
        headers: {
          'Cookie': cookies.join('; '),
        },
      })

      if (!response.ok) {
        return { success: false, user: null }
      }

      const data = await response.json()
      if (data.success && data.data) {
        // Only for the cookies this request carried (a sign-in meanwhile replaced them).
        if (typeof data.data.id === 'string' && session.cookies() === cookies) {
          session.setUserId(data.data.id)
          confirmed(data.data.id, data.data.email)
        }
        return { success: true, user: data.data }
      }
      return { success: false, user: null }
    } catch (error) {
      logError('auth', 'reading the session failed', error)
      return { success: false, user: null }
    }
  })

  // Companies API handlers
  ipc.handle('api:getCompanies', async () => {
    try {
      const response = await fetch(`${serverUrl()}/api/companies`, {
        headers: {
          'Cookie': session.cookies().join('; '),
        },
      })

      const data = await response.json()
      if (!response.ok) {
        return { success: false, error: data.error || 'Failed to fetch companies' }
      }
      return data
    } catch (error) {
      logError('auth', 'listing companies failed', error)
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' }
    }
  })

  ipc.handle('api:createCompany', async (_, name: string) => {
    try {
      const response = await fetch(`${serverUrl()}/api/companies`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Cookie': session.cookies().join('; '),
        },
        body: JSON.stringify({ name }),
      })

      const data = await response.json()
      if (!response.ok) {
        return { success: false, error: data.error || 'Failed to create company' }
      }
      return data
    } catch (error) {
      logError('auth', 'creating a company failed', error)
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' }
    }
  })

  ipc.handle('api:getDepartments', async (_, companyId: string) => {
    try {
      const response = await fetch(`${serverUrl()}/api/companies/${encodeURIComponent(companyId)}/departments`, {
        headers: {
          'Cookie': session.cookies().join('; '),
        },
      })

      const data = await response.json()
      if (!response.ok) {
        return { success: false, error: data.error || 'Failed to fetch departments' }
      }
      return data
    } catch (error) {
      logError('auth', 'listing departments failed', error)
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' }
    }
  })

  return { signOut }
}
