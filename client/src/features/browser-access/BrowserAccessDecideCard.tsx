import { useRef, useState, type ReactNode } from 'react'
import { Button } from '../../shared/ui/primitives'
import { Facts, InfoCard } from '../../shared/ui/InfoCard'
import { STATE_BOX } from '../../shared/ui/stateStyles'
import { useSettledPress } from '../../shared/hooks/useSettledPress'
import { useIpcEvent } from '../../shared/hooks/useIpcEvent'
import { useWhenVisible } from '../../shared/hooks/useWhenVisible'
import { accessAlerts, accessSettled, BROWSER_ACCESS_WORDS as W } from '../../../shared/browser-access'
import type { BrowserAccessRequestView } from '../../../../shared/types/browser-access-requests'
import { decideBrowserAccess, onNoticesChanged } from './api'
import { More, Sites } from './parts'

/**
 * A press that decides, on this very request: the next one of the 受け箱 comes up under the pointer, so the rest of a double
 * click must not decide it (`useSettledPress`; keyed by what is pressed).
 */
function Decide({ main = false, disabled, onPress, onEarly, children }: { main?: boolean; disabled: boolean; onPress: () => void; onEarly: () => void; children: ReactNode }) {
  return <Button {...useSettledPress({ onPress, onEarly })} variant={main ? 'primary' : 'ghost'} disabled={disabled}>{children}</Button>
}

/**
 * A 「サイトを使えるようにする」 request opened from the 受け箱: an owner / admin decides all of it with one press, on what is on
 * the card (the server refuses a press on anything older). The asker sees here only how it ended. `onDone`: decided here.
 */
export function BrowserAccessDecideCard({ companyId, requestId, onDone }: { companyId: string; requestId: string; onDone?: () => void }) {
  const [request, setRequest] = useState<BrowserAccessRequestView | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)

  const send = async (press: Parameters<typeof decideBrowserAccess>[2]) => {
    if (running.current) return
    running.current = true
    setBusy(true)
    try {
      const r = await decideBrowserAccess(companyId, requestId, press)
      if (r.request) setRequest(r.request)
      setSaid(r.ok ? null : r.said)
      if (r.ok && press.kind !== 'read') onDone?.()
    } catch {
      setSaid(W.failed)
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  const visibleRef = useWhenVisible<HTMLDivElement>(() => { if (!request) void send({ kind: 'read' }) })
  // Another owner / admin decided it, or its asker took it back.
  useIpcEvent(onNoticesChanged, change => { if (change.companyId === companyId && request?.state === 'pending') void send({ kind: 'read' }) })

  const alert = said && <div role="alert" className={`mt-3 rounded-control border px-2 py-1.5 text-small ${STATE_BOX.warn}`}>{said}</div>
  const again = <Button disabled={busy} onClick={() => { void send({ kind: 'read' }) }}>{W.readAgain}</Button>
  const wrap = (children: ReactNode) => <div ref={visibleRef} data-browser-access-decide>{children}</div>

  if (!request) return wrap(<InfoCard label={W.label} state="plain" title={W.label} line={said ? undefined : W.loading} primary={said && again}>{alert}</InfoCard>)
  const asker = request.requestedBy.name ?? W.someone
  const { card } = request
  if (request.state !== 'pending' || !card) {
    const title = { pending: W.waitingTitle, applied: W.appliedTitle, declined: W.declinedTitle, withdrawn: W.withdrawnTitle }[request.state]
    const by = request.state !== 'withdrawn' && request.decidedBy
    return wrap(<InfoCard label={W.label} state={request.state === 'applied' ? 'done' : 'plain'} title={title} line={by ? W.decidedBy(by.name ?? W.admin) : undefined}><Sites sites={request.asks} />{alert}</InfoCard>)
  }
  // Settled meanwhile by another request, or on the admin console: nothing is left to press.
  if (accessSettled(request)) return wrap(<InfoCard label={W.label} state="done" title={W.readyTitle}><Sites sites={request.asks} />{alert}</InfoCard>)
  const early = () => setSaid(W.tooEarly)
  const stopped = card.stops.length > 0
  return wrap(
    <InfoCard label={W.label} state="ask" title={W.decideTitle(asker)} alerts={accessAlerts(card, asker)}
      primary={stopped ? again : <Decide key={`allow${card.seen}`} main disabled={busy} onEarly={early} onPress={() => { void send({ kind: 'approve', seen: card.seen }) }}>{busy ? W.busy : W.allow}</Decide>}
      others={<Decide key={`decline${card.seen}`} disabled={busy} onEarly={early} onPress={() => { void send({ kind: 'decline' }) }}>{W.decline}</Decide>}
      more={<More />}>
      <Sites sites={card.sites} />
      {card.pc.label && <Facts values={[{ label: W.pc, value: card.pc.state === 'pending' ? W.pcWaits(card.pc.label) : card.pc.label }]} />}
      {alert}
    </InfoCard>)
}
