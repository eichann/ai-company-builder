import { useRef, useState } from 'react'
import { ArrowCounterClockwise, CaretLeft, MagnifyingGlass, X } from '@phosphor-icons/react'
import type { ChatSessionSummary } from '../../../../shared/chat-history'
import { normalizeSearchText } from '../../../../shared/chat-history-summary'
import { StatusBadge } from '../../../shared/ui/primitives'
import { restoreChatSession, restorePreviousChatVersion } from '../api'
import { useArchivedList, useArchivedSearch, usePreviousVersions } from '../hooks/useArchivedConsultations'
import { conversationLine } from '../conversationRows'

// 「しまったもの」 (archive memo §6, stage B): the consultations put away, search first. The box narrows as the member
// types (the archive's own search, 200 ms after the last key; an IME's unconfirmed text never narrows); empty, the
// newest 50 and 「もっと見る」. A row opens the consultation (opening brings it back to the list, owner decision 1);
// ［戻す］ brings it back without opening it. Copies kept aside when two versions differed show as 「（前の版）」.

const PAGE = 50
const SEARCH_DELAY_MS = 200

function when(at: string): string {
  const d = new Date(at)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

interface Props {
  companyId: string
  onOpenSession: (sessionId: string) => void
  onBack: () => void
}

export function ArchivedConsultations({ companyId, onOpenSession, onBack }: Props) {
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const [error, setError] = useState<string | null>(null)
  const [restoring, setRestoring] = useState<string | null>(null)
  const composing = useRef(false)
  const timer = useRef<number | undefined>(undefined)
  const typed = (next: string) => {
    setText(next)
    window.clearTimeout(timer.current)
    if (composing.current) return
    if (!next.trim()) { setQuery(''); return }
    timer.current = window.setTimeout(() => setQuery(next), SEARCH_DELAY_MS)
  }
  const searching = !!query.trim()
  const list = useArchivedList(companyId, limit)
  const found = useArchivedSearch(companyId, query)
  const previous = usePreviousVersions(companyId, true)
  const needle = normalizeSearchText(query.trim())
  const shownPrevious = searching ? previous.filter(p => normalizeSearchText(p.summary.title).includes(needle)) : previous
  const rows = searching ? found?.hits ?? null : list?.items ?? null

  async function restore(session: ChatSessionSummary) {
    setError(null)
    setRestoring(session.id)
    try {
      const result = await restoreChatSession(companyId, session.id)
      if (result === 'deleted' || result === 'missing') setError('この相談は見つかりませんでした。消されたかもしれません。')
    } catch (e) { setError(e instanceof Error ? e.message : '戻せませんでした。') }
    finally { setRestoring(null) }
  }
  async function openPrevious(key: string) {
    setError(null)
    try {
      const id = await restorePreviousChatVersion(companyId, key)
      if (id) onOpenSession(id)
      else setError('前の版は見つかりませんでした。')
    } catch (e) { setError(e instanceof Error ? e.message : '前の版を戻せませんでした。') }
  }

  const row = (session: ChatSessionSummary) => (
    <div key={session.id} data-archived-row={session.id} className="group mb-1 flex items-start gap-1 rounded-control p-1 hover:bg-surface-sunken">
      <button type="button" onClick={() => onOpenSession(session.id)} title="開くと一覧に戻ります"
        className="min-w-0 flex-1 rounded-control p-1 text-left focus-visible:outline-focus-ring">
        <span className="block truncate text-body font-medium" title={session.title}>{session.title}</span>
        {conversationLine(session) && <span className="mt-0.5 block truncate text-small text-text-muted">{conversationLine(session)}</span>}
        <span className="mt-0.5 block text-caption text-text-subtle">{when(session.updatedAt)}</span>
      </button>
      <button type="button" aria-label={`「${session.title}」を一覧に戻す`} title="一覧に戻す（開きません）" disabled={restoring === session.id}
        onClick={() => void restore(session)}
        className="mt-1 inline-flex shrink-0 items-center gap-1 rounded-control px-1.5 py-1 text-caption text-link hover:bg-selected-bg disabled:opacity-disabled">
        <ArrowCounterClockwise size={12} aria-hidden />戻す
      </button>
    </div>
  )

  return <section aria-label="しまったもの" data-archived-view className="flex min-h-0 flex-1 flex-col">
    <div className="space-y-2 px-3 pb-2">
      <div className="flex items-center gap-1">
        <button type="button" onClick={onBack} aria-label="相談の一覧に戻る" className="rounded-small p-1 hover:bg-surface-sunken"><CaretLeft size={14} /></button>
        <h3 className="text-body font-semibold">しまったもの{list ? `（${list.total}件）` : ''}</h3>
      </div>
      <p className="text-caption text-text-subtle">終わった相談です。開くと、一覧に戻ります。</p>
      <label className="flex items-center gap-2 rounded-control border border-border-control bg-surface-raised px-2 py-2">
        <MagnifyingGlass size={16} className="shrink-0 text-text-subtle" />
        {/* Search first (the memo: a screen that starts with the box). */}
        <input aria-label="しまった相談を検索" placeholder="しまった相談を、名前や中の言葉で探す" value={text} autoFocus
          onChange={e => typed(e.target.value)}
          onCompositionStart={() => { composing.current = true; window.clearTimeout(timer.current) }}
          onCompositionEnd={e => { composing.current = false; typed(e.currentTarget.value) }}
          onKeyDown={e => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); if (text) { setText(''); setQuery('') } else onBack() } }}
          className="w-full min-w-0 bg-transparent text-small outline-none" />
        {text && <button type="button" onClick={() => { setText(''); setQuery('') }} aria-label="検索をクリア"><X size={12} /></button>}
      </label>
      {searching && found && <p className="text-caption text-text-muted" aria-live="polite">{found.complete ? `${found.total}件` : `${found.total}件以上`}</p>}
    </div>
    {error && <p role="alert" className="px-3 pb-2 text-small text-danger-text">{error}</p>}
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      {rows === null
        ? <p className="p-3 text-small text-text-subtle">読み込んでいます</p>
        : rows.length === 0 && shownPrevious.length === 0
          ? <p className="p-3 text-small text-text-subtle">{searching ? '一致する相談がありません。' : 'しまった相談はありません。'}</p>
          : rows.map(row)}
      {!searching && list && list.total > list.items.length && <button type="button" onClick={() => setLimit(value => value + PAGE)}
        className="mt-2 w-full rounded-control border border-border-control bg-surface-raised px-3 py-2 text-small font-medium text-text-muted hover:bg-surface-sunken focus-visible:outline-focus-ring">
        もっと見る<span className="ml-1 font-normal text-text-subtle">（残り{list.total - list.items.length}件）</span>
      </button>}
      {shownPrevious.length > 0 && <section aria-label="前の版" className="mt-3">
        <h4 className="mb-1 px-2 text-caption text-text-muted">前の版（{shownPrevious.length}）</h4>
        {shownPrevious.map(p => <button key={p.key} type="button" data-previous-version={p.key} onClick={() => void openPrevious(p.key)}
          title="別の相談として一覧に戻して開きます" className="mb-1 block w-full rounded-control p-2 text-left hover:bg-surface-sunken focus-visible:outline-focus-ring">
          <span className="flex items-center gap-1.5 text-body font-medium"><span className="min-w-0 truncate">{p.summary.title}（前の版）</span><StatusBadge variant="neutral" compact icon={null}>前の版</StatusBadge></span>
          <span className="mt-0.5 block text-caption text-text-subtle">{when(p.summary.updatedAt)}</span>
        </button>)}
      </section>}
    </div>
  </section>
}
