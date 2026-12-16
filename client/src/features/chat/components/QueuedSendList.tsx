import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, ClockCountdown, PencilSimple } from '@phosphor-icons/react'
import type { QueuedSend } from '../queuedSends'

const SMALL_BUTTON = 'flex-shrink-0 rounded-small px-1.5 py-0.5 text-text-muted hover:bg-surface-sunken disabled:opacity-disabled disabled:cursor-not-allowed'

/**
 * Messages waiting for the running turn to end (「応答が終わったら送ります」): each can be put right (直す), moved up or down
 * (they go out as one message, in this order) or taken back into the input (取り消す) — never lost (chat UI memo
 * 2026-12-16, item 4).
 */
export function QueuedSendList({ queuedSends, onCancel, onEdit, onMove }: {
  queuedSends: QueuedSend[]
  onCancel: (index: number) => void
  onEdit?: (index: number, text: string) => void
  onMove?: (index: number, by: -1 | 1) => void
}) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null)
  if (queuedSends.length === 0) return null
  const save = () => {
    if (editing && editing.text.trim()) onEdit?.(editing.index, editing.text.trim())
    setEditing(null)
  }
  return (
    <ul aria-live="polite" aria-label="作業が終わったら送るメッセージ" className="px-4 pt-3 space-y-1">
      {queuedSends.map((item, index) => (
        <li key={index} className="flex items-center gap-2 text-small text-text-muted" data-queued-send={index}>
          <ClockCountdown size={14} aria-hidden="true" className="flex-shrink-0" />
          <span className="flex-shrink-0">{t('chat.queuedSend')}</span>
          {editing?.index === index ? (
            <form className="flex min-w-0 flex-1 items-center gap-1" onSubmit={e => { e.preventDefault(); save() }}>
              <input autoFocus aria-label="送るメッセージを直す" value={editing.text}
                onChange={e => setEditing({ index, text: e.target.value })}
                onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setEditing(null) } }}
                className="min-w-0 flex-1 rounded-small border border-focus-border bg-surface-raised px-1.5 py-0.5 text-small text-text" />
              <button type="submit" disabled={!editing.text.trim()} className={SMALL_BUTTON}>決める</button>
              <button type="button" onClick={() => setEditing(null)} className={SMALL_BUTTON}>やめる</button>
            </form>
          ) : <>
            <span className="min-w-0 truncate text-text">{item.text}</span>
            <span className="ml-auto flex flex-shrink-0 items-center gap-0.5">
              {onEdit && <button type="button" aria-label="直す" title="直す" onClick={() => setEditing({ index, text: item.text })} className={SMALL_BUTTON}><PencilSimple size={12} /></button>}
              {onMove && queuedSends.length > 1 && <>
                <button type="button" aria-label="上へ" title="上へ（先に送る）" disabled={index === 0} onClick={() => onMove(index, -1)} className={SMALL_BUTTON}><ArrowUp size={12} /></button>
                <button type="button" aria-label="下へ" title="下へ（後に送る）" disabled={index === queuedSends.length - 1} onClick={() => onMove(index, 1)} className={SMALL_BUTTON}><ArrowDown size={12} /></button>
              </>}
              <button type="button" onClick={() => onCancel(index)} className={SMALL_BUTTON}>{t('chat.queuedCancel')}</button>
            </span>
          </>}
        </li>
      ))}
    </ul>
  )
}
