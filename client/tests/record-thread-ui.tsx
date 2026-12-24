/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the card's 元のスレッド (outbound-mail.md "Replies"), composed as the screen does
// (src/app/recordSource.tsx): a Slack 連絡 with its thread and the member's reply draft, and a task
// whose 連絡 the member cannot see (the server's 404: nothing shown). The fake main writes the hash
// a send carried and the edit it received into lines the spec reads.
// `?box=open|draft|other|none|waiting` (default `waiting`): the contact as the server's `inbox:contact` reads it — the member's
// 返事のお願い open with no draft / with the thread's draft, someone else's, none at all, or 返事待ち — so 「連絡」1枚's reply box
// shows under 元のスレッド only when that card would show it. `&record=reply`: the 返事のお願い's card instead of the 連絡's.
// `&late=1`: the contact answers only when the spec says so. `window.__screen`: the card leaves the screen and comes back (another tab
// chosen), another company is on it, the member signs out, the draft is rewritten elsewhere.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import { renderRecordSource } from '../src/app/recordSource'
import { useAppStore } from '../src/stores/appStore'
import { useAuthStore } from '../src/stores/authStore'
import type { OutboundMailView } from '../../shared/types/outbound-mail'
import type { ThreadView } from '../shared/threads'
import type { ContactView } from '../shared/contact-card'
import { ContactReply } from '../src/features/chat/components/ContactReply'
import { installElectronAPI } from './ui/fixtures/electron-api'

useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })

const SHOWN_HASH = `sha256:${'b2'.repeat(32)}`
const reply: OutboundMailView = {
  id: 'outbound_message-0123456789abcdef', state: 'draft', version: 1, hash: SHOWN_HASH, channel: 'slack', interactionId: 'interaction-0123456789ab',
  from: 'sato@div.example', byMe: true, to: [], cc: [], subject: '', body: '承知しました。明日までにお送りします。', bodyDeleted: false, linkCount: 0,
  meetingId: null, bundleId: null, sentAt: null, providerMessageId: null, lastChangedBy: 'ai', updatedAt: '2026-11-02T03:10:00Z',
}
const thread: ThreadView = {
  recordId: 'interaction-0123456789ab', interactionId: 'interaction-0123456789ab', channel: 'chat', more: false, unavailable: null,
  messages: [
    // A colleague whose name spells 「（社外）」: the server says inside, so no mark of the app's own.
    { id: '1793399900.000100', fromName: '田中（社外）', fromAddress: null, to: [], cc: [], at: '2026-11-02T02:55:00Z', subject: null, text: '鈴木さんから連絡が来ます', truncated: false, mine: false, external: false },
    // Someone of another workspace (the server's judgement): 「（社外）」 after the name.
    { id: '1793400000.000100', fromName: '鈴木 一郎', fromAddress: null, to: [], cc: [], at: '2026-11-02T03:00:00Z', subject: null, text: '見積をいただけますか？', truncated: false, mine: false, external: true },
    { id: '1793400100.000100', fromName: null, fromAddress: null, to: [], cc: [], at: '2026-11-02T03:05:00Z', subject: null, text: '確認します', truncated: false, mine: true, external: true }, // never marked, even if a server said so
  ],
  replies: [{ id: reply.id, state: 'draft', channel: 'slack' }],
}

const params = new URLSearchParams(location.search)
const BOX = params.get('box') ?? 'waiting'
const IID = thread.interactionId
const RID = 'reply_request-0123456789ab'
const NONE = { replied_elsewhere: false, close: false, drop: false }
const request: ContactView['replyRequests'][number] = {
  id: RID, title: 'Re: 見積', state: 'open', version: 4, assignee: 'u-me', due: null, guidelineDue: null, waitUntil: null, drafts: [],
  may: { replied_elsewhere: true, close: true, drop: true },
}
const requests: Record<string, ContactView['replyRequests']> = {
  open: [request],
  draft: [{ ...request, drafts: [{ id: reply.id, version: 1 }] }],
  other: [{ ...request, assignee: 'u-tanaka', may: NONE }],
  none: [],
  waiting: [{ ...request, state: 'waiting_reply', waitUntil: '2026-11-05' }],
}
const contact: ContactView = { interaction: { id: IID, title: '見積のご相談', state: 'handled', version: 3, assignee: 'u-me', maySettle: false }, replyRequests: requests[BOX] ?? [], tasks: [] }
// Without a draft of the member's 返事のお願い, the thread lists none (the server's thread view and the contact agree).
if (BOX === 'open') thread.replies = []
const MINE_HASH = `sha256:${'f7'.repeat(32)}`
// `&late=1`: the contact's answer waits for `window.__answerContact()` (the thread answers at once).
const late = params.get('late') === '1'
const contactAnswered = new Promise<void>(resolve => { (window as unknown as { __answerContact: () => void }).__answerContact = resolve })
let current: OutboundMailView = reply
let onServer: OutboundMailView = reply
useAuthStore.setState({ user: { id: 'u-me', email: 'sato@div.example', name: '佐藤' } as never })

