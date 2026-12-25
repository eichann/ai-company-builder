import { memo, useRef, useState } from 'react'
import { HandPointing } from '@phosphor-icons/react'
import { Button } from '../../shared/ui/primitives'
import { STATE_BOX } from '../../shared/ui/stateStyles'
import { useWhenVisible } from '../../shared/hooks/useWhenVisible'
import { Review } from '../settings/components/BrowserRecordingSection'
import { useIpcEvent } from '../../shared/hooks/useIpcEvent'
import { onRecordingChanged, openBrowserSite, showExample, type ShowExamplePort } from './api'
import { OpenSiteWindow } from '../../shared/ui/OpenSiteWindow'
import { BROWSER_SIGN_IN_PLACE } from '../../../shared/browser-operation'
import type { BrowserRecordingEdit, BrowserRecordingResult, BrowserRecordingView } from '../../../shared/browser-recorder'
import { SHOW_EXAMPLE_WORDS as W, type ShowExampleCall, type ShowExampleCardRef, type ShowExampleLine } from '../../../shared/browser-show/example-card'

const WHO: Record<ShowExampleLine['who'], string> = { you: W.whoYou, admin: W.whoAdmin, maker: W.whoMaker, person: W.whoPerson }

/**
 * 「やって見せてください」 (client/shared/browser-show/example-card.ts), drawn by the app — never the AI's text. The member
 * opens the site's window from here, shows the work once, checks the lines and sends them, all inside the consultation;
 * the recording is the one Settings shows. Nothing is sent until ［送る］.
 */
