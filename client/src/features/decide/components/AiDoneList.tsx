// 「AI が済ませたもの」 at the bottom of 決めること (owner-approved demo 第3.1版 F7; decide-list.md "What the AI dealt with by
// itself"): a quiet entry with the count that opens the member's own messages the AI closed without asking them. A row
// opens the contact's card; 「決めることに戻す」 is the type's own 「やることにする」 where the server listed one, 「返事が要る」 makes a
// 返事のお願い for a message the AI judged 「返事は要らない」 (with ［取り消す］ and a way to the contact on the line it leaves).
import { useState } from 'react'
import { CaretDown, CaretRight } from '@phosphor-icons/react'
import type { AiDoneItemView } from '../../../../../shared/types/decide-list'
import { AI_DONE_PUT_BACK_LABELS, AI_DONE_WORDS, needsReplyMadeWords, type AiDoneState } from '../../../../shared/decide-inbox'
import type { PutBackDone } from '../api'

/** 「9:08」 today, else 「12/1」 (this PC's clock: it only says when). */
function shortWhen(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toDateString() === new Date().toDateString() ? `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}` : `${d.getMonth() + 1}/${d.getDate()}`
}

/**
 * What the last press said, on one line above the rows (the row itself leaves the list once 決めること is read again):
 * put back; a 返事のお願い made (［連絡を開く］, ［取り消す］ until pressed, then what the undo said); or, on the row, why not.
 */
type Said =
  | { kind: 'put'; item: AiDoneItemView; done: Extract<PutBackDone, { ok: true }>; undo?: { busy: boolean; words?: string; undone?: true } }
  | { kind: 'failed'; recordId: string; words: string }

interface Props {
  state: AiDoneState
  onOpen: (item: AiDoneItemView) => void
  /** The row's press (what the server listed for it). */
  onPutBack: (item: AiDoneItemView) => Promise<PutBackDone>
  /** ［取り消す］ after 「返事が要る」: null when done, else the words to show. */
  onUndo: (done: { replyRequestId: string; version: number }) => Promise<string | null>
}

const LINK = 'rounded-control text-small text-link hover:underline disabled:opacity-disabled focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring'

export function AiDoneList({ state, onOpen, onPutBack, onUndo }: Props) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<Said | null>(null)
  const undo = async () => {
    if (said?.kind !== 'put' || said.done.kind !== 'needs_reply' || said.undo?.busy || said.undo?.undone) return
    const { done } = said
    setSaid({ ...said, undo: { busy: true } })
    const words = await onUndo({ replyRequestId: done.replyRequestId, version: done.version })
    // Only the line of this very press: another press answered meanwhile keeps its own line (Codex).
    setSaid(cur => (cur?.kind === 'put' && cur.done === done ? { ...cur, undo: words === null ? { busy: false, undone: true } : { busy: false, words } } : cur))
  }
  const undoing = said?.kind === 'put' && said.undo?.busy === true
  const line = said?.kind === 'put' ? (
    <p role="status" data-ai-done-said className="mt-1 flex flex-wrap items-center gap-x-2 text-small text-text-muted">
      {said.done.kind === 'take_up' ? <span>決めることに戻しました。AI がもう一度見ます（やることにしない、にはしません）。</span>
        : said.undo?.undone ? <span>返事のお願いを取り消しました。</span>
        : (
          <>
            <span>{needsReplyMadeWords(said.done.state)}</span>
            <button type="button" data-ai-done-open-contact className={LINK} onClick={() => onOpen(said.item)}>連絡を開く</button>
            <button type="button" data-ai-done-undo className={LINK} disabled={said.undo?.busy} onClick={() => void undo()}>
              {said.undo?.busy ? '取り消しています…' : '取り消す'}
            </button>
            {said.undo?.words && <span role="alert" className="text-caption text-failed-text">{said.undo.words}</span>}
          </>
        )}
    </p>
  ) : null
  if (state.status !== 'ready' || state.answer.total === 0) {
    return line ? <div className="px-3 py-2">{line}</div> : null
  }
  const { items, total, days } = state.answer
  const press = async (item: AiDoneItemView) => {
    if (busy || undoing) return
    setBusy(item.recordId)
    const done = await onPutBack(item)
    setBusy(null)
    setSaid(done.ok ? { kind: 'put', item, done } : { kind: 'failed', recordId: item.recordId, words: done.words })
  }
  return (
    <section aria-label="AI が済ませたもの" data-ai-done className="border-t border-[color:var(--color-border)] px-3 py-2">
      <button type="button" aria-expanded={open} data-ai-done-entry onClick={() => setOpen(!open)}
        className="flex items-center gap-1 rounded-control text-small text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
        {open ? <CaretDown size={12} aria-hidden /> : <CaretRight size={12} aria-hidden />}
        AI が済ませたもの <span className="tabular-nums">{total > 99 ? '99+' : total}件</span>
      </button>
      {line}
      {open && (
        <>
          <p className="mt-1 text-caption text-text-subtle">この {days} 日に、AI があなたに聞かずに済ませた連絡です。違っていたら戻せます。</p>
          <ul className="mt-1">
            {items.map(item => (
              <li key={item.key} data-ai-done-row={item.recordId} className="flex min-w-0 items-center gap-2 py-1">
                <button type="button" onClick={() => onOpen(item)}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-control text-left hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
                  <span className="min-w-0 shrink truncate text-small text-text">{item.title}</span>
                  <span className="min-w-0 flex-1 truncate text-caption text-text-muted">{AI_DONE_WORDS[item.why]}・{shortWhen(item.at)}</span>
                </button>
                {item.putBack && (
                  <button type="button" data-ai-done-put-back={item.putBack} disabled={busy !== null || undoing} onClick={() => void press(item)}
                    className={`shrink-0 ${LINK}`}>
                    {busy === item.recordId ? (item.putBack === 'needs_reply' ? 'しています…' : '戻しています…') : AI_DONE_PUT_BACK_LABELS[item.putBack]}
                  </button>
                )}
                {said?.kind === 'failed' && said.recordId === item.recordId && <span role="alert" className="shrink-0 text-caption text-failed-text">{said.words}</span>}
              </li>
            ))}
          </ul>
          {total > items.length && <p className="mt-1 text-caption text-text-subtle">多いため {items.length} 件まで出しています（全部で {total} 件）。</p>}
        </>
      )}
    </section>
  )
}