let report: (line: string) => void = () => {}
installElectronAPI({
  getRecordThread: async (_companyId, recordId) => (recordId === thread.recordId || recordId === RID ? { success: true, thread } : { success: false, none: true }),
  getContact: async (_companyId, id) => {
    // A やること's card is no 連絡's: it must not even ask (the spec reads every line main received).
    if (id.startsWith('task-')) report(`contact read for ${id}`)
    if (late && !id.startsWith('task-')) await contactAnswered
    // Counted after this answer is handed back (the spec checks an absence only once the answer was drawn).
    if (id === IID || id === RID) setTimeout(() => { document.body.dataset.contactReads = String(Number(document.body.dataset.contactReads ?? 0) + 1) }, 0)
    return id === IID || id === RID ? { success: true, contact } : { success: false, gone: true }
  },
  createReplyDraft: async (_companyId, interactionId, body) => {
    report(`create ${JSON.stringify({ interactionId, ...body })}`)
    current = { ...reply, id: 'outbound_message-mine0123456789', hash: MINE_HASH, body: body.body, lastChangedBy: 'human' }
    return { success: true, draft: current }
  },
  getOutboundMail: async () => ({ success: true, draft: onServer }),
  updateOutboundMail: async (_companyId, _messageId, edit) => {
    report(`edit ${JSON.stringify(edit)}`)
    return { success: true, draft: { ...reply, version: 2, body: edit.body ?? reply.body } }
  },
  sendOutboundMail: async (_companyId, _messageId, hash) => {
    report(`send ${hash}`)
    return { success: true, outcome: 'sent', draft: { ...current, state: 'sent', sentAt: '2026-11-02T03:12:00Z', providerMessageId: '1793400200.000100' } }
  },
})

const summary = (id: string, type: string) => ({ id, type, typeLabel: type, kind: 'other' as const, thing: 'other' as const, title: 't', summary: '', stateLabel: null, updatedAt: '2026-11-02T03:00:00Z' })

// As AppShell composes it: the same reply box as 「連絡」1枚's (features/chat ContactReply).
let company = 'co-preview'
const renderReply = (id: string, box: { draftId: string | null; preparing: boolean; title: string }, onSent: () => void) =>
  <ContactReply key={id} companyId={company} interactionId={id} draftId={box.draftId} preparing={box.preparing} onDone={() => { report('sent'); onSent() }}
    onAskAi={() => report(`ask ${id}`)} />

function Preview() {
  const [lines, setLines] = useState<string[]>([])
  const [away, setAway] = useState(false)
  report = line => setLines(l => [...l, line])
  ;(window as unknown as { __screen: unknown }).__screen = {
    away: (on: boolean, co = 'co-preview') => { company = co; setAway(on) },
    signOut: () => useAuthStore.setState({ user: null }),
    rewriteElsewhere: (body: string) => { onServer = { ...reply, version: 2, body } },
  }
  return (
    <main className="min-h-screen bg-white p-8 text-gray-900">
      <p className="mb-4 text-xs text-gray-500">表示確認用の人工データ。本番の Slack には送りません。</p>
      <section aria-label="連絡のカード" className="mx-auto max-w-xl">{away ? null : params.get('record') === 'reply'
        ? renderRecordSource('co-preview', summary(RID, 'reply_request'), renderReply)
        : renderRecordSource('co-preview', summary(thread.recordId, 'interaction'), renderReply)}</section>
      <section aria-label="見えない連絡のタスク" className="mx-auto mt-6 max-w-xl">{renderRecordSource('co-preview', summary('task-0123456789ab', 'task'), renderReply)}<p>ここまで</p></section>
      <ul aria-label="メインが受け取ったもの">{lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
