/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for とまり's 「頼んだこと」 (piece T12, tests/ui/tomari-asked.spec.ts): the real slot (features/tomari/hooks/
// useTomariSlot) over a fake main that keeps 「頼んだこと」 as main hands them (`tomari:asked`), with
// - the inbox's part: 「昨日から」 and 「頼んだこと」 as AppShell puts them under 気づき's head row;
// - 「AIへの相談」 (the real ChatSidebar) with the pinned conversation's tag on the consultations とまり started (⑥);
// - the real 「まとめて片づける案」 card inside the context the pinned conversation provides (its answer counts).
// Today's statuses of the open consultations are handed in as AppShell does (`live`). What reached main shows in
// window.__acbAsked. Synthetic data only. `?theme=dark` for dark mode.
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import type { ChatSessionSummary } from '../shared/chat-history'
import type { TomariAskedItem, TomariAskedView, TomariLiveStatus } from '../shared/tomari-asked'
import type { TomariMadeShown } from '../shared/tomari-made'
import { tomariPutAwayAllowed } from '../shared/tomari-requests'
import type { SettleProposalCardRef } from '../shared/settle-proposals'
import { useTomariSlot } from '../src/features/tomari/hooks/useTomariSlot'
import { ChatSidebar } from '../src/features/chat/components/ChatSidebar'
import { SettleProposalCard } from '../src/features/chat/components/SettleProposalCard'
import { CardAnsweredContext } from '../src/features/chat/cardAnswered'
import { WatchCharacter } from '../src/features/watch/components/WatchCharacter'
import { emitter, installElectronAPI } from './ui/fixtures/electron-api'
import { useCommandHandler } from '../src/shared/commands/commands'

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')

const COMPANY = 'preview-company'
const TOMARI = 'tomari-preview0000000000000000000000'
const MIN = 60_000
const now = Date.now()

const seen = { finishes: [] as Array<{ groupId: string; action: string; seen: string[]; mark: string }>, summaries: [] as Array<{ groupId: string; mark: string }>, answers: [] as Array<{ requestId: string; words: string; mark: string }>, marks: [] as Array<{ conversationId: string; text: string }>, cardsAnswered: [] as string[], observed: [] as Array<{ sessionId: string; state: string; kind?: string }>, cleared: [] as string[] }
;(window as unknown as { __acbAsked: typeof seen }).__acbAsked = seen

const handoff = (sessionId: string, status: NonNullable<TomariAskedItem['handoff']>['status'], lastMoveAt: number | null = null) => ({ sessionId, status, lastMoveAt })
const item = (over: Partial<TomariAskedItem> & Pick<TomariAskedItem, 'id' | 'state'>): TomariAskedItem => ({
  since: now - 5 * MIN, askedAt: now - 3 * 60 * MIN, handoff: null, recordIds: [], recordStates: [], relays: [], unpressedCards: 0, consultationTitle: null,
  consultationFound: true, messageId: null, groupId: null, cardName: null, cleared: false, ...over,
})

