import { createRoot } from 'react-dom/client'
import { CLAUDE_LOGIN_REJECTED_WORDS } from '../shared/claude-sign-in'
import type { ConsultationTopic } from '../shared/consultation-topics'
import { useState } from 'react'
import type { AiTurnItemsView } from '../shared/ai-turns'
import { featuresFrom } from '../../shared/core/features'
import { markAgentLogNoticeSeen } from '../src/shared/lib/agentLogNotice'
import '../src/i18n'
import '../src/index.css'
import { ChatPanel } from '../src/features/chat/components/ChatPanel'
import { useTomariPreview } from './tomari-preview-ui'
import { TomariTalkPreview } from './tomari-talk-preview-ui'
import { useAppStore } from '../src/stores/appStore'
import { useAuthStore } from '../src/stores/authStore'
import { RATE_LIMITS_PART_TYPE, type RateLimitSnapshot } from '../shared/rate-limits'
import { AGENT_PROGRESS_PART_TYPE } from '../shared/agent-progress'
import { CHOICE_PART_TYPE, parseChoiceQuestions, type ChoicePromptRecord } from '../shared/choice-prompt'
import { STEER_PART_TYPE, type SteerStatus } from '../shared/steer'
import type { AgentInteractionRequest, AgentInteractionResponse } from '../shared/agent-interaction'
import type { CodexStatus } from '../shared/agent'
import type { ChatSaveReceipt, ChatSession, ChatSessionSummary } from '../shared/chat-history'
import { isEmptyConversation } from '../shared/chat-history-summary'
import type { ChatWindowsChange, HiddenStartRequest } from '../shared/chat-windows'
import type { RelayOffer } from '../shared/relay'
import type { RelayCardStatus } from '../shared/relay-card'
import { emitter, installElectronAPI } from './ui/fixtures/electron-api'
import { screenPath } from '../shared/pc-path'
import { inboxTriageFirstMessage } from '../shared/ai-turn-steps/inbox-triage'
import { commands, runCommand } from '../src/shared/commands/commands'
import { TaskListPanel } from '../src/features/tasks/components/TaskListPanel'
import { useTaskList } from '../src/features/tasks/hooks/useTaskList'
import { startMinutesReading } from '../src/features/minutes/startReading'
import type { MinutesNotice } from '../shared/minutes-app'
import type { TaskListItem } from '../shared/tasks'
import { EditorTabBar } from '../src/features/editor/components/EditorTabBar'
import { recordTabKey } from '../src/features/editor/editorTabs'
import { useTabArrangement } from '../src/features/editor/hooks/useTabArrangement'

// Preview page for the chat header's usage meter, the message gutter and a
// running subagent's progress line: the real ChatPanel with a mocked
// electronAPI and a mocked chat server (fetch). Send any message (⌘+Enter) to
// start a turn that streams a subagent and stays running. Synthetic data only.
//   ?theme=dark   dark mode
//   ?limits=ok|warn|rejected|unknown   which usage snapshot the server reports
//   ?agent=codex  Codex instead of Claude Code
//   ?history=long  two restored tabs with a 240-message conversation (windowed
//                  rendering, 「以前のメッセージを表示」, code highlighting); with ?rich=1 every reply
//                  holds an ```acb-html block (drawn in its closed frame: only those near the screen)
//   ?history=edit  one restored conversation whose first message references
//                  files (editing and resending a message)
//   ?turn=manual   the reply streams only what window.__acbChat sends (the
//                  Playwright UI tests drive it: tests/ui/chat-panel.spec.ts)
//   ?auth=none     Claude Code is not signed in: the setup screen; 「Claude にログインする」 signs in
//                  (window.__acbSignIn: the folders the sign-in was checked / started in)
//   ?storage=keep  keep localStorage across reloads (remembered folded groups)
//   ?panes=2       two chat panes side by side (左の欄 = pane `chat`, 右の欄 = `right`)
//   ?autoturn=1    the main pane gets one received minutes record as 「AI の番」: the runner claims it
//                  (claimAiTurn recorded in __acbChat.aiTurns) and runs it in a hidden consultation;
//                  ?autoturn=taken: another PC wins the claim; ?autoturn=fail: the AI says it cannot read it;
//                  ?autoturn=asked-again: the log of an older build holds the failed record, back in the queue;
//                  ?autoturn=waits: the AI ends to wait for a person's answer; __acbChat.aiTurns.answered() brings it back
//                  ?autoturn=came-back: this app handed over the turn before the answer; the answer's own is in the queue
//                  ?autoturn=later: main answers 「not yet」 (a job's place not synced) with retryAfterMs
//                  ?autoturn=site-window / site-login: a timed step held up at a site, until the member's press
//   ?topic=1       with ?history=edit: the restored conversation is about a readable やること (the topic chip
//                  with ×; taking it off is recorded in __acbChat.patches)
//   ?tabs=1        the middle's tab bar beside the chat: a やること, a 案件 and a file tab, to drag onto the
//                  consultation's input (a record becomes its topic; a file is read)
//   ?history=record  the 「AIへの相談」 list beside a record open in the middle (with ?focus=<id>): 「この件の相談」 on top,
//                  the full list below. task-0000aa has two consultations, task-0000cc none; no ?focus = no record open.
//                  &links=1 adds links besides the main topics (RECORD_LINKS).
//                  「AIに相談する」 then starts a consultation with the record's chip above the input (× takes it off).
//   ?history=automatic  enough consultations that the list scrolls, with four open ones the app started about a 来た連絡
//                  and the member never wrote in (「AI が自動で進めた相談」); auto-0's 来た連絡 is settled, so its consultation
//                  goes to 終わったもの at the first check; opening one shows 「アプリが自動で始めた相談です」, not the instructions
//   ?tomari=1      とまり's conversation pinned at the top of the list (tests/tomari-preview-ui.tsx; __acbTomari records the presses)
//   ?talk=1        with ?tomari=1: T11's ways to call とまり beside the chat (the inbox's box, other fields, ⌘K, the strip);
//                  ?shown=no: T10's gate says no; ?callkey=<json>: the member's chosen key
//   ?minutes=1     the task list beside the chat with one received minutes record in 「AI の番」
//                  (「自分で読み取る」); the deal choice card's links are recorded in __acbChat.minutesLinks

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
// The app's theme as the chat reads it (a rich reply's frame follows it).
useAppStore.setState({ theme: params.get('theme') === 'dark' ? 'dark' : 'light' })
const agent = params.get('agent') === 'codex' ? 'codex' : params.get('agent') === 'api-key' ? 'api-key' : 'claude-code'
const scenario = params.get('limits') || 'ok'
// ?storage=keep: a reload keeps what the page remembered (a new Playwright page starts empty anyway).
if (params.get('storage') !== 'keep') { try { localStorage.clear() } catch { /* preview only */ } }
// The one-time AI action log notice only with ?notice=1 (it would cover the chat in the other specs).
if (params.get('notice') !== '1') markAgentLogNoticeSeen('preview-user')
const longHistory = params.get('history') === 'long'
const richHistory = params.get('rich') === '1'
const editHistory = params.get('history') === 'edit'
// Enough closed conversations that the 「AIへの相談」 list scrolls (sticky group headings).
const manyHistory = params.get('history') === 'many'
const topicOn = params.get('topic') === '1'
const automaticHistory = params.get('history') === 'automatic'
// history=automatic: the app's own first message (the inbox step's, as the runner sends it) and which 来た連絡 are settled.
const AUTO_TITLES = ['見積のお願い', '打ち合わせ日程のご相談', '請求書送付のお知らせ', 'セミナーのご案内']
const AUTO_SETTLED = new Set(['interaction-auto0000'])
const autoStart = (i: number) => inboxTriageFirstMessage({ id: `interaction-auto${i}000`, title: AUTO_TITLES[i] }, 2)
function autoSummary(i: number) {
  const at = new Date(now - (i + 1) * 600_000).toISOString()
  return { id: `auto-${i}`, companyId: 'preview-company', title: `来た連絡「${AUTO_TITLES[i]}」の判断`, messageCount: 2, sent: true, preview: '返事のお願いにしました。', createdAt: at, updatedAt: at, aiOnly: true as const, automaticRecordId: `interaction-auto${i}000` }
}
function autoSession(i: number) {
  const summary = autoSummary(i)
  return { ...summary, revision: 1, messages: [
    { id: `auto-${i}-u`, role: 'user', content: autoStart(i), timestamp: summary.updatedAt, appSent: true },
    { id: `auto-${i}-a`, role: 'assistant', content: '返事のお願いにしました。', timestamp: summary.updatedAt },
  ] }
}
const recordHistory = params.get('history') === 'record'
// history=many: 終わった相談 4 is about a やること (in a 案件), 6 about one the member cannot read, 7 about a 案件.
const MANY_TOPICS: Record<number, string> = { 3: 'task-0000aa', 5: 'task-0000ff', 6: 'deal-0000bb' }
const DEAL = { id: 'deal-0000bb', title: '株式会社サンプル', thing: 'bundle' as const, typeLabel: '案件', kindName: '案件' }
const TOPICS: Record<string, ConsultationTopic> = {
  'task-0000aa': { own: { id: 'task-0000aa', title: '見積書を作り直す', thing: 'task', typeLabel: null, kindName: 'やること' }, bundle: DEAL },
  'deal-0000bb': { own: null, bundle: DEAL },
  'task-0000cc': { own: { id: 'task-0000cc', title: '備品の発注をまとめる', thing: 'task', typeLabel: null, kindName: 'やること' }, bundle: null },
  'task-0000dd': { own: { id: 'task-0000dd', title: '新人研修の資料を直す', thing: 'task', typeLabel: null, kindName: 'やること' }, bundle: null },
}
// history=record: the consultations (title, topic, hours ago, last words); the first is open in the chat.
const RECORD_HISTORY: Array<{ id: string; title: string; topic?: string; hours: number; preview: string }> = [
  { id: 'rec-meeting', title: '来週の定例の議題', hours: 1, preview: '議題を3つにまとめました。' },
  { id: 'rec-price', title: '見積書の単価を確かめる', topic: 'task-0000aa', hours: 3, preview: '10月版の単価で計算し直しました。' },
  { id: 'rec-training', title: '研修資料の構成', topic: 'task-0000dd', hours: 5, preview: '章立てを4つに分けました。' },
  { id: 'rec-expense', title: '経費の締め日', hours: 20, preview: '毎月25日締めです。' },
  { id: 'rec-send', title: '見積書の送り方', topic: 'task-0000aa', hours: 26, preview: 'PDF にしてメールで送ります。' },
  { id: 'rec-sample', title: '株式会社サンプルへの提案', topic: 'deal-0000bb', hours: 50, preview: '提案の骨子を作りました。' },
  { id: 'rec-news', title: '社内報の原稿', hours: 70, preview: '見出しを直しました。' },
]
// history=record&links=1: links besides the main topic (つながり, stage 5). 見積書の単価を確かめる also links the 案件, another
// やること and task-0000ff (not readable: never shown nor counted); 来週の定例の議題 (no topic) links task-0000aa.
const recordLinks = recordHistory && params.get('links') === '1'
// &saves=1: what the conversation saves is listed like a stored one, and a patch tells the panes (as main does), so a
// spec can pin a saved draft and see what the tab makes of the history's answer.
const keepSaves = params.get('saves') === '1'
const savedHere = new Map<string, Record<string, unknown>>()
const historyChanged = emitter<{ companyId: string; sessionId?: string; kind?: 'save' | 'patch' | 'delete' | 'archive' | 'restore' }>()
const RECORD_LINKS: Record<string, string[]> = { 'rec-price': ['deal-0000bb', 'task-0000dd', 'task-0000ff'], 'rec-meeting': ['task-0000aa'] }
const RECORD_TITLES: Record<string, string> = { 'task-0000aa': '見積書を作り直す', 'task-0000cc': '備品の発注をまとめる' }
let signedOut = params.get('auth') === 'none'
let loginRejected = false
const signInCalls = { statusRoots: [] as Array<string | undefined>, startRoots: [] as Array<string | undefined> }
;(window as unknown as { __acbSignIn: typeof signInCalls }).__acbSignIn = signInCalls

