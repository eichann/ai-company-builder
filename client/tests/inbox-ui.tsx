/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the inbox (受け箱, features/inbox; あなた待ち and 新着 since 2026-11-26): the real slot hook, list and card dialog,
// the list beside its card, over a fake main process that keeps the read state like the server does (the
// read answer comes back through `notifications:changed`). The approval card is the real one (it reads
// the request through `getApproval`). What was opened shows in `#opened`, the ids marked read in
// `#read`, an approval or a send that reached main in `#acted` (a row must never get there by itself).
// `window.__acbInbox.approvedElsewhere()`: another PC approved the request — main reads again without it.
// `window.__acbInbox.leaveCompany()`: the company era ends (another company opened), as appStore does.
// `?theme=dark` for dark mode; `?offline=1`: marking read cannot reach the server. Synthetic data only.
// `?plans=1`: 「ブラウザ操作」 is switched on — the slot gets the plans' list and the real plan card (a draft and a
// run nobody knows the result of); `?plans=off`: switched off (no list handed in, as AppShell does). Every
// `listBrowserPlans` reaching main counts in `#plan-reads`; a run, cancel or confirm shows in `#acted`.
// `window.__acbInbox.planApprovedElsewhere()`: the draft was approved on another PC (the next read lacks it).
// `window.__acbInbox.takenOff()` (with `?contact=`): taken off the contact's list — its reads answer missing; `#refreshes`
// counts the inbox asking main to read the notices again (answered as not reached: the notices read before stay).
// `&chatcard=1`: the draft's card as a consultation shows it, outside the inbox (its ［任せる］ runs it there).
// `?many=N` (working through the inbox, notifications.md "Working through the inbox"): N more 新着 on a fixed clock
// (2026-11-27), so the list has more than its first 15 rows; `&approvals=N` N more approvals waiting (approving lands,
// `&slow=1` a second later, `&failed=1` answered as a failed write). `?narrow=1`: the
// panel 360 px wide (the kind chips fold into 「その他」). The keys ↑ ↓ Enter Esc are the app's (`useKeybindings`).
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import { useNotices } from '../src/features/notifications/hooks/useNotices'
import { useInboxSlot } from '../src/features/inbox/hooks/useInboxSlot'
import { ApprovalCard } from '../src/features/chat/components/ApprovalCard'
import { PreparedMailCard } from '../src/features/chat/components/PreparedMailCard'
import { ContactMessage } from '../src/features/threads/components/ContactMessage'
import { ContactReply } from '../src/features/chat/components/ContactReply'
import type { ThreadView } from '../shared/threads'
import { runCommand } from '../src/shared/commands/commands'
import type { OutboundMailView } from '../../shared/types/outbound-mail'
import { BrowserPlanCard } from '../src/features/browser-plans/components/BrowserPlanCard'
import { listBrowserPlans } from '../src/features/browser-plans/api'
import { planStatesVersion, subscribePlanStates } from '../src/features/browser-plans/planStore'
import type { BrowserInboxPlans } from '../shared/browser-plans'
import type { BrowserPlanView } from '../../shared/types/browser-plans'
import { NO_NOTICES, type NoticesState } from '../shared/notifications-app'
import type { NotificationItem } from '../../shared/types/notifications'
import type { ApprovalView } from '../../shared/types/approvals'
import type { ContactFinishAnswer, ContactFinishRequest, ContactUndoAnswer, ContactUndoRequest, ContactView } from '../shared/contact-card'
import { emitter, installElectronAPI } from './ui/fixtures/electron-api'
import { useKeybindings } from '../src/shared/commands/commands'
import { BrowserAccessDecideCard } from '../src/features/browser-access/BrowserAccessDecideCard'
import { ACCESS_ID, accessRequest, accessSite, appliedBy } from './ui/fixtures/browser-access'
import { endCompanyEra } from '../src/shared/lib/companyEra'

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')

const at = (daysAgo: number, hour = 9) => {
  const d = new Date()
  d.setDate(d.getDate() - daysAgo)
  d.setHours(hour, 0, 0, 0)
  return d.toISOString()
}
/** A moment already passed whatever the hour the tests run at (`at(0, 8)` is still ahead before 08:00). */
const justPast = () => new Date(Date.now() - 60_000).toISOString()
const note = (id: string, kind: NotificationItem['kind'], recordId: string, recordType: string, recordTitle: string, text: string, createdAt: string, read = false): NotificationItem =>
  ({ id, kind, recordId, recordType, recordTitle, version: 4, text, createdAt, read })

