import { memo, useId, useRef, useState, type ReactNode } from 'react'
import { Button } from '../../shared/ui/primitives'
import { Facts, InfoCard, MoreSection } from '../../shared/ui/InfoCard'
import { STATE_BOX } from '../../shared/ui/stateStyles'
import { useEventListener } from '../../shared/hooks/useEventListener'
import { useIpcEvent } from '../../shared/hooks/useIpcEvent'
import { useWhenVisible } from '../../shared/hooks/useWhenVisible'
import { accessAlerts, accessSettled, BROWSER_ACCESS_WORDS as W, mayAsk, PURPOSE_MAX, purposeOf, type BrowserAccessAskCall, type BrowserAccessAskState, type BrowserAccessCardRef } from '../../../shared/browser-access'
import { myBrowserAccess, onNoticesChanged } from './api'
import { More, Sites } from './parts'

/**
 * 「サイトを使えるようにするお願い」 in the consultation (client/shared/browser-access.ts): the AI only drew it. One press asks the
 * admins with exactly what is on the card (an owner / admin's own press decides, and the asked work goes on by itself);
 * once decided it offers ［続きを頼む］, once. The reason is the AI's draft, the person's to change.
 */
export const BrowserAccessAskCard = memo(function BrowserAccessAskCard({ card, say }: { card: BrowserAccessCardRef; say?: (text: string) => void }) {
  const [state, setState] = useState<BrowserAccessAskState | null>(null)
  const [purposes, setPurposes] = useState(() => card.asks.map(a => a.purpose))
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const [wentOn, setWentOn] = useState(false)
  const running = useRef(false)
  const shown = useRef<HTMLElement | null>(null)
  const field = useId()
  const asks = card.asks.map((a, i) => ({ ...a, purpose: purposes[i].trim() }))

  const send = async (call: BrowserAccessAskCall): Promise<BrowserAccessAskState | null> => {
    if (running.current) return null
    running.current = true
    setBusy(true)
    try {
      const r = await myBrowserAccess(card.companyId, card.conversationId, call)
      if (r.state) setState(r.state)
      setSaid(r.ok ? null : r.said)
      return r.ok ? r.state : null
    } catch {
      setSaid(W.failed)
      return null
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  // Read with the AI's words when the person's are not whole (an empty reason): what is read is the site, not the reason.
  const read = () => send({ kind: 'read', cardId: card.id, asks: asks.every(a => purposeOf(a.purpose)) ? asks : card.asks })
  const goOn = () => {
    if (wentOn || !say) return
    setWentOn(true)
    say(W.resume)
    // Kept on this PC, so the card drawn again does not offer it a second time.
    void myBrowserAccess(card.companyId, card.conversationId, { kind: 'wentOn', cardId: card.id, asks: card.asks }).catch(() => undefined)
  }
  const visibleRef = useWhenVisible<HTMLElement>(() => { if (!state) void read() })
  const cardRef = (el: HTMLElement | null) => { shown.current = el }
  // Decided meanwhile (its notice came), or back in ACB: looked at again while there is something to wait for.
  const waits = (state?.kind === 'asked' && state.request.state === 'pending' && !accessSettled(state.request)) || (state?.kind === 'refused' && state.retry)
  useEventListener(window, 'focus', () => { void read() }, { enabled: waits })
  useIpcEvent(onNoticesChanged, change => { if (waits && change.companyId === card.companyId) void read() })

  const press = async (seen: string) => {
    const now = await send({ kind: 'ask', cardId: card.id, asks, seen })
    // An owner / admin's own press decided it: the work goes on, unless the card left the screen meanwhile.
    if (now?.kind === 'asked' && now.request.state === 'applied' && shown.current?.isConnected) goOn()
  }

  const alert = said && <div role="alert" className={`mt-3 rounded-control border px-2 py-1.5 text-small ${STATE_BOX.warn}`}>{said}</div>
  const goOnButton = say && !wentOn && <Button variant="primary" onClick={goOn}>{W.goOn}</Button>
  const wrap = (children: ReactNode) => <div ref={el => { visibleRef(el); cardRef(el) }} data-browser-access-ask>{children}</div>

  const ready = (sites: ReactNode, before: boolean) => (
    <InfoCard label={W.label} state="done" title={W.readyTitle} line={wentOn || before ? W.resumed : undefined} primary={!before && goOnButton}>{sites}</InfoCard>)

  if (!state) return wrap(<InfoCard label={W.label} state="plain" title={W.askTitle} line={busy || !said ? W.loading : undefined}>{alert}</InfoCard>)
  if (state.kind === 'refused') {
    return wrap(<InfoCard label={W.label} state="attention" title={W.askTitle} line={state.text}
      primary={state.retry && <Button disabled={busy} onClick={() => { void read() }}>{W.readAgain}</Button>} />)
  }
  if (state.kind === 'asked') {
    const { request } = state
    const who = request.decidedBy?.name ?? W.admin
    const sites = <Sites sites={request.asks} purpose={() => null} />
    if (accessSettled(request)) return wrap(ready(sites, state.wentOn))
    switch (request.state) {
      case 'pending': return wrap(<InfoCard label={W.label} state="awaiting" title={W.waitingTitle} line={W.waitingLine}
        others={<Button variant="ghost" disabled={busy} onClick={() => { void send({ kind: 'withdraw', cardId: card.id }) }}>{W.withdraw}</Button>}>{sites}{alert}</InfoCard>)
      case 'applied': return wrap(<InfoCard label={W.label} state="done" title={W.appliedTitle}
        line={wentOn || state.wentOn ? W.resumed : request.decidedBy && request.decidedBy.userId !== request.requestedBy.userId ? W.decidedBy(who) : undefined}
        primary={!state.wentOn && goOnButton}>{sites}</InfoCard>)
      case 'declined': return wrap(<InfoCard label={W.label} state="plain" title={W.declinedTitle} line={W.declinedLine(who)}>{sites}</InfoCard>)
      case 'withdrawn': return wrap(<InfoCard label={W.label} state="plain" title={W.withdrawnTitle}>{sites}</InfoCard>)
    }
  }
  const { preview, pcLabel } = state
  if (preview.ready) return wrap(ready(<Sites sites={preview.sites} purpose={() => null} />, state.wentOn))
  const whole = asks.every(a => purposeOf(a.purpose))
  const pc = pcLabel ? W.pcToo(pcLabel) : preview.pc.label && (preview.pc.state === 'pending' ? (preview.decides ? W.pcWaits : W.pcWaitsAdmin)(preview.pc.label) : preview.pc.label)
  return wrap(
    <InfoCard label={W.label} state="ask" title={W.askTitle} line={preview.decides ? W.decideOwnLine : W.askLine} alerts={accessAlerts(preview, null)}
      primary={mayAsk(preview) && <Button variant="primary" disabled={busy || !whole} onClick={() => { void press(preview.seen) }}>{busy ? W.busy : preview.decides ? W.allow : W.ask}</Button>}
      note={!whole && W.purposeEmpty}
      more={<More asks={!preview.decides}><MoreSection title={W.moreAddress}>{card.asks.map(a => a.address).join('\n')}</MoreSection></More>}>
      <Sites sites={preview.sites} purpose={i => (
        <label htmlFor={`${field}${i}`} className="mt-3 block text-small text-text-muted">
          {W.purpose}<span className="ml-2">{W.purposeHint}</span>
          <textarea id={`${field}${i}`} value={purposes[i]} rows={2} maxLength={PURPOSE_MAX} disabled={busy}
            onChange={e => { const text = e.target.value.replace(/\s*\n\s*/g, ' '); setPurposes(p => p.map((v, at) => (at === i ? text : v))) }}
            className="mt-1 w-full rounded-control border border-border-control bg-bg p-2 text-body text-text focus:border-focus-border focus:outline-none" />
        </label>
      )} />
      {pc && <Facts values={[{ label: W.pc, value: pc }]} />}
      {alert}
    </InfoCard>)
})