const CODE_SAMPLES: Array<[string, string]> = [
  ['ts', 'interface Quote { id: string; total: number }\nexport const sum = (qs: Quote[]) => qs.reduce((n, q) => n + q.total, 0)'],
  ['python', 'def total(rows):\n    return sum(r["price"] * r["qty"] for r in rows)'],
  ['bash', 'cd 営業部/見積書 && ls -la | grep 2026'],
  ['json', '{ "client": "A社", "items": [{ "name": "保守", "price": 12000 }] }'],
  ['yaml', 'quote:\n  client: A社\n  due: 2026-11-30'],
  ['sql', 'SELECT client, SUM(total) FROM quotes GROUP BY client;'],
  ['diff', '- 単価: 10,000円\n+ 単価: 12,000円'],
  ['html', '<table><tr><td>保守</td><td>12,000円</td></tr></table>'],
  ['css', '.quote { font-feature-settings: "palt"; color: #333; }'],
  ['tsx', 'export function Total({ value }: { value: number }) { return <strong>{value.toLocaleString()}円</strong> }'],
  ['go', 'func Total(xs []int) (n int) { for _, x := range xs { n += x }; return }'],
  ['brainfuck', '++++[>++++<-]>.'],
]
function longSession() {
  const messages = []
  for (let i = 0; i < 120; i++) {
    const [lang, code] = CODE_SAMPLES[i % CODE_SAMPLES.length]
    messages.push({ id: `u${i}`, role: 'user', content: `質問${i + 1}: ${lang} の例を見せてください`, timestamp: new Date(now - (240 - i * 2) * 60_000).toISOString() })
    messages.push({ id: `a${i}`, role: 'assistant', timestamp: new Date(now - (239 - i * 2) * 60_000).toISOString(),
      content: richHistory
        ? `## 回答 ${i + 1}\n\n見積もりの比べです。\n\n\`\`\`acb-html\n<div class="acb-key"><strong>要点</strong> 回答 ${i + 1} では B社が安くなります。</div>\n<table class="acb-compare"><thead><tr><th>項目</th><th>A社</th><th class="best">B社</th></tr></thead><tbody><tr><td>保守</td><td>12,000円</td><td class="best">9,000円</td></tr><tr><td>初期費用</td><td>0円</td><td class="best">5万円</td></tr></tbody></table>\n\`\`\`\n\n以上です。`
        : `## 回答 ${i + 1}\n\n${lang} の例です。\n\n- 要点一\n- 要点二\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n| 項目 | 金額 |\n|---|---|\n| 保守 | 12,000円 |\n\n以上です。` })
  }
  return { id: 'long-history', companyId: 'preview-company', title: '長い相談（240件）', messages, createdAt: new Date(now - 300 * 60_000).toISOString(), updatedAt: new Date(now).toISOString(), revision: 1 }
}
function summariesNow(): never {
  return (automaticHistory ? [...AUTO_TITLES.map((_, i) => autoSummary(i)), ...Array.from({ length: 30 }, (_, i) => ({ id: `closed-${i}`, companyId: 'preview-company', title: `終わった相談 ${i + 1}`, messageCount: 2, sent: true, preview: '以上です。', createdAt: new Date(now - (i + 10) * 3_600_000).toISOString(), updatedAt: new Date(now - (i + 10) * 3_600_000).toISOString() }))] as never
    : manyHistory ? Array.from({ length: 30 }, (_, i) => ({ id: `closed-${i}`, companyId: 'preview-company', title: `終わった相談 ${i + 1}`, ...(MANY_TOPICS[i] ? { topicRecordId: MANY_TOPICS[i] } : {}), messageCount: 2, sent: true, preview: '以上です。', createdAt: new Date(now - (i + 1) * 3_600_000).toISOString(), updatedAt: new Date(now - (i + 1) * 3_600_000).toISOString() })) as never
    : recordHistory ? [...RECORD_HISTORY.map(recordSummary), ...savedHere.values()] as never
    : longHistory ? [{ id: 'long-history', companyId: 'preview-company', title: '長い相談（240件）', messageCount: 240, preview: '以上です。', createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() }] as never
    : editHistory ? [{ id: 'edit-history', companyId: 'preview-company', title: '見積書の相談', topicRecordId: topicOn ? 'task-0000aa' : 'task-0000ed', messageCount: 4, preview: '単価を10月版にしました。', createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString() }] as never : [] as never)
}
function editSession() {
  const at = (n: number) => new Date(now - n * 60_000).toISOString()
  return { id: 'edit-history', companyId: 'preview-company', title: '見積書の相談', createdAt: at(10), updatedAt: at(6), revision: 1, ...(topicOn ? { topicRecordId: 'task-0000aa' } : {}), messages: [
    { id: 'eu1', role: 'user', content: '見積書を作って', timestamp: at(10), referenceFiles: ['営業部/価格表/2026-10改定.pdf'] },
    { id: 'ea1', role: 'assistant', content: '見積書のたたき台を作りました。', timestamp: at(9) },
    { id: 'eu2', role: 'user', content: '単価を見直して', timestamp: at(8) },
    { id: 'ea2', role: 'assistant', content: '単価を10月版にしました。', timestamp: at(7) },
  ] }
}
// history=many: a closed consultation opened from the list (its words, its topic as listed).
function manySession(i: number) {
  const at = new Date(now - (i + 1) * 3_600_000).toISOString()
  return { id: `closed-${i}`, companyId: 'preview-company', title: `終わった相談 ${i + 1}`, createdAt: at, updatedAt: at, revision: 1, ...(MANY_TOPICS[i] ? { topicRecordId: MANY_TOPICS[i] } : {}), messages: [
    { id: `mu${i}`, role: 'user', content: 'まとめて', timestamp: at },
    { id: `ma${i}`, role: 'assistant', content: '以上です。', timestamp: at },
  ] }
}
if (automaticHistory) {
  const tabs = [{ title: '見積書の相談', sessionId: 'closed-0' }, ...AUTO_TITLES.map((_, i) => ({ title: `来た連絡「${AUTO_TITLES[i]}」の判断`, sessionId: `auto-${i}` }))]
  try { localStorage.setItem('chatTabs:preview-company', JSON.stringify({ tabs, activeIndex: 0 })) } catch { /* preview only */ }
}
if (editHistory) {
  try { localStorage.setItem('chatTabs:preview-company', JSON.stringify({ tabs: [{ title: '見積書の相談', sessionId: 'edit-history' }], activeIndex: 0 })) } catch { /* preview only */ }
}
// history=record&draft=start: the app restarted with a new consultation's draft about task-0000aa not sent yet (its
// starting topic saved with the draft, `startTopicRecordId`); draft=plain: the same draft saved without it (an earlier app).
const restoredDraft = recordHistory ? params.get('draft') : null
if (recordHistory) {
  const tab = restoredDraft ? { title: '新しい相談', sessionId: 'rec-draft' } : { title: '来週の定例の議題', sessionId: 'rec-meeting' }
  try { localStorage.setItem('chatTabs:preview-company', JSON.stringify({ tabs: [tab], activeIndex: 0 })) } catch { /* preview only */ }
}
function restoredDraftSession() {
  const at = new Date(now - 60_000).toISOString()
  return { id: 'rec-draft', companyId: 'preview-company', title: '新しい相談', createdAt: at, updatedAt: at, revision: 1, draftInput: '単価の', messages: [],
    ...(restoredDraft === 'start' ? { startTopicRecordId: 'task-0000aa' } : {}) }
}
function recordSummary(c: (typeof RECORD_HISTORY)[number]) {
  const at = new Date(now - c.hours * 3_600_000).toISOString()
  const others = recordLinks ? RECORD_LINKS[c.id] ?? [] : []
  const links = [...(c.topic ? [{ kind: 'record' as const, id: c.topic, main: true as const }] : []), ...others.map(id => ({ kind: 'record' as const, id }))]
  return { id: c.id, companyId: 'preview-company', title: c.title, ...(c.topic ? { topicRecordId: c.topic } : {}), ...(links.length ? { links } : {}), messageCount: 2, sent: true, preview: c.preview, createdAt: at, updatedAt: at }
}
function recordSession(id: string) {
  const c = RECORD_HISTORY.find(r => r.id === id)
  if (!c) return null
  const summary = recordSummary(c)
  return { ...summary, revision: 1, messages: [
    { id: `${id}-u`, role: 'user', content: `${c.title}について教えて`, timestamp: summary.updatedAt },
    { id: `${id}-a`, role: 'assistant', content: c.preview, timestamp: summary.updatedAt },
  ] }
}
if (longHistory) {
  try { localStorage.setItem('chatTabs:preview-company', JSON.stringify({ tabs: [{ title: '長い相談（240件）', sessionId: 'long-history' }, { title: '別の相談', sessionId: null }], activeIndex: 0 })) } catch { /* preview only */ }
}