let items: TomariAskedItem[] = [
  item({ id: 'q-research', state: 'stopped', since: now - 9 * 60 * MIN, handoff: handoff('s-research', 'interrupted'), consultationTitle: '競合の調べもの' }),
  item({ id: 'q-prop', state: 'yourTurn', since: now - 125 * MIN, handoff: handoff('s-prop', 'needsYou'), consultationTitle: '提案書のたたき台' }),
  item({ id: 'q-files', state: 'yourTurn', since: now - 12 * MIN, handoff: handoff('s-files', 'needsYou'), consultationTitle: 'ファイルの整理' }),
  item({ id: 'q-cases', state: 'yourTurn', since: now - 8 * MIN, handoff: handoff('s-research2', 'needsYou'), consultationTitle: '事例の選び直し' }),
  item({ id: 'card-c1', state: 'yourTurn', since: now - 3 * MIN, unpressedCards: 1, messageId: 'm-card', cardName: 'まとめて片づける案' }),
  item({ id: 'q-meeting', state: 'working', handoff: handoff('s-meeting', 'working', now - 45 * MIN), consultationTitle: '会議の準備' }),
  // A result linked to a record the member cannot read now: neither named nor counted in 「昨日から」.
  item({ id: 'q-hidden', state: 'result', since: now - 60 * MIN, recordIds: ['task-0000ff'], recordStates: ['othersTurn'] }),
  item({ id: 'q-minutes', state: 'result', since: now - 30 * MIN, handoff: handoff('s-minutes', 'finished'), consultationTitle: '議事録のまとめ' }),
  // 済みました: a card answered earlier (named by its kind), and a handed consultation deleted from this PC since.
  item({ id: 'card-c0', state: 'done', since: now - 20 * MIN, messageId: 'm-card0', cardName: '頼む案' }),
  item({ id: 'q-gone', state: 'done', since: now - 40 * MIN, handoff: handoff('s-gone', 'finished'), consultationFound: false }),
]
// ［まとめを聞く］ is offered for group `msg-g` (main's `summaries`) until main allowed it once.
let summaries: Record<string, number> = { 'msg-g': 2 }
// A group's finishing (stage 2a) waiting for ［ある分で仕上げる］: one of its two finished (`q-minutes`), until main took the press.
let finishes: TomariAskedView['finishes'] = { 'msg-f': { status: 'partial', words: '終わったら比較表に仕上げて', count: 2, finished: ['q-minutes'] } }
const view = (): TomariAskedView => ({ conversationId: TOMARI, items, lastClosedAt: now - 14 * 60 * MIN, summaries, finishes })
const changed = emitter<{ companyId: string }>()
const madeNow = (extra: boolean): Record<string, TomariMadeShown> => ({ 'q-minutes': { items: [
    { id: 'f0', kind: 'file' as const, path: '営業部/議事録.md', opens: 'app' as const },
    ...(extra ? [{ id: 'f1', kind: 'file' as const, path: '営業部/議事録2.md', opens: 'app' as const }] : []),
    { id: 'rtask-0000bb', kind: 'record' as const, recordId: 'task-0000bb', opens: 'record' as const },
    { id: 'rtask-0000ff', kind: 'record' as const, recordId: 'task-0000ff', opens: 'record' as const },
  ], hidden: 0, more: false },
  // 会議の準備 made more records than the record views read in one call (200): every readable one is still named.
  'q-meeting': { items: Array.from({ length: 201 }, (_, i) => ({ id: `rtask-m${String(i).padStart(5, '0')}`, kind: 'record' as const, recordId: `task-m${String(i).padStart(5, '0')}`, opens: 'record' as const })), hidden: 0, more: false } })

// Stage 2c: the handed consultation's cards, and its history's saves (a new card comes with one).
const handedParts: Array<{ type: string; id: string; data: unknown }> = [{ type: 'data-approval', id: 'approval-a1', data: { id: 'a1' } }, { type: 'data-settle-proposal', id: 'settle-proposal-x', data: { id: 'x' } }]
const historyChanged = emitter<{ companyId: string; sessionId?: string }>()
;(window as unknown as { __acbHandedCardCame: () => void }).__acbHandedCardCame = () => {
  handedParts.push({ type: 'data-approval', id: 'approval-a2', data: { id: 'a2' } })
  historyChanged.emit({ companyId: COMPANY, sessionId: 's-meeting' })
}

let revoked = false
;(window as unknown as { __acbRevoke: () => void }).__acbRevoke = () => { revoked = true }
// 「作ったもの」's readings: __acbHoldMade() holds the next one until __acbReleaseMade(); __acbMoreMade() adds a file and
// tells とまり changed; __acbGoneMinutes() takes 議事録のまとめ's consultation off this computer.
let holdNext = false
let release: (() => void) | null = null
let moreMade = false
const W_ = window as unknown as Record<string, () => void>
W_.__acbHoldMade = () => { holdNext = true; changed.emit({ companyId: COMPANY }) }
W_.__acbReleaseMade = () => { release?.() }
W_.__acbMoreMade = () => { moreMade = true; changed.emit({ companyId: COMPANY }) }
W_.__acbGoneMinutes = () => { items = items.map(i => (i.id === 'q-minutes' ? { ...i, consultationFound: false } : i)); changed.emit({ companyId: COMPANY }) }

const summary = (id: string, title: string): ChatSessionSummary => ({ id, companyId: COMPANY, title, createdAt: new Date(now - 60 * MIN).toISOString(), updatedAt: new Date(now - MIN).toISOString(), messageCount: 2, preview: '', sent: true })

