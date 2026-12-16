// A clickable demo of the chat UI memo of 2026-12-16 (「チャットUIのあるべき姿」, all eight items of section 5), on the
// real ChatPanel with the preload faked (tests/ui/fixtures/electron-api.ts) and the chat server faked (window.fetch),
// as chat-header-ui.tsx does. No server, no AI. Fictional company and people only (株式会社みなと文具, 青葉商事, 北斗物産).
// Over 300 lines on purpose: one page is the whole demo (its data, its fake server and its guide).
//
// At start the page restores a long consultation and the list (a snoozed one among them), then starts four live
// consultations through the real commands: one fails, one waits for an approval, one keeps working with two messages
// queued 「終わってから送る」, and the last finishes with records read, a mail draft, thinking and work notes — shown.
// The Mac notification and the Dock badge are drawn in the page (main's rule, client/shared/chat-attention.ts).
import { createRoot } from 'react-dom/client'
import { useSyncExternalStore } from 'react'
import '../src/i18n'
import '../src/index.css'
import { ChatPanel } from '../src/features/chat/components/ChatPanel'
import { useAppStore } from '../src/stores/appStore'
import { useAuthStore } from '../src/stores/authStore'
import { markAgentLogNoticeSeen } from '../src/shared/lib/agentLogNotice'
import { runCommand } from '../src/shared/commands/commands'
import { nextMorning } from '../src/features/chat/consultationStatus'
import type { ChatSaveReceipt, ChatSession } from '../shared/chat-history'
import type { ToolApprovalRequest } from '../shared/ipc-contract'
import { decideChatAttention, EMPTY_CHAT_ATTENTION, type ChatAttentionMemory, type ChatAttentionNotice } from '../shared/chat-attention'
import { emitter, installElectronAPI } from './ui/fixtures/electron-api'

const params = new URLSearchParams(location.search)
try { localStorage.clear() } catch { /* preview only */ }
markAgentLogNoticeSeen('demo-user')
const COMPANY = 'demo-company'
const PORT = 1
const now = Date.now()
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString()
const noop = () => {}

// --- The long consultation (the ⌘F target): 240 messages, one old one says the unit price ------------------------------
const TOPICS = ['納期', '数量', '支払条件', '配送先', '梱包', '請求先', '保守', '担当者の連絡先']
function longSession(): ChatSession {
  const messages: ChatSession['messages'] = []
  for (let i = 0; i < 120; i++) {
    const topic = TOPICS[i % TOPICS.length]
    messages.push({ id: `long-u${i}`, role: 'user', content: `北斗物産さんの件、${topic}について確認したいです（${i + 1}回目）`, timestamp: at(2000 - i * 15) })
    messages.push({ id: `long-a${i}`, role: 'assistant', timestamp: at(1999 - i * 15),
      content: i === 6
        ? '前回の打ち合わせの記録では、ノート A5 の単価 12,800 円（100 冊ごと）で合意しています。値引きは年間契約が条件です。'
        : `${topic}について、記録と前回のメールを見ました。北斗物産さんとは先月の条件のままで進めて問題ありません。気になる点があれば佐藤さんに確認します。` })
  }
  return { id: 'demo-long', companyId: COMPANY, title: '北斗物産への見積の進め方', messages, createdAt: at(2100), updatedAt: at(200), revision: 1 } as ChatSession
}
const LONG = longSession()

// --- The list: closed ones, one snoozed until tomorrow morning ------------------------------------------------------------
const snoozedUntil = nextMorning().toISOString()
const STORED: Array<Record<string, unknown>> = [
  { id: 'demo-long', companyId: COMPANY, title: LONG.title, messageCount: 240, sent: true, preview: '先月の条件のままで進めて問題ありません。', createdAt: LONG.createdAt, updatedAt: LONG.updatedAt },
  { id: 'demo-snoozed', companyId: COMPANY, title: '展示会の備品リスト', messageCount: 6, sent: true, preview: 'のぼりは 2 本で足ります。', createdAt: at(600), updatedAt: at(90), snoozedUntil },
  { id: 'demo-closed-1', companyId: COMPANY, title: '社内報の原稿（12月号）', messageCount: 8, sent: true, preview: '見出しを直しました。', createdAt: at(3000), updatedAt: at(2900) },
  { id: 'demo-closed-2', companyId: COMPANY, title: '年末の発送スケジュール', messageCount: 4, sent: true, preview: '最終便は 12 月 26 日です。', createdAt: at(5000), updatedAt: at(4800) },
]
const saved = new Map<string, Record<string, unknown>>()
Object.assign(window, { __demoSaved: saved })
const historyChanged = emitter<{ companyId: string; sessionId?: string; kind?: 'save' | 'patch' | 'delete' }>()
function storedSession(id: string): ChatSession | null {
  if (id === 'demo-long') return LONG
  const row = STORED.find(r => r.id === id)
  if (!row) return null
  return { ...row, revision: 1, messages: [
    { id: `${id}-u`, role: 'user', content: `${row.title as string}を手伝ってください`, timestamp: row.updatedAt as string },
    { id: `${id}-a`, role: 'assistant', content: row.preview as string, timestamp: row.updatedAt as string },
  ] } as unknown as ChatSession
}
try { localStorage.setItem(`chatTabs:${COMPANY}`, JSON.stringify({ tabs: [{ title: LONG.title, sessionId: 'demo-long' }], activeIndex: 0 })) } catch { /* preview only */ }

