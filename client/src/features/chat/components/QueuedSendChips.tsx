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
  onPromote: (index: number) => void
  onEdit: (index: number, text: string) => void
  onMove: (from: number, to: number) => void
  onRemove: (index: number) => void
}

/**
 * Messages sent while the AI works wait here as small chips, 「終わってから送る」 (chat UI memo 2026-12-16 item 4, owner FB
 * on PR #1256: no choice before sending). Pointed at or focused, a chip shows ［今の作業に伝える］［直す］［消す］; it moves
 * by a drag or Alt+↑/↓. They go out as one message, in this order, when the turn ends.
 */
export function QueuedSendChips({ items, canPromote, onPromote, onEdit, onMove, onRemove }: QueuedSendChipsProps) {
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  if (items.length === 0) return null
  const save = () => {
    if (editing && editing.text.trim()) onEdit(editing.index, editing.text.trim())
    setEditing(null)
  }
  const moveByKey = (index: number, to: number) => {
    if (to < 0 || to >= items.length) return
    flushSync(() => onMove(index, to))
    listRef.current?.querySelectorAll<HTMLElement>('[data-queued-send]')[to]?.focus()
  }
  return (
    <ul ref={listRef} aria-live="polite" aria-label="作業が終わったら送るメッセージ" aria-describedby="queued-send-keys" className="flex flex-col items-end gap-1 px-4 pt-2">
      <span id="queued-send-keys" className="sr-only">Alt と上下の矢印で、送る順番を変えられます</span>
      {items.map((item, index) => (
        <li key={index} data-queued-send={index} tabIndex={editing?.index === index ? -1 : 0} draggable={editing?.index !== index}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          onDragStart={e => { e.dataTransfer.setData(DRAG_TYPE, String(index)); e.dataTransfer.effectAllowed = 'move' }}
          onDragOver={e => { if (e.dataTransfer.types.includes(DRAG_TYPE)) e.preventDefault() }}
          onDrop={e => {
            const from = Number(e.dataTransfer.getData(DRAG_TYPE))
            if (!e.dataTransfer.types.includes(DRAG_TYPE) || !Number.isInteger(from)) return
            e.preventDefault()
            onMove(from, index)
          }}
          onKeyDown={e => {
            if (e.target !== e.currentTarget || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
            e.preventDefault()
            moveByKey(index, index + (e.key === 'ArrowUp' ? -1 : 1))
          }}
          className="group relative flex min-w-0 max-w-full cursor-grab items-center gap-1 rounded-full border border-border-control bg-surface-raised py-0.5 pl-2 pr-1 text-small text-text-muted focus-visible:outline-focus-ring">
          <ClockCountdown size={13} aria-hidden="true" className="flex-shrink-0" />
          <span className="sr-only">作業が終わったら送ります：</span>
          {editing?.index === index ? (
            <form className="flex min-w-0 items-center gap-1" onSubmit={e => { e.preventDefault(); save() }}>
              <input autoFocus aria-label="送るメッセージを直す" value={editing.text}
                onChange={e => setEditing({ index, text: e.target.value })}
                onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setEditing(null) } }}
                className="min-w-0 rounded-small border border-focus-border bg-surface px-1.5 py-0.5 text-small text-text" />
              <button type="submit" disabled={!editing.text.trim()} className={`${ACTION} disabled:opacity-disabled`}>決める</button>
              <button type="button" onClick={() => setEditing(null)} className={ACTION}>やめる</button>
            </form>
          ) : <>
            <span className="min-w-0 truncate text-text">{item.text}</span>
            <span className="hidden flex-shrink-0 items-center group-hover:flex group-focus-within:flex">
              {canPromote(item) && <button type="button" title="作業の終わりを待たずに、今の作業に伝えます" onClick={() => onPromote(index)} className={ACTION}><Lightning size={12} aria-hidden="true" />今の作業に伝える</button>}
              <button type="button" title="送る前に直す" onClick={() => setEditing({ index, text: item.text })} className={ACTION}><PencilSimple size={12} aria-hidden="true" />直す</button>
              <button type="button" title="送らずに入力欄へ戻す" onClick={() => onRemove(index)} className={ACTION}><X size={12} aria-hidden="true" />消す</button>
            </span>
          </>}
        </li>
      ))}
    </ul>
  )
}
