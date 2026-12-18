import { useCallback, useMemo, useRef, useState, type RefObject } from 'react'
import type { UIMessage } from 'ai'
import { CaretDown, CaretUp, MagnifyingGlass, X } from '@phosphor-icons/react'
import { conversationHits, matchRanges } from '../conversationSearch'
import { recordMentionWordsNow, useRecordMentionAnswers } from '../recordMentions'
import { useAppStore } from '../../../stores/appStore'
import { useAuthStore } from '../../../stores/authStore'

/** The highlight the hits' words get (`::highlight(chat-search)` in index.css). */
const HIGHLIGHT = 'chat-search'

/**
 * Marks the words in the drawn messages (CSS Custom Highlight API: nothing is added to the reply's DOM, so a reply's own
 * markup is never touched). A browser without it just shows the jump's ring.
 */
function highlightWords(container: HTMLElement | null, query: string): void {
  const highlights = (globalThis.CSS as { highlights?: Map<string, unknown> } | undefined)?.highlights
  const HighlightCtor = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
  if (!highlights || !HighlightCtor) return
  highlights.delete(HIGHLIGHT)
  if (!container || !query.trim()) return
  const ranges: Range[] = []
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node && ranges.length < 500; node = walker.nextNode()) {
    for (const [start, end] of matchRanges(node.nodeValue ?? '', query, 500 - ranges.length)) {
      const range = document.createRange()
      range.setStart(node, start)
      range.setEnd(node, end)
      ranges.push(range)
    }
  }
  highlights.set(HIGHLIGHT, new HighlightCtor(...ranges))
}

function clearSearchHighlight(): void {
  ;(globalThis.CSS as { highlights?: Map<string, unknown> } | undefined)?.highlights?.delete(HIGHLIGHT)
}

/**
 * 「この相談の中を探す」 (⌘F; chat UI memo 2026-12-16, item 5): under the header, the words, 「n / m 件」 and the way between
 * the hits (Enter / Shift+Enter, ↑ ↓). A hit in an older message not drawn yet is reached too: `onReveal` asks the list
 * to draw back to it (`MessageList` `reveal`) and bring it into view.
 */
export function ConversationSearchBar({ messages, containerRef, onReveal, onClose }: {
  messages: readonly UIMessage[]
  containerRef: RefObject<HTMLDivElement>
  onReveal: (messageId: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  // The hit shown, by message: a title arriving may add a hit before it, and the place follows the message, not the index.
  const [atId, setAtId] = useState<string | null>(null)
  const viewer = useAuthStore(s => s.user?.id ?? '')
  const companyId = useAppStore(s => s.currentCompany?.id)
  const markdown = useAppStore(s => s.chatMarkdownRender)
  const answers = useRecordMentionAnswers(companyId)
  // Read again when a title arrives, so the hits and Enter's search agree with what is drawn.
  const drawn = useMemo(() => ({ markdown, mention: (id: string | null) => recordMentionWordsNow(viewer, companyId, id), answers }), [markdown, viewer, companyId, answers])
  const hits = useMemo(() => conversationHits(messages, query, drawn), [messages, query, drawn])
  const at = Math.max(0, atId === null ? 0 : hits.indexOf(atId))
  // The highlight waits two frames for the list; a newer search, closing or the bar going away calls it off.
  const frame = useRef(0)
  const callOff = () => cancelAnimationFrame(frame.current)
  const gone = useCallback((node: HTMLDivElement | null) => { if (!node) { cancelAnimationFrame(frame.current); clearSearchHighlight() } }, [])
  const go = (index: number, words = query) => {
    callOff()
    const found = conversationHits(messages, words, drawn)
    if (!found.length) { highlightWords(containerRef.current, ''); return }
    const next = (index + found.length) % found.length
    setAtId(found[next])
    onReveal(found[next])
    // After the list drew back to it (two frames: the window widens, then the message lays out).
    frame.current = requestAnimationFrame(() => { frame.current = requestAnimationFrame(() => highlightWords(containerRef.current, words)) })
  }
  const close = () => { callOff(); clearSearchHighlight(); onClose() }
  return (
    <div ref={gone} role="search" aria-label="この相談の中を探す" className="flex flex-shrink-0 items-center gap-1 border-b border-[color:var(--color-border)] px-3 py-1.5">
      <MagnifyingGlass size={14} aria-hidden className="shrink-0 text-text-subtle" />
      <input autoFocus aria-label="この相談の中を探す" placeholder="この相談の中を探す（古いメッセージも探します）" value={query}
        onChange={e => { setQuery(e.target.value); go(0, e.target.value) }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') { e.preventDefault(); go(at + (e.shiftKey ? -1 : 1)) }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() }
        }}
        className="min-w-0 flex-1 bg-transparent text-small text-text outline-none placeholder:text-text-subtle" />
      <span className="shrink-0 text-caption font-normal text-text-muted tabular-nums" aria-live="polite">
        {query.trim() ? (hits.length ? `${Math.min(at, hits.length - 1) + 1} / ${hits.length} 件（新しい順）` : '見つかりません') : ''}
      </span>
      <button type="button" aria-label="ひとつ新しい方へ" title="ひとつ新しい方へ（Shift+Enter）" disabled={hits.length < 2} onClick={() => go(at - 1)} className="rounded-small p-1 text-text-muted hover:bg-surface-sunken disabled:opacity-disabled"><CaretDown size={12} /></button>
      <button type="button" aria-label="ひとつ古い方へ" title="ひとつ古い方へ（Enter）" disabled={hits.length < 2} onClick={() => go(at + 1)} className="rounded-small p-1 text-text-muted hover:bg-surface-sunken disabled:opacity-disabled"><CaretUp size={12} /></button>
      <button type="button" aria-label="探すのをやめる" title="探すのをやめる（Esc）" onClick={close} className="rounded-small p-1 text-text-muted hover:bg-surface-sunken"><X size={12} /></button>
    </div>
  )
}
