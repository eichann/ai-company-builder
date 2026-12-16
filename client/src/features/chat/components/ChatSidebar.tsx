import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { startupMark, startupMarkAfterPaint } from '../../../shared/lib/startupTimeline'
import { useInView } from '../../../shared/hooks/useInView'
import { useInterval } from '../../../shared/hooks/useInterval'
import { AppWindow, Archive, ArrowSquareOut, CaretDown, ChatCircleDots, CheckCircle, CircleNotch, Eye, LinkSimple, MagnifyingGlass, MoonStars, Plus, PushPin, PencilSimple, ShieldWarning, Sparkle, Trash, WarningOctagon, X } from '@phosphor-icons/react'
import type { ChatMetadataPatch, ChatSessionSummary } from '../../../../shared/chat-history'
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog'
import { MoreMenu } from '../../../shared/ui/MoreMenu'
import { LINK_VIEWED_HINT, LINK_VIEWED_LABEL, UNLINK_TOPIC_CHANGED, UNLINK_VIEWED_HINT, UNLINK_VIEWED_LABEL, viewedLinkMenu } from '../viewedLink'
import { ThingIcon } from '../../../shared/ui/ThingIcon'
import { NewDot, StatusBadge, Switch } from '../../../shared/ui/primitives'

import { startConsultationDrag } from '../../../shared/lib/dragTypes'
import { paginateConversationRows, buildConversationRows, conversationLine, isEmptyConversation, linkedRecordIds, moreLinksText, rowsAboutRecord, rowsLinkedTo, markMatches, listCountText, consultationCount, type ConversationTab } from '../conversationRows'
import { useConsultationTopics } from '../consultationTopicsStore'
import { groupConversationRows, isSnoozed, nextMorning, type ConsultationStatus, type ConversationGroupKey } from '../consultationStatus'
import { useConsultationStatuses } from '../consultationStatusStore'
import { useCollapsedGroups } from '../hooks/useCollapsedGroups'
import { canCollapse, shownCollapsedGroups } from '../conversationGroups'
import type { ChatWindowStatus } from '../../../../shared/chat-windows'
import { canMoveToWindow, MOVE_WHILE_WORKING, statusOfTab, windowSessionOf, windowTabs } from '../chatWindows'
import { archiveChatSessions, deleteChatSession, patchChatSession, searchChatSessions } from '../api'
import { chatSummaries } from '../chatSummariesStore'
import { useArchivedAbout, useArchivedList, useArchivedSearch } from '../hooks/useArchivedConsultations'
import { ArchivedConsultations } from './ArchivedConsultations'
import { PRIMARY_ACTION } from '../../../shared/ui/buttonStyles'

interface Props {
  companyId: string
  tabs: ConversationTab[]
  activeTabId: string
  onSelectTab: (id: string) => void
  onOpenSession: (id: string) => void
  onCloseTab: (id: string) => void
  onNew: () => void
  onHide: () => void
  /** Consultations other windows show, with their status (「別ウィンドウで開く」). */
  windows?: ReadonlyMap<string, ChatWindowStatus>
  /** Opens it in a window of its own, or brings that window to the front. */
  onOpenInWindow?: (sessionId: string) => void
  /**
   * What the member is viewing now (the record open in the middle): its consultations are listed in a small section
   * above the full list (never hiding it), and 「いま見ているものの相談だけ」 narrows the list to those linked to it.
   */
  focus?: { recordId: string; title: string } | null
  /**
   * 「いま見ているものの相談だけ」 is on: held by the panel (in memory only, stage 5 decision 8), so folding the list, its
   * placement or the frame changing never turns it off; the panel turns it off while nothing is viewed.
   */
  onlyViewed: boolean
  onOnlyViewedChange: (on: boolean) => void
  /**
   * Drawn first in the list, above everything, and kept at the top while the list scrolls (a pinned conversation's row:
   * とまり, composed by the app); `stuck`: the list is scrolled under it, so it draws one line.
   */
  top?: (stuck: boolean) => ReactNode
  /** Consultations the pinned conversation started, each row tagged (とまり's 「とまりから」, composed by the app). */
  started?: PinnedStarted
}

/** The consultations a pinned conversation started (by id) and the tag their rows carry. */
export interface PinnedStarted { ids: ReadonlySet<string>; tag: ReactNode }

const NO_WINDOWS: ReadonlyMap<string, ChatWindowStatus> = new Map()
/** What sticks at the top of the list: opaque (the list's own background), so rows never show through. */
const STUCK = 'sticky z-10 bg-gray-50 dark:bg-zinc-900'
const SEARCH_DELAY_MS = 200
/** Why 「いま見ているものの相談だけ」 cannot be pressed while nothing is open in the middle. */
const NOTHING_VIEWED_REASON = 'やることや案件を開くと、その相談だけに絞れます'

