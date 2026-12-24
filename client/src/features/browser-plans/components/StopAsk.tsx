import { useRef, useState, type ReactNode } from 'react'
import { useEventListener } from '../../../shared/hooks/useEventListener'
import { Question } from '@phosphor-icons/react'
import { Button } from '../../../shared/ui/primitives'
import { BROWSER_STOP_WORDS as W, loginResumeMessage, stopAnswerMessage, type BrowserStopNext, type BrowserStopScreen } from '../../../../shared/browser-operator-trail'
import { BROWSER_SIGN_IN_PLACE } from '../../../../shared/browser-operation'
import { OpenSiteWindow } from '../../../shared/ui/OpenSiteWindow'
import { decideBrowserStop, openBrowserSite, type BrowserStopDecisions } from '../api'

/**
 * What a stopped write task asks the member, first on its card (agent-browser.md "The stopped card asks one thing"):
 * 「決めてほしいこと：…」 with ［そのまま進める］［やめる］, or ［開いてログインする］ (`LoginAsk`). An answer is kept in main bound to this card
 * (`browserLines:decide`, agent-browser.md "The stopped card's answer"), then the member's message — fixed words and the
 * card's id, **never the question** (a page could have shaped it) — goes through the chat's ordinary send (`say`): nothing
 * here reaches the site, and the run that continues takes the answer into its promise. The question is the operator's words
 * (outside text): React text only. Beside it, the screen the operator stopped on (agent-browser.md "The stopped card shows
 * the screen"): an image held in memory only, handed with the card's view — never kept by the chat.
 */
export function StopAsk({ next, companyId, cardId, host, say, screen, decisions, blockRef }: {
  next: BrowserStopNext; companyId: string; cardId?: string; host: string; say?: (text: string) => void; screen?: BrowserStopScreen
  decisions?: BrowserStopDecisions
  /** The question with its buttons, while it waits for the member. */
  blockRef?: (el: HTMLElement | null) => void
}) {
  const [sent, setSent] = useState<'no' | 'pending' | 'sent' | 'failed'>('no')
  const shot = screen ? <StopScreen screen={screen} /> : null
  if (next.kind === 'login') {
    return <LoginAsk resume={next.resume === true} look={next.look === true} companyId={companyId} cardId={cardId} host={host} say={say} decisions={decisions} shot={shot} blockRef={blockRef} />
  }
  const answer = (a: 'proceed' | 'cancel') => {
    if (!say || !cardId || sent !== 'no') return
    setSent('pending')
    void (decisions ? decideBrowserStop(companyId, cardId, a === 'proceed' ? 'proceed' : 'stop', decisions) : decideBrowserStop(companyId, cardId, a === 'proceed' ? 'proceed' : 'stop'))
      .catch(() => ({ ok: false as const, message: W.notKept }))
      .then((r) => {
        if (!r.ok) { setSent('failed'); return }
        setSent('sent')
        say(stopAnswerMessage(a))
      })
  }
  return (
    <div ref={blockRef} data-stop-ask className="mt-2">
      <p className="flex items-start gap-1.5 text-body text-text">
        <Question size={15} weight="bold" aria-hidden className="mt-0.5 shrink-0 text-warning-icon" />
        <span className="min-w-0 break-words"><span className="font-strong">{W.decide}：</span>{next.question}</span>
      </p>
      {/* The run already wrote something: no answer button (it would start the work over as a new run). */}
      {next.kind === 'question' && <p className="mt-1 text-small text-text-muted">{W.askAgain}</p>}
      {next.kind === 'decide' && say && cardId && (sent === 'sent'
        ? <p role="status" className="mt-1 text-small text-text-muted">{W.sent}</p>
        : sent === 'failed'
          ? <p role="status" className="mt-1 text-small text-text-muted">{W.notKept}</p>
          : (
            <>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button variant="primary" size="sm" disabled={sent === 'pending'} onClick={() => answer('proceed')}>{W.proceed}</Button>
                <Button size="sm" disabled={sent === 'pending'} onClick={() => answer('cancel')}>{W.cancel}</Button>
              </div>
              <p className="mt-1 text-small text-text-muted">{W.sendsNote}</p>
            </>
          ))}
      <div className="mt-2 flex flex-wrap gap-2"><OpenSiteWindow open={() => openBrowserSite(companyId, host)} /></div>
      {shot}
    </div>
  )
}