const changed = emitter<{ companyId: string }>()
const mailsChanged = emitter<{ companyId: string }>()
// `?manual=1`: the user manual's story (client/tests/manual/scenes.ts, chapter 25): 山田さん's inbox — a draft to check
// and send, a minutes check, a task 佐藤さん asked, and what 高橋さん and 佐藤さん did; with `&plans=1` the plans are a
// made-up 配信ツール's (chapter 32). Fictional data only.
const MANUAL = params.get('manual') === '1'
const manualState: NoticesState = {
  available: true,
  myTurn: {
    total: 3,
    items: [
      { id: 'outbound_message-manual01', type: 'outbound_message', title: 'A社 田村様へのお礼メール', state: 'draft', due: null },
      { id: 'task-review0001', type: 'task', title: '議事録を確認する：営業部 定例', state: 'todo', due: null },
      { id: 'task-asked0001', type: 'task', title: 'セキュリティのチェックシートを埋める', state: 'awaiting_acceptance', due: '2026-11-25' },
    ],
    resting: 2,
  },
  notices: {
    available: true, unread: 3,
    items: [
      note('n-asked', 'asked', 'task-asked0001', 'task', 'セキュリティのチェックシートを埋める', '佐藤さんから「セキュリティのチェックシートを埋める」を頼まれました。引き受けるか、受けられないかを決めてください', at(0, 9)),
      note('n-accepted', 'request_accepted', 'task-sec00001', 'task', 'セキュリティ資料を送る', '高橋さんが「セキュリティ資料を送る」を引き受けました', at(0, 8)),
      note('n-approved', 'approval_result', 'approval-manual01', 'approval', '金額の変更（A社 研修導入）', '「金額の変更（A社 研修導入）」が承認されました（佐藤さん）', at(1, 16)),
    ],
  },
}
let state: NoticesState = MANUAL ? manualState : {
  available: true,
  myTurn: {
    total: 4,
    items: [
      { id: 'task-check0001', type: 'task', title: '朝の問い合わせまとめ（11/22）', state: 'review', due: null },
      { id: 'approval-preview0001', type: 'approval', title: '金額の変更（〇〇商事の案件）', state: 'pending', due: null },
      { id: 'outbound_message-preview01', type: 'outbound_message', title: '△△様へのお礼メール', state: 'draft', due: null },
      { id: 'task-asked0001', type: 'task', title: '見積書を作る', state: 'todo', due: '2026-11-25' },
    ],
    resting: 2,
  },
  notices: {
    available: true, unread: 5,
    items: [
      note('n-stop', 'job_failed', '', '', '', '自動の仕事「朝の問い合わせまとめ」の 11/22 の回が、うまくできませんでした', at(0, 8)),
      note('n-asked', 'asked', 'task-asked0001', 'task', '見積書を作る', '佐藤さんから「見積書を作る」を頼まれました', at(0, 9)),
      note('n-done', 'request_done', 'task-done0001', 'task', '見積書の確認', '佐藤さんが「見積書の確認」を完了にしました', at(1, 10)),
      note('n-due', 'due_changed', 'task-due00001', 'task', '請求書', '佐藤さんが「請求書」の期限を11月28日に変えました', at(2, 11)),
      note('n-old', 'request_done', 'task-old00001', 'task', '先月の報告', '田中さんが「先月の報告」を完了にしました', at(20, 9)),
      note('n-seen', 'ok_completed', 'task-seen0001', 'task', '議事録の確認', 'あなたの OK で「議事録の確認」を完了にしました', at(0, 7), true),
    ],
  },
}
// `?empty=1`: a first day — nothing waits and nothing is new (owner decision 2026-11-28, 20番-8).
if (params.get('empty') === '1') state = { available: true, myTurn: { total: 0, items: [], resting: 0 }, notices: { available: true, unread: 0, items: [] } }
// `?access=1`: 山田さん asked for two sites (「サイトを使えるようにする」) and the reader may decide; `&odd=1`: with something out of
// the ordinary; `&stop=1`: nobody can decide it as things are. `?access=mine`: the reader's own, decided (`&here=1`: asked on
// this PC). `window.__acbInbox.accessDecidedElsewhere()`: another admin decided it.
const ACCESS = params.get('access')
const accessNote = (over: Partial<NotificationItem>): NotificationItem => ({ ...note('n-access', 'browser_shape_changed', '', '', '', '', at(0, 9)), ...over })
let access = accessRequest([0, 1])
if (ACCESS === '1' && params.get('odd') === '1') access = { ...access, card: { ...access.card!, sites: [accessSite(0, { personLevel: 'none', alike: [{ host: 'supplies.midorl.example', registered: true }] }), accessSite(1)] } }
if (ACCESS === '1' && params.get('stop') === '1') access = { ...access, card: { ...access.card!, stops: [{ code: 'site-limit', words: '登録できるサイトは50件までです。使っていないサイトを外してください。' }] } }
if (ACCESS === 'mine') access = accessRequest([0, 1], { mine: true, ...appliedBy('佐藤 管理') })
if (ACCESS) {
  const items = [accessNote({
    text: ACCESS === '1' ? '山田 花さんが、supplies.midori.example ほか1件を AI のブラウザ操作で使いたいと頼んでいます。確かめて決めてください' : 'supplies.midori.example ほか1件を、AI のブラウザ操作で使えるようになりました',
    browserAccess: { requestId: ACCESS_ID, state: ACCESS === '1' ? 'pending' : 'applied' },
  })]
  state = { available: true, myTurn: { total: 0, items: [], resting: 0 }, notices: { available: true, unread: 1, items } }
}
const accessGone = () => { state = { ...state, notices: { ...state.notices, unread: 0, items: [] } }; changed.emit({ companyId: 'co-preview' }) }
// A fixed clock for the rows added below (never the real date: a test must not change with the day it runs).
const FIXED = (minute: number) => new Date(Date.UTC(2026, 10, 27, 0, 0) + minute * 60_000).toISOString()
const MANY = Number(params.get('many') ?? 0)
const APPROVALS = Number(params.get('approvals') ?? 0)
if (MANY > 0 || APPROVALS > 0) {
  const more = Array.from({ length: MANY }, (_, i) => note(`n-many${i + 1}`, 'request_done', `task-many${String(i + 1).padStart(4, '0')}`, 'task', `報告 ${i + 1}`, `高橋さんが「報告 ${i + 1}」を完了にしました`, FIXED(-i)))
  const approvals = Array.from({ length: APPROVALS }, (_, i) => ({ id: `approval-more${String(i + 1).padStart(4, '0')}`, type: 'approval', title: `値引きの承認 ${i + 1}`, state: 'pending', due: null }))
  const items = [...state.notices.items, ...more]
  state = { ...state, myTurn: { ...state.myTurn, total: state.myTurn.total + approvals.length, items: [...state.myTurn.items, ...approvals] }, notices: { ...state.notices, items, unread: items.filter(i => !i.read).length } }
}

