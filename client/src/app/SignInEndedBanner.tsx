import { useState, type FormEvent } from 'react'
import { SIGN_IN_WORDS } from '../../shared/sign-in-words'
import { getServerUrl, onSignInEnded, signInAgain } from '../features/auth/api'
import { LeaveConfirmDialog } from '../features/editor/components/LeaveConfirmDialog'
import { useSaveBeforeLeaving } from '../features/editor/hooks/useSaveBeforeLeaving'
import { useIpcEvent } from '../shared/hooks/useIpcEvent'
import { Dialog, DialogFooter, DialogTitle } from '../shared/ui/Dialog'
import { Button, Callout } from '../shared/ui/primitives'
import { useAuthStore } from '../stores/authStore'
import { useLogout } from './useLogout'

/**
 * 「ログインが切れました」: over the screen, never in place of it, so what is open stays as it is while the same person
 * signs in again; foldable to a small button on the bar at the top (the title bar, a full-screen document's toolbar),
 * where it covers no document: an HTML document hides while anything lies over it (htmlViewer.ts). Anyone else goes through the ordinary sign-out: the tabs are saved, the screen closes.
 */
export function SignInEndedBanner() {
  const user = useAuthStore(s => s.user)
  const [ended, setEnded] = useState(false)
  const [folded, setFolded] = useState(false)
  const [asking, setAsking] = useState(false)
  const leaving = useSaveBeforeLeaving()
  const logout = useLogout(leaving.confirmLeave)
  useIpcEvent(onSignInEnded, now => { setEnded(now); setFolded(false) })
  if (!ended || !user) return null
  return (
    <>
      {!asking && folded && (
        <div className="pointer-events-none fixed inset-x-0 top-1 z-toast flex justify-center" data-testid="sign-in-ended-banner">
          <Button variant="primary" size="sm" className="app-no-drag pointer-events-auto" onClick={() => setFolded(false)}>ログインが切れました</Button>
        </div>
      )}
      {!asking && !folded && <div className="pointer-events-none fixed inset-x-0 top-12 z-toast px-3" data-testid="sign-in-ended-banner">
        <Callout
          tone="warning"
          role="alert"
          className="pointer-events-auto mx-auto max-w-[var(--size-dialog-lg)] shadow-pop"
          title="ログインが切れました"
          action={
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => setAsking(true)}>ログインし直す</Button>
              <Button variant="ghost" onClick={() => setFolded(true)}>小さくする</Button>
            </div>
          }
        >
          いまの内容は古いかもしれません。書きかけは残っています。
        </Callout>
      </div>}
      {asking && (
        <SignInAgain
          email={user.email}
          onClose={() => setAsking(false)}
          onOther={() => { setAsking(false); void logout() }}
        />
      )}
      <LeaveConfirmDialog question={leaving.question} onAnswer={leaving.answer} />
    </>
  )
}

function SignInAgain({ email, onClose, onOther }: { email: string; onClose: () => void; onOther: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || !password) return
    setBusy(true)
    setError(null)
    const server = await getServerUrl().catch(() => null)
    const result = await signInAgain(email, password, server ?? '').catch(() => ({ success: false, error: SIGN_IN_WORDS.other }))
    setBusy(false)
    if (!result.success) { setError(result.error ?? SIGN_IN_WORDS.other); return }
    onClose()
    // What the screens read again when the window comes back to the front, they read now.
    window.dispatchEvent(new Event('focus'))
  }

  return (
    <Dialog onClose={onClose} labelledBy="sign-in-again-title" size="sm" closeOnScrim={false} dismissible={!busy}>
      <form onSubmit={submit}>
        <DialogTitle id="sign-in-again-title">ログインし直す</DialogTitle>
        <p className="mt-2 text-body text-text-muted break-all">{email}</p>
        <label className="mt-4 block">
          <span className="mb-2 block text-body text-text-muted">パスワード</span>
          <input
            type="password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            className="w-full rounded-control border border-border-control bg-bg px-3 py-2 text-text focus:border-focus-border focus:outline-none"
            autoFocus
          />
        </label>
        {error && <p role="alert" className="mt-3 text-body text-danger-text">{error}</p>}
        <button type="button" onClick={onOther} disabled={busy} className="mt-3 text-body text-link hover:underline">別の人でログインする</button>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>やめる</Button>
          <Button variant="primary" type="submit" disabled={busy || !password}>ログイン</Button>
        </DialogFooter>
      </form>
    </Dialog>
  )
}