/**
 * ［開いてログインする］ (design memo 「ログインで止まったら続きから」 12-23, choice A): opens the site's window; on a card of a run
 * that wrote nothing (`resume`), main keeps the card waiting, and when the member comes back to this window (it takes the
 * focus again after losing it) main answers `returned` once and the member's fixed message goes to the consultation, so the
 * AI asks again. The sign is the member's own act: a page cannot move ACB's window focus, and no cookie or load of the page
 * counts (Codex review 2, 5). Only the first `returned` main answers ok sends anything (another window, a late focus: none).
 */
function decideLogin(companyId: string, cardId: string, choice: 'login' | 'returned' | 'signedIn', decisions?: BrowserStopDecisions) {
  return (decisions ? decideBrowserStop(companyId, cardId, choice, decisions) : decideBrowserStop(companyId, cardId, choice))
    .catch(() => ({ ok: false as const, message: W.loginGone }))
}

function LoginAsk({ resume, look, companyId, cardId, host, say, decisions, shot, blockRef }: {
  resume: boolean; look: boolean; companyId: string; cardId?: string; host: string; say?: (text: string) => void
  decisions?: BrowserStopDecisions; shot: ReactNode; blockRef?: (el: HTMLElement | null) => void
}) {
  const [state, setState] = useState<'idle' | 'waiting' | 'sent' | 'gone'>('idle')
  const [gone, setGone] = useState<string | null>(null)
  // The site's window was still on its sign-in page when the member came back: ［ログインが済んだので続ける］ is offered.
  const [notYet, setNotYet] = useState(false)
  const goesOn = resume && !!cardId && !!say
  // Came back (ACB's window takes the focus again — it can only after losing it): the member's own act, answered by main once.
  const asked = useRef(false)
  const waiting = state === 'waiting' && !!cardId && !!say
  useEventListener(window, 'focus', () => {
    if (asked.current || !cardId || !say) return
    asked.current = true
    void decideLogin(companyId, cardId, 'returned', decisions).then((r) => {
      if (r.ok) { setState('sent'); say(loginResumeMessage(host)); return }
      // The site's window is still on its sign-in page: the card keeps waiting (the next return is asked again).
      if ('waiting' in r && r.waiting) { setGone(r.message); setNotYet(true); asked.current = false; return }
      setGone(r.message)
      setState('gone')
    })
  }, { enabled: waiting })
  // The member says the sign-in is done (a site may keep its address after it): goes on whatever the address says. Not
  // signed in after all: the next run meets the sign-in page and stops again before anything.
  const goOn = () => {
    if (!cardId || !say || asked.current) return
    asked.current = true
    void decideLogin(companyId, cardId, 'signedIn', decisions).then((r) => {
      asked.current = false
      if (r.ok) { setState('sent'); say(loginResumeMessage(host)); return }
      setGone(r.message)
      setState('gone')
    })
  }
  // The wait is kept in main before the site's window opens, so coming back is never missed (Codex, independent review).
  const open = () => {
    if (!goesOn || state === 'gone') { void openBrowserSite(companyId, host); return }
    void decideLogin(companyId, cardId as string, 'login', decisions).then((r) => {
      if (r.ok) setState('waiting')
      else { setGone(r.message); setState('gone') }
      void openBrowserSite(companyId, host)
    })
  }
  return (
    <div ref={blockRef} data-login-ask className="mt-2">
      {state !== 'sent' && <p className="mb-2 text-small text-text">{BROWSER_SIGN_IN_PLACE}</p>}
      {state !== 'sent' && <Button size="sm" onClick={open}>{W.openSite}</Button>}
      {state === 'sent'
        ? <p role="status" className="mt-1 text-small text-text-muted">{W.loginResuming}</p>
        : state === 'gone'
          ? <p role="status" className="mt-1 text-small text-text-muted">{gone ?? W.loginGone}</p>
          : <p className="mt-1 text-small text-text-muted">{gone ?? (look ? W.loginLook : goesOn ? W.loginNote : W.loginAskAgain)}</p>}
      {waiting && notYet && <Button size="sm" variant="primary" className="mt-1" onClick={goOn}>{W.loginDoneGoOn}</Button>}
      {shot}
    </div>
  )
}

/** The screen the operator stopped on: a JPEG from main's memory (its shape checked by the view's reader). */
function StopScreen({ screen }: { screen: BrowserStopScreen }) {
  return (
    <figure data-stop-screen className="mt-2">
      <img src={`data:${screen.mediaType};base64,${screen.base64}`} alt={W.screen} className="max-h-80 w-auto max-w-full rounded-control border border-border" />
      <figcaption className="mt-1 text-small text-text-muted">{W.screen}</figcaption>
    </figure>
  )
}
