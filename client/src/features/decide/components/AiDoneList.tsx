// 「AI が済ませたもの」 at the bottom of 決めること (owner-approved demo 第3.1版 F7; decide-list.md "What the AI dealt with by
// itself"): a quiet entry with the count that opens the member's own messages the AI closed without asking them. A row
// opens the contact's card; 「決めることに戻す」 is the type's own action the server listed (「やることにする」, 「返事が要る」).
import { useState } from 'react'
import { CaretDown, CaretRight } from '@phosphor-icons/react'
import type { AiDoneItemView, AiDonePutBackAction } from '../../../../../shared/types/decide-list'
import { AI_DONE_PUT_BACK_SAID, AI_DONE_WORDS, type AiDoneState } from '../../../../shared/decide-inbox'

/** 「9:08」 today, else 「12/1」 (this PC's clock: it only says when). */
function shortWhen(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toDateString() === new Date().toDateString() ? `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}` : `${d.getMonth() + 1}/${d.getDate()}`
}

/** What a press said: put back (with which action: the words differ), or the server's / the app's words why not. */
type Said = { recordId: string; ok: true; action: AiDonePutBackAction } | { recordId: string; ok: false; words: string }

interface Props {
  state: AiDoneState
  onOpen: (item: AiDoneItemView) => void
  /** 「決めることに戻す」: null when done, else the words to show. */
  onPutBack: (item: AiDoneItemView) => Promise<string | null>
}

export function AiDoneList({ state, onOpen, onPutBack }: Props) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<Said | null>(null)
  if (state.status !== 'ready' || state.answer.total === 0) {
    return said?.ok ? <p role="status" data-ai-done-said className="px-3 py-2 text-small text-text-muted">{AI_DONE_PUT_BACK_SAID[said.action]}</p> : null
  }
  const { items, total, days } = state.answer
  const press = async (item: AiDoneItemView) => {
    if (busy) return
    setBusy(item.recordId)
    const words = await onPutBack(item)
    setBusy(null)
    setSaid(words === null && item.putBack ? { recordId: item.recordId, ok: true, action: item.putBack } : { recordId: item.recordId, ok: false, words: words ?? '' })
  }
  return (
    <section aria-label="AI が済ませたもの" data-ai-done className="border-t border-[color:var(--color-border)] px-3 py-2">
      <button type="button" aria-expanded={open} data-ai-done-entry onClick={() => setOpen(!open)}
        className="flex items-center gap-1 rounded-control text-small text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
        {open ? <CaretDown size={12} aria-hidden /> : <CaretRight size={12} aria-hidden />}
        AI が済ませたもの <span className="tabular-nums">{total > 99 ? '99+' : total}件</span>
      </button>
      {said?.ok && <p role="status" data-ai-done-said className="mt-1 text-small text-text-muted">{AI_DONE_PUT_BACK_SAID[said.action]}</p>}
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
                  <button type="button" data-ai-done-put-back disabled={busy !== null} onClick={() => void press(item)}
                    className="shrink-0 rounded-control text-small text-link hover:underline disabled:opacity-disabled focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring">
                    {busy === item.recordId ? '戻しています…' : '決めることに戻す'}
                  </button>
                )}
                {said && !said.ok && said.recordId === item.recordId && <span role="alert" className="shrink-0 text-caption text-failed-text">{said.words}</span>}
              </li>
            ))}
          </ul>
          {total > items.length && <p className="mt-1 text-caption text-text-subtle">多いため {items.length} 件まで出しています（全部で {total} 件）。</p>}
        </>
      )}
    </section>
  )
}
