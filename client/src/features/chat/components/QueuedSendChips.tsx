import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { ClockCountdown, Lightning, PencilSimple, X } from '@phosphor-icons/react'
import type { QueuedSend } from '../queuedSends'

const ACTION = 'inline-flex flex-shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-caption text-text-muted hover:bg-surface-sunken hover:text-text focus-visible:outline-focus-ring'
const DRAG_TYPE = 'application/x-acb-queued-send'

export interface QueuedSendChipsProps {
  items: readonly QueuedSend[]
  /** 今の作業に伝える is offered for this one (the agent can steer, words only, not taken already). */
  canPromote: (item: QueuedSend) => boolean
  onPromote: (id: string) => void
  /** 直す opened: the queue waits for it. */
  onEditStart: (id: string) => void
  /** 直す closed: with the new words (決める), or without (やめる). */
  onEditEnd: (id: string, text?: string) => void
  onMove: (id: string, to: number) => void
  onRemove: (id: string) => void
}

/**
 * Messages sent while the AI works wait here as small chips, 「終わってから送る」 (chat UI memo 2026-12-16 item 4, owner FB
 * on PR #1256: no choice before sending). Pointed at or focused, a chip shows ［今の作業に伝える］［直す］［消す］; it moves
 * by a drag or Alt+↑/↓. They go out as one message, in this order, when the turn ends.
 */
export function QueuedSendChips({ items, canPromote, onPromote, onEditStart, onEditEnd, onMove, onRemove }: QueuedSendChipsProps) {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  if (items.length === 0) return null
  const editingId = editing && items.some(item => item.id === editing.id) ? editing.id : null
  // Each action changes the list at once, so focus lands on the chip it left — or, when that went (sent, told), on the
  // one now in its place — so keyboard use never falls to the page.
  const thenFocus = (id: string, change: () => void) => {
    const at = items.findIndex(item => item.id === id)
    flushSync(change)
    const chips = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-queued-send]') ?? [])]
    ;(chips.find(chip => chip.dataset.queuedSend === id) ?? chips[Math.min(at, chips.length - 1)])?.focus()
  }
  const endEdit = (id: string, text?: string) => thenFocus(id, () => { onEditEnd(id, text); setEditing(null) })
  return (
    <ul ref={listRef} aria-live="polite" aria-label="作業が終わったら送るメッセージ" aria-describedby="queued-send-keys" className="flex flex-col items-end gap-1 px-4 pt-2">
      <span id="queued-send-keys" className="sr-only">Alt と上下の矢印で、送る順番を変えられます</span>
      {items.map((item, index) => {
        const isEditing = editingId === item.id
        const telling = item.hold === 'steering'
        return (
          <li key={item.id} data-queued-send={item.id} tabIndex={isEditing ? -1 : 0} draggable={!isEditing}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            onDragStart={e => { e.dataTransfer.setData(DRAG_TYPE, item.id); e.dataTransfer.effectAllowed = 'move' }}
            onDragOver={e => { if (e.dataTransfer.types.includes(DRAG_TYPE)) e.preventDefault() }}
            onDrop={e => {
              const from = e.dataTransfer.getData(DRAG_TYPE)
              if (!from) return
              e.preventDefault()
              onMove(from, index)
            }}
            onKeyDown={e => {
              if (e.target !== e.currentTarget || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
              e.preventDefault()
              const to = index + (e.key === 'ArrowUp' ? -1 : 1)
              if (to >= 0 && to < items.length) thenFocus(item.id, () => onMove(item.id, to))
            }}
            className={`group relative flex min-w-0 max-w-full cursor-grab gap-1 border border-border-control bg-surface-raised py-0.5 pl-2 pr-1 text-small text-text-muted focus-visible:outline-focus-ring ${isEditing ? 'w-full items-start rounded-small' : 'items-center rounded-full'}`}>
            <ClockCountdown size={13} aria-hidden="true" className="flex-shrink-0" />
            <span className="sr-only">作業が終わったら送ります：</span>
            {isEditing && editing ? (
              <form className="flex min-w-0 flex-1 flex-col gap-1" onSubmit={e => { e.preventDefault(); endEdit(item.id, editing.text.trim()) }}>
                <textarea autoFocus aria-label="送るメッセージを直す" value={editing.text} rows={Math.min(6, editing.text.split('\n').length)}
                  onChange={e => setEditing({ id: item.id, text: e.target.value })}
                  onKeyDown={e => {
                    if (e.nativeEvent.isComposing) return
                    if (e.key === 'Escape') { e.preventDefault(); endEdit(item.id) }
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && editing.text.trim()) { e.preventDefault(); endEdit(item.id, editing.text.trim()) }
                  }}
                  className="min-w-0 resize-none rounded-small border border-focus-border bg-surface px-1.5 py-0.5 text-small text-text" />
                <span className="flex justify-end gap-1">
                  <button type="submit" disabled={!editing.text.trim()} className={`${ACTION} disabled:opacity-disabled`}>決める</button>
                  <button type="button" onClick={() => endEdit(item.id)} className={ACTION}>やめる</button>
                </span>
              </form>
            ) : <>
              <span className="min-w-0 truncate text-text">{item.text}</span>
              {telling
                ? <span className="flex-shrink-0 text-caption">今の作業に伝えています…</span>
                : <span className="hidden flex-shrink-0 items-center group-hover:flex group-focus-within:flex">
                  {canPromote(item) && <button type="button" title="作業の終わりを待たずに、今の作業に伝えます" onClick={() => thenFocus(item.id, () => onPromote(item.id))} className={ACTION}><Lightning size={12} aria-hidden="true" />今の作業に伝える</button>}
                  {!editingId && <button type="button" title="送る前に直す" onClick={() => { onEditStart(item.id); setEditing({ id: item.id, text: item.text }) }} className={ACTION}><PencilSimple size={12} aria-hidden="true" />直す</button>}
                  <button type="button" title="送らずに入力欄へ戻す" onClick={() => onRemove(item.id)} className={ACTION}><X size={12} aria-hidden="true" />消す</button>
                </span>}
            </>}
          </li>
        )
      })}
    </ul>
  )
}