// --- The Mac notification and the Dock badge, in the page ------------------------------------------------------------------
let attentionMemory: ChatAttentionMemory = EMPTY_CHAT_ATTENTION
let shell: { badge: number; notices: Array<ChatAttentionNotice & { at: string }> } = { badge: 0, notices: [] }
const shellListeners = new Set<() => void>()
const setShell = (next: typeof shell) => { shell = next; shellListeners.forEach(l => l()) }
const useShell = () => useSyncExternalStore(l => { shellListeners.add(l); return () => { shellListeners.delete(l) } }, () => shell)
const today = () => new Date().toISOString().slice(0, 10)

// --- The preload, faked ----------------------------------------------------------------------------------------------------
const approvals = emitter<ToolApprovalRequest>()
installElectronAPI({
  getChatServerInfo: async () => ({ port: PORT, authToken: 'demo' }),
  getAuthMode: async () => 'claude-code',
  getClaudeCodeStatus: async () => ({ available: true, authenticated: true, cliPath: '/usr/local/bin/claude', version: '2.1.304', error: null, checkedAt: now, signIn: { state: 'signed-in', account: 'team' }, signInSupported: true }),
  markOwnWords: async (_c, _s, text) => ({ mark: `mark:${text}` }),
  getChatSessionSummaries: async () => [...STORED, ...saved.values()] as never,
  getChatSession: async (_c: string, id: string) => storedSession(id),
  saveChatSession: async (_c: string, session: ChatSession) => {
    if (session.messages.some(m => m.role === 'user') && !STORED.some(r => r.id === session.id)) {
      const first = saved.get(session.id)
      saved.set(session.id, { ...(first ?? {}), id: session.id, companyId: COMPANY, title: session.title, messageCount: session.messages.length, sent: true, preview: '', createdAt: session.createdAt, updatedAt: session.updatedAt })
      if (!first) historyChanged.emit({ companyId: COMPANY, sessionId: session.id, kind: 'save' })
    }
    return { status: 'saved', revision: 1 } as ChatSaveReceipt
  },
  flushChatSession: () => ({ status: 'saved', revision: 1 }) as ChatSaveReceipt,
  patchChatSession: async (_c: string, sessionId: string, patch) => {
    const row = STORED.find(r => r.id === sessionId) ?? saved.get(sessionId)
    if (row && 'snoozedUntil' in patch) { if (patch.snoozedUntil) row.snoozedUntil = patch.snoozedUntil; else delete row.snoozedUntil }
    if (row && typeof patch.pinned === 'boolean') row.pinned = patch.pinned
    historyChanged.emit({ companyId: COMPANY, sessionId, kind: 'patch' })
    return null
  },
  onChatHistoryChanged: historyChanged.subscribe,
  getHandoff: async (_c: string, sessionId: string) => sessionId === 'demo-long'
    ? { status: 'saved', message: '最新のメモです。', canUpdate: true, pendingTurns: 0, updatedAt: at(200), provider: 'claude-code', markdown: '## 北斗物産への見積（要点）\n\n- ノート A5 は単価 12,800 円（100 冊ごと）で合意\n- 値引きは年間契約が条件\n- 窓口は佐藤さん、納期は月末締め翌月 10 日' }
    : { status: 'waiting', message: 'メモはまだありません。', canUpdate: false, pendingTurns: 0 },
  onToolApprovalRequest: approvals.subscribe,
  respondToolApproval: async () => true,
  reportChatAttention: async (_c: string, report) => {
    const decision = decideChatAttention(attentionMemory, report, today())
    attentionMemory = decision.memory
    setShell({ badge: decision.badge, notices: decision.notice ? [{ ...decision.notice, at: new Date().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) }, ...shell.notices].slice(0, 3) : shell.notices })
  },
  voiceInput: {
    capabilities: async () => ({ available: false, reason: 'デモでは音声入力を使えません', retryable: false }),
    devices: async () => ({ ok: true, devices: [] }),
    start: async () => {}, stop: async () => {}, cancel: async () => {},
    onEvent: () => noop, onLevel: () => noop, onState: () => noop,
  } as never,
})