/** The parts of `text` the search matched, marked. */
function Marked({ text, query }: { text: string; query: string }) {
  return <>{markMatches(text, query).map((part, i) => part.hit
    ? <mark key={i} className="bg-amber-200/70 dark:bg-amber-400/25 text-inherit rounded-sm">{part.text}</mark>
    : <span key={i}>{part.text}</span>)}</>
}

/** The row's state at a glance: amber when it is the member's turn (shield: a permission, eye: a review, bubble: a question). */
function StatusIcon({ status }: { status?: ConsultationStatus }) {
  switch (status?.state) {
    case 'needs-you': return status.kind === 'approve'
      ? <ShieldWarning size={14} weight="fill" aria-hidden className="shrink-0 text-amber-500" />
      : status.kind === 'review'
        ? <Eye size={14} weight="bold" aria-hidden className="shrink-0 text-amber-500" />
        : <ChatCircleDots size={14} weight="fill" aria-hidden className="shrink-0 text-amber-500" />
    case 'working': return <CircleNotch size={14} aria-hidden className="shrink-0 animate-spin text-primary" />
    case 'unseen': return <Sparkle size={14} weight="fill" aria-hidden className="shrink-0 text-unread" />
    case 'failed': return <WarningOctagon size={14} weight="fill" aria-hidden className="shrink-0 text-failed-icon" />
    default: return <CheckCircle size={14} aria-hidden className="shrink-0 text-gray-400" />
  }
}

const LINE_TONE: Record<string, string> = {
  'needs-you': 'text-amber-700 dark:text-amber-300',
  failed: 'text-failed-text',
}

/** A group's heading: a fold toggle with its count (「あなたの番」 never folds); a folded group still shows 新着.
 *  Sticky within its section, so the heading of the group being scrolled stays at the top until the next one takes over. */
function GroupHeading({ group, first, count, folded, unread, onToggle, below }: { group: { key: ConversationGroupKey; label: string }; first: boolean; count: number; folded: boolean; unread: boolean; onToggle: (key: ConversationGroupKey) => void; below: number }) {
  const foldable = canCollapse(group.key)
  // The sticky wrapper is opaque (the sidebar's own background) so rows never show through the tinted heading.
  const sticky = `${STUCK} ${first ? 'mt-1' : 'mt-3'} mb-1`
  const tone = `flex w-full items-center justify-between rounded-md border-l-2 px-2 py-1.5 text-caption font-semibold ${group.key === 'needs-you'
    ? 'border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300'
    : 'border-selected-border bg-gray-200/70 dark:bg-zinc-800 text-gray-600 dark:text-zinc-300'}`
  const content = <>
    <span className="flex items-center gap-1">
      {foldable && <CaretDown size={11} weight="bold" aria-hidden className={`transition-transform ${folded ? '-rotate-90' : ''}`} />}
      {group.key === 'pinned' && <PushPin size={11} weight="fill" aria-hidden />}{group.label}
      {unread && <NewDot className="ml-1" />}
    </span>
    {count > 0 && <span className="font-normal tabular-nums text-gray-500 dark:text-zinc-400">{count}件</span>}
  </>
  // Stuck under the pinned row while one is stuck at the top (`below`: its height).
  const at = { top: below }
  if (!foldable) return <h3 className={sticky} style={at}><div className={tone}>{content}</div></h3>
  return <h3 className={sticky} style={at}>
    <button type="button" onClick={() => onToggle(group.key)} aria-expanded={!folded} aria-controls={`conversation-group-${group.key}`}
      className={`${tone} text-left hover:brightness-95 focus-visible:outline-focus-ring`}>{content}</button>
  </h3>
}

/** The last sweep's notice the member closed, per company (a convenience: unreadable → shown again). */
function readSeenSweep(companyId: string): string | null {
  try { return window.localStorage.getItem(`chatArchiveNotice:${companyId}`) } catch { return null }
}
function writeSeenSweep(companyId: string, id: string): void {
  try { window.localStorage.setItem(`chatArchiveNotice:${companyId}`, id) } catch { /* shown again next time */ }
}

