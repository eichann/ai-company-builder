import { memo, useCallback, useRef, useState } from 'react'
import { PlugsConnected } from '@phosphor-icons/react'
import { Button } from '../../../shared/ui/primitives'
import { STATE_BOX } from '../../../shared/ui/stateStyles'
import { useEventListener } from '../../../shared/hooks/useEventListener'
import { BROWSER_PC_WORDS } from '../../../../shared/browser-device'
import { BROWSER_PC_CARD_WORDS as W, type BrowserPcCardRef } from '../../../../shared/browser-pc-card'
import { useBrowserPc } from '../hooks/useBrowserPc'

/**
 * 「ブラウザ操作を使う準備」 (client/shared/browser-pc-card.ts), drawn by the app in the reply whose AI was asked to use a site
 * and could not: the one next thing, and then the asked work goes on. ［この PC を登録する］ is Settings' own press (same
 * hook, same main-window check, the server decides). Usable at once (an owner / admin's PC): the consultation goes on by
 * itself. Waiting for an administrator: the card says so, looks again when the member comes back to ACB, and then offers
 * ［続きを頼む］. `wentOn`: the consultation is past this card, so it only says so (browserPcOpen.ts).
 */
export const BrowserPcCard = memo(function BrowserPcCard({ card, say, wentOn }: { card: BrowserPcCardRef; say?: (text: string) => void; wentOn: boolean }) {
  return (
    <div role="group" aria-label={W.heading} data-browser-pc-card className={`my-2 rounded-card border p-3 ${STATE_BOX.plain}`}>
      <div className="flex items-center gap-1.5 text-body font-strong text-text">
        <PlugsConnected size={15} weight="bold" aria-hidden className="text-text-muted" />
        {W.heading}
      </div>
      {wentOn ? <p className="mt-2 text-small text-text-muted">{W.wentOn}</p>
        : card.why === 'cannot' ? <p className="mt-2 text-small text-text">{BROWSER_PC_WORDS.unavailable}</p>
          : card.why === 'agent' ? <OtherAgent agent={card.agent} say={say} />
            : <ThisPc companyId={card.companyId} why={card.why} say={say} />}
    </div>
  )
})

const Stopped = () => <p className="mt-2 text-small text-text-muted">{W.stopped}</p>
const Said = () => <p role="status" className="mt-2 text-small text-text-muted">{W.resumed}</p>

function OtherAgent({ agent, say }: { agent: string; say?: (text: string) => void }) {
  const [said, setSaid] = useState(false)
  if (said) return <Said />
  return (
    <>
      <Stopped />
      <p className="mt-1 text-small text-text">{W.agent(agent)}</p>
      {say && <Button size="sm" className="mt-2" onClick={() => { setSaid(true); say(W.resume) }}>{W.agentGoOn}</Button>}
    </>
  )
}

function ThisPc({ companyId, why, say }: { companyId: string; why: 'register' | 'waiting' | 'again'; say?: (text: string) => void }) {
  const [said, setSaid] = useState(false)
  /** The member pressed ［この PC を登録する］ here and its answer has not come: only that press goes on by itself. */
  const pressed = useRef(false)
  /** Gone from the screen (another conversation in this tab): a late answer never speaks there. */
  const shown = useRef<HTMLDivElement | null>(null)
  const goOn = () => { if (said || !say) return; setSaid(true); say(W.resume) }
  const pc = useBrowserPc(companyId, state => {
    const mine = pressed.current
    pressed.current = false
    if (mine && state === 'enabled' && shown.current) goOn()
  })
  const state = pc.view?.state
  // Back in ACB (an administrator may have made it usable, or it was registered in Settings): looked at again.
  useEventListener(window, 'focus', () => { void pc.reload() }, { enabled: !pc.busy && state !== 'enabled' })

  const register = () => {
    if (pc.busy || !pc.view) return
    pressed.current = true
    void pc.register(pc.view.suggestedLabel).finally(() => { pressed.current = false })
  }
  const { loadRef } = pc
  const boxRef = useCallback((el: HTMLDivElement | null) => { shown.current = el; loadRef(el) }, [loadRef])
  return (
    <div ref={boxRef} className="mt-1 text-small text-text">
      {(state === 'none' || state === 'revoked' || (!pc.view && !pc.busy && why !== 'waiting')) && <Stopped />}
      {!pc.view && <p>{pc.busy ? W.loading : why === 'waiting' ? W.waiting : W.mainWindow}</p>}
      {state && <p>{state === 'pending' ? W.waiting : BROWSER_PC_WORDS[state]}</p>}
      {(state === 'none' || state === 'revoked') && pc.view && (
        <>
          <p className="mt-1 text-text-muted">{W.label(pc.view.suggestedLabel)}</p>
          <Button size="sm" variant="primary" className="mt-2" disabled={pc.busy} onClick={register}>{state === 'none' ? BROWSER_PC_WORDS.register : BROWSER_PC_WORDS.registerAgain}</Button>
        </>
      )}
      {pc.view && pc.message && <p role="alert" className={`mt-2 rounded-control border px-2 py-1.5 ${STATE_BOX.error}`}>{pc.message}</p>}
      {said ? <Said /> : say && (state === 'enabled' || (!pc.view && !pc.busy && why !== 'waiting')) && (
        <Button size="sm" variant={state === 'enabled' ? 'primary' : 'secondary'} className="mt-2" onClick={goOn}>{state === 'enabled' ? W.goOn : W.registeredGoOn}</Button>
      )}
    </div>
  )
}