const now = Date.now()
// ?archive=1 (stage B of the archive memo): three consultations put away by the last sweep, one copy kept aside; opening
// one brings it back (main's `open`), ［戻す］ too; what the panes say they hold is kept (`__acbChat.held`).
const archiveOn = params.get('archive') === '1'
const archivedAt = (days: number) => new Date(now - days * 86_400_000).toISOString()
const archivedHere: ChatSessionSummary[] = archiveOn ? [
  { id: 'arch-1', companyId: 'preview-company', title: '先月の見積の相談', messageCount: 2, sent: true, preview: '単価を10月版に直しました。', createdAt: archivedAt(30), updatedAt: archivedAt(30), archived: true },
  { id: 'arch-2', companyId: 'preview-company', title: '来た連絡「請求書送付のお知らせ」の判断', messageCount: 2, sent: true, preview: '返事のお願いにしました。', createdAt: archivedAt(31), updatedAt: archivedAt(31), archived: true },
  { id: 'arch-3', companyId: 'preview-company', title: '研修の日程', messageCount: 2, sent: true, preview: '第2週にしました。', createdAt: archivedAt(40), updatedAt: archivedAt(40), archived: true },
] : []
const archiveCalls = { held: [] as string[][], restored: [] as string[], previous: [] as string[] }
function archivedSession(id: string) {
  const s = archivedHere.find(a => a.id === id) ?? { id, title: '古い見積（前の版）', updatedAt: archivedAt(50), createdAt: archivedAt(50) }
  return { id, companyId: 'preview-company', title: s.title, createdAt: s.createdAt, updatedAt: s.updatedAt, revision: 1, messages: [
    { id: `${id}-u`, role: 'user', content: `${s.title}について`, timestamp: s.updatedAt },
    { id: `${id}-a`, role: 'assistant', content: 'しまう前の答えです。', timestamp: s.updatedAt },
  ] }
}
/** Main brings one put away back (opening it, or ［戻す］): out of the archive, one notice. */
function bringBack(id: string): boolean {
  const at = archivedHere.findIndex(a => a.id === id)
  if (at < 0) return false
  archivedHere.splice(at, 1)
  archiveCalls.restored.push(id)
  historyChanged.emit({ companyId: 'preview-company', kind: 'restore' })
  return true
}
const minutes = (n: number) => now + n * 60_000
const snapshots: Record<string, RateLimitSnapshot | null> = {
  ok: { provider: 'claude-code', status: 'allowed', updatedAt: now, windows: [
    { id: 'five_hour', label: '5時間', usedPercent: 24, resetsAt: minutes(130) },
    { id: 'seven_day', label: '1週間', usedPercent: 66, resetsAt: minutes(3 * 1440 + 300) },
  ] },
  warn: { provider: 'claude-code', status: 'warning',updatedAt: now, windows: [
    { id: 'five_hour', label: '5時間', usedPercent: 82, resetsAt: minutes(45) },
    { id: 'seven_day', label: '1週間', usedPercent: 71, resetsAt: minutes(3 * 1440 + 300) },
  ] },
  rejected: { provider: 'claude-code', status: 'rejected', updatedAt: now, windows: [
    { id: 'five_hour', label: '5時間', usedPercent: 100, resetsAt: minutes(38) },
    { id: 'seven_day', label: '1週間', usedPercent: 93, resetsAt: minutes(3 * 1440 + 300) },
  ] },
  unknown: null,
}
let snapshot = snapshots[scenario] ?? null
if (snapshot && agent === 'codex') snapshot = { ...snapshot, provider: 'codex', windows: [{ id: 'codex:10080', label: '1週間', usedPercent: 60, resetsAt: minutes(4 * 1440) }] }