// --- The chat server, faked: each consultation's first words decide how its turn goes --------------------------------------
const encoder = new TextEncoder()
const sse = (chunk: unknown) => encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`)
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const STREAM_HEADERS = { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' }
const records = (name: string) => `mcp__acb_records__${name}`
let turnCount = 0

function lastUserText(body: Record<string, unknown> | null): string {
  const messages = Array.isArray(body?.messages) ? body.messages as Array<{ role: string; parts?: Array<{ type: string; text?: string }> }> : []
  const user = [...messages].reverse().find(m => m.role === 'user')
  return user?.parts?.filter(p => p.type === 'text').map(p => p.text ?? '').join('') ?? ''
}

function stream(run: (send: (chunk: unknown) => void, controller: ReadableStreamDefaultController<Uint8Array>) => Promise<void>, signal?: AbortSignal | null): Response {
  return new Response(new ReadableStream<Uint8Array>({
    async start(controller) {
      signal?.addEventListener('abort', () => { try { controller.error(new DOMException('aborted', 'AbortError')) } catch { /* closed */ } })
      const send = (chunk: unknown) => { try { controller.enqueue(sse(chunk)) } catch { /* closed */ } }
      send({ type: 'start', messageId: `demo-assistant-${++turnCount}` })
      send({ type: 'start-step' })
      await run(send, controller)
    },
  }), { headers: STREAM_HEADERS })
}
const say = (send: (c: unknown) => void, id: string, text: string) => { send({ type: 'text-start', id }); send({ type: 'text-delta', id, delta: text }); send({ type: 'text-end', id }) }
const tool = (send: (c: unknown) => void, id: string, toolName: string, input: Record<string, unknown>, failed = false) => {
  send({ type: 'tool-input-available', toolCallId: id, toolName, dynamic: true, providerExecuted: true, input })
  send(failed ? { type: 'tool-output-error', toolCallId: id, dynamic: true, providerExecuted: true, errorText: 'この記録は読めませんでした。' }
    : { type: 'tool-output-available', toolCallId: id, dynamic: true, providerExecuted: true, output: { ok: true } })
}
const end = (send: (c: unknown) => void, controller: ReadableStreamDefaultController<Uint8Array>) => {
  send({ type: 'finish-step' }); send({ type: 'finish', finishReason: 'stop' }); controller.close()
}

function finishedReply(signal?: AbortSignal | null) {
  return stream(async (send, controller) => {
    send({ type: 'reasoning-start', id: 'r1' })
    send({ type: 'reasoning-delta', id: 'r1', delta: '青葉商事さんへの提案なので、前回の打ち合わせの記録、見積の記録、担当の佐藤さんとのやり取りを先に読む。値引きの条件は年間契約が前提だったはず。下書きは送らずに作るだけにする。' })
    send({ type: 'reasoning-end', id: 'r1' })
    say(send, 'n1', 'まず前回の打ち合わせと見積の記録を読みます。')
    await sleep(250)
    tool(send, 'c1', records('records_get'), { id: 'meeting-aoba01' })
    tool(send, 'c2', records('records_get'), { id: 'quote-aoba02' })
    tool(send, 'c3', records('records_get'), { id: 'task-aoba03' })
    say(send, 'n2', '条件が分かったので、提案のメールを下書きにします。')
    await sleep(250)
    tool(send, 'c4', records('mail_draft_create'), { to: 'aoba@example.com', subject: '年間契約のご提案' })
    say(send, 'a1', '青葉商事さんへの提案メールの下書きを作りました（まだ送っていません）。\n\n- 年間契約なら、ノート A5 を **単価 12,800 円 → 12,200 円** にできます\n- 納品は毎月 10 日、まとめて 1 回\n- 返事の期限は 12 月 20 日にしています\n\n送る前に、値引きの幅が社内の決まりに合っているか見てください。')
    end(send, controller)
  }, signal)
}
function approvalTurn(appSessionId: string, signal?: AbortSignal | null) {
  return stream(async send => {
    say(send, 'n1', '請求書フォルダの古い控えを整理します。重複しているファイルを消す前に確認をお願いします。')
    tool(send, 'c1', 'Glob', { pattern: '経理/請求書/2025/**/*.pdf' })
    await sleep(400)
    send({ type: 'tool-input-available', toolCallId: 'ask-rm', toolName: 'Bash', dynamic: true, providerExecuted: true, input: { command: 'rm 経理/請求書/2025/控え_重複/*.pdf', description: '重複している請求書の控えを消す' } })
    approvals.emit({ toolUseId: 'ask-rm', toolName: 'Bash', toolInput: { command: 'rm 経理/請求書/2025/控え_重複/*.pdf', description: '重複している請求書の控えを消す' }, appSessionId })
    // Stays open: the AI waits for the member's answer.
  }, signal)
}
function workingTurn(signal?: AbortSignal | null) {
  return stream(async send => {
    say(send, 'n1', '11 月の売上と問い合わせの記録を集めて、月次報告のまとめを作ります。')
    for (let i = 1; i <= 4; i++) { tool(send, `c${i}`, records('records_get'), { id: `report-1100${i}` }); await sleep(150) }
    send({ type: 'tool-input-available', toolCallId: 'c-run', toolName: records('records_get'), dynamic: true, providerExecuted: true, input: { id: 'report-11005' } })
    // Stays open: still working.
  }, signal)
}
function failedTurn() {
  return new Response(new ReadableStream<Uint8Array>({ start(c) {
    c.enqueue(sse({ type: 'start' }))
    c.enqueue(sse({ type: 'start-step' }))
    c.error(new Error('在庫表のファイルが別のアプリで開かれているため、更新できませんでした。'))
  } }), { headers: STREAM_HEADERS })
}
function quickReply(text: string, signal?: AbortSignal | null) {
  return stream(async (send, controller) => { say(send, 'a1', text); end(send, controller) }, signal)
}

const realFetch = window.fetch.bind(window)
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!url.startsWith(`http://127.0.0.1:${PORT}/`)) return realFetch(input, init)
  const path = new URL(url).pathname
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null
  if (path === '/api/chat') {
    const text = lastUserText(body)
    const sessionId = typeof body?.appSessionId === 'string' ? body.appSessionId : ''
    if (text.startsWith('在庫表')) return failedTurn()
    if (text.startsWith('請求書フォルダ')) return approvalTurn(sessionId, init?.signal)
    if (text.startsWith('11月の月次報告')) return workingTurn(init?.signal)
    if (text.startsWith('青葉商事')) return finishedReply(init?.signal)
    return quickReply('承知しました。続きはこの相談で進めます。', init?.signal)
  }
  if (path === '/api/steer') return json({ status: 'delivered', id: 's1' })
  if (path === '/api/rate-limits') return json({ rateLimits: null })
  if (path === '/api/generate-title') return json({ title: '相談' })
  if (path.startsWith('/api/prompt-suggestion/')) return json({ suggestion: null })
  return json({})
}

