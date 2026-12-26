// Sign-in's access to the main process (the server setup screen, the login
// screen, authStore, the start-up in App.tsx), as small ports over the IPC
// contract (src/shared/ipc/electron-api.ts). Every function takes its port as
// the last parameter, defaulting to window.electronAPI.
// The session (cookies) stays in the main process; these ports never return it.
import type { ElectronPort } from '../../shared/ipc/electron-api'

/** Reading this computer's setting: which company server the app talks to (null when none). */
export type ServerUrlReads = ElectronPort<'getServerUrl'>
/** Changing that setting: where sign-in sends the member's password from now on. */
export type ServerUrlWrites = ElectronPort<'setServerUrl'>
/** Checking a typed address: main contacts that server, so what the member typed leaves the computer. */
export type ServerUrlOutbound = ElectronPort<'validateServerUrl'>

/**
 * The server address an invitation's 「アプリを開く」 link offered (main holds it; null when
 * none, or when the app already has a server).
 */
export type AppLinkReads = ElectronPort<'getAppLinkServerOffer'>
/**
 * Using that address (main checks it answers as an ACB server, then makes it this computer's
 * server: sign-in sends the password there from now on) or forgetting it. The renderer never
 * names the address: main uses the one the link brought, and only when it is still the one
 * the screen showed (`shown`; a newer link in between is refused).
 */
export type AppLinkWrites = ElectronPort<'acceptAppLinkServer' | 'dismissAppLinkServer'>

/**
 * Signing in: the email and password are sent to the company server — only when `server` (the
 * address the screen showed) is still this computer's server; main refuses otherwise.
 */
export type SignInOutbound = ElectronPort<'signIn'>
/** Signing up: the email, password and name are sent and the server creates an account. */
export type SignUpOutbound = ElectronPort<'signUp'>
/**
 * Who is signed in: main asks the company server with the stored session and
 * sends nothing of the member's but who they are (then resumes sending the
 * activity records already waiting for that account).
 */
export type SessionReads = ElectronPort<'getSession'>
/** Signing in again over the screen: main keeps it only for the person the screen belongs to. */
export type SignInAgainOutbound = ElectronPort<'signInAgain'>
/** Whether the server ended this sign-in: what main already found, and each change. */
export type SignInEndedReads = ElectronPort<'isSignInEnded' | 'onSignInEnded'>
/**
 * Signing out: main tells the company server to end the session, then
 * forgets it on this computer even when the server cannot be reached.
 */
export type SignOutOutbound = ElectronPort<'signOut'>

export function getServerUrl(reads: ServerUrlReads = window.electronAPI) {
  return reads.getServerUrl()
}

export function setServerUrl(url: string, writes: ServerUrlWrites = window.electronAPI) {
  return writes.setServerUrl(url)
}

export function validateServerUrl(url: string, outbound: ServerUrlOutbound = window.electronAPI) {
  return outbound.validateServerUrl(url)
}

export function getAppLinkServerOffer(reads: AppLinkReads = window.electronAPI) {
  return reads.getAppLinkServerOffer()
}

export function acceptAppLinkServer(shown: string, writes: AppLinkWrites = window.electronAPI) {
  return writes.acceptAppLinkServer(shown)
}

export function dismissAppLinkServer(writes: AppLinkWrites = window.electronAPI) {
  return writes.dismissAppLinkServer()
}

export function signIn(email: string, password: string, server: string, outbound: SignInOutbound = window.electronAPI) {
  return outbound.signIn(email, password, server)
}

export function signUp(email: string, password: string, name?: string, outbound: SignUpOutbound = window.electronAPI) {
  return outbound.signUp(email, password, name)
}

export function getSession(reads: SessionReads = window.electronAPI) {
  return reads.getSession()
}

export function signInAgain(email: string, password: string, server: string, outbound: SignInAgainOutbound = window.electronAPI) {
  return outbound.signInAgain(email, password, server)
}

/** Hears whether the sign-in ended; a change that came first wins over the state read. Returns the function that stops. */
export function onSignInEnded(listener: (ended: boolean) => void, reads: SignInEndedReads = window.electronAPI): () => void {
  let live = true
  let heard = false
  const off = reads.onSignInEnded(ended => { heard = true; if (live) listener(ended) })
  void reads.isSignInEnded().then(ended => { if (live && !heard && ended) listener(true) }).catch(() => {})
  return () => { live = false; off() }
}

export function signOut(outbound: SignOutOutbound = window.electronAPI) {
  return outbound.signOut()
}