const HASH = `sha256:${'9c1e'.repeat(16)}`
const view: ApprovalView = {
  id: 'approval-preview0001', state: 'pending', recordVersion: 1, pluginId: 'hubspot', operation: 'update_deal',
  operationLabel: '案件の欄を HubSpot に書き戻す', systemLabel: 'HubSpot', recordId: 'deal-preview01', recordTitle: '〇〇商事の案件',
  changes: [{ field: 'amount', label: '金額', before: 1200000, after: 1500000, beforeShown: '1,200,000', afterShown: '1,500,000', changePercent: 25 }],
  create: null, similar: null, basis: { meetingId: null, meetingTitle: null, quote: null }, precedents: { total: 0, items: [] }, materials: [],
  proposedReason: '2 拠点の追加導入のため', requestedBy: 'u-yamada', requestedByAi: true, approver: 'u-me', approverRule: 'dept_manager', approverRuleLabel: '部署の管理役',
  hash: HASH, version: 1, createdAt: at(0, 10), viewerMayApprove: true, viewerIsRequester: false, outcome: null,
}
let approved = false

const DRAFT = `bp_${'1a'.repeat(16)}`
const UNSURE = `bp_${'2b'.repeat(16)}`
let browserInbox: BrowserInboxPlans = {
  plans: [{ planId: DRAFT, state: 'draft', label: 'リマインダの段にテンプレートを足す', site: MANUAL ? '配信ツール' : 'Lステップ', createdAt: at(0, 9) }],
  unsure: [{ planId: UNSURE, state: 'unknown', label: 'リマインダの段にテンプレートを足す', permittedAt: at(0, 8), confirmableAt: justPast(), canConfirm: true }],
}
let draftRan = false
const planView = (id: string): BrowserPlanView => ({
  id, state: id === DRAFT && !draftRan ? 'draft' : 'claimed', closeReason: null, connector: MANUAL ? { id: 'haishin', version: '0.1.0', label: '配信ツール' } : { id: 'lstep', version: '0.6.0', label: 'Lステップ' },
  operation: 'reminder_step_add_template', label: 'リマインダの段にテンプレートを足す', sharedNote: null, delivers: 'scheduled', account: '5550001',
  target: { reminder: '7001001', step: '7002001' }, change: { template: '7003002' }, facts: {}, explanation: null,
  createdAt: at(0, 9), expiresAt: new Date(Date.now() + 3_000_000).toISOString(), approvedAt: null, contentHash: `sha256:${'7a'.repeat(32)}`,
  execution: id === DRAFT && !draftRan ? null : { id: `bx_${'3c'.repeat(16)}`, state: 'unknown', claimedAt: at(0, 8), permittedAt: at(0, 8), settledAt: null, confirmableAt: justPast(), voidReason: null, confirmedBy: null },
})

const PLAN_STATES = { subscribe: subscribePlanStates, version: planStatesVersion }