useAuthStore.setState({ user: { id: 'demo-user', email: 'tanaka@example.com', name: '田中 美咲' } as never })
useAppStore.setState({ currentCompany: { id: COMPANY, name: '株式会社みなと文具', rootPath: '/tmp/acb-demo', departments: [], createdAt: new Date() } })

// --- Starting the live consultations ---------------------------------------------------------------------------------------
// The shown tab's element (the other tabs stay mounted, hidden).
const shown = <E extends Element>(selector: string) => [...document.querySelectorAll<E>(selector)].find(el => el.checkVisibility({ visibilityProperty: true }))
async function pressSend() {
  const editor = shown<HTMLElement>('.cm-content')
  editor?.focus()
  editor?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
}
// A consultation of its own tab (＋), as the member would start it.
async function newConsultation(title: string, message: string) {
  shown<HTMLButtonElement>('button[aria-label="新しい相談"]')?.click()
  await sleep(700)
  await runCommand('chat.newConsultation', { title, message })
}
async function start() {
  await sleep(1200)
  await newConsultation('在庫表の更新', '在庫表の 12 月分を、倉庫から届いた数で更新してください。')
  await sleep(1500)
  await newConsultation('請求書フォルダの整理', '請求書フォルダの 2025 年分で、重複している控えを片づけてください。')
  await sleep(1500)
  await newConsultation('11月の月次報告', '11月の月次報告のまとめを作ってください。売上と問い合わせの件数を入れて。')
  await sleep(1500)
  shown<HTMLButtonElement>('[data-send-while-working] [role="radio"]:nth-of-type(2)')?.click()
  for (const words of ['問い合わせは種類ごとの件数も入れてください', 'グラフは前年同月と並べてください']) {
    await runCommand('chat.insertText', { text: words })
    await sleep(300)
    await pressSend()
    await sleep(500)
  }
  await sleep(600)
  await newConsultation('青葉商事への提案メール', '青葉商事さんに年間契約の提案メールを下書きしてください。前回の打ち合わせの条件で。')
}
void start()

