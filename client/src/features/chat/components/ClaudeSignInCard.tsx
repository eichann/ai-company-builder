import { useState } from 'react'
import { CircleNotch } from '@phosphor-icons/react'
import { CLAUDE_LOGIN_REJECTED_WORDS, CLAUDE_SETUP_GUIDE_URL, claudeAccountNotice, claudeSignedInAs, type ClaudeSignInResult } from '../../../../shared/claude-sign-in'
import type { ClaudeCodeStatus } from '../../../../shared/ipc-contract'
import { cancelClaudeSignIn, openClaudeSignInPage, openInBrowser, startClaudeSignIn } from '../api'
import { claudeSetupStep } from '../claudeSetup'
import { PRIMARY_ACTION } from '../../../shared/ui/buttonStyles'
import { STATE_BOX } from '../../../shared/ui/stateStyles'

/**
 * Getting Claude Code ready without a terminal: install guidance when it is missing, and
 * 「Claude にログインする」, which starts the official CLI's own sign-in in the browser.
 * A login Anthropic no longer accepts (`rejected`: a turn just failed so, or the app's status
 * says so) gets 「ログインし直す」: main signs the CLI out first, then the same sign-in.
 */
export function ClaudeSignInCard({ status, root, onRecheck, rejected = false, onSignedIn }: {
  status: ClaudeCodeStatus | null
  root: string | undefined
  onRecheck: () => void
  /** Shown where a turn failed for the login: asks to sign in again whatever the last status said. */
  rejected?: boolean
  /** After signing in again here: what the member can do next (send the failed message again). */
  onSignedIn?: { label: string; run: () => void }
}) {
  const [waiting, setWaiting] = useState(false)
  const [result, setResult] = useState<ClaudeSignInResult | null>(null)
  const [pageMissing, setPageMissing] = useState(false)
  const step = rejected ? 'sign-in-again' : claudeSetupStep(status)
  const notice = claudeAccountNotice(status?.signIn)
  const signedInAs = claudeSignedInAs(status?.signIn)

  async function signIn() {
    setWaiting(true)
    setResult(null)
    setPageMissing(false)
    try {
      const answer = await startClaudeSignIn(root)
      setResult(answer)
      // Unverified: the chat's own check decides (an unreadable answer opens it, as before).
      if (answer.outcome === 'signed-in' || answer.outcome === 'unverified') onRecheck()
    } catch {
      setResult({ outcome: 'failed', message: 'ログインを始められませんでした。もう一度お試しください。' })
    } finally {
      setWaiting(false)
    }
  }

  async function openPageAgain() {
    setPageMissing(!(await openClaudeSignInPage().catch(() => false)))
  }

  if (step === 'install') {
    return (
      <div className={`space-y-2 rounded-card border p-4 text-left ${STATE_BOX.warn}`}>
        <p className="text-body font-medium text-text">このパソコンに Claude Code が入っていません</p>
        <p className="text-small text-text-muted">AI に相談するには、Anthropic の Claude Code が必要です。入れ方のページを開き、案内のとおりに入れてから「もう一度確かめる」を押してください。</p>
        <div className="flex gap-3 pt-1">
          <button type="button" onClick={() => void openInBrowser(CLAUDE_SETUP_GUIDE_URL)} className="text-small text-link">入れ方を見る</button>
          <button type="button" onClick={onRecheck} className="text-small text-link">もう一度確かめる</button>
        </div>
      </div>
    )
  }

  if (step === 'sign-in-again' && result?.outcome === 'signed-in') {
    return (
      <div className={`space-y-2 rounded-card border p-4 text-left ${STATE_BOX.warn}`}>
        <p className="text-body font-medium text-text" role="status">{result.message}</p>
        {onSignedIn && (
          <button type="button" onClick={onSignedIn.run} className={`mt-1 rounded-control px-4 py-2 text-body font-medium ${PRIMARY_ACTION}`}>
            {onSignedIn.label}
          </button>
        )}
      </div>
    )
  }

  if (step === 'sign-in' || step === 'sign-in-again') {
    const again = step === 'sign-in-again'
    return (
      <div className={`space-y-2 rounded-card border p-4 text-left ${STATE_BOX.warn}`}>
        <p className="text-body font-medium text-text">{again ? 'Claude にログインし直してください' : 'Claude へのログインが必要です'}</p>
        {again && <p className="text-small text-text">{CLAUDE_LOGIN_REJECTED_WORDS}</p>}
        {again && signedInAs && <p className="text-small text-text-muted">{signedInAs}</p>}
        {waiting ? (
          <>
            <p className="flex items-center gap-2 text-small text-text-muted" role="status">
              <CircleNotch size={14} className="animate-spin text-primary" />
              ブラウザで Anthropic のログイン画面を開きました。会社の Claude のアカウントでログインすると、ここに自動で戻ります。
            </p>
            <div className="flex gap-3 pt-1">
              <button type="button" onClick={() => void openPageAgain()} className="text-small text-link">ブラウザが開かないとき</button>
              <button type="button" onClick={() => void cancelClaudeSignIn()} className="text-small text-text-muted">やめる</button>
            </div>
            {pageMissing && <p className="text-small text-text-muted">まだログイン画面の準備ができていません。少し待ってからもう一度押してください。</p>}
          </>
        ) : (
          <>
            <p className="text-small text-text-muted">{again ? 'ボタンを押すと、いまのログインをいったん外してから、' : 'ボタンを押すと、'}ブラウザで Anthropic のログイン画面が開きます。パスワードなどはこのアプリには渡りません。</p>
            {result && result.outcome !== 'signed-in' && <p role="alert" className="text-small text-warning-text">{result.message}</p>}
            <button type="button" onClick={() => void signIn()} className={`mt-1 rounded-control px-4 py-2 text-body font-medium ${PRIMARY_ACTION}`}>
              {again ? 'ログインし直す' : 'Claude にログインする'}
            </button>
          </>
        )}
      </div>
    )
  }

  return notice ? <p className="text-small text-warning-text">{notice}</p> : null
}