export function ChatSidebar({ companyId, tabs, activeTabId, onSelectTab, onOpenSession, onCloseTab, onNew, onHide, windows = NO_WINDOWS, onOpenInWindow, focus, onlyViewed, onOnlyViewedChange, top, started }: Props) {
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([])
  // What the box shows, and what the list is narrowed by: typing settles first, and an IME's
  // unconfirmed text never narrows (the list would jump at every kana).
  const [text, setText] = useState('')
  const [query, setQueryState] = useState('')
  const [historyLimit, setHistoryLimit] = useState(20)
  const reasonId = useId()
  const switchId = useId()
  const composing = useRef(false)
  const searchTimer = useRef<number | undefined>(undefined)
  // A new search starts from the first page again (the panel is keyed by company).
  const setQuery = (next: string) => { window.clearTimeout(searchTimer.current); setQueryState(next); setHistoryLimit(20) }
  const typed = (next: string) => {
    setText(next)
    window.clearTimeout(searchTimer.current)
    if (composing.current) return
    if (!next.trim()) { setQuery(next); return }
    searchTimer.current = window.setTimeout(() => setQuery(next), SEARCH_DELAY_MS)
  }
  const clearSearch = () => { setText(''); setQuery('') }
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  // 「しまったもの（N件）」 at the bottom opens its own screen in the list's place (archive memo §6).
  const [archivedOpen, setArchivedOpen] = useState(false)
  const archived = useArchivedList(companyId, 0)
  const [seenSweep, setSeenSweep] = useState<string | null>(() => readSeenSweep(companyId))
  const sweepNotice = archived?.lastSweep && archived.lastSweep.id !== seenSweep ? archived.lastSweep : null
  const dismissSweep = (id: string) => { setSeenSweep(id); writeSeenSweep(companyId, id) }
  const [editing, setEditing] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [deleting, setDeleting] = useState<ChatSessionSummary | null>(null)
  const busy = useRef(false)
  const refreshRef = useRef<() => void>(() => {})
  // The pinned row stays at the top of the scrolled list (owner FB 2026-12-01 #56): stuck once the line above it scrolled
  // away, then one line; the group headings stick under it.
  const [stuck, setStuck] = useState(false)
  const topEdgeRef = useInView<HTMLDivElement>(inView => setStuck(!inView))
  const [pinnedHeight, setPinnedHeight] = useState(0)
  const pinnedObserver = useRef<ResizeObserver | null>(null)
  const pinnedRef = useCallback((element: HTMLDivElement | null) => {
    pinnedObserver.current?.disconnect()
    pinnedObserver.current = null
    if (!element) { setPinnedHeight(0); return }
    const observer = new ResizeObserver(([entry]) => setPinnedHeight(Math.round(entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height)))
    observer.observe(element)
    pinnedObserver.current = observer
  }, [])

  // One reader for the window (chatSummariesStore.ts): the list once on mount and once after each change notice,
  // notices that arrive while a request runs sharing one more request.
  useEffect(() => {
    let alive = true
    const unsubscribe = chatSummaries.subscribe(companyId, {
      next: result => {
        startupMark('chatList.data', result.length)
        if (alive) { setSessions(result); setError(null); setLoading(false) }
      },
      error: e => { if (alive) { setError(String(e instanceof Error ? e.message : e)); setLoading(false) } },
    })
    refreshRef.current = () => {
      chatSummaries.readFresh(companyId).catch(() => undefined)
    }
    return () => { alive = false; unsubscribe() }
  }, [companyId])

  // Message bodies stay in the main process; it answers which sessions match.
  // While a new answer is pending the previous one stays (no flicker while typing).
  const [contentMatches, setContentMatches] = useState<ReadonlySet<string> | null>(null)
  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) { setContentMatches(null); return }
    let alive = true
    const timer = window.setTimeout(() => {
      searchChatSessions(companyId, trimmed)
        .then(ids => { if (alive) setContentMatches(new Set(ids)) })
        .catch(e => { if (alive) setError(String(e instanceof Error ? e.message : e)) })
    }, 150)
    return () => { alive = false; window.clearTimeout(timer) }
  }, [companyId, query, sessions])

  // The やること / 案件 each consultation is about, as far as the server lets this member read them.
  // Every linked record is asked (the main topic and the others), so a row can say 「ほか N 件」 of readable ones only.
  const topicIds = useMemo(() => sessions.flatMap(s => linkedRecordIds(s)), [sessions])
  const topics = useConsultationTopics(companyId, topicIds)
  // Consultations other windows show are listed as open, with those windows' statuses.
  const allRows = useMemo(() => buildConversationRows(sessions, [...tabs, ...windowTabs(windows, tabs)], query, contentMatches ?? undefined, topics),
    [sessions, tabs, windows, query, contentMatches, topics])
  // Narrowed to what is viewed now by any link (not only the main topic); hiding rows never switches the conversation.
  const viewedId = focus?.recordId ?? null
  const narrowed = onlyViewed && !!viewedId
  const rows = useMemo(() => narrowed && viewedId ? rowsLinkedTo(allRows, viewedId) : allRows, [allRows, narrowed, viewedId])
  // A record open in the middle: its consultations on top (all of them, not only the loaded page), the full list unchanged
  // below with the same rows marked. A search shows only its matches, so the section waits until the box is empty.
  const recordId = focus && !query.trim() ? focus.recordId : null
  // Consultations put away about it are listed too (opening one brings it back).
  const archivedAbout = useArchivedAbout(companyId, recordId)
  const archivedAboutRows = useMemo(() => {
    const live = new Set(sessions.map(s => s.id))
    return buildConversationRows(archivedAbout.filter(s => !live.has(s.id)), [], '', undefined, topics)
  }, [archivedAbout, sessions, topics])
  const about = useMemo(() => recordId ? rowsAboutRecord([...allRows, ...archivedAboutRows], recordId) : null, [allRows, archivedAboutRows, recordId])
  const archivedFound = useArchivedSearch(companyId, query)
  const aboutKeys = useMemo(() => new Set(about?.map(row => row.key)), [about])

  // Each open tab's live status (consultationStatusStore, or the other window's); history rows are done.
  const localStatuses = useConsultationStatuses()
  const statuses = useMemo(() => ({ get: (tabId: string) => statusOfTab(tabId, localStatuses, windows) }), [localStatuses, windows])
  const { visibleRows, remaining } = useMemo(() => paginateConversationRows(rows, historyLimit), [rows, historyLimit])
  // 「明日の朝まで隠す」: the list comes back to a snoozed one by itself when its time comes (checked each minute while any is).
  const [now, setNow] = useState(() => Date.now())
  const anySnoozed = sessions.some(s => isSnoozed(s, now))
  useInterval(() => setNow(Date.now()), anySnoozed ? 60_000 : null)
  const groups = useMemo(() => groupConversationRows(visibleRows, id => statuses.get(id), now), [visibleRows, statuses, now])
  if (!loading) startupMarkAfterPaint('chatList.painted', visibleRows.length)
  // Counts include history not loaded yet (all of it is 終わったもの: closed conversations); a blank new
  // consultation is not counted (`consultationCount`), a search counts its matches.
  const searching = !!query.trim()
  const groupCounts = useMemo(() => new Map(groupConversationRows(rows, id => statuses.get(id), now).map(group => [group.key, consultationCount(group.rows, searching)])), [rows, statuses, searching, now])
  // The header count is what the AI waits for; a blank new conversation is not counted.
  // Folded groups (remembered per company); a search shows every match.
  const { collapsed: storedCollapsed, toggle: toggleGroup } = useCollapsedGroups(companyId)
  const collapsed = useMemo(() => shownCollapsedGroups(storedCollapsed, query), [storedCollapsed, query])
  const yourTurn = useMemo(() => rows.filter(row => row.tab && statuses.get(row.tab.id)?.state === 'needs-you').length, [rows, statuses])

  async function patch(id: string, changes: Pick<ChatMetadataPatch, 'title' | 'titleAutoGenerated' | 'pinned' | 'snoozedUntil' | 'addLink' | 'removeLink'>) {
    try { await patchChatSession(companyId, id, changes); setEditing(null) }
    catch (e) { setError(e instanceof Error ? e.message : '変更を保存できませんでした。') }
  }
  async function unlinkViewed(session: ChatSessionSummary, ref: { kind: 'record'; id: string }) {
    const expected = session.topicRecordId ?? null
    try {
      const after = await patchChatSession(companyId, session.id, { removeLink: ref, ifTopicRecordId: expected })
      if (!after) setError('相談が見つかりませんでした。消されたかもしれません。')
      else if ((after.topicRecordId ?? null) !== expected) setError(UNLINK_TOPIC_CHANGED)
    } catch (e) { setError(e instanceof Error ? e.message : '変更を保存できませんでした。') }
  }
  // A conversation closed before anything was sent is not kept in the history.
  function closeConversation(tabId: string, emptySession?: ChatSessionSummary) {
    onCloseTab(tabId)
    if (emptySession) void deleteChatSession(companyId, emptySession.id).catch(() => {})
  }
  // 「しまう」: the consultation leaves the list (searching still finds it, opening brings it back).
  async function putAway(session: ChatSessionSummary) {
    try {
      const done = await archiveChatSessions(companyId, [session.id])
      if (!done.includes(session.id)) setError('この相談はいましまえません。作業中か、書きかけの文があります。')
    } catch (e) { setError(e instanceof Error ? e.message : 'しまえませんでした。') }
  }
  async function remove() {
    if (!deleting || busy.current) return
    busy.current = true
    try { await deleteChatSession(companyId, deleting.id); setDeleting(null) }
    catch (e) { setError(e instanceof Error ? e.message : '削除できませんでした。') }
    finally { busy.current = false }
  }

  type Row = (typeof rows)[number]
  // Shown in a window of its own: the row brings that window to the front.
  const openRow = ({ tab, session }: Row) => {
    const elsewhere = tab ? windowSessionOf(tab.id) : undefined
    if (elsewhere) onOpenInWindow?.(elsewhere)
    else if (tab) onSelectTab(tab.id)
    else if (session) onOpenSession(session.id)
  }

  // 「…」: link this consultation to what is viewed now as well, or take that link off (never its main topic, never the
  // conversation on screen: decision 4). The store refuses what it must (20 links); its words show as the list's error.
  const linkMenu = (session: ChatSessionSummary) => {
    const menu = viewedLinkMenu(session, viewedId)
    const ref = viewedId ? { kind: 'record' as const, id: viewedId } : null
    return <MoreMenu compact label="つながりの操作" items={[
      { label: LINK_VIEWED_LABEL, hint: menu.add.reason ?? LINK_VIEWED_HINT, disabled: !!menu.add.reason || !ref, onClick: () => { if (ref) void patch(session.id, { addLink: ref }) } },
      // Only while the topic is still what this row showed: a link that became the main topic meanwhile is not taken off here.
      ...(menu.remove && ref ? [{ label: UNLINK_VIEWED_LABEL, hint: UNLINK_VIEWED_HINT, onClick: () => { void unlinkViewed(session, ref) } }] : []),
    ]} />
  }

  // One line of 「この件の相談」: the state, the title and when; the full row (with its buttons) is in the list below.
  const renderAboutRow = (row: Row) => {
    const active = row.tab?.id === activeTabId
    const live = row.tab ? statuses.get(row.tab.id) : undefined
    return <button key={row.key} type="button" onClick={() => openRow(row)} aria-current={active ? 'page' : undefined} data-about-row={row.session?.id ?? row.key}
      className={`flex w-full min-w-0 items-center gap-1.5 rounded-control border px-2 py-1.5 text-left text-small focus-visible:outline-focus-ring ${active ? 'bg-selected-bg border-selected-border' : 'border-transparent hover:bg-surface-sunken'}`}>
      <StatusIcon status={live && live.state !== 'idle' ? live : undefined} />
      <span className="min-w-0 flex-1 truncate" title={row.title}>{row.title}</span>
      <span className="shrink-0 text-caption font-normal text-text-subtle">{row.session ? new Date(row.session.updatedAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric' }) : '未送信'}</span>
    </button>
  }

  // One row of the list.
  const renderRow = (row: Row) => {
    const { session, tab } = row
    const active = tab?.id === activeTabId
    const status = tab ? statuses.get(tab.id) : undefined
    const elsewhere = tab ? windowSessionOf(tab.id) : undefined
    const movable = canMoveToWindow(status)
    const live = status && status.state !== 'idle' ? status : undefined
    // Nothing sent and no draft: closing it leaves nothing in the history.
    const empty = !!tab && !live && isEmptyConversation(session)
    const line = live ? live.line : conversationLine(session)
    return <div key={row.key} className={`mb-1 rounded-control border ${active ? 'bg-selected-bg border-selected-border' : 'border-transparent hover:bg-gray-100 dark:hover:bg-zinc-800'}`} data-conversation-id={session?.id ?? tab?.sessionId ?? row.key} data-status={live?.state ?? 'idle'}
      // A saved consultation dragged onto a やること's 「つながっているもの」 becomes one about it (owner decision 2026-11-03).
      draggable={!!session && editing !== session.id}
      onDragStart={session ? e => startConsultationDrag(e.dataTransfer, { sessionId: session.id, title: row.title, ...(session.topicRecordId ? { topicRecordId: session.topicRecordId } : {}) }) : undefined}>
      {editing === session?.id && session ? <form className="p-2" onSubmit={e => { e.preventDefault(); if (title.trim()) void patch(session.id, { title: title.trim(), titleAutoGenerated: false }) }}>
        <input autoFocus aria-label="相談名" value={title} onChange={e => setTitle(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setEditing(null) }} className="w-full rounded-small border border-focus-border p-1 text-sm bg-white dark:bg-zinc-800" />
        <div className="flex gap-3 mt-2 text-xs"><button type="submit" disabled={!title.trim()} className="text-link">保存</button><button type="button" onClick={() => setEditing(null)}>キャンセル</button></div>
      </form> : <button onClick={() => openRow(row)} aria-current={active ? 'page' : undefined} className="block w-full text-left p-2 focus-visible:outline-focus-ring rounded-control">
        <div className="text-sm font-medium flex items-center gap-1.5" title={row.title}>{(live || session) && <StatusIcon status={live} />}<span className="truncate"><Marked text={row.title} query={query} /></span>{aboutKeys.has(row.key) && <StatusBadge variant="selected" compact icon={null} title="開いているものについての相談">この件</StatusBadge>}{session && started?.ids.has(session.id) && <span data-started-by-pinned className="shrink-0">{started.tag}</span>}{live?.state === 'unseen' && <NewDot className="ml-auto" />}</div>
        {row.linked && <p className="mt-0.5 flex min-w-0 items-center gap-1 text-caption font-normal text-gray-500 dark:text-zinc-400" data-linked-record={row.linked.id}>
          <LinkSimple size={10} className="shrink-0 text-gray-400" aria-hidden /><ThingIcon kind={row.linked.thing} typeLabel={row.linked.typeLabel} label={row.linked.kindName} size={11} />
          <span className="min-w-0 truncate"><Marked text={row.linked.title} query={query} /></span>
          {row.moreLinks > 0 && <span className="shrink-0 text-text-subtle" data-more-links={row.moreLinks}>{moreLinksText(row.moreLinks)}</span>}
        </p>}
        {line && <p className={`text-xs truncate mt-1 ${live ? LINE_TONE[live.state] ?? 'text-gray-500 dark:text-zinc-400' : 'text-gray-500 dark:text-zinc-400'}`}>{line}</p>}
        <div className="flex gap-2 mt-1 text-[10px] text-gray-500"><span>{session ? new Date(session.updatedAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '未送信'}</span>{elsewhere ? <span className="inline-flex items-center gap-0.5 text-link"><AppWindow size={11} aria-hidden />別ウィンドウで表示中</span> : active ? <span className="text-selected-text">表示中</span> : tab ? <span>開いています</span> : null}</div>
      </button>}
      <div className="flex items-center justify-end gap-1 px-2 pb-1">
        {session && <>
          <button aria-label={session.pinned ? 'ピン留めを解除' : 'ピン留め'} title={session.pinned ? 'ピン留めを解除' : 'ピン留め'} onClick={() => void patch(session.id, { pinned: !session.pinned })} className="p-1.5 rounded-small hover:bg-gray-200 dark:hover:bg-zinc-700"><PushPin size={13} weight={session.pinned ? 'fill' : 'regular'} /></button>
          {(() => {
            const snoozed = isSnoozed(session, now)
            const label = snoozed ? '隠すのをやめる' : '明日の朝まで隠す'
            return <button aria-label={label} title={snoozed ? `隠すのをやめる（${new Date(session.snoozedUntil!).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })} まで隠しています）` : '明日の朝まで隠す（「後回し」に移し、朝 8 時に戻します）'}
              data-snooze={snoozed ? 'on' : 'off'} onClick={() => void patch(session.id, { snoozedUntil: snoozed ? null : nextMorning().toISOString() })} className="p-1.5 rounded-small hover:bg-surface-sunken"><MoonStars size={13} weight={snoozed ? 'fill' : 'regular'} /></button>
          })()}
          <button aria-label="名前を編集" title="名前を編集" onClick={() => { setEditing(session.id); setTitle(session.title) }} className="p-1.5 rounded-small hover:bg-gray-200 dark:hover:bg-zinc-700"><PencilSimple size={13} /></button>
          {onOpenInWindow && !elsewhere && <button aria-label="別ウィンドウで開く" title={movable ? '別ウィンドウで開く' : MOVE_WHILE_WORKING} disabled={!movable} onClick={() => onOpenInWindow(session.id)} className="p-1.5 rounded-small hover:bg-gray-200 dark:hover:bg-zinc-700 disabled:opacity-40 disabled:cursor-not-allowed"><ArrowSquareOut size={13} /></button>}
          {!tab && !session.pinned && <button aria-label="しまう" title="しまう（一覧から外します。検索で見つかり、開くと戻ります）" onClick={() => void putAway(session)} className="p-1.5 rounded-small hover:bg-surface-sunken"><Archive size={13} /></button>}
          <button aria-label="相談を削除" title="相談を削除" onClick={() => setDeleting(session)} className="p-1.5 rounded-small text-red-500 hover:bg-red-500/10"><Trash size={13} /></button>
          {linkMenu(session)}
        </>}
        {tab && !elsewhere && tabs.length > 1 && <button aria-label={empty ? '相談を閉じる' : '相談を閉じる（履歴は残ります）'} title={empty ? '相談を閉じる' : '相談を閉じる（履歴は残ります）'} onClick={() => closeConversation(tab.id, empty ? session : undefined)} className="p-1.5 rounded-small hover:bg-gray-200 dark:hover:bg-zinc-700"><X size={13} /></button>}
      </div>
    </div>
  }

  return <aside aria-label="AIへの相談" className="h-full w-64 flex flex-col border-r border-gray-200 dark:border-zinc-800 bg-gray-50 dark:bg-zinc-900 text-gray-900 dark:text-zinc-100">
    <div className="flex items-center gap-2 px-3 pt-3 pb-2">
      <h2 className="text-sm font-semibold">AIへの相談</h2>
      {yourTurn > 0 && <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-caption font-normal text-amber-800 dark:text-amber-300">あなたの番 <b className="tabular-nums">{yourTurn}</b></span>}
      <button onClick={onHide} aria-label="AIへの相談の一覧を閉じる" className="ml-auto p-1.5 rounded-small hover:bg-gray-200 dark:hover:bg-zinc-800"><X size={16} /></button>
    </div>
    {archivedOpen ? <ArchivedConsultations companyId={companyId} onOpenSession={onOpenSession} onBack={() => setArchivedOpen(false)} /> : <>
    <div className="px-3 space-y-3 pb-1">
      <button onClick={onNew} className={`w-full flex items-center justify-center gap-2 rounded-control py-2 text-sm ${PRIMARY_ACTION}`}><Plus size={16} />AIに相談する</button>
      <label className="flex items-center gap-2 rounded-control border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-2 py-2">
        <MagnifyingGlass size={16} className="shrink-0 text-gray-400" />
        <input aria-label="相談を検索" placeholder="相談の名前や、やること・案件の名前で探す" value={text}
          onChange={e => typed(e.target.value)}
          onCompositionStart={() => { composing.current = true; window.clearTimeout(searchTimer.current) }}
          onCompositionEnd={e => { composing.current = false; typed(e.currentTarget.value) }}
          onKeyDown={e => { if (e.key === 'Escape' && text && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); clearSearch() } }}
          className="w-full min-w-0 bg-transparent text-xs outline-none" />
        {text && <button type="button" onClick={clearSearch} aria-label="検索をクリア"><X size={12} /></button>}
      </label>
      <div className="flex items-start gap-2 text-small" data-only-viewed>
        <Switch id={switchId} on={narrowed} onToggle={() => { onOnlyViewedChange(!narrowed); setHistoryLimit(20) }} disabled={!viewedId} label="いま見ているものの相談だけ"
          describedBy={viewedId ? undefined : reasonId} />
        <span className="min-w-0">
          {/* Its words toggle it as well (staging 2026-11-29: only the knob did). */}
          <label htmlFor={switchId} className={viewedId ? 'cursor-pointer text-text-muted' : 'text-text-subtle'} aria-hidden>いま見ているものの相談だけ</label>
          {!viewedId && <span id={reasonId} className="block text-caption text-text-subtle">{NOTHING_VIEWED_REASON}</span>}
        </span>
      </div>
      <p className="flex items-center gap-2 text-xs text-gray-500" aria-live="polite">
        {loading ? '読み込んでいます' : listCountText(rows, searching)}
      </p>
      {/* The first sweep moves hundreds at once: said once, in one line (owner: 「とにかく軽く」, but nothing vanishes unseen). */}
      {sweepNotice && <p role="status" data-sweep-notice className="flex items-start gap-1 rounded-control bg-surface-sunken px-2 py-1.5 text-caption text-text-muted">
        <span className="min-w-0 flex-1">終わった相談 {sweepNotice.moved} 件をしまいました（検索で出ます）</span>
        <button type="button" aria-label="このお知らせを閉じる" onClick={() => dismissSweep(sweepNotice.id)} className="shrink-0 rounded-small p-0.5 hover:bg-surface-raised"><X size={11} /></button>
      </p>}
    </div>
    {error && <div role="alert" className="px-3 pb-2 text-xs text-red-600">{error}<button onClick={() => refreshRef.current()} className="block underline mt-1">再読み込み</button></div>}
    <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-3">
      {top && <>
        <div ref={topEdgeRef} aria-hidden className="h-px" />
        <div ref={pinnedRef} data-pinned-row-place data-stuck={stuck ? 'true' : undefined} className={`${STUCK} top-0 ${stuck ? 'pb-1 pt-1' : ''}`}>{top(stuck)}</div>
      </>}
      {about && !loading && (about.length
        ? <section aria-label="この件の相談" className="mt-1 mb-2 rounded-control border border-selected-border bg-surface-raised p-1">
          <h3 className="flex items-center gap-1 px-1 pb-1 text-caption text-selected-text">
            <LinkSimple size={11} aria-hidden className="shrink-0" />
            <span className="min-w-0 truncate" title={focus?.title || undefined}>この件の相談（{about.length}）</span>
          </h3>
          {about.map(renderAboutRow)}
        </section>
        // None: one quiet line, not a box.
        : <p role="note" aria-label="この件の相談" className="mt-1 mb-2 flex items-center gap-1 px-2 text-caption font-normal text-text-subtle">
          <LinkSimple size={11} aria-hidden className="shrink-0" />この件の相談はまだありません
        </p>)}
      {!loading && !rows.length && !(searching && archivedFound?.total) && <p className="p-3 text-xs text-gray-500">{query ? '一致する相談がありません。' : narrowed ? 'いま見ているものの相談はありません。' : 'まだ相談はありません。'}</p>}
      {groups.map((group, groupIndex) => <section key={group.key} aria-label={group.label}>
        <GroupHeading group={group} first={groupIndex === 0} count={groupCounts.get(group.key) ?? 0} below={top && stuck ? pinnedHeight : 0}
          folded={collapsed.has(group.key)} onToggle={toggleGroup}
          unread={collapsed.has(group.key) && group.rows.some(row => row.tab && statuses.get(row.tab.id)?.state === 'unseen')} />
        <div id={`conversation-group-${group.key}`} hidden={collapsed.has(group.key)}>
        {group.rows.map(renderRow)}
        </div>
      </section>)}
      {searching && archivedFound && archivedFound.total > 0 && <section aria-label="しまったもの" data-archived-results>
        <h3 className="mt-3 mb-1 px-2 text-caption text-text-muted">しまったもの（{archivedFound.complete ? archivedFound.total : `${archivedFound.total}件以上`}）</h3>
        {archivedFound.hits.map(session => <button key={session.id} type="button" onClick={() => onOpenSession(session.id)} data-archived-row={session.id}
          className="mb-1 block w-full rounded-control border border-transparent p-2 text-left hover:bg-surface-sunken focus-visible:outline-focus-ring">
          <span className="flex items-center gap-1.5 text-body font-medium"><span className="min-w-0 truncate" title={session.title}><Marked text={session.title} query={query} /></span><StatusBadge variant="neutral" compact icon={null} title="開くと一覧に戻ります">しまったもの</StatusBadge></span>
          {session.preview && <span className="mt-1 block truncate text-small text-text-muted">{session.preview}</span>}
          <span className="mt-1 block text-caption text-text-subtle">{new Date(session.updatedAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
        </button>)}
      </section>}
      {remaining > 0 && !collapsed.has('done') && <button type="button" onClick={() => setHistoryLimit(value => value + 20)}
        className="mt-2 w-full rounded-control border border-gray-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-2 text-xs font-medium text-gray-600 dark:text-zinc-300 hover:bg-gray-100 dark:hover:bg-zinc-700 focus-visible:outline-focus-ring">
        続きを読み込む<span className="ml-1 font-normal text-gray-500">（残り{remaining}件）</span>
      </button>}
      {!searching && archived && (archived.total > 0 || archived.previous > 0) && <button type="button" data-archived-open onClick={() => setArchivedOpen(true)}
        title="終わった相談です。検索で探せて、開くと一覧に戻ります"
        className="mt-3 flex w-full items-center gap-1.5 rounded-control px-2 py-1.5 text-left text-small text-text-muted hover:bg-surface-sunken focus-visible:outline-focus-ring">
        <Archive size={13} aria-hidden className="shrink-0" />しまったもの（{archived.total}件）
      </button>}
    </div>
    </>}
    <ConfirmDialog isOpen={!!deleting} title="相談を削除しますか？" message={`「${deleting?.title ?? ''}」の履歴と下書きをこのPCのACBから削除します。開いている同じ相談も閉じます。`} confirmText="削除する" danger onConfirm={() => void remove()} onCancel={() => setDeleting(null)} />
  </aside>
}