const PORT = 1
const noop = () => {}
const interactions = emitter<AgentInteractionRequest>()
const interactionsClosed = emitter<AgentInteractionRequest>()
// 「別ウィンドウで開く」: main's window registry, faked (opening reports the window like main does).
const windowChanges = emitter<ChatWindowsChange>()
const windowCalls = { opened: [] as string[], focused: [] as string[] }
// 「伝える」: main's offers and what the tab answered (begin before the send, requeue, settle).
const relayOffers = emitter<RelayOffer>()
const relayWithdrawn = emitter<{ relayId: string }>()
const relayCalls = { begun: [] as string[], requeued: [] as string[], settled: [] as Array<[string, string]>, refuseBegin: false, holdBegin: null as Promise<void> | null }
// The 「伝える」 card in とまり's conversation (?tomari=1): main's relays as it holds them, and what the card asked. Main
// sends only the words it holds, and only with a mark for exactly those words (here: `mark:<words>`).
const relayCardChanged = emitter<{ companyId: string; relayId: string }>()
const relayCardMain = new Map<string, { words: string; status: RelayCardStatus }>([
  ['rown01', { words: '金額は税込で', status: { state: 'pending', targetTitle: '新TMの見積もり', canSend: false } }],
  ['ridea01', { words: '1円未満は切り捨てで', status: { state: 'proposal', targetTitle: '提案書のたたき台', canSend: true } }],
])
const relayCardCalls = { pressed: [] as Array<[string, string]>, withdrawn: [] as string[] }
const minutesLinks: Array<[string, string, string]> = []
// 「部署に出す案」: what the card's press shared (company, task, folder, version) — the task reads as the member's alone, version 3.
const shares: Array<[string, string, string, number]> = []
// 「まとめて片づける案」: the records its card reads (title, state, version), what its press did and what ［取り消す］ undid.
const settleRecords = new Map<string, { version: number; title: string; stateLabel: string }>([
  ['task-5e771e0000000001', { version: 4, title: '見積を送る', stateLabel: '未着手' }],
  ['task-5e771e0000000002', { version: 6, title: '請求書を確かめる', stateLabel: '進めている' }],
  ['task-5e771e0000000003', { version: 2, title: '議事録を回す', stateLabel: '未着手' }],
])
const settled: Array<[string, string, string, number]> = []
const settleUndone: Array<[string, string, number]> = []
const MINUTES_NOTICE: MinutesNotice = { id: 'minutes-0a1b2c3d4e5f60718293a4b5', title: 'A社 商談', meetingAt: '2026-11-05T06:00:00.000Z', version: 1 }
const autoTurn = params.get('autoturn')
const MEETING_ITEM: TaskListItem = {
  id: MINUTES_NOTICE.id, type: 'meeting', typeLabel: '会議', title: MINUTES_NOTICE.title, state: 'received', stateLabel: '届いた', version: 1,
  due: null, tags: [], turn: 'ai', waitingFor: null, personal: false, own: false, actingFor: null, bundle: null, finishedAt: null,
}
const aiTurns = { claims: [] as Array<[string, string, number, string]>, settled: [] as string[], retried: [] as string[], order: [] as string[], deleted: [] as string[], answered: () => {}, /** The windows the member let each claim use, and the sites opened for them to log in. */ windows: [] as string[][], opened: [] as string[] }
let waitsForAnswer = autoTurn === 'waits'
// Consultations main starts behind the shown one (main's hidden-starts.ts): __acbChat.startHidden(startId) asks; a start
// id beginning with `refused` is refused at its claim. Claims and the statuses told back are recorded in __acbChat.hidden.
const hiddenStarts = emitter<HiddenStartRequest>()
const hidden = { claims: [] as Array<[string, string]>, statuses: [] as Array<[string, string]> }
// ?pages=1: a today folder, so a rich reply offers ［大きく見る］［ページとして残す］; what the chat asked main to keep is
// recorded in __acbChat.pagesSaved (the page's HTML, the folder, the consultation) and answered with a new name each time.
const pagesOn = params.get('pages') === '1'
const PREVIEW_TODAY = '営業部/.personal/inbox/日付別/2026/20261128'
const pagesSaved: Array<{ rootPath: string; todayFolder: string; consultation: unknown; html: string }> = []
// Pages on "disk" (a spec removes one through __acbChat.pagesOnDisk, as the member deleting it would).
const pagesOnDisk = new Set<string>()
installElectronAPI({
  exists: async filePath => pagesOnDisk.has(filePath),
  getStats: async filePath => (pagesOnDisk.has(filePath) ? { success: true, data: { isDirectory: false, isFile: true, size: 1, mtime: '', ctime: '' } } : { success: false }),
  saveReplyPage: async (rootPath, todayFolder, consultation, html) => {
    pagesSaved.push({ rootPath, todayFolder, consultation, html })
    if ((window as unknown as { __acbPageRefusal?: string }).__acbPageRefusal) return { success: false, error: (window as unknown as { __acbPageRefusal: string }).__acbPageRefusal }
    const name = pagesSaved.length === 1 ? 'AI の返事.html' : `AI の返事 (${pagesSaved.length}).html`
    pagesOnDisk.add(`${rootPath}/${todayFolder}/ページ/${name}`)
    return { success: true, path: screenPath(`${rootPath}/${todayFolder}/ページ/${name}`), name }
  },
  getAutoTurnSettings: async () => ({ enabled: true, dailyLimit: 20, stopAfterFailures: 3 }),
  onHiddenStart: hiddenStarts.subscribe,
  claimHiddenStart: async (startId, conversationId) => {
    hidden.claims.push([startId, conversationId])
    return startId.startsWith('refused') ? null : { message: `渡された仕事 ${startId}` }
  },
  reportHiddenStatus: async (startId, status) => {
    hidden.statuses.push([startId, status === 'closed' ? 'closed' : `${status.state}${status.kind ? `:${status.kind}` : ''}`])
    return true
  },
  getAiTurnStopConfirmed: async () => true,
  claimAiTurn: async (companyId, recordId, version, conversationId, _root, _correction, siteWindows = []) => {
    aiTurns.windows.push(siteWindows)
    aiTurns.claims.push([companyId, recordId, version, conversationId])
    aiTurns.order.push('claim')
    if (autoTurn === 'later') return { claimed: false, reason: 'unavailable', retryAfterMs: 30_000 }
    // As main answers: the login first, then the window they logged in at, until they let the run start despite it.
    if (autoTurn?.startsWith('site-') && siteWindows.length === 0) {
      return { claimed: false, reason: 'unavailable', retryAfterMs: 600_000, waits: { host: 'orders.example.test', for: autoTurn === 'site-login' && aiTurns.opened.length === 0 ? 'login' : 'window' } }
    }
    return autoTurn === 'taken' || (waitsForAnswer && aiTurns.settled.length > 0) ? { claimed: false, reason: 'taken' } : { claimed: true, version: version + 1 }
  },
  openBrowserSite: async (_companyId, host) => { aiTurns.opened.push(host); return { ok: true } },
  settleAiTurn: async (_companyId, recordId) => { aiTurns.settled.push(recordId); return { outcome: autoTurn === 'fail' ? 'failed' : waitsForAnswer ? 'waits' : 'done' } },
  retryAiTurn: async (_companyId, recordId) => {
    // The server takes a moment: the claim must still come after its answer.
    await new Promise(r => setTimeout(r, 1500))
    aiTurns.order.push('retry')
    aiTurns.retried.push(recordId)
    return { ok: true }
  },
  // The card's list was shown earlier: it must ask to link only while none is linked (a link without it is marked).
  // `deal-taken01`: main found the meeting linked meanwhile (the press sends nothing; minutes.md "The card in a consultation").
  linkMinutesBundle: async (companyId, minutesId, bundleId, opts) => {
    if (bundleId === 'deal-taken01') return { success: false, error: 'この会議は、もう案件・プロジェクトにつながっているか、いまは選べません。会議のカードで今の状態を見てください。' }
    minutesLinks.push([companyId, minutesId, opts?.onlyWhileUnlinked ? bundleId : `${bundleId} (unchecked)`]); return { success: true }
  },
  // The member's open 案件・プロジェクト for a card with no candidate: 10; `?bundles=none|fail`.
  getBundleChoices: async () => params.get('bundles') === 'fail' ? { success: false, offline: true, error: 'x' }
    : { success: true, bundles: params.get('bundles') === 'none' ? [] : Array.from({ length: 10 }, (_, i) => ({ id: `project-0000${String(i).padStart(2, '0')}`, title: `プロジェクト${i + 1}`, typeLabel: 'プロジェクト' })) },
  getRecordCard: async (_companyId, recordId) => {
    const r = settleRecords.get(recordId)
    return r ? { success: true, card: { version: r.version, record: { id: recordId, title: r.title, stateLabel: r.stateLabel } } } as never
      : { success: true, card: { version: shares.length > 0 ? 4 : 3, record: { id: recordId, ...(shares.length > 0 ? {} : { personal: true as const }) } } } as never
  },
  actOnTask: async (companyId, recordId, input) => {
    settled.push([companyId, recordId, input.action, input.expectedVersion])
    const r = settleRecords.get(recordId)
    if (!r || r.version !== input.expectedVersion) return { success: false, offline: false, code: 'VERSION_CONFLICT', error: '変わっていました' }
    r.version += 1
    r.stateLabel = '完了'
    return { success: true, recordId, entryVersion: r.version }
  },
  undoTaskAction: async (companyId, recordId, version) => {
    settleUndone.push([companyId, recordId, version])
    const r = settleRecords.get(recordId)
    if (r) { r.version += 1; r.stateLabel = '未着手' }
    return { success: true, recordId }
  },
  shareTask: async (companyId, recordId, folder, expectedVersion) => { shares.push([companyId, recordId, folder, expectedVersion]); return { success: true, recordId } },
  // The task list as main answers it: the received meeting waits in 「AI の番」.
  getTaskList: async () => ({ success: true, data: { available: true, listDepartmentIds: null, items: [MEETING_ITEM] } }),
  openChatWindow: async (sessionId) => {
    windowCalls.opened.push(sessionId)
    windowChanges.emit({ windows: [{ companyId: 'preview-company', sessionId, status: { state: 'idle', line: '' } }] })
    return { ok: true, focused: false }
  },
  focusChatWindow: async (sessionId) => { windowCalls.focused.push(sessionId); return true },
  listChatWindows: async () => [],
  onChatWindowsChanged: windowChanges.subscribe,
  getChatServerInfo: async () => ({ port: PORT, authToken: 'preview' }),
  // 「本人の頼み」: main would give a mark only at a press it saw; here every ask gets one named after its words.
  markOwnWords: async (_companyId, _conversationId, text) => ({ mark: `mark:${text}` }),
  onRelayOffer: relayOffers.subscribe,
  onRelayWithdrawn: relayWithdrawn.subscribe,
  beginRelay: async relayId => { relayCalls.begun.push(relayId); if (relayCalls.holdBegin) await relayCalls.holdBegin; return { ok: !relayCalls.refuseBegin } },
  requeueRelay: async relayId => { relayCalls.requeued.push(relayId); return { ok: true } },
  settleRelay: async (relayId, _companyId, _sessionId, outcome) => { relayCalls.settled.push([relayId, outcome]); return { ok: true } },
  getRelayCards: async (_companyId, _source, ids) => Object.fromEntries(ids.flatMap(id => { const r = relayCardMain.get(id); return r ? [[id, r.status]] : [] })),
  onRelayChanged: relayCardChanged.subscribe,
  pressRelayCard: async (relayId, _companyId, _source, markId) => {
    relayCardCalls.pressed.push([relayId, markId])
    const r = relayCardMain.get(relayId)
    if (!r || !r.status.canSend) return { ok: false, reason: 'not-held' }
    if (markId !== `mark:${r.words}`) return { ok: false, reason: 'not-pressed' }
    r.status = { ...r.status, state: 'pending', canSend: false }
    return { ok: true, status: r.status }
  },
  withdrawRelayCard: async (relayId) => {
    relayCardCalls.withdrawn.push(relayId)
    const r = relayCardMain.get(relayId)
    if (!r) return { ok: false, reason: 'not-held' }
    r.status = { ...r.status, state: r.status.state === 'proposal' ? 'dropped' : 'cancelled', canSend: false }
    return { ok: true, status: r.status }
  },
  getClaudeCodeStatus: async (root) => {
    signInCalls.statusRoots.push(root)
    if (loginRejected) return { available: true, authenticated: false, cliPath: '/usr/local/bin/claude', version: '2.1.330', error: null, checkedAt: now, signIn: { state: 'rejected', account: 'team', email: 'old@example.com', orgName: '前の会社' }, signInSupported: true }
    return signedOut
      ? { available: true, authenticated: false, cliPath: '/usr/local/bin/claude', version: 'installed', error: null, checkedAt: now, signIn: { state: 'signed-out' }, signInSupported: true }
      : { available: true, authenticated: true, cliPath: '/usr/local/bin/claude', version: '2.1.304', error: null, checkedAt: now, signIn: { state: 'signed-in', account: 'team' }, signInSupported: true }
  },
  startClaudeSignIn: async (root) => {
    signInCalls.startRoots.push(root)
    signedOut = false
    loginRejected = false
    return { outcome: 'signed-in', message: 'Claude にログインできました。', signIn: { state: 'signed-in', account: 'team' } }
  },
  cancelClaudeSignIn: async () => false,
  openClaudeSignInPage: async () => false,
  getAuthMode: async () => agent,
  // Each ask counted (`__acbChat.apiKeyReads`): it opens the OS keychain in the app. ?agent=api-key: a key is saved.
  hasApiKey: async () => { control.apiKeyReads += 1; return agent === 'api-key' },
  getCodexStatus: async () => ({ available: true, authenticated: true, models: [{ id: 'gpt-5.5-codex', label: 'GPT-5.5-Codex', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', isDefault: true }] }) as CodexStatus,
  // Each read counted (`__acbChat.summaryReads`): the list is read once on mount and once per change notice.
  getChatSessionSummaries: async () => { control.summaryReads += 1; return summariesNow() },
  searchChatSessions: async () => [],
  searchArchivedChatSessions: async (_company: string, query: string) => {
    const hits = archivedHere.filter(a => a.title.includes(query))
    return { hits, total: hits.length, complete: true }
  },
  getArchivedChatSessionsAbout: async () => [],
  archiveChatSessions: async () => [],
  getArchivedChatSessions: async (_company: string, options: { limit: number }) =>
    ({ items: archivedHere.slice(0, options.limit), total: archivedHere.length, previous: archiveOn && !archiveCalls.previous.length ? 1 : 0, lastSweep: archiveOn ? { id: 'sweep-1', moved: 3 } : null }),
  getPreviousChatVersions: async () => archiveOn && !archiveCalls.previous.length
    ? [{ key: 'arch-9-1700000000000', summary: { id: 'arch-9', companyId: 'preview-company', title: '古い見積', messageCount: 2, sent: true, preview: '', createdAt: archivedAt(50), updatedAt: archivedAt(50), archived: true as const } }] : [],
  restoreChatSession: async (_company: string, id: string) => bringBack(id) ? 'restored' as const : 'missing' as const,
  restorePreviousChatVersion: async (_company: string, key: string) => {
    archiveCalls.previous.push(key)
    historyChanged.emit({ companyId: 'preview-company', kind: 'restore' })
    return 'prev-copy'
  },
  // As main decides (`deleteIfBlank`): on the stored copy; a blank one is deleted, recorded like a deletion.
  deleteChatSessionIfBlank: async (_company: string, id: string) => {
    const stored = (summariesNow() as ChatSessionSummary[]).find(summary => summary.id === id)
    if (!stored) return 'absent' as const
    if (!isEmptyConversation(stored)) return 'kept' as const
    aiTurns.deleted.push(id)
    return 'deleted' as const
  },
  reportHeldChatSessions: (_company: string, _page: string, _pane: string, ids: string[]) => { archiveCalls.held.push(ids) },
  // 「同じ件」 (memo 62): task-0000ee was made from task-0000aa's 件 (its origin lineage); every other record is alone.
  // Each ask is counted (`window.__acbLineageAsks`): a record with its own consultation is never walked.
  getRecordLineage: async (_company: string, id: string) => {
    const w = window as unknown as { __acbLineageAsks?: string[] }
    ;(w.__acbLineageAsks ??= []).push(id)
    return { ids: id === 'task-0000ee' ? ['task-0000ee', 'task-0000aa'] : [id], complete: true }
  },
  // What the company server lets this member read of those topics: task-0000ff is not readable.
  getConsultationTopics: async (_company, ids) => ({ success: true, topics: Object.fromEntries(ids.map(id => {
    if (automaticHistory && id.startsWith('interaction-auto')) return [id, { own: { id, title: '来た連絡', thing: 'task' as const, typeLabel: null, kindName: '連絡', final: AUTO_SETTLED.has(id) }, bundle: null }]
    const r = settleRecords.get(id)
    return [id, r ? { own: { id, title: r.title, thing: 'task' as const, typeLabel: null, kindName: 'やること', stateLabel: r.stateLabel }, bundle: null } : TOPICS[id] ?? null]
  })) }),
  getChatSession: async (_company: string, id: string) => archiveOn && (/^arch-\d$/.test(id) || id === 'prev-copy') ? (bringBack(id), archivedSession(id) as ChatSession)
    : automaticHistory && /^auto-\d$/.test(id) ? autoSession(Number(id.slice(5))) as ChatSession
    : automaticHistory && /^closed-\d+$/.test(id) ? manySession(Number(id.slice(7))) as ChatSession
    : longHistory && id === 'long-history' ? longSession() as ChatSession
    : editHistory && id === 'edit-history' ? editSession() as ChatSession
      : manyHistory && /^closed-\d+$/.test(id) ? manySession(Number(id.slice(7))) as ChatSession
        : recordHistory ? (restoredDraft && id === 'rec-draft' ? restoredDraftSession() : recordSession(id)) as ChatSession | null : null,
  getAgentInteractions: async () => [],
  onAgentInteraction: interactions.subscribe,
  onAgentInteractionClosed: interactionsClosed.subscribe,
  respondAgentInteraction: async (id, response) => { control.answered(id, response); return true },
  getPermissionMode: async () => 'auto',
  // ?handoff=saved: the consultation has a hand-off memo (its line under the header shows).
  getHandoff: async () => params.get('handoff') === 'saved'
    ? { status: 'saved', message: '最新のメモです。', canUpdate: true, pendingTurns: 0, updatedAt: '2026-11-27T12:30:00.000Z', provider: 'claude-code', markdown: '## 要点\n\n- 見積書は10月版の単価で作る' }
    : { status: 'waiting', message: 'メモはまだありません。', canUpdate: false, pendingTurns: 0 },
  // The autosave (?turn=manual): recorded like the synchronous save, so a spec can see what a draft-only save carries.
  saveChatSession: async (_company: string, session: ChatSession) => {
    if (manual) control.requests.push({ path: 'saveChatSession', body: JSON.parse(JSON.stringify(session)) })
    if (keepSaves) {
      const pinned = savedHere.get(session.id)?.pinned
      savedHere.set(session.id, { id: session.id, companyId: session.companyId, title: session.title, ...(session.topicRecordId ? { topicRecordId: session.topicRecordId } : {}), draftInput: session.draftInput, messageCount: session.messages.length, sent: session.messages.some(m => m.role === 'user'), preview: '', createdAt: session.createdAt, updatedAt: session.updatedAt, ...(pinned ? { pinned } : {}) })
      historyChanged.emit({ companyId: 'preview-company', sessionId: session.id, kind: 'save' })
    }
    return { status: 'saved', revision: 1 } as ChatSaveReceipt
  },
  deleteChatSession: async (_company: string, id: string) => { aiTurns.deleted.push(id); return true },
  patchChatSession: async (_company: string, sessionId: string, patch) => {
    control.patches.push({ sessionId, ...patch })
    const saved = keepSaves ? savedHere.get(sessionId) : undefined
    if (saved && typeof patch.pinned === 'boolean') saved.pinned = patch.pinned
    if (saved) historyChanged.emit({ companyId: 'preview-company', sessionId, kind: 'patch' })
    return null
  },
  onChatHistoryChanged: historyChanged.subscribe,
  // The synchronous save before a send, recorded in order with the requests.
  flushChatSession: (_company: string, session: ChatSession) => {
    if (manual) control.requests.push({ path: 'flushChatSession', body: JSON.parse(JSON.stringify(session)) })
    // __acbChat.failNextFlush: the next synchronous save is refused (another screen saved the consultation).
    if (control.failNextFlush) { control.failNextFlush = false; return { status: 'conflict', revision: 1 } as ChatSaveReceipt }
    return { status: 'saved', revision: 1 } as ChatSaveReceipt
  },
  voiceInput: {
    // ?voice=1: a PC where voice input works (one microphone), to see where its controls sit.
    capabilities: async () => params.get('voice') === '1' ? { available: true } : ({ available: false, reason: 'プレビューでは音声入力を使えません', retryable: false }),
    devices: async () => ({ ok: true, devices: params.get('voice') === '1' ? [{ id: 'mic-1', name: '内蔵マイク', isDefault: true }] : [] }),
    start: async () => {}, stop: async () => {}, cancel: async () => {},
    onEvent: () => noop, onLevel: () => noop, onState: () => noop,
  } as never,
})

// --- Mocked chat server ------------------------------------------------------
const encoder = new TextEncoder()
const sse = (chunk: unknown) => encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`)
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const AGENT_ID = 'toolu_preview_agent'

function chatStream(): Response {
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: unknown) => controller.enqueue(sse(chunk))
      send({ type: 'start', messageId: 'assistant-preview' })
      send({ type: 'start-step' })
      send({ type: 'text-start', id: 't1' })
      send({ type: 'text-delta', id: 't1', delta: '見積書の作り方を確認するため、営業部のフォルダにある過去の見積書と価格表を調べます。サブエージェントに資料の読み込みを任せて、その結果をもとに新しい見積書のたたき台を作成します。' })
      send({ type: 'text-end', id: 't1' })
      send({ type: 'tool-input-available', toolCallId: AGENT_ID, toolName: 'Agent', dynamic: true, providerExecuted: true,
        input: { description: '過去の見積書と価格表を調べる', subagent_type: 'general-purpose', prompt: '…' },
        providerMetadata: { 'claude-code': { parentToolCallId: null } } })
      const inner = [
        { id: 'r1', toolName: 'Glob', input: { path: '営業部/見積書/**/*.xlsx' } },
        { id: 'r2', toolName: 'Read', input: { path: '営業部/見積書/2026-09_A社.xlsx' } },
        { id: 'r3', toolName: 'Read', input: { path: '営業部/価格表/2026-10改定.pdf' } },
      ]
      for (const call of inner) {
        send({ type: 'tool-input-available', toolCallId: call.id, toolName: call.toolName, dynamic: true, providerExecuted: true, input: call.input, providerMetadata: { 'claude-code': { parentToolCallId: AGENT_ID } } })
        send({ type: 'tool-output-available', toolCallId: call.id, dynamic: true, providerExecuted: true, output: 'ok' })
      }
      send({ type: 'tool-input-available', toolCallId: 'r4', toolName: 'Read', dynamic: true, providerExecuted: true, input: { path: '営業部/見積書/2026-08_B社.xlsx' }, providerMetadata: { 'claude-code': { parentToolCallId: AGENT_ID } } })
      if (snapshot) send({ type: RATE_LIMITS_PART_TYPE, data: { ...snapshot, updatedAt: Date.now() }, transient: true })
      await sleep(300)
      if (agent === 'claude-code') send({ type: AGENT_PROGRESS_PART_TYPE, data: { toolCallId: AGENT_ID, summary: '価格表の10月改定分と過去の見積書の単価を照らし合わせています' }, transient: true })
      // Stays open: the subagent keeps running for the screenshot.
    },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } })
}

// ?turn=manual: the test is the chat server. Each /api/chat request opens a
// stream that stays open until control.finish(); /api/steer answers with
// control.steerStatus (and, like the chat server, puts a delivered
// instruction into the running reply); /api/prompt-suggestion answers with
// control.suggestion; control.ask() shows a choice card, and answering it
// puts the record into the reply like the chat server's chunk injector.
const manual = params.get('turn') === 'manual'
let current: ReadableStreamDefaultController<Uint8Array> | null = null
let currentSessionId: string | null = null
let steerCount = 0
let steerHeld: Promise<void> | null = null
const control = {
  /** ?archive=1: what the panes reported holding, what came back from the archive, the 「（前の版）」 brought back. */
  archive: archiveCalls,
  requests: [] as Array<{ path: string; body: Record<string, unknown> | null }>,
  /** 「伝える」: main hands this window an offer; what the tab answered; the next /api/chat refused as busy (409). */
  relayOffer(offer: RelayOffer) { relayOffers.emit(offer) },
  relayWithdraw(relayId: string) { relayWithdrawn.emit({ relayId }) },
  relays: relayCalls,
  /** The 「伝える」 card: what it asked main, and main saying a relay changed (the target's tab delivered it). */
  relayCards: relayCardCalls,
  relayCardDelivered(relayId: string) {
    const r = relayCardMain.get(relayId)
    if (r) r.status = { ...r.status, state: 'delivered', canSend: false }
    relayCardChanged.emit({ companyId: 'preview-company', relayId })
  },
  /** Main's copy of a card's words (a renderer whose copy differs gets a mark main will not redeem). */
  relayCardWords(relayId: string, words: string) { const r = relayCardMain.get(relayId); if (r) r.words = words },
  /** main's answer to the next 「送るところ」 waits until the spec lets it go. */
  holdBegin() { let go!: () => void; relayCalls.holdBegin = new Promise<void>(r => { go = r }); return () => { relayCalls.holdBegin = null; go() } },
  releaseBegin: null as (() => void) | null,
  /** How many of the next /api/chat requests the server refuses as busy (409). */
  busyNext: 0,
  /** The next /api/chat refused by the server before its turn (another JSON refusal), or broken after it began. */
  refuseNext: false,
  breakNext: false,
  /** The next turn fails as main's chat server answers a login Anthropic refuses (`CLAUDE_LOGIN_REJECTED_WORDS`). */
  rejectLoginNext: false,
  /** The conversation the last /api/chat was for. */
  sessionId: () => currentSessionId,
  /** Metadata changes the chat asked main for (the topic taken off). */
  patches: [] as Array<Record<string, unknown>>,
  steerStatus: 'delivered' as SteerStatus,
  /** The next /api/steer answers only when the returned function is called (the answer comes back late). */
  holdSteer() { let go!: () => void; steerHeld = new Promise<void>(r => { go = r }); return () => { steerHeld = null; go() } },
  suggestion: null as string | null,
  open: () => current !== null,
  failNextFlush: false,
  /** The next reply sends nothing until the test does (the chat stays 「考え中…」, `submitted`). */
  holdStart: false,
  /** The member switches light / dark (the title bar's 表示). */
  toggleTheme: () => useAppStore.getState().toggleTheme(),
  send(chunk: unknown) { current?.enqueue(sse(chunk)) },
  text(id: string, delta: string) { control.send({ type: 'text-delta', id, delta }) },
  finish() {
    control.send({ type: 'finish-step' })
    control.send({ type: 'finish', finishReason: 'stop' })
    current?.close()
    current = null
  },
  ask(toolCallId = 'toolu_ask') {
    const questions = parseChoiceQuestions([{ question: '提案書はどの形式で作成しますか？', header: '出力形式', multiSelect: false, options: [
      { label: 'PowerPoint', description: '営業がそのまま編集・投影できます' },
      { label: 'PDF', description: '配布用。レイアウトが崩れません' },
    ] }])
    pendingQuestions.set(toolCallId, questions)
    interactions.emit({ id: `ask-${toolCallId}`, appSessionId: currentSessionId ?? '', kind: 'choices', agent: 'claude-code', toolCallId, questions })
  },
  answers: [] as Array<{ id: string; response: AgentInteractionResponse }>,
  /** Consultations the chat asked main to open in / bring to the front of their own window. */
  windows: windowCalls,
  /** What main tells the main window about the other windows (statuses, one that closed). */
  windowChanged(change: ChatWindowsChange) { windowChanges.emit(change) },
  /** Asks whether an API key is saved (hasApiKey) so far. */
  apiKeyReads: 0,
  /** Reads of the conversation summaries so far (getChatSessionSummaries). */
  summaryReads: 0,
  /** Main's notice that a conversation was saved or changed (another tab, the AI). */
  historyChanged(change: { companyId: string; sessionId?: string; kind?: 'save' | 'patch' | 'delete' }) { historyChanged.emit(change) },
  /** 「どのまとまりの会議ですか？」: what the card asked main to link (company, meeting, まとまり). */
  minutesLinks,
  /** 「部署に出す案」: what the card's press shared (company, task, folder, version). */
  shares,
  /** 「まとめて片づける案」: its records, what the press did (company, record, action, version) and what ［取り消す］ undid. */
  settleRecords,
  settled,
  settleUndone,
  /** 「AI の番」 run automatically: the claims (company, record, version, conversation) and settles. */
  aiTurns,
  /** Consultations main starts behind the shown one: ask for one, and what the chat claimed and told back. */
  startHidden(startId: string, title = '会議の準備', companyId = 'preview-company') { hiddenStarts.emit({ startId, companyId, title }) },
  hidden,
  /** Files the chat asked the main screen to open (a review request's files). */
  opened: [] as string[],
  /** HTML pages the chat asked the editor to show (`editor.viewDocument`). */
  viewed: [] as string[],
  /** Rich replies kept as pages (?pages=1), and which are still on "disk". */
  pagesSaved,
  pagesOnDisk,
  answered(id: string, response: AgentInteractionResponse) {
    control.answers.push({ id, response })
    const toolCallId = id.replace(/^ask-/, '')
    const questions = pendingQuestions.get(toolCallId) ?? []
    const record: ChoicePromptRecord = 'choices' in response ? { id: toolCallId, questions, answers: response.choices } : { id: toolCallId, questions, cancelled: 'cancelled' }
    control.send({ type: CHOICE_PART_TYPE, id: `choice-${toolCallId}`, data: record })
  },
}
const pendingQuestions = new Map<string, ReturnType<typeof parseChoiceQuestions>>()
Object.assign(window, { __acbChat: control })
// The app's cards that wait for the member's press (AppShell hands its one list in): a spec sets them through __acbWaiting.
let setWaitingCards: (cards: ReadonlyArray<{ cardId: string; until?: string }>) => void = () => {}
Object.assign(window, { __acbWaiting: (ids: string[], until?: string) => setWaitingCards(ids.map(cardId => ({ cardId, until }))) })

function manualStream(signal: AbortSignal | null | undefined): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      current = controller
      // 停止 aborts the request, as a real fetch would.
      signal?.addEventListener('abort', () => {
        if (current === controller) current = null
        try { controller.error(new DOMException('The user aborted a request.', 'AbortError')) } catch { /* already closed */ }
      })
      if (control.holdStart) { control.holdStart = false; return }
      control.send({ type: 'start', messageId: `assistant-${control.requests.length}` })
      control.send({ type: 'start-step' })
    },
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } })
}

const realFetch = window.fetch.bind(window)
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!url.startsWith(`http://127.0.0.1:${PORT}/`)) return realFetch(input, init)
  const path = new URL(url).pathname
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null
  if (manual) control.requests.push({ path, body })
  if (manual && path === '/api/chat') {
    currentSessionId = typeof body?.appSessionId === 'string' ? body.appSessionId : null
    if (control.refuseNext) {
      control.refuseNext = false
      return new Response(JSON.stringify({ error: 'いまは AI が止められています。', code: 'AI_STOPPED' }), { status: 403, headers: { 'content-type': 'application/json' } })
    }
    if (control.rejectLoginNext) {
      control.rejectLoginNext = false
      // Main remembers the rejection: its status now answers `rejected` with the account signed in.
      loginRejected = true
      const parts = [{ type: 'start' }, { type: 'error', errorText: CLAUDE_LOGIN_REJECTED_WORDS }]
      return new Response(parts.map(p => `data: ${JSON.stringify(p)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } })
    }
    if (control.breakNext) {
      control.breakNext = false
      return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"type":"start"}\n\n')); c.error(new Error('Claude Code process exited with code 1')) } }), { headers: { 'content-type': 'text/event-stream', 'x-vercel-ai-ui-message-stream': 'v1' } })
    }
    if (control.busyNext > 0) {
      control.busyNext -= 1
      return new Response(JSON.stringify({ error: 'この相談の AI が作業中のため、伝える文は作業が終わってから届けます。', code: 'RELAY_TARGET_BUSY' }), { status: 409, headers: { 'content-type': 'application/json' } })
    }
    return manualStream(init?.signal)
  }
  if (manual && path === '/api/steer') {
    const id = `s${++steerCount}`
    if (steerHeld) await steerHeld
    if (control.steerStatus !== 'unavailable') control.send({ type: STEER_PART_TYPE, id: `steer-${id}`, data: { id, text: body?.text } })
    return json({ status: control.steerStatus, ...(control.steerStatus !== 'unavailable' ? { id } : {}) })
  }
  if (path.startsWith('/api/prompt-suggestion/')) return json({ suggestion: control.suggestion })
  if (path === '/api/rate-limits') return json({ rateLimits: snapshot && params.get('preload') !== '0' ? snapshot : null })
  if (path === '/api/chat') return chatStream()
  if (path === '/api/generate-title') return json({ title: '見積書のたたき台' })
  return json({})
}

// The main screen's file opener, as AppShell registers it.
commands.register('file.open', ({ path }) => { control.opened.push(path) })
// The editor's HTML viewer, as the editor registers it (?pages=1 only: elsewhere a consultation has no editor).
if (pagesOn) commands.register('editor.viewDocument', ({ path }) => { control.viewed.push(path) }, { target: 'editor' })
// What a skill's 実行 (or, later, another feature) runs, for the specs.
Object.assign(window, { __acbCommands: { run: runCommand } })

if (autoTurn === 'asked-again' || autoTurn === 'came-back') {
  try {
    localStorage.setItem('aiTurns:preview-company:preview-user', JSON.stringify({
      handed: { [MINUTES_NOTICE.id]: { kind: 'failed', reason: autoTurn === 'came-back' ? 'AI が最後まで終えられませんでした。' : 'AI が「読み取れない」と判断しました。理由は「AIへの相談」に残っています。' } },
    }))
  } catch { /* preview only */ }
}
useAuthStore.setState({ user: { id: 'preview-user', email: 'member@example.com', name: '山田 花子' } as never })
useAppStore.setState({ currentCompany: { id: 'preview-company', name: 'デモ株式会社', rootPath: '/tmp/acb-preview', departments: [], createdAt: new Date() } })

// ?autoturn / ?minutes: the task list with the runner's states, as AppShell composes them:
// the list fills the left side, the consultation is the pane on its right.
let showAiTurns: (view: AiTurnItemsView) => void = () => {}
export function AutoTurnList() {
  const [view, setView] = useState<AiTurnItemsView | null>(null)
  showAiTurns = setView
  const list = useTaskList('preview-company')
  return (
    <div className="h-full min-w-0 flex-1 flex">
      <TaskListPanel renderMeetingQuestion={() => null}
        companyId="preview-company" rootPath="/tmp/acb-preview" list={list} aiTurns={view} onOpen={() => {}}
        meetingActions={{ read: () => startMinutesReading(MINUTES_NOTICE), skip: async () => null }}
      />
    </div>
  )
}

// ?tabs=1: the middle's open tabs, as AppShell shows them (dragged out to the input, or moved inside the bar).
const RECORD_TAB = recordTabKey('task-0000aa')
const DEAL_TAB = recordTabKey('deal-0000bb')
const FILE_TAB = '/tmp/acb-preview/営業部/価格表.pdf'
const MIDDLE_LOOKS = {
  'task-0000aa': { title: '見積書を作り直す', type: 'task', state: 'in_progress' },
  'deal-0000bb': { title: '株式会社サンプル', type: 'deal', typeLabel: '案件', implements: ['bundle'], state: 'open' },
}
const NO_PINS = new Set<string>()
function MiddleTabs() {
  const [openFiles, setOpenFiles] = useState([RECORD_TAB, DEAL_TAB, FILE_TAB])
  const arrangement = useTabArrangement({ companyId: 'preview-company', openTabs: openFiles, setOpenTabs: setOpenFiles, pinned: NO_PINS, recordLooks: MIDDLE_LOOKS })
  return (
    <div className="h-full min-w-0 flex-1" data-middle-tabs>
      <EditorTabBar openFiles={openFiles} fileContents={new Map()} activeFilePath={RECORD_TAB} recordLooks={MIDDLE_LOOKS}
        arrangement={arrangement} onSelect={() => {}} onClose={() => {}} />
    </div>
  )
}

/** history=record: a stand-in for the middle, saying which record is open there (or none). */
function OpenRecordStandIn({ recordId }: { recordId: string | null }) {
  return (
    <div data-testid="middle-stand-in" className="h-full min-w-0 flex-1 bg-surface-raised p-dialog text-body text-text">
      <p className="text-caption font-normal text-text-subtle">真ん中に開いているもの（プレビュー用の見本）</p>
      {recordId
        ? <h1 className="mt-2 text-heading">やること「{RECORD_TITLES[recordId] ?? recordId}」</h1>
        : <p className="mt-2 text-text-muted">やることは開いていません</p>}
    </div>
  )
}

/** The main pane's chat, with とまり pinned when ?tomari=1. */
type PreviewPanelProps = Omit<Parameters<typeof ChatPanel>[0], 'waitingCards'>
const NONE_WAITING: ReadonlyArray<{ cardId: string }> = []
const NO_HANDED = () => false
function PreviewChatPanel(props: PreviewPanelProps) {
  const [waitingCards, setCards] = useState<ReadonlyArray<{ cardId: string; until?: string }>>([])
  setWaitingCards = setCards
  const [goesOn, setGoesOn] = useState(autoTurn === 'came-back')
  aiTurns.answered = () => { waitsForAnswer = false; setGoesOn(true) }
  // The record is as it was; only its turn is another (`PluginStepTurn.goesOnFrom`).
  const queue = goesOn ? props.aiTurnQueue?.map(c => ({ ...c, attemptKey: `${c.id}#wait-1` })) : props.aiTurnQueue
  // ?workStories=1: the company's 「仕事の説明」 switch is on, as AppShell would hand it in.
  const withFeatures = params.get('workStories') === '1' ? { ...props, features: featuresFrom({ workStories: true }) } : props
  const withHanded = { handedConsultation: NO_HANDED, ...withFeatures }
  return params.get('tomari') === '1' ? <TomariChatPanel {...withHanded} /> : <ChatPanel {...withHanded} aiTurnQueue={queue} waitingCards={waitingCards} />
}
function TomariChatPanel(props: PreviewPanelProps) {
  const { pinned, calls, handedConsultation } = useTomariPreview(sessionId => void runCommand('chat.openConsultation', { sessionId }))
  const panel = <ChatPanel {...props} waitingCards={NONE_WAITING} pinned={pinned} handedConsultation={handedConsultation} />
  // ?talk=1: T11's ways to call とまり beside the chat (tests/tomari-preview-ui.tsx).
  return params.get('talk') === '1' ? <div className="flex h-full">{<TomariTalkPreview calls={calls} />}<div className="h-full min-w-0 flex-1">{panel}</div></div> : panel
}

const width = Number(params.get('width')) || 760
// The list of consultations starts closed as in the app; ?list=open shows it from the start (the specs that test it).
const listOpen = params.get('list') === 'open'
createRoot(document.getElementById('root')!).render(params.get('panes') === '2'
  ? <div className="h-screen flex bg-gray-50 dark:bg-zinc-950">
      <section aria-label="左の欄" className="h-full flex-1 min-w-0 border-r border-gray-200 dark:border-zinc-800"><ChatPanel waitingCards={NONE_WAITING} handedConsultation={NO_HANDED} departmentPath="/tmp/acb-preview" paneId="chat" listOpenAtStart={listOpen} /></section>
      <section aria-label="右の欄" className="h-full flex-1 min-w-0"><ChatPanel waitingCards={NONE_WAITING} handedConsultation={NO_HANDED} departmentPath="/tmp/acb-preview" paneId="right" listOpenAtStart={listOpen} /></section>
    </div>
  : <div className="h-screen flex justify-end bg-gray-50 dark:bg-zinc-950">
      {(params.get('minutes') === '1' || autoTurn) && <AutoTurnList />}
      {params.get('tabs') === '1' && <MiddleTabs />}
      {recordHistory && <OpenRecordStandIn recordId={params.get('focus')} />}
      <div style={{ width }} className="h-full flex-shrink-0 border-l border-gray-200 dark:border-zinc-800">
        <PreviewChatPanel departmentPath="/tmp/acb-preview" listOpenAtStart={listOpen} todayFolder={pagesOn ? () => PREVIEW_TODAY : undefined} aiTurnQueue={autoTurn ? [MINUTES_NOTICE] : undefined} onAiTurnItems={autoTurn ? view => showAiTurns(view) : undefined}
          focus={params.get('focus') ? { recordId: params.get('focus')!, title: RECORD_TITLES[params.get('focus')!] ?? '見積書を作り直す' } : null} />
      </div>
    </div>,
)