export const ShowExampleCard = memo(function ShowExampleCard({ card, port }: { card: ShowExampleCardRef; port?: ShowExamplePort }) {
  const [view, setView] = useState<BrowserRecordingView | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [ended, setEnded] = useState<'sent' | 'declined' | { writes: number } | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async (call: ShowExampleCall, after?: (r: Extract<BrowserRecordingResult, { ok: true }>) => void) => {
    if (busy) return
    setBusy(true)
    try {
      const r = await showExample(card.companyId, card.conversationId, call, port)
      if (r.ok) { setView(r.view); setMessage(null); after?.(r) } else {
        setMessage(r.message)
        // What main holds now (the recording may have ended elsewhere): the card follows it.
        const now = await showExample(card.companyId, card.conversationId, { kind: 'get', cardId: card.id }, port).catch(() => null)
        if (now?.ok) setView(now.view)
      }
    } catch {
      setMessage(W.failed)
    } finally {
      setBusy(false)
    }
  }

  // Main says what was dropped; without it the recording ended another way (sent from another window), and is not called dropped.
  const discarded = (r: Extract<BrowserRecordingResult, { ok: true }>) => {
    if (r.view.state === 'none' && r.view.dropped) setEnded(r.view.dropped)
    else setMessage(W.gone)
  }

  // A recording ends with its window: opened again after that it would record nothing, so main is asked first.
  const openWindow = async () => {
    const now = await showExample(card.companyId, card.conversationId, { kind: 'get', cardId: card.id }, port)
    if (!now.ok) return now
    setView(now.view)
    if (now.view.state === 'recording') return openBrowserSite(card.companyId, card.host)
    if (now.view.state === 'none') setMessage(W.gone)
    return { ok: true as const }
  }

  // Read once the card is seen: this card's recording already under way shows as it is; one started elsewhere is only said.
  const asked = useRef(false)
  const visibleRef = useWhenVisible<HTMLDivElement>(() => {
    if (asked.current) return
    asked.current = true
    showExample(card.companyId, card.conversationId, { kind: 'get', cardId: card.id }, port)
      .then(r => { if (r.ok) { setView(v => v ?? r.view); if (r.view.state === 'none' && r.view.message === W.elsewhere) setMessage(m => m ?? W.elsewhere) } })
      .catch(() => { /* drawn with its button: the press says what happened */ })
  })

  // The recording ended by itself (its window closed, the connection was lost): what the card says of it goes at once.
  useIpcEvent(onRecordingChanged, change => {
    // A press under way answers for itself.
    if (change.companyId !== card.companyId || !asked.current || ended || busy) return
    void showExample(card.companyId, card.conversationId, { kind: 'get', cardId: card.id }, port).then(r => {
      if (!r.ok) return
      setView(r.view)
      if (r.view.state === 'none' && view && view.state !== 'none') setMessage(r.view.message ?? W.gone)
    }).catch(() => { /* the next press says what happened */ })
  })

  const state = view?.state ?? 'none'
  return (
    <div ref={visibleRef} role="group" aria-label={W.heading(card.host)} data-browser-show-example className={`my-2 rounded-card border p-3 ${STATE_BOX.plain}`}>
      <div className="flex items-center gap-1.5 text-body font-strong text-text">
        <HandPointing size={15} weight="bold" aria-hidden className="text-text-muted" />
        {W.heading(card.host)}
      </div>
      <p className="mt-2 text-small text-text">{W.intro}</p>
      <p className="mt-1 text-small text-text">{BROWSER_SIGN_IN_PLACE}</p>
      <p className={`mt-2 rounded-control border px-2 py-1.5 text-small ${card.test === 'none' && !card.hold ? STATE_BOX.warn : STATE_BOX.info}`}>
        {card.hold ? W.testHold : card.test === 'none' ? W.testNone : W.testYes}
      </p>
      {card.lines.length > 0 && (
        <div className="mt-2">
          <p className="text-small font-strong text-text">{W.missingTitle}</p>
          <ul className="text-small text-text">
            {card.lines.map(l => <li key={l.words}>{`${WHO[l.who]}：${l.words}`}</li>)}
          </ul>
          {card.asked && <p className={`mt-1 rounded-control border px-2 py-1.5 text-small ${STATE_BOX.ok}`}>{card.asked}</p>}
        </div>
      )}
      {ended && <div role="status" className={`mt-2 rounded-control border px-2 py-1.5 text-small ${ended === 'sent' ? STATE_BOX.ok : STATE_BOX.plain}`}>{ended === 'sent' ? W.sentAi : ended === 'declined' ? W.declined : W.dropped(ended.writes)}</div>}
      {!ended && state === 'none' && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void run({ kind: 'start', host: card.host, cardId: card.id, ...(card.hold ? { hold: true as const } : {}) })}>{W.start}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ kind: 'decline', cardId: card.id }, () => setEnded('declined'))}>{W.discard}</Button>
        </div>
      )}
      {!ended && view?.state === 'opened' && (
        <div className="mt-2 space-y-2">
          <p role="status" className={`rounded-control border px-2 py-1.5 text-small ${STATE_BOX.warn}`}>{view.notes[0]}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void run({ kind: 'begin', cardId: card.id })}>{W.begin}</Button>
            <Button size="sm" disabled={busy} onClick={() => void run({ kind: 'front', cardId: card.id })}>{W.front}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ kind: 'discard', cardId: card.id }, discarded)}>{W.discard}</Button>
          </div>
        </div>
      )}
      {!ended && view?.state === 'recording' && (
        <div className="mt-2 space-y-2">
          {view.held
            ? <><p role="status" className={`rounded-control border px-2 py-1.5 text-small ${STATE_BOX.ok}`}>{W.holding}</p><p className="text-small text-text">{W.holdAsk}</p></>
            : <p role="status" className="text-small text-text-muted">{W.recording}</p>}
          {/* The first is how many lines so far; the others say what the person should know of this showing. */}
          {view.notes.slice(1).map(n => <p key={n} role="status" className={`rounded-control border px-2 py-1.5 text-small ${STATE_BOX.warn}`}>{n}</p>)}
          <p className="text-small text-text-muted">{W.talk}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void run({ kind: 'stop', cardId: card.id })}>{W.stop}</Button>
            {view.held ? <Button size="sm" disabled={busy} onClick={() => void run({ kind: 'front', cardId: card.id })}>{W.front}</Button> : <OpenSiteWindow open={openWindow} />}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ kind: 'discard', cardId: card.id }, discarded)}>{W.discard}</Button>
          </div>
        </div>
      )}
      {!ended && view?.state === 'review' && (
        <div className="mt-2 space-y-2">
          <Review
            view={view} busy={busy}
            // Deleting the last line drops the recording too.
            onEdit={(change: BrowserRecordingEdit) => void run({ kind: 'edit', cardId: card.id, change }, r => { if (r.view.state === 'none') discarded(r) })}
            // Sent: main answers `none` once the server took it (a refusal keeps it in review with the server's words).
            onSend={() => void run({ kind: 'send', cardId: card.id }, r => { if (r.view.state === 'none') setEnded('sent') })}
            onDiscard={() => void run({ kind: 'discard', cardId: card.id }, discarded)}
          />
        </div>
      )}
      {message && <div role="alert" className={`mt-2 rounded-control border px-2 py-1.5 text-small ${STATE_BOX.error}`}>{message}</div>}
    </div>
  )
})
