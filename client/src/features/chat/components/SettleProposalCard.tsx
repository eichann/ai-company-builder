import { memo, useContext, useRef, useState } from 'react'
import { Checks } from '@phosphor-icons/react'
import { Button } from '../../../shared/ui/primitives'
import { STATE_BOX, type StateBoxTone } from '../../../shared/ui/stateStyles'
import { useWhenVisible } from '../../../shared/hooks/useWhenVisible'
import { aiAskedUndoStaleText } from '../../../../shared/ai-asked'
import { SETTLE_PROPOSAL_WORDS as W, settleTargets, type SettleItemNow, type SettleOutcome, type SettleProposalCardRef, type SettleProposalItem } from '../../../../shared/settle-proposals'
import { pressSettleProposal, readSettleItems, undoSettled, type SettleProposalPort } from '../api'
import { CardAnsweredContext } from '../cardAnswered'

type UndoState = { kind: 'idle' } | { kind: 'busy' } | { kind: 'undone' } | { kind: 'stale' } | { kind: 'retry'; text: string }

const OUTCOME_TONE: Record<SettleOutcome['kind'], StateBoxTone> = { done: 'ok', untouched: 'plain', changed: 'warn', gone: 'info', error: 'error' }

/**
 * 「まとめて片づける案」 (client/shared/settle-proposals.ts), drawn by the app — never from the AI's text. The card holds ids
 * only: each title and state is read with the member's session when the card comes into view. Nothing changes until the
 * member presses once; then each ticked record is their own action (`tasks:act`), and ［取り消す］ their own undo of it.
 */
export const SettleProposalCard = memo(function SettleProposalCard({ card, port }: { card: SettleProposalCardRef; port?: SettleProposalPort }) {
  const [now, setNow] = useState<Record<string, SettleItemNow> | null>(null)
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(card.items.map(i => i.recordId)))
  const [busy, setBusy] = useState(false)
  const [outcomes, setOutcomes] = useState<Record<string, SettleOutcome> | null>(null)
  const [declined, setDeclined] = useState(false)
  const [undo, setUndo] = useState<Record<string, UndoState>>({})
  const asked = useRef(false)
  // A conversation that keeps count of its cards not pressed yet (とまり's 「頼んだこと」) hears the answer.
  const answered = useContext(CardAnsweredContext)

  const read = () => { void (port ? readSettleItems(card, port) : readSettleItems(card)).then(setNow, () => undefined) }
  const visibleRef = useWhenVisible<HTMLDivElement>(() => { if (!asked.current) { asked.current = true; read() } })

  const shown = (id: string) => now?.[id]?.kind === 'seen'
  const targets = settleTargets(card, ticked, now)
  const someUnread = now !== null && card.items.some(i => now[i.recordId]?.kind === 'unknown')
  const finished = outcomes !== null || declined

  const toggle = (id: string) => setTicked(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const press = async () => {
    if (busy || finished || targets.size === 0) return
    setBusy(true)
    try {
      setOutcomes(await (port ? pressSettleProposal(card, targets, port) : pressSettleProposal(card, targets)))
      answered?.(card.id)
      read()
    } finally {
      setBusy(false)
    }
  }

  const takeBack = async (item: SettleProposalItem, version: number) => {
    const was = undo[item.recordId]?.kind
    if (was === 'busy' || was === 'undone' || was === 'stale') return
    setUndo(s => ({ ...s, [item.recordId]: { kind: 'busy' } }))
    const r = await (port ? undoSettled(card.companyId, item.recordId, version, port) : undoSettled(card.companyId, item.recordId, version))
    setUndo(s => ({ ...s, [item.recordId]: r }))
    if (r.kind !== 'retry') read()
  }

  const doneCount = outcomes ? Object.values(outcomes).filter(o => o.kind === 'done').length : 0
  return (
    <div ref={visibleRef} role="group" aria-label={W.heading(card.items.length)} data-settle-proposal className={`my-2 rounded-card border p-3 ${STATE_BOX.plain}`}>
      <div className="flex items-center gap-1.5 text-body font-strong text-text">
        <Checks size={15} weight="bold" aria-hidden className="text-text-muted" />
        {W.heading(card.items.length)}
      </div>
      <p className="mt-1 text-small text-text-muted">{W.lead}</p>
      <ul className="mt-2 space-y-1.5">
        {card.items.map(item => {
          const seen = now?.[item.recordId]
          const name = seen?.kind === 'seen' ? (seen.title.trim() || W.untitled) : seen?.kind === 'unseen' ? W.unseen : seen?.kind === 'unknown' ? W.unread : W.reading
          const outcome = outcomes?.[item.recordId]
          const u = undo[item.recordId] ?? { kind: 'idle' }
          return (
            <li key={item.recordId} data-settle-item={item.recordId} className="text-small text-text">
              <label className="flex min-w-0 items-center gap-2">
                <input type="checkbox" checked={ticked.has(item.recordId) && shown(item.recordId)} disabled={finished || busy || !shown(item.recordId)}
                  onChange={() => toggle(item.recordId)} aria-label={`${name}を${item.label}`} />
                <span className="min-w-0 flex-1 truncate">「{name}」を{item.label}</span>
                {seen?.kind === 'seen' && seen.stateLabel && <span className="shrink-0 text-text-muted">いま：{seen.stateLabel}</span>}
              </label>
              {outcome && (
                <div className="ml-6 mt-1 flex flex-wrap items-center gap-2">
                  <span role="status" className={`rounded-control border px-2 py-0.5 ${STATE_BOX[OUTCOME_TONE[outcome.kind]]}`}>{outcomeText(item, outcome)}</span>
                  {outcome.kind === 'done' && outcome.undoVersion !== null && (u.kind === 'undone'
                    ? <span className="text-text-muted">{W.undone}</span>
                    : u.kind !== 'stale' && <Button size="sm" variant="secondary" disabled={u.kind === 'busy'} onClick={() => void takeBack(item, outcome.undoVersion as number)}>{u.kind === 'busy' ? W.undoing : W.undo}</Button>)}
                  {u.kind === 'stale' && <span role="status" className="w-full text-text-muted">{aiAskedUndoStaleText(null)}</span>}
                  {u.kind === 'retry' && <span role="alert" className="w-full text-danger-text">{u.text}</span>}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {outcomes && <p role="status" className="mt-2 text-small text-text">{W.summary(doneCount, card.items.length - doneCount)}</p>}
      {declined && <p role="status" className="mt-2 text-small text-text-muted">{W.declined}</p>}
      {!finished && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" disabled={busy || targets.size === 0} onClick={() => void press()}>{busy ? W.pressing : now === null ? W.reading : targets.size === 0 ? W.noneTicked : W.press(targets.size)}</Button>
          {someUnread && <Button size="sm" variant="ghost" disabled={busy} onClick={read}>{W.readAgain}</Button>}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setDeclined(true); answered?.(card.id) }}>{W.decline}</Button>
        </div>
      )}
    </div>
  )
})

function outcomeText(item: SettleProposalItem, o: SettleOutcome): string {
  switch (o.kind) {
    case 'done': return W.done(item.label)
    case 'untouched': return W.untouched
    case 'changed': return W.changed
    case 'gone': return W.gone
    case 'error': return o.text
  }
}