// `?contact=own|draft|stale|tidied|waiting|other|made|conflict|changed|archived`: 「連絡」1枚 (inbox.md "One contact") — a 来た連絡 and its 返事のお願い, each
// with a notice; a fake server keeps the two records like the real one (one finish ends both, its undo brings both back,
// `conflict` refuses the finish as 「先に変えた」). What a press sent shows in `#acted`. Synthetic data only.
const CONTACT = params.get('contact')
const IID = 'interaction-prev01a'
const RID = 'reply_request-prev01a'
const ALLOWED = { replied_elsewhere: true, close: true, drop: true }
function sceneContact(scene: string): ContactView {
  const reply: ContactView['replyRequests'][number] = { id: RID, title: 'A社 見積のご相談への返事', state: 'open', version: 4, assignee: 'u-me', due: '2026-12-02', guidelineDue: null, waitUntil: null, drafts: [], may: ALLOWED }
  const interaction: ContactView['interaction'] = { id: IID, title: 'A社 見積のご相談', state: 'unsure', version: 7, assignee: 'u-me', maySettle: true }
  switch (scene) {
    case 'draft': return { interaction, replyRequests: [{ ...reply, drafts: [{ id: 'outbound_message-prev01a', version: 2 }] }], tasks: [] }
    // One flow, one card (inbox.md): her own draft, out of date since a newer message came (「古いかも」)…
    case 'stale': return { interaction, replyRequests: [{ ...reply, drafts: [{ id: 'outbound_message-prev01a', version: 2, stale: true }] }], tasks: [] }
    // …and the AI's draft the flow put away (［戻す］ brings it back).
    case 'tidied': return { interaction, replyRequests: [{ ...reply, state: 'preparing' }], tasks: [], tidiedDrafts: [{ id: 'outbound_message-tidy01a', version: 3 }] }
    // The AI is still writing the reply's draft (none yet): the card's box is empty and says so.
    case 'preparing': return { interaction, replyRequests: [{ ...reply, state: 'preparing' }], tasks: [] }
    case 'waiting': return { interaction: { ...interaction, state: 'handled', maySettle: false }, replyRequests: [{ ...reply, state: 'waiting_reply', waitUntil: '2026-12-05' }], tasks: [] }
    case 'other': return { interaction: { ...interaction, state: 'handled', assignee: 'u-tanaka', maySettle: false }, replyRequests: [{ ...reply, assignee: 'u-tanaka', may: { replied_elsewhere: false, close: false, drop: false } }], tasks: [] }
    case 'made': return {
      interaction: { ...interaction, state: 'handled', maySettle: false },
      replyRequests: [{ ...reply, state: 'closed', may: { replied_elsewhere: false, close: false, drop: false } }],
      tasks: [{ id: 'task-prev01a', title: '経費の申請を承認する', state: 'todo', version: 2, assignee: 'u-me' }],
    }
  }
  return { interaction, replyRequests: [reply], tasks: [] }
}
let contactNow: ContactView | null = CONTACT ? sceneContact(CONTACT) : null
// The message that came, read now through the member's own connection (small-fix memo 51; outbound-mail.md "Replies"):
// `&reader=no` — the server answers the thread as missing (someone else's owner-only 連絡): nothing is drawn;
// `&thread=off` — the member's mail reading is off: the server's sentence why. Synthetic data only.
// `&channel=slack`: the 連絡 came in a Slack thread (its reply is the body only).
const SLACK = params.get('channel') === 'slack'
const contactThread: ThreadView = {
  recordId: IID, interactionId: IID, channel: SLACK ? 'chat' : 'email', more: false, unavailable: null, replies: [],
  messages: [
    { id: 'gm-1', fromName: '鈴木 一郎', fromAddress: 'suzuki@a-corp.example', to: ['me@div.example'], cc: [], at: '2026-12-01T01:30:00Z', subject: '見積のご相談',
      text: '阿部様\n\nいつもお世話になっております。\n来月の研修について、20名分の見積をいただけますでしょうか。\n今週中にいただけると助かります。\n\n鈴木', truncated: false, mine: false, external: true },
  ],
}
const CONTACT_DRAFT_ID = 'outbound_message-prev01a'
// `&risky=first|files`: the reply goes to an address never written to before, or carries a file (the confirm step).
const RISKY = params.get('risky')
// (`&mails=1`, below: two mails of the member's wait, one after the other, each sent from its card.)
const contactDraft: OutboundMailView = {
  id: CONTACT_DRAFT_ID, state: 'draft', version: 2, hash: `sha256:${'c4'.repeat(32)}`, channel: 'email', interactionId: IID, from: 'me@div.example', byMe: true,
  to: [{ ref: `r${'9'.repeat(24)}`, email: 'suzuki@a-corp.example', name: '鈴木 一郎', source: 'thread', firstTime: false }], cc: [],
  subject: 'Re: 見積のご相談', body: '鈴木様\n\nお問い合わせありがとうございます。\n20名分の見積を、金曜日までにお送りします。\n\n阿部',
  bodyDeleted: false, linkCount: 0, meetingId: null, bundleId: null, sentAt: null, providerMessageId: null, lastChangedBy: 'ai', updatedAt: '2026-12-01T02:00:00Z',
  ...(RISKY === 'files' ? { attachments: [{ name: '見積書.pdf', size: 52_000, sha256: 'a'.repeat(64), bytesDeleted: false }] } : {}),
}
if (RISKY === 'first') contactDraft.to = [{ ...contactDraft.to[0], firstTime: true }]
const mails: OutboundMailView[] = params.get('mails') === '1'
  ? ['1', '2'].map(n => ({ ...contactDraft, id: `outbound_message-mail000${n}`, hash: `sha256:${n.repeat(64)}`, interactionId: null, subject: `お礼 ${n}`, body: `鈴木様\n\n${n}通目のお礼です。\n\n阿部` }))
  : []
if (mails.length > 0) state = { ...state, myTurn: { total: 2, resting: 0, items: mails.map(m => ({ id: m.id, type: 'outbound_message', title: m.subject, state: 'draft', due: null })) } }
/** The draft as the fake server holds it now. */
let draftOnServer = contactDraft
// The thread's people as the server offers them for a reply written on the card (source `thread`; the member left out).
const SUZUKI = contactDraft.to[0]
const BOSS = { ref: `r${'8'.repeat(24)}`, email: 'boss@a-corp.example', name: '山本 部長', source: 'thread' as const, firstTime: false }
/**
 * `POST /outbound { interactionId, … }` as the server answers a person's reply (outbound-mail.md "Replies"): a new draft of
 * the member's own, its text canonical (NFC, `\n`), recipients only from the refs it offered, linked to the 連絡 — so the
 * contact view lists it among the 返事のお願い's drafts. Slack: the body only.
 */
