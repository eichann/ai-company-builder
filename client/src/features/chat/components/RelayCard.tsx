import { memo, useCallback, useState } from 'react'
import { ArrowRight } from '@phosphor-icons/react'
import { Button } from '../../../shared/ui/primitives'
import { STATE_BOX, type StateBoxTone } from '../../../shared/ui/stateStyles'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { RELAY_CARD_WORDS as W, relayCardActions, type RelayCardRef, type RelayCardState, type RelayCardStatus } from '../../../../shared/relay-card'
import { onRelayChanged, pressRelayCard, readRelayCards, withdrawRelayCard, type RelayCardPort } from '../api'

const TONE: Record<RelayCardState, StateBoxTone> = {
  proposal: 'plain', pending: 'info', sending: 'info', delivered: 'ok', failed: 'error', unsure: 'warn', cancelled: 'plain', dropped: 'plain', unknown: 'plain',
}

/**
 * 「伝える」's card (client/shared/relay-card.ts), drawn by the app — never from the AI's text. What it says of the relay
 * is main's answer, read when shown and again when main says that relay changed. ［伝える］ asks a mark for exactly the
 * words shown at this press; main then sends the words and target it holds for the relay, or nothing.
 */
export const RelayCard = memo(function RelayCard({ card, port }: { card: RelayCardRef; port?: RelayCardPort }) {
  const [status, setStatus] = useState<RelayCardStatus | null>(null)
  const [unread, setUnread] = useState(false)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)

  const read = useCallback(() => {
    void (port ? readRelayCards(card.companyId, card.sourceSessionId, [card.id], port) : readRelayCards(card.companyId, card.sourceSessionId, [card.id]))
      .then(answer => {
        const now = answer?.[card.id]
        if (now) { setStatus(now); setUnread(false) } else setUnread(true)
      })
  }, [card.companyId, card.sourceSessionId, card.id, port])
  // Read once when shown, then whenever main says this relay changed.
  const subscribe = useCallback((listener: (payload: undefined) => void) => {
    listener(undefined)
    const changed = (c: { companyId: string; relayId: string }) => { if (c.relayId === card.id && c.companyId === card.companyId) listener(undefined) }
    return port ? onRelayChanged(changed, port) : onRelayChanged(changed)
  }, [card.id, card.companyId, port])
  useIpcEvent(subscribe, read)

  const act = async (how: 'send' | 'withdraw') => {
    if (busy) return
    setBusy(true)
    setSaid(null)
    try {
      const answer = how === 'send'
        ? await (port ? pressRelayCard(card, port) : pressRelayCard(card))
        : await (port ? withdrawRelayCard(card, port) : withdrawRelayCard(card))
      if (answer.ok) setStatus(answer.status)
      else { setSaid(W.refused[answer.reason]); read() }
    } finally {
      setBusy(false)
    }
  }

  const proposal = card.proposal
  // Sent as とまり's own wording (D-O8): said so, with the member's words it rests on.
  const wording = !proposal && !!card.basis
  const target = status ? (status.targetTitle ?? W.targetGone) : '…'
  const can = status ? relayCardActions(status) : { send: false, drop: false, cancel: false }
  const state = status?.state ?? null
  return (
    <div role="group" aria-label={W.title(target, proposal, wording)} data-relay-card={card.id} data-relay-state={state ?? 'reading'} data-relay-wording={wording ? '' : undefined}
      className={`my-2 rounded-card border p-3 ${STATE_BOX.plain}`}>
      <div className="flex items-center gap-1.5 text-body font-strong text-text">
        <ArrowRight size={14} weight="bold" aria-hidden className="text-text-muted" />
        {W.title(target, proposal, wording)}
      </div>
      <p data-relay-words className="mt-1.5 whitespace-pre-wrap break-words rounded-control bg-surface-sunken px-2 py-1.5 text-body text-text">{card.words}</p>
      {wording && <p data-relay-basis className="mt-1 break-words text-small text-text-muted">{W.basis}「{card.basis}」</p>}
      {card.quote && <p data-relay-quote className="mt-1 whitespace-pre-wrap break-words text-small text-text-muted">{W.quote}{card.quote}</p>}
      <p className="mt-1 text-caption text-text-subtle">{proposal ? W.proposalNote : wording ? W.wordingNote : W.ownNote}</p>
      {state && state !== 'proposal' && (
        <p role="status" className={`mt-2 rounded-control border px-2 py-1 text-small ${STATE_BOX[TONE[state]]}`}>{W.state[state]}</p>
      )}
      {!status && <p className="mt-2 text-small text-text-muted">{unread ? W.state.unknown : W.reading}</p>}
      {said && <p role="alert" className="mt-2 text-small text-danger-text">{said}</p>}
      {(can.send || can.drop || can.cancel) && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {can.send && <Button size="sm" variant="primary" disabled={busy} onClick={() => void act('send')}>{busy ? W.sending : W.send}</Button>}
          {can.drop && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('withdraw')}>{W.drop}</Button>}
          {can.cancel && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('withdraw')}>{W.cancel}</Button>}
        </div>
      )}
    </div>
  )
})