// --- The page: the guide on the left, the chat on the right -----------------------------------------------------------------
const GUIDE: Array<[string, string]> = [
  ['① 作業を1行にまとめる', '「青葉商事への提案メール」の返事の上の「記録を3件読み、メールの下書きを1件作りました（開く）」を押すと、作業が全部見えます。'],
  ['② 考えたこと', '開いた中の「考えたこと」は閉じた状態で、色も控えめです。押すと開きます。'],
  ['③ Mac の通知とバッジ', '右上の見本が Mac の通知と Dock のバッジです。中身は出さず、件数と場所だけ。1日5回まで、開くまで同じ相談は1回だけ。'],
  ['④ 作業中に送る', '「11月の月次報告」を開くと、入力欄の上に送り方（今の作業に足す／終わってから送る）と、待っている2件（直す・上へ・下へ・取り消す）があります。'],
  ['⑤ 相談の中を探す', '「北斗物産への見積の進め方」を開いて ⌘F で「12,800」を探すと、まだ表示していない古いメッセージまで飛びます。'],
  ['⑥ 長い相談のひとこと', '同じ相談の入力欄の上に「この相談は長くなっています…」が出ます。［新しい相談で続ける］で引き継ぎの一文が入ります。'],
  ['⑦ 作業の見え方', '相談の右上「…」の「作業の見え方：まとめだけ（既定）／全部見る」で切り替えます。'],
  ['⑧ 明日の朝まで隠す', '一覧の行の月のボタンで、その相談は「後回し（明日の朝まで）」に下がります。あなたの番になれば上に戻ります。'],
]
export function MacShell() {
  const { badge, notices } = useShell()
  return (
    <div className="space-y-2" aria-label="Mac の通知とバッジ（デモの見本）">
      <div className="flex items-center gap-2 text-small text-text-muted">
        <span className="relative inline-flex size-10 items-center justify-center rounded-control bg-surface-sunken text-title font-strong text-text">A
          {badge > 0 && <span data-demo-badge className="absolute -right-1 -top-1 inline-flex min-w-5 items-center justify-center rounded-full bg-danger px-1 text-caption text-on-danger">{badge}</span>}
        </span>
        <span>Dock のアイコン（バッジ = 待っている相談の数）</span>
      </div>
      {notices.map((n, i) => (
        <div key={i} data-demo-notice className="rounded-card border border-[color:var(--color-border)] bg-surface-raised p-3 shadow-pop">
          <div className="flex justify-between text-caption text-text-subtle"><span>AI Company Builder</span><span>{n.at}</span></div>
          <div className="text-small font-strong text-text">{n.title}</div>
          <div className="text-small text-text-muted">{n.body}</div>
        </div>
      ))}
      {notices.length === 0 && <p className="text-caption font-normal text-text-subtle">（通知はまだありません）</p>}
    </div>
  )
}
export function Guide() {
  return (
    <aside className="flex h-full w-80 flex-shrink-0 flex-col gap-3 overflow-y-auto border-r border-[color:var(--color-border)] bg-bg p-4">
      <h1 className="text-title text-text">チャット UI デモ（12-16 のあるべき姿）</h1>
      <p className="text-small text-text-muted">本物の画面部品に、架空の会社「株式会社みなと文具」のデータを入れています。AI もサーバーも使っていません。</p>
      <MacShell />
      <ol className="space-y-2">
        {GUIDE.map(([title, body]) => (
          <li key={title} className="rounded-control border border-[color:var(--color-border)] bg-surface-raised p-2">
            <div className="text-small font-strong text-text">{title}</div>
            <div className="text-small text-text-muted">{body}</div>
          </li>
        ))}
      </ol>
    </aside>
  )
}

if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
createRoot(document.getElementById('root')!).render(
  <div className="flex h-screen bg-bg">
    <Guide />
    <div className="h-full min-w-0 flex-1">
      <ChatPanel departmentPath="/tmp/acb-demo" listOpenAtStart />
    </div>
  </div>,
)