function createOnServer(reply: { body: string; toRefs?: string[]; subject?: string }): OutboundMailView {
  const body = reply.body.normalize('NFC').replace(/\r\n?/g, '\n')
  const offered = [SUZUKI, BOSS]
  draftOnServer = {
    ...contactDraft, id: MINE_ID, version: 1, hash: `sha256:${'f7'.repeat(32)}`, body, lastChangedBy: 'human', linkCount: (body.match(/https?:\/\//g) ?? []).length,
    channel: SLACK ? 'slack' : 'email', to: SLACK ? [] : offered.filter(r => reply.toRefs?.includes(r.ref)), subject: SLACK ? '' : reply.subject ?? '', attachments: [],
  }
  if (contactNow) contactNow = { ...contactNow, replyRequests: contactNow.replyRequests.map(r => ({ ...r, drafts: [...r.drafts, { id: MINE_ID, version: 1 }] })) }
  return draftOnServer
}
const MINE_ID = 'outbound_message-mine01a'
// `&changed=1`: the AI rewrites the draft (version 3) as soon as the member presses something on the card.
let rewritten = false
function aiRewrites() {
  if (params.get('changed') !== '1' || rewritten) return
  rewritten = true
  draftOnServer = { ...contactDraft, version: 3, hash: `sha256:${'e6'.repeat(32)}`, body: '鈴木様\n\n見積は明日お送りします。\n\n阿部' }
}
// `&firstread=offline`: the contact's reads fail (not reached) until `window.__acbInbox.reconnect()` (then an `online` event).
let contactOffline = params.get('firstread') === 'offline'
let contactBefore: ContactView | null = null
if (contactNow) {
  const items = [
    note('n-reply', 'reply_arrived', RID, 'reply_request', 'A社 見積のご相談への返事', 'A社から返事が来ました', at(0, 10)),
    note('n-unsure', 'intake_unsure', IID, 'interaction', 'A社 見積のご相談', '「A社 見積のご相談」を確かめてください', at(0, 9)),
    ...state.notices.items,
  ]
  state = { ...state, notices: { ...state.notices, items, unread: items.filter(i => !i.read).length } }
}
/** The fake server's finish: the 返事のお願い's end and, from 確認待ち, the contact's 「済んだ」 — both or neither. */
function finishOnServer(input: ContactFinishRequest): ContactFinishAnswer {
  const now = contactNow!
  const reply = now.replyRequests[0]
  if (CONTACT === 'conflict' || input.interaction.expectedVersion !== now.interaction.version || input.replyRequest.expectedVersion !== reply.version) {
    return { success: false, offline: false, gone: false, code: 'VERSION_CONFLICT', part: 'replyRequest', error: 'ほかの人が先に変えました。最新の状態を見てからもう一度お試しください' }
  }
  const settles = now.interaction.state === 'unsure'
  contactBefore = now
  contactNow = {
    ...now,
    interaction: settles ? { ...now.interaction, state: 'handled', version: now.interaction.version + 1, maySettle: false } : now.interaction,
    replyRequests: [{ ...reply, state: input.replyRequest.action === 'drop' ? 'dropped' : 'closed', version: reply.version + 1, drafts: [], may: { replied_elsewhere: false, close: false, drop: false } }],
  }
  // `?contact=changed`: someone (another person, the AI) changes the contact right after the finish answered.
  if (CONTACT === 'changed') contactNow = { ...contactNow, interaction: { ...contactNow.interaction, version: contactNow.interaction.version + 1 } }
  return { success: true, result: {
    interaction: settles ? { recordId: IID, outcome: 'done', state: 'handled', recordVersion: now.interaction.version + 1, version: now.interaction.version + 1 } : { recordId: IID, outcome: 'unchanged', state: now.interaction.state, recordVersion: now.interaction.version, version: null },
    replyRequest: { recordId: RID, outcome: 'done', state: contactNow.replyRequests[0].state, recordVersion: reply.version + 1, version: reply.version + 1 },
  } }
}
function undoOnServer(input: ContactUndoRequest): ContactUndoAnswer {
  // Like the engine's undo: the version the card saw must still be the record's (something changed since → refused).
  const now = contactNow!
  if ((input.interaction && input.interaction.expectedVersion !== now.interaction.version) || input.replyRequest.expectedVersion !== now.replyRequests[0].version) {
    return { success: false, offline: false, gone: false, code: 'VERSION_CONFLICT', part: 'interaction', error: 'ほかの人が先に変えました。最新の状態を見てからもう一度お試しください' }
  }
  const before = contactBefore!
  contactNow = { ...before, interaction: { ...before.interaction, version: before.interaction.version + (input.interaction ? 2 : 0) }, replyRequests: before.replyRequests.map(r => ({ ...r, version: r.version + 2 })) }
  contactBefore = null
  return { success: true, result: {
    interaction: input.interaction ? { recordId: IID, outcome: 'done', state: contactNow.interaction.state, recordVersion: contactNow.interaction.version, version: contactNow.interaction.version } : null,
    replyRequest: { recordId: RID, outcome: 'done', state: contactNow.replyRequests[0].state, recordVersion: contactNow.replyRequests[0].version, version: contactNow.replyRequests[0].version },
  } }
}

function Preview() {
  const [opened, setOpened] = useState('')
  const [cardOpen, setCardOpen] = useState(false)
  const [read, setRead] = useState('')
  const [acted, setActed] = useState('')
  const [planReads, setPlanReads] = useState(0)
  // Every read of the notices main hands over (`#state-reads`): going down the list must ask nothing more.
  const [stateReads, setStateReads] = useState(0)
  // Each 「read the notices again now」 the inbox asked main for (`#refreshes`): it answers as not reached here, so the
  // page keeps the notices read before (what a member sees until main's read comes back, or when it cannot).
  const [refreshes, setRefreshes] = useState(0)
  installElectronAPI({
    listBrowserPlans: async () => { setPlanReads(n => n + 1); return { ok: true, inbox: browserInbox } },
    getBrowserPlan: async (_companyId, planId) => ({ ok: true, card: { plan: planView(planId), ready: { ok: true }, stoppedHere: false, runningHere: false, siteHost: MANUAL ? 'haishin.example.net' : 'manager.linestep.net' } }),
    runBrowserPlan: async () => {
      setActed('run')
      // The run's answer was lost: the draft became a run nobody knows the result of (the server's lists move with it).
      draftRan = true
      browserInbox = { plans: [], unsure: [...browserInbox.unsure, { planId: DRAFT, state: 'unknown', label: 'リマインダの段にテンプレートを足す', permittedAt: at(0, 9), confirmableAt: justPast(), canConfirm: true }] }
      return { ok: true, result: { outcome: 'unknown', reason: 'no-answer' } }
    },
    cancelBrowserPlan: async () => { setActed('cancel'); return { ok: false, offline: true, message: '（見本）' } },
    confirmBrowserExecution: async () => { setActed('confirm'); return { ok: false, offline: true, message: '（見本）' } },
    watchNotifications: async () => {},
    getNotificationsState: async () => { setStateReads(n => n + 1); return state },
    refreshNotifications: async () => { setRefreshes(n => n + 1); return NO_NOTICES },
    onNotificationsChanged: changed.subscribe,
    markNotificationsRead: async (companyId, ids) => {
      if (params.get('offline') === '1') throw new Error('offline')
      const list = ids === 'all' ? state.notices.items.map(i => i.id) : ids
      setRead(r => [r, list.join(',')].filter(Boolean).join('|'))
      const items = state.notices.items.map(i => (list.includes(i.id) ? { ...i, read: true } : i))
      state = { ...state, notices: { ...state.notices, items, unread: items.filter(i => !i.read).length } }
      setTimeout(() => changed.emit({ companyId }), 0)
      return { success: true }
    },
    getApproval: async (_companyId, id) => ({ success: true, approval: approved && id === view.id ? { ...view, state: 'approved', viewerMayApprove: false, outcome: { at: at(0, 11), by: 'u-tanaka', onBehalfOf: null, note: '承認します', resultOperationId: 'op-1' } } : { ...view, id, recordTitle: state.myTurn.items.find(i => i.id === id)?.title ?? view.recordTitle }, names: { 'u-yamada': '山田', 'u-me': '阿部', 'u-tanaka': '田中' } }),
    // `&approvals=N`: an approve lands (the request leaves the turn, as the server's next read says); otherwise offline.
    approveApproval: async (companyId, id) => {
      setActed(a => [a, `approve ${id}`].filter(Boolean).join('|'))
      if (APPROVALS === 0) return { success: false, offline: true, error: '（見本）' } as never
      // `&slow=1`: the answer comes a second later (the member may open another card meanwhile).
      if (params.get('slow') === '1') await new Promise(resolve => setTimeout(resolve, 1000))
      // `&failed=1`: the outside write failed — the server answers 200 with the request `failed` (it stays in the turn).
      if (params.get('failed') === '1') return { success: true, approval: { ...view, id, state: 'failed', viewerMayApprove: false }, names: {} } as never
      state = { ...state, myTurn: { ...state.myTurn, total: state.myTurn.total - 1, items: state.myTurn.items.filter(i => i.id !== id) } }
      setTimeout(() => changed.emit({ companyId }), 0)
      return { success: true, approval: { ...view, id, state: 'approved', viewerMayApprove: false, outcome: { at: FIXED(1), by: 'u-me', onBehalfOf: null, note: '承認します', resultOperationId: 'op-2' } } } as never
    },
    decideBrowserAccess: async (_companyId, requestId, press) => {
      if (press.kind === 'read') return { ok: true, request: access }
      setActed(a => [a, `${press.kind} ${requestId}${press.kind === 'approve' ? ` ${press.seen}` : ''}`].filter(Boolean).join('|'))
      if (access.state !== 'pending') return { ok: false, said: 'このお願いは、もう決まっています。', request: access }
      access = { ...access, ...appliedBy('あなた'), state: press.kind === 'approve' ? 'applied' : 'declined' }
      setTimeout(accessGone, 0)
      return { ok: true, request: access }
    },
    onRecordsChanged: mailsChanged.subscribe,
    getOutboundMail: async (_companyId, id) => (mails.some(m => m.id === id) ? { success: true, draft: mails.find(m => m.id === id)! } : CONTACT && (id === CONTACT_DRAFT_ID || id === draftOnServer.id)
      ? { success: true, draft: id === draftOnServer.id ? draftOnServer : contactDraft }
      : { success: false, offline: false, code: null, error: '（見本）下書きは、このページでは読み込みません。' }),
    // The contact's reply box, answered as the server does: an edit on the version it holds is a new version (a new
    // hash), a stale one is refused WITHOUT the draft (VERSION_CONFLICT); a send of another hash is refused with the
    // current draft (CONTENT_CHANGED). What reached main shows in `#acted`.
    updateOutboundMail: async (_companyId, id, edit) => {
      aiRewrites()
      setActed(a => [a, `edit ${JSON.stringify(edit)}`].filter(Boolean).join('|'))
      if (edit.expectedVersion !== draftOnServer.version) {
        return { success: false, offline: false, code: 'VERSION_CONFLICT', error: 'ほかの変更が先にありました。もう一度読み込んでください。' }
      }
      const body = edit.body ?? draftOnServer.body ?? ''
      draftOnServer = { ...draftOnServer, id, version: edit.expectedVersion + 1, body, hash: `sha256:${'d5'.repeat(32)}`, linkCount: (body.match(/https?:\/\//g) ?? []).length, lastChangedBy: 'human' }
      return { success: true, draft: draftOnServer }
    },
    sendOutboundMail: async (_companyId, id, hash) => {
      const mail = mails.find(m => m.id === id)
      if (mail) {
        setActed(a => [a, `send ${id} ${hash === mail.hash}`].filter(Boolean).join('|'))
        state = { ...state, myTurn: { ...state.myTurn, items: state.myTurn.items.filter(i => i.id !== id) } }
        return { success: true, outcome: 'sent', draft: { ...mail, state: 'sent', sentAt: '2026-12-01T02:10:00Z', providerMessageId: 'gm-3' } }
      }
      if (id !== draftOnServer.id) { setActed('send'); return { success: false, offline: true, error: '（見本）' } as never }
      aiRewrites()
      setActed(a => [a, `send ${hash}`].filter(Boolean).join('|'))
      if (hash !== draftOnServer.hash) return { success: false, offline: false, code: 'CONTENT_CHANGED', error: '内容が変わりました。もう一度確かめてください。', draft: draftOnServer }
      // As the server's inbox hears our reply in the thread (inbox.md "The thread went on", memberReply ai_checks): the
      // 返事のお願い goes to 確かめ中 and its drafts still unsent are discarded — whoever wrote the one that went.
      if (contactNow) contactNow = { ...contactNow, replyRequests: contactNow.replyRequests.map(r => (r.state === 'open' || r.state === 'preparing' ? { ...r, state: 'checking', version: r.version + 1, drafts: [] } : r)) }
      return { success: true, outcome: 'sent', draft: { ...draftOnServer, state: 'sent', sentAt: '2026-12-01T02:10:00Z', providerMessageId: 'gm-2' } }
    },
    getReplyRecipients: async () => {
      if (params.get('people') === 'off') return { success: false, offline: false, code: 'THREAD_UNREADABLE', error: 'いまはスレッドを読めません。' }
      return { success: true, draft: undefined as never, recipients: { recipients: [SUZUKI, BOSS], unreadable: [] } }
    },
    createReplyDraft: async (_companyId, interactionId, reply) => {
      setActed(a => [a, `create ${JSON.stringify({ interactionId, ...reply })}`].filter(Boolean).join('|'))
      if (params.get('create') === 'offline') return { success: false, offline: true, code: null, error: 'サーバーに接続できないため、いまは操作できません（オフラインの可能性があります）。' }
      return { success: true, draft: createOnServer(reply) }
    },
    getRecordThread: async (_companyId, recordId) => {
      if (params.get('reader') === 'no' || recordId !== IID) return { success: false, none: true }
      if (params.get('thread') === 'off') return { success: true, thread: { ...contactThread, messages: [], unavailable: { reason: 'turned-off', text: '受信を読む がオフのため、元のメールを読めません。設定の「AI に任せること」でオンにできます。', allow: null } } }
      return { success: true, thread: contactThread }
    },
    getContact: async (_companyId, id) => {
      if (contactOffline) return { success: false, gone: false, offline: true, error: 'サーバーにつながりません' }
      return contactNow && (id === IID || id === RID) ? { success: true, contact: contactNow } : { success: false, gone: true }
    },
    finishContact: async (_companyId, _id, input) => { setActed(`finish ${JSON.stringify(input)}`); return finishOnServer(input) },
    undoContactFinish: async (_companyId, _id, input) => { setActed(`undo ${JSON.stringify(input)}`); return undoOnServer(input) },
    // `?contact=archived`: ACB archived the mail in Gmail right after the 「済んだ」 (its note follows the finish's entry 8).
    getContactArchived: async (_companyId, _id, afterVersion) => ({ success: true, stays: CONTACT === 'archived' && afterVersion === 8 }),
    // `?contact=tidied`: ［戻す］ puts the draft back in 下書き at the version the card read.
    restoreContactDraft: async (_companyId, _id, draftId, expectedVersion) => {
      setActed(`restore ${draftId} ${expectedVersion}`)
      if (!contactNow?.tidiedDrafts?.some(d => d.id === draftId && d.version === expectedVersion)) return { success: false, offline: false, gone: false, code: 'NOT_TIDIED', part: null, error: 'この下書きは、もう片付けたときのままではありません。画面を読み直してください' }
      contactNow = { ...contactNow, tidiedDrafts: undefined }
      return { success: true, result: { draftId, state: 'draft', version: expectedVersion + 1 } }
    },
  })
  useKeybindings()
  const notices = useNotices('co-preview')
  const inbox = useInboxSlot({
    companyId: 'co-preview', notices,
    // The inbox as the destination frame draws it, the list beside the card (the frame puts the card in the middle's tab).
    destinations: { chosen: () => 'inbox', listShown: true, select: id => setOpened(`select ${id}`), open: id => setOpened(`select ${id}`),
      cardTab: { open: cardOpen, shown: cardOpen, show: () => setCardOpen(true), close: () => setCardOpen(false) } },
    // The manual's fixed clock (2026-11-20) is before the inbox's first day: its notices count as 新着 here.
    newsSince: '2026-01-01T00:00:00.000Z',
    onOpenRecord: id => setOpened(`record ${id}`), onOpenTasks: () => setOpened('task list'), onOpenJobs: () => setOpened('jobs'),
    renderJobAccept: () => <p>自動の仕事の引き受け</p>,
    renderApprovalCard: (id, onDone) => <ApprovalCard key={id} card={{ id: `card-${id}`, companyId: 'co-preview', conversationId: null, approvalId: id, origin: 'shown', at: '' }} onDone={onDone} />,
    // `?contact=draft`: the draft opened from the contact's card is a stand-in whose ［（見本）送った］ is the real card's sent
    // `onDone` (this page reads no draft): what the inbox does after it is the real slot's.
    renderMailDraft: (id, onDone) => CONTACT === 'draft'
      ? <button type="button" onClick={onDone}>（見本）送った</button>
      : <PreparedMailCard key={id} companyId="co-preview" messageId={id} onDone={onDone} />,
    renderBrowserAccess: (id, onDone) => <BrowserAccessDecideCard key={id} companyId="co-preview" requestId={id} onDone={onDone} />,
    renderQuestion: () => null,
    onOpenAskedBrowserAccess: async id => { if (params.get('here') === '1') setOpened(`consultation of ${id}`); return params.get('here') === '1' },
    // As AppShell composes 「連絡」1枚: the message that came on top, the draft as the reply box.
    renderContactMessage: id => <ContactMessage key={id} companyId="co-preview" interactionId={id} />,
    renderContactReply: (id, box, onSent) => <ContactReply key={id} companyId="co-preview" interactionId={id} draftId={box.draftId} preparing={box.preparing} onDone={onSent}
      onAskAi={() => setOpened(`ask ${id}`)} />,
    browserPlans: params.get('plans') === '1' ? { list: listBrowserPlans, renderCard: (id, onDone) => <BrowserPlanCard key={id} companyId="co-preview" planId={id} onDone={onDone} />, planStates: PLAN_STATES } : undefined,
    memberName: id => (id === 'u-tanaka' ? '田中' : null),
  })
  return (
    <main className="flex h-screen flex-col bg-bg text-text">
      <p className="p-3 text-small text-text-muted">表示確認用の人工データ。</p>
      <pre id="opened">{opened}</pre>
      <pre id="read">{read}</pre>
      <pre id="acted">{acted}</pre>
      <pre id="plan-reads">{planReads}</pre>
      <pre id="state-reads">{stateReads}</pre>
      <pre id="refreshes">{refreshes}</pre>
      {params.get('chatcard') === '1' && <section aria-label="相談のカード"><BrowserPlanCard companyId="co-preview" planId={DRAFT} /></section>}
      <div className="mt-auto flex h-[480px] min-h-0" style={params.get('narrow') === '1' ? { width: 360 } : undefined}>
        {inbox && <>
          <div className={`flex min-h-0 min-w-0 flex-col ${inbox.content ? 'w-2/5 flex-shrink-0 border-r border-[color:var(--color-border)]' : 'flex-1'}`}>{inbox.list}</div>
          {inbox.content}
        </>}
      </div>
      {inbox?.dialog}
    </main>
  )
}

Object.assign(window, {
  __acbInbox: {
    /** What a plugin's `ui.open_mail` runs (PluginFrame.tsx): the mail's card comes up at a moment of the plugin's choosing. */
    openMail(id: string) {
      void runCommand('card.open', { kind: 'mail', id })
    },
    /** The AI rewrote a mail of the member's (`&mails=1`); the records signal follows. */
    aiRewrites(id: string, body: string) {
      const at = mails.findIndex(m => m.id === id)
      mails[at] = { ...mails[at], body, version: mails[at].version + 1, hash: `sha256:${'a7'.repeat(32)}`, lastChangedBy: 'ai' }
      mailsChanged.emit({ companyId: 'co-preview' })
    },
    /** Another PC (or person) approved the request: the next read no longer lists it. */
    approvedElsewhere() {
      approved = true
      state = { ...state, myTurn: { ...state.myTurn, total: state.myTurn.total - 1, items: state.myTurn.items.filter(i => i.type !== 'approval') } }
      changed.emit({ companyId: 'co-preview' })
    },
    /** Another owner / admin decided the 「サイトを使えるようにする」 request. */
    accessDecidedElsewhere() {
      access = { ...access, ...appliedBy('佐藤 管理') }
      accessGone()
    },
    /** Another company opened (or a sign-out): what was started before answers into an era that has ended. */
    leaveCompany() {
      endCompanyEra()
    },
    /** The browser plan's draft was approved on another PC: the next read of the plans no longer lists it. */
    planApprovedElsewhere() {
      browserInbox = { ...browserInbox, plans: [] }
    },
    /** The AI finished the reply's draft (`?contact=preparing`): the contact lists it and a newer notice makes the inbox read it again. */
    aiDraftArrives() {
      if (!contactNow) return
      contactNow = { ...contactNow, replyRequests: contactNow.replyRequests.map(r => ({ ...r, state: 'open', version: r.version + 1, drafts: [{ id: CONTACT_DRAFT_ID, version: 2 }, ...r.drafts] })) }
      const items = [{ ...note('n-ready', 'others', RID, 'reply_request', 'A社 見積のご相談への返事', '返事の下書きができました', at(0, 11)), version: 5 }, ...state.notices.items]
      state = { ...state, notices: { ...state.notices, items, unread: items.filter(i => !i.read).length } }
      changed.emit({ companyId: 'co-preview' })
    },
    /** Taken off the contact's 「この人たちだけ」: the server answers its reads as missing (the notices on screen stay). */
    takenOff() {
      contactNow = null
    },
    /** `&firstread=offline`: the server is reached again and the PC says it is online. */
    reconnect() {
      contactOffline = false
      window.dispatchEvent(new Event('online'))
    },
    /** Every plan settled elsewhere: the next read lists none. */
    plansSettled() {
      browserInbox = { plans: [], unsure: [] }
    },
    /** The draft claimed elsewhere ended without an answer: the next read lists it as a confirmable unknown run. */
    claimedRunUnknown() {
      draftRan = true
      browserInbox = { plans: [], unsure: [{ planId: DRAFT, state: 'unknown', label: 'リマインダの段にテンプレートを足す', permittedAt: at(0, 9), confirmableAt: justPast(), canConfirm: true }] }
    },
  },
})

createRoot(document.getElementById('root')!).render(<Preview />)
