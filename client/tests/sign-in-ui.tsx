/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the screens before a company opens: the login screen and the server setup
// screen (features/auth), with the preload API faked. Query:
//   ?screen=login (default) | server | offer | app   offer = an invitation link brought a server address; app = the whole
//                                                    app (App.tsx) with nobody signed in yet
//   ?screen=chat-settings  the chat's own settings (AuthSettings); &mode=claude-code (default) | api-key | codex,
//                          &claude=ready (default) | missing | signin  what Claude Code answers (missing / signin: the amber box)
//   ?theme=dark   dark mode (the `dark` class on <html>, as the app sets it)
//   &accept=ok      the offered address is accepted (default: refused with a message)
//   &signedin=1     (screen=app) 山田 太郎 is signed in, with one unsaved tab; __acbSignIn.end() ends their sign-in as main tells it
//   &signin=ok      sign-in succeeds (default: fails with a message, the error box)
//   &validate=hold  a typed address's check answers only at window.__acbSignIn.release() (a slow server)
// A server address containing "bad" is refused, any other is accepted. Calls the page made are
// in window.__acbSignIn.calls; window.__acbSignIn.offer(server) changes the link's address (as a
// newer link would) and accepting checks the address the screen passes against it, as main does.
// Sign-in, like main, sends nothing when the address the screen names (always named) is not the one saved.
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import App from '../src/App'
import { LoginScreen } from '../src/features/auth/components/LoginScreen'
import { ServerSetupScreen } from '../src/features/auth/components/ServerSetupScreen'
import { AuthSettings } from '../src/features/chat/components/ChatAuthSettings'
import type { ClaudeCodeStatus } from '../shared/ipc-contract'
import { emitter, installElectronAPI } from './ui/fixtures/electron-api'
import { publishUnsavedEdits, registerUnsavedEditsSaver } from '../src/shared/lib/unsavedEdits'

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
const screen = params.get('screen') ?? 'login'
const calls: unknown[][] = []
let offered: string | null = screen === 'offer' ? 'https://acb.example.com' : null
// This computer's server (main's config): set by setServerUrl or an accepted link.
let signedIn = screen !== 'app' || params.get('signedin') === '1'
const signInEnds = emitter<boolean>()
if (params.get('signedin') === '1') {
  publishUnsavedEdits(['memo.md'])
  registerUnsavedEditsSaver(async () => { calls.push(['saveTabs']); publishUnsavedEdits([]); return [] })
}
let saved = screen === 'login' || screen === 'app' ? 'https://acb.example.com' : ''
let release: () => void = () => {}
const held = new Promise<void>(resolve => { release = resolve })
;(window as unknown as { __acbSignIn: unknown }).__acbSignIn = { calls, offer: (server: string | null) => { offered = server }, release: () => release(), end: () => signInEnds.emit(true) }

installElectronAPI({
  getServerUrl: async () => 'https://acb.example.com',
  signIn: async (email, _password, server) => {
    calls.push(['signIn', email, server])
    if (server !== saved) return { success: false, error: 'つなぎ先が変わったため、ログインしませんでした。' }
    calls.push(['passwordSentTo', saved])
    signedIn ||= params.get('signin') === 'ok'
    return params.get('signin') === 'ok' ? { success: true } : { success: false, error: 'メールアドレスかパスワードが違います' }
  },
  getSession: async () => (signedIn
    ? { success: true, user: { id: 'u1', email: 'yamada@example.com', name: '山田 太郎', image: null, emailVerified: true } }
    : { success: false, user: null }),
  isSignInEnded: async () => false,
  onSignInEnded: signInEnds.subscribe,
  signInAgain: async (email, _password, server) => {
    calls.push(['signInAgain', email, server])
    if (params.get('signin') !== 'ok') return { success: false, error: 'メールアドレスかパスワードが違います' }
    signInEnds.emit(false)
    return { success: true }
  },
  signOut: async () => { calls.push(['signOut']); signedIn = false; signInEnds.emit(false); return { success: true } },
  getCompanies: async () => ({ success: true, data: [] }),
  validateServerUrl: async url => {
    calls.push(['validateServerUrl', url])
    if (params.get('validate') === 'hold') await held
    return url.includes('bad') ? { valid: false, error: 'このアドレスの会社のサーバーが見つかりません' } : { valid: true }
  },
  setServerUrl: async url => { calls.push(['setServerUrl', url]); saved = url; return { success: true } },
  getAppLinkServerOffer: async () => (offered ? { server: offered } : null),
  acceptAppLinkServer: async shown => {
    calls.push(['acceptAppLinkServer', shown])
    if (shown !== offered) return { success: false, error: '招待のリンクが新しくなりました。' }
    if (params.get('accept') !== 'ok') return { success: false, error: 'つなげませんでした。' }
    saved = offered
    offered = null
    return { success: true }
  },
  dismissAppLinkServer: async () => { calls.push(['dismissAppLinkServer']); offered = null },
  getApiKeyStatus: async () => ({ set: true, last4: 'ab12', encryptionAvailable: false, unreadable: true }),
  getPermissionMode: async () => 'auto',
  getHelperModel: async () => 'sonnet-5-6',
  setHelperModel: async model => { calls.push(['setHelperModel', model]); return true },
  setAuthMode: async () => true,
  getClaudeCodeStatus: async () => claudeStatus,
  getCodexStatus: async () => ({ available: true, authenticated: false, models: [], error: 'Codex にログインしていません' }),
})

const claude = params.get('claude') ?? 'ready'
const claudeStatus: ClaudeCodeStatus = {
  available: claude !== 'missing', authenticated: claude === 'ready', cliPath: null, version: '2.1.0', error: null, checkedAt: 0,
  signIn: { state: claude === 'signin' ? 'signed-out' : 'signed-in' }, signInSupported: true,
  ...(params.get('git') === 'missing' ? { gitMissing: true as const } : {}),
}

function Preview() {
  return (
    <main className="h-screen">
      {screen === 'app' ? <App /> : screen === 'login' ? <LoginScreen serverUrl="https://acb.example.com" />
        : screen === 'chat-settings' ? (
          <div className="mx-auto h-full max-w-[420px]">
            <AuthSettings authMode={(params.get('mode') ?? 'claude-code') as 'claude-code'} claudeCodeAvailable={claude !== 'missing'}
              claudeStatus={claudeStatus} claudeRoot="/tmp/acb-preview" onRecheck={() => calls.push(['recheck'])} onClose={() => calls.push(['close'])} />
          </div>
        )
        : <ServerSetupScreen onComplete={() => calls.push(['complete'])} />}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