installElectronAPI({
  openTomari: async () => ({ offered: true, conversationId: TOMARI }),
  getTomariView: async () => ({ memo: [], compactions: [], health: 'ok', readOnly: false, revision: 1 }),
  getTomariAsked: async () => view(),
  getHandedConsultations: async () => items.flatMap(i => (i.handoff?.sessionId ? [i.handoff.sessionId] : [])),
  // Stage 2c: 会議の準備's consultation shows an approval card (mirrorable) and one other card waiting in its latest reply.
  // 「作ったもの」 (main checked them): 議事録のまとめ made a file and two records — one the member reads now, one not.
  getTomariMade: async () => {
    const held = holdNext
    holdNext = false
    const extra = moreMade
    if (held) await new Promise<void>(r => { release = r })
    return madeNow(extra)
  },
  getTomariHandedCards: async () => ({ 'q-meeting': { sessionId: 's-meeting', messageId: 'm-cards', parts: [...handedParts], others: 1 } }),
  onChatHistoryChanged: historyChanged.subscribe,
  onTomariChanged: changed.subscribe,
  // task-0000ff: not readable for the member now. task-0000aa: the settle card's record.
  // task-0000bb: a record 議事録のまとめ made, readable until __acbRevoke(). task-m…: 会議の準備's. Like main, ≤ 200 a call.
  getConsultationTopics: async (_c, ids) => ({ success: true, topics: Object.fromEntries(ids.slice(0, 200).map(id => [id, id === 'task-0000aa' ? { own: { id, title: '見積書を送る', thing: 'task', typeLabel: null, kindName: 'やること' }, bundle: null }
    : id === 'task-0000bb' && !revoked ? { own: { id, title: '請求書を作る', thing: 'task', typeLabel: null, kindName: 'やること' }, bundle: null }
    : id.startsWith('task-m') ? { own: { id, title: `会議メモ${id.slice(6)}`, thing: 'task', typeLabel: null, kindName: 'やること' }, bundle: null } : null])) }) as never,
  markOwnWords: async (_c, conversationId, text) => { seen.marks.push({ conversationId, text }); return { mark: `mark-${seen.marks.length}` } },
  answerTomariAsked: async (_c, requestId, words, mark) => {
    seen.answers.push({ requestId, words, mark })
    items = items.map(i => (i.id === requestId ? { ...i, relays: ['pending'] } : i))
    changed.emit({ companyId: COMPANY })
    return { ok: true, waiting: true }
  },
  askTomariSummary: async (_c, groupId, mark) => {
    seen.summaries.push({ groupId, mark })
    summaries = {}
    changed.emit({ companyId: COMPANY })
    return { ok: true, messageId: `ts-${groupId}`, text: '頼んだ2件（まとまり msg-g）の結果を読んで、1つの報告にまとめてください。' }
  },
  pressTomariFinish: async (_c, groupId, action, shown, mark) => {
    seen.finishes.push({ groupId, action, seen: shown, mark })
    // Main takes a while (the store's write): a second click meanwhile must not press again.
    await new Promise(resolve => setTimeout(resolve, 150))
    finishes = {}
    changed.emit({ companyId: COMPANY })
    return { ok: true }
  },
  observeTomariHandoff: async (_c, sessionId, status) => { seen.observed.push({ sessionId, ...status }); return true },
  tomariCardAnswered: async (_c, cardId) => {
    seen.cardsAnswered.push(cardId)
    items = items.map(i => (i.id === `card-${cardId}` ? { ...i, unpressedCards: 0, state: 'done', since: Date.now() } : i))
    changed.emit({ companyId: COMPANY })
    return true
  },
  tomariClearAsked: async (_c, requestId) => {
    seen.cleared.push(requestId)
    items = items.map(i => (i.id === requestId && tomariPutAwayAllowed(i.state) ? { ...i, cleared: true } : i))
    changed.emit({ companyId: COMPANY })
    return true
  },
  getChatSessionSummaries: async () => [summary('s-prop', '提案書のたたき台'), summary('s-meeting', '会議の準備'), summary('s-mine', '自分で始めた相談')],
  searchChatSessions: async () => [],
  searchArchivedChatSessions: async () => ({ hits: [], total: 0, complete: true }),
  getArchivedChatSessionsAbout: async () => [],
  archiveChatSessions: async () => [],
  getArchivedChatSessions: async () => ({ items: [], total: 0, previous: 0, lastSweep: null }),
  getPreviousChatVersions: async () => [],
  restoreChatSession: async () => 'missing' as const,
  restorePreviousChatVersion: async () => null,
  deleteChatSessionIfBlank: async () => 'absent' as const,
  reportHeldChatSessions: () => {},
})

// As AppShell hands them: today's status of the open consultations (the chat's own rule).
const LIVE_STATUSES = new Map<string, TomariLiveStatus>([
  ['s-prop', { state: 'needs-you', kind: 'review', line: '確認をお願いします：骨子' }],
  ['s-research2', { state: 'needs-you', kind: 'question', line: 'どの事例を使いますか？' }],
  ['s-files', { state: 'needs-you', kind: 'approve', line: '許可を待っています：古いファイルを消す' }],
])
const LIVE = { subscribe: () => () => {}, get: (id: string) => LIVE_STATUSES.get(id) }
const CARD: SettleProposalCardRef = { id: 'c1', companyId: COMPANY, conversationId: TOMARI, items: [{ recordId: 'task-0000aa', action: 'complete', label: '完了にする', version: 3 }], at: new Date(now).toISOString() }
const opened: string[] = []

function Preview() {
  // The app's record tab stands in: what a made record's ［開く］ asks for.
  useCommandHandler('record.open', ({ recordId }) => { opened.push(`record:${recordId}`); document.getElementById('opened')!.textContent = opened.join(',') })
  const { pinned, asked, calls } = useTomariSlot({
    companyId: COMPANY, userId: 'preview-user', live: LIVE,
    openConsultation: (id, messageId) => { opened.push(messageId ? `${id}#${messageId}` : id); document.getElementById('opened')!.textContent = opened.join(',') },
    // The chat's drawing stands in as a marker: what is drawn is the part main handed, nothing else.
    drawCard: (part, key) => <div key={key} data-drawn-card={part.type} />,
    companyRoot: '/preview/company',
    character: (state, size) => <WatchCharacter memberId="preview-user" rerolls={0} size={size} state={state} />,
  })
  return (
    <div className="flex h-screen gap-4 bg-bg p-4 text-text">
      <section aria-label="受け箱" className="w-[520px] shrink-0 rounded-card border border-[color:var(--color-border)] bg-surface pt-2">
        {asked.since}{asked.panel}
        <p className="px-3 text-caption text-text-subtle">開いた相談：<span id="opened" /></p>
        {/* ⌘K's rows as AppDialogs gets them (the slot's `calls.palette`): each runs its own press. */}
        <ul aria-label="⌘K のとまりの行" className="m-3 text-small">
          {calls?.palette.map(row => <li key={row.action.id}><button type="button" data-palette-row={row.action.id} onClick={row.run} className="text-link">{row.action.title}</button></li>)}
        </ul>
      </section>
      <section aria-label="とまりの会話" className="flex w-[420px] shrink-0 flex-col rounded-card border border-[color:var(--color-border)] bg-surface">
        {pinned?.kept.strip}
        <div className="p-3">
          <CardAnsweredContext.Provider value={pinned?.kept.onCardAnswered ?? null}><SettleProposalCard card={CARD} /></CardAnsweredContext.Provider>
        </div>
        {/* What the chat draws under とまり's app lines (KeptConversation.appLineExtra), by the lines' ids. */}
        <div data-preview-line="yourTurn" className="px-3 pb-2">{pinned?.kept.appLineExtra('tl-q-prop-yourTurn-1700000000000')}</div>
        <div data-preview-line="finished" className="px-3 pb-2">{pinned?.kept.appLineExtra('tl-q-minutes-finished-1700000000000')}</div>
        <div data-preview-line="group" className="px-3 pb-2">{pinned?.kept.appLineExtra('tl-msg-g-done')}</div>
        <div data-preview-line="finish" className="px-3 pb-2">{pinned?.kept.appLineExtra('tf-msg-f-partial')}</div>
        {/* What the pinned conversation is asked to send (the chat's appSend for ［まとめを聞く］). */}
        <p className="px-3 text-caption text-text-subtle">送る：<span id="pinned-request">{pinned?.request ? `${pinned.request.kind}:${'messageId' in pinned.request ? pinned.request.messageId : ''}:${pinned.request.text}` : ''}</span></p>
      </section>
      <section aria-label="AIへの相談" data-consultation-list className="w-[300px] shrink-0 rounded-card border border-[color:var(--color-border)] bg-surface">
        {pinned?.row({ active: false, onOpen: () => {} })}
        <ChatSidebar companyId={COMPANY} tabs={[]} activeTabId="" onSelectTab={() => {}} onOpenSession={() => {}} onCloseTab={() => {}} onNew={() => {}} onHide={() => {}}
          onlyViewed={false} onOnlyViewedChange={() => {}} started={pinned?.started} />
      </section>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
