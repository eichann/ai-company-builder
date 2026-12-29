/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the chat's mail card (outbound-mail.md): a reply whose data parts are mail
// drafts the AI made. The fake main answers a send with `sent` and writes the hash and the
// 「返事を待つ」 choice it received into lines of their own, so the spec can check what the send carried.
// `?manual=1`: the user manual's story (client/tests/manual/scenes.ts, chapter 30): 山田さん of 検証A社 and the mails
// after the meeting with A社 — the thank-you (the calendar's attendee, 返事を待つ offered), the proposal with two PDFs,
// a second thank-you 高橋さん already sent, one nobody knows arrived, and a Slack reply. Fictional data only.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { appCardMirroredElement } from '../src/features/chat/appCardViews'
import { MailDraftCard as Card } from '../src/features/chat/components/MailDraftCard'
import { PreparedMailCard } from '../src/features/chat/components/PreparedMailCard'
import { useAppStore } from '../src/stores/appStore'
import { MAIL_DRAFT_PART_TYPE, SEND_RESULT_LOST, SEND_RESULT_LOST_TEXT, type MailDraftCard } from '../shared/outbound-mail'
import type { OutboundMailView } from '../../shared/types/outbound-mail'
import { installElectronAPI } from './ui/fixtures/electron-api'
import { commands } from '../src/shared/commands/commands'

useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })

const SHOWN_HASH = `sha256:${'a1'.repeat(32)}`
const draft: OutboundMailView = {
  id: 'outbound_message-0123456789abcdef', state: 'draft', version: 2, hash: SHOWN_HASH, channel: 'email', interactionId: null, from: 'sato@div.example', byMe: true,
  to: [
    { ref: `r${'1'.repeat(24)}`, email: 'suzuki@a-corp.example', name: '鈴木 一郎', source: 'calendar', firstTime: true },
    { ref: `r${'2'.repeat(24)}`, email: 'yamaguchi@a-corp.example', name: '山口 花子', source: 'hubspot', firstTime: true },
  ],
  cc: [
    { ref: `r${'3'.repeat(24)}`, email: 'tanaka@div.example', name: '田中', source: 'member', firstTime: false },
    { ref: `r${'4'.repeat(24)}`, email: 'partner@third.example', name: null, source: 'typed', firstTime: true },
  ],
  subject: '本日はありがとうございました', body: '鈴木様\n\n本日はありがとうございました。\n資料: https://example.com/doc\n',
  bodyDeleted: false, linkCount: 1, meetingId: 'meeting-0123456789abcdef', bundleId: null, sentAt: null, providerMessageId: null,
  lastChangedBy: 'ai', updatedAt: '2026-11-05T06:50:00Z',
  // A draft made before the AI marked drafts: 「返事を待つ」 is offered, unticked.
  awaitReply: { expected: false, defaultUntil: '2099-01-07', chosenUntil: null },
  // What the AI looked up before writing it (「返事の下調べ」): the card's one line. `?guessed=1`: three things not confirmed.
  basis: {
    lookedUp: true,
    sources: [
      { id: 'project-0a0a0a0a', kind: 'bundle', title: 'A社 導入案件' },
      { id: 'task-0b0b0b0b', kind: 'task', title: '資料を送る' },
      { id: 'task-0c0c0c0c', kind: 'task', title: '見積書を作る' },
    ],
    unconfirmed: new URLSearchParams(location.search).get('guessed') === '1' ? ['次回の日程（まだ決まっていない）', '先方の部署名（「人事部」は推測）', '資料の版が最新か'] : ['次回の日程（まだ決まっていない）'],
    leftOut: ['値引きの上限（社内の決まり）'],
  },
}
const card: MailDraftCard = { id: 'card-1', companyId: 'co-preview', conversationId: 'conv-1', draft, byAi: true, at: '2026-11-05T06:50:00Z' }
// A new mail the AI marked as needing their answer: pre-ticked.
const asking: OutboundMailView = {
  ...draft, id: 'outbound_message-fedcba9876543210', subject: 'お見積りのご送付', body: '鈴木様\n\nお見積りをお送りします。ご確認のうえ、ご都合をお知らせください。\n',
  linkCount: 0, cc: [], to: [draft.to[0]], awaitReply: { expected: true, defaultUntil: '2099-01-07', chosenUntil: null },
}
const askingCard: MailDraftCard = { ...card, id: 'card-2', draft: asking }
// A proposal with two PDFs the AI attached (outbound-mail.md "Attachments").
const PROPOSAL = 'c'.repeat(64)
const ESTIMATE = 'd'.repeat(64)
const withFiles: OutboundMailView = {
  ...draft, id: 'outbound_message-0a1b2c3d4e5f6789', subject: '提案書のご送付', body: '鈴木様\n\n提案書をお送りします。\n', linkCount: 0, cc: [], to: [draft.to[0]],
  version: 3, hash: `sha256:${'f0'.repeat(32)}`, awaitReply: undefined,
  attachments: [
    { name: '提案書（株式会社サンプル様）.pdf', size: 1_250_000, sha256: PROPOSAL, bytesDeleted: false, origin: 'private' },
    { name: '別紙_見積.pdf', size: 52_000, sha256: ESTIMATE, bytesDeleted: false },
  ],
}
const filesCard: MailDraftCard = { ...card, id: 'card-3', draft: withFiles }
// A draft nobody changed for 90 days: the server removed its file's copy and says why (outbound-mail.md "Retention").
const FILE_GONE_WHY = 'このファイルは、下書きが90日変わらなかったためサーバーから消しました。送るときは、もう一度付けてください。'
const idleFiles: OutboundMailView = {
  ...withFiles, id: 'outbound_message-9a9a9a9a9a9a9a9a', subject: '以前の資料のお送り', version: 2, hash: `sha256:${'f2'.repeat(32)}`,
  attachments: [{ name: '古い提案書.pdf', size: 900_000, sha256: 'e'.repeat(64), bytesDeleted: true, bytesDeletedText: FILE_GONE_WHY }],
}
const idleFilesCard: MailDraftCard = { ...card, id: 'card-5', draft: idleFiles }
// The same drawn before the copy was removed: the send is refused and the card reads the draft again.
const staleFiles: OutboundMailView = {
  ...idleFiles, id: 'outbound_message-8b8b8b8b8b8b8b8b', subject: '以前の資料のお送り（開いたまま）',
  attachments: [{ name: '古い提案書.pdf', size: 900_000, sha256: 'e'.repeat(64), bytesDeleted: false }],
}
const staleFilesCard: MailDraftCard = { ...card, id: 'card-6', draft: staleFiles }
// Another such card: 「開いて確かめる」 finds the copy gone and the card reads the draft again.
const staleOpen: OutboundMailView = { ...staleFiles, id: 'outbound_message-7c7c7c7c7c7c7c7c', subject: '以前の資料のお送り（開こうとした）' }
const openedOnce = new Set<string>()
const staleOpenCard: MailDraftCard = { ...card, id: 'card-7', draft: staleOpen }
const afterRemoval: OutboundMailView = { ...withFiles, version: 4, hash: `sha256:${'f1'.repeat(32)}`, attachments: [withFiles.attachments![0]] }
// A colleague already sent this meeting's thank-you (outbound-mail.md "One send per source").
const second: OutboundMailView = { ...draft, id: 'outbound_message-5e5e5e5e5e5e5e5e', subject: '商談のお礼（2通目）', cc: [], to: [draft.to[0]], linkCount: 0, awaitReply: undefined }
const secondCard: MailDraftCard = { ...card, id: 'card-4', draft: second }
const EARLIER = {
  messageId: 'outbound_message-0f0f0f0f0f0f0f0f', by: 'm-sato', byName: '佐藤', at: '2026-11-05T06:30:00Z', kind: 'meeting' as const,
  message: 'この会議のお礼メールは佐藤さんが 11/05 15:30 に送りました',
}

// `?unfilled=1`: a thank-you whose AI could not know two things.
const unfilled: OutboundMailView = {
  ...draft, id: 'outbound_message-6f6f6f6f6f6f6f6f', subject: '次回のお打ち合わせ', cc: [], to: [{ ...draft.to[0], firstTime: false }], linkCount: 0, awaitReply: undefined, basis: undefined,
  body: '鈴木様\n\n本日はありがとうございました。次回は（要確認：日時）に、（要確認：お時間）ほどいただけますでしょうか。\n\n佐藤\n',
}
// `?follow=1`: cards left open while the draft changes on the server (`window.change(fields)`, with the signal that follows):
// the consultation's, a reply box (`?follow=reply`), or a prepared one that can be put away (`?follow=prepared`).
// `&lost=draft|sent|unknown`: the first send's answer never comes, and the server then holds the draft in that state.
const FOLLOW = new URLSearchParams(location.search).get('follow')
let lostTo = new URLSearchParams(location.search).get('lost') as 'draft' | 'sent' | 'unknown' | null
let followed: OutboundMailView = { ...draft, id: 'outbound_message-f0f0f0f0f0f0f0f0', subject: '見積の件', cc: [], linkCount: 0, awaitReply: undefined, basis: undefined, body: '鈴木様\n\n合計は（要確認：金額）です。\n' }
// To someone written to before, so its one press sends.
if (FOLLOW === 'reply') followed = { ...followed, to: [{ ...draft.to[0], firstTime: false }], body: '鈴木様\n\n承知しました。\n' }
const followedDrawn = followed
let followReads = 0
let held: Promise<void> | null = null
const heard = new Set<(change: { companyId: string }) => void>()
Object.assign(window, {
  change: (fields: Partial<OutboundMailView>, signal = true) => {
    const version = followed.version + 1
    followed = { ...followed, version, hash: `sha256:${String(version % 10).repeat(64)}`, ...fields }
    if (signal) for (const l of heard) l({ companyId: 'co-preview' })
  },
  signal: () => { for (const l of heard) l({ companyId: 'co-preview' }) },
  readsOf: () => followReads,
  // The next readings answer what they read only once let go.
  hold: () => { let go = () => {}; held = new Promise<void>(resolve => { go = resolve }); Object.assign(window, { letGo: () => { held = null; go() } }) },
})
const UNFILLED = new URLSearchParams(location.search).get('unfilled') === '1'
let unfilledNow = unfilled

const MANUAL = new URLSearchParams(location.search).get('manual') === '1'
// `?noread=inbox`: a recipient cannot be verified for want of the permission the server names (RECIPIENTS_UNVERIFIABLE).
const NOREAD = new URLSearchParams(location.search).get('noread') as 'inbox' | null
// `?mirrored=1`: the same cards drawn outside their consultation (とまり's 「頼んだこと」, stage 2c): the copy the history kept
// says 下書き, the server knows better.
const MIRRORED = new URLSearchParams(location.search).get('mirrored') === '1'
/** Sent from the consultation since the card was kept: the server's record says so. */
const sentElsewhere: OutboundMailView = { ...asking, state: 'sent', sentAt: '2026-11-05T06:51:00Z', providerMessageId: 'gm-x', version: 3 }
/** Thrown away in the consultation since; and a draft the member throws away in the list. */
const goneElsewhere: OutboundMailView = { ...asking, id: 'outbound_message-d1d1d1d1d1d1d1d1', subject: '捨てたお礼', state: 'discarded' }
const goneHere: OutboundMailView = { ...asking, id: 'outbound_message-d2d2d2d2d2d2d2d2', subject: 'これから捨てるお礼', state: 'draft' }
/** Still a draft when read; sent elsewhere before this card's press reaches the server (NOT_DRAFT, no draft in it). */
let racedReads = 0
const r = (n: string) => `r${n.repeat(24)}`
const TAMURA = { ref: r('5'), email: 'tamura@a-sha.example', name: '田村 様', source: 'calendar' as const, firstTime: false }
const mDraft: OutboundMailView = {
  id: 'outbound_message-a1a1a1a1a1a1a1a1', state: 'draft', version: 1, hash: `sha256:${'b1'.repeat(32)}`, channel: 'email', interactionId: null, from: 'yamada@kensho-a.example', byMe: true,
  to: [TAMURA], cc: [{ ref: r('6'), email: 'takahashi@kensho-a.example', name: '高橋', source: 'member', firstTime: false }],
  subject: '本日の打ち合わせのお礼', body: 'A社 田村様\n\n本日はお時間をいただき、ありがとうございました。\nご相談いただいた研修の進め方は、来週中に見積とあわせてお送りします。\n\n引き続きよろしくお願いいたします。\n\n検証A社 営業部 山田\n',
  bodyDeleted: false, linkCount: 0, meetingId: 'meeting-a1a1a1a1a1a1a1a1', bundleId: null, sentAt: null, providerMessageId: null,
  lastChangedBy: 'ai', updatedAt: '2026-11-20T01:10:00Z', awaitReply: { expected: true, defaultUntil: '2026-11-25', chosenUntil: null },
}
const mFiles: OutboundMailView = {
  ...mDraft, id: 'outbound_message-a2a2a2a2a2a2a2a2', hash: `sha256:${'b2'.repeat(32)}`, subject: '研修のご提案書をお送りします', meetingId: null,
  body: 'A社 田村様\n\n先日お話しした研修のご提案書と見積をお送りします。\nご確認のうえ、ご不明な点があればお知らせください。\n\n検証A社 営業部 山田\n', cc: [], awaitReply: undefined,
  attachments: [
    { name: '提案書（A社様）.pdf', size: 1_250_000, sha256: 'e'.repeat(64), bytesDeleted: false },
    { name: '別紙_見積.pdf', size: 52_000, sha256: 'f'.repeat(64), bytesDeleted: false },
  ],
}
const mSecond: OutboundMailView = { ...mDraft, id: 'outbound_message-a3a3a3a3a3a3a3a3', hash: `sha256:${'b3'.repeat(32)}`, subject: '打ち合わせのお礼（山田より）', cc: [], awaitReply: undefined }
const mUnknown: OutboundMailView = { ...mDraft, id: 'outbound_message-a4a4a4a4a4a4a4a4', state: 'unknown', subject: '日程のご連絡', body: 'A社 田村様\n\n次回の打ち合わせは 12月1日（月）10時からでお願いいたします。\n\n検証A社 営業部 山田\n', cc: [], awaitReply: undefined, lastChangedBy: 'human' }
const mSlack: OutboundMailView = {
  ...mDraft, id: 'outbound_message-a5a5a5a5a5a5a5a5', channel: 'slack', subject: '', to: [], cc: [], interactionId: 'interaction-a5a5a5a5a5a5a5a5', meetingId: null, awaitReply: undefined,
  body: '佐藤さん、ありがとうございます。A社の件は今日中に見積の案をお送りします。',
}
const mCard = (id: string, draft: OutboundMailView): MailDraftCard => ({ id, companyId: 'co-preview', conversationId: 'conv-1', draft, byAi: true, at: '2026-11-20T01:10:00Z' })
const M_EARLIER = {
  messageId: 'outbound_message-0e0e0e0e0e0e0e0e', by: 'u-takahashi', byName: '高橋', at: '2026-11-20T01:05:00Z', kind: 'meeting' as const,
  message: 'この会議のお礼メールは高橋さんが 11/20 10:05 に送りました',
}
const manualMessage: UIMessage = {
  id: 'm', role: 'assistant',
  parts: [
    { type: 'text', text: '打ち合わせのお礼メールの下書きを作りました。まだ送っていません。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-manual-1', data: mCard('card-m1', mDraft) },
    { type: 'text', text: '提案書と見積を付けたメールです。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-manual-2', data: mCard('card-m2', mFiles) },
    { type: 'text', text: 'お礼メールをもう1通作りました。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-manual-3', data: mCard('card-m3', mSecond) },
    { type: 'text', text: '先ほどのメールです。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-manual-4', data: mCard('card-m4', mUnknown) },
    { type: 'text', text: 'Slack の返事の下書きです。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-manual-5', data: mCard('card-m5', mSlack) },
  ] as UIMessage['parts'],
}
const manualRecipients = [TAMURA, mDraft.cc[0], { ref: r('7'), email: 'suzuki@a-sha.example', name: '鈴木 様', source: 'calendar' as const, firstTime: false }]

// `?changed=1`: the AI rewrote the first draft after the card was drawn — the send of the old text is refused with the new one.
// `?changed=to`: and it goes to someone else too. `?long=1`: its text is longer than the box.
const CHANGED = new URLSearchParams(location.search).get('changed')
const rewritten: OutboundMailView = { ...draft, version: draft.version + 1, hash: `sha256:${'d9'.repeat(32)}`, body: '鈴木様\n\nAI が書き直した本文です。\n\n佐藤\n', linkCount: 0,
  ...(CHANGED === 'to' ? { to: [{ ref: `r${'8'.repeat(24)}`, email: 'inoue@other.example', name: '井上 健', source: 'thread' as const, firstTime: true }], cc: [] } : {}) }
if (new URLSearchParams(location.search).get('answerRead') === '1') Object.assign(draft, { answerRead: true })
if (new URLSearchParams(location.search).get('long') === '1') Object.assign(draft, { linkCount: 0, body: `${Array.from({ length: 60 }, (_, i) => `${i + 1}行目です。`).join('\n')}\n最後の行です。` })

let report: (hash: string, awaitReply: string, shown?: string, reason?: string) => void = () => {}
let opened: (sha256: string) => void = () => {}
// `?slack=consent` / `off`: a reply in a Slack thread whose permission is missing / turned off by the member; the settings opened from the card are counted.
// `start` / `noone` / `startsent` / `others`: a first message to one colleague — as the server sends it, with nobody readable
// in it, sent and its text removed, and a colleague's own one read by this member. What the send named is in 「受け取ったファイル」.
const SLACK = new URLSearchParams(location.search).get('slack')
const START = SLACK !== null && SLACK !== 'consent' && SLACK !== 'off'
const slackDraft: OutboundMailView = {
  ...draft, id: 'outbound_message-51ac51ac51ac51ac', channel: 'slack', subject: '', to: [], cc: [], linkCount: 0, meetingId: null, awaitReply: undefined, basis: undefined,
  interactionId: 'interaction-51ac51ac51ac51ac', body: '承知しました。明日までにお送りします。',
  ...(START ? {
    interactionId: null, body: 'お疲れさまです。架空商事の契約書の申請が、承認待ちになっています。\n木曜までに確認をお願いできますか。',
    to: SLACK === 'noone' ? [] : [{ ref: `r${'7'.repeat(24)}`, email: 'moriya@div.example', name: '森谷 舞', source: 'member' as const, firstTime: false }],
  } : {}),
  ...(SLACK === 'startsent' ? { state: 'sent' as const, to: [], body: null, bodyDeleted: true, sentAt: '2026-11-05T06:52:00Z' } : {}),
  ...(SLACK === 'earlier' ? { earlierToSame: { sendId: 'send-1', messageId: 'outbound_message-0ea1ea1ea1ea1ea1', message: '11/04 10:05 に、この件で同じ相手へ送っています' } } : {}),
  ...(SLACK === 'others' ? { state: 'unknown' as const, byMe: false } : {}),
}
if (SLACK) commands.register('settings.openSlack', () => { document.body.dataset.slackSettings = 'opened' })
if (SLACK) installElectronAPI({
  getOutboundMail: async () => ({ success: true, draft: slackDraft }),
  sendOutboundMail: async (_companyId, _messageId, hash, _awaitReply, _files, _reason, _leave, _asOf, recipientsShown, earlierShown) => {
    report(hash, 'null', JSON.stringify(recipientsShown ?? null), JSON.stringify(earlierShown))
    if (SLACK === 'late' && earlierShown === null) return { success: false, offline: false, code: 'EARLIER_SEND_NOT_SHOWN', error: '11/04 10:05 に、この件で同じ相手へ送っています。確かめてから、もう一度押してください。何も送っていません。', draft: { ...slackDraft, earlierToSame: { sendId: 'send-2', messageId: 'outbound_message-0ea1ea1ea1ea1ea2', message: '11/04 10:05 に、この件で同じ相手へ送っています' } } }
    if (SLACK === 'consent') return { success: false, offline: false, code: 'SLACK_CONSENT_NEEDED', error: 'Slack で送るには、Slack の「返事を送る許可」が要ります（設定 → Slack）。何も送っていません。' }
    if (SLACK === 'off') return { success: false, offline: false, code: 'SLACK_FEATURE_OFF', error: 'Slack の「返事を送る」の許可をオフにしています。アプリの「設定」→「Slack」でオンにしてから、もう一度押してください。何も送っていません。' }
    return { success: true, outcome: 'sent', draft: { ...slackDraft, state: 'sent', sentAt: '2026-11-05T06:52:00Z', providerMessageId: '1.2' } }
  },
})
else if (FOLLOW) installElectronAPI({
  onRecordsChanged: callback => { heard.add(callback); return () => { heard.delete(callback) } },
  getOutboundMail: async () => { followReads++; const read = followed; if (held) await held; return { success: true, draft: read } },
  getOutboundMailRecipients: async () => ({ success: true, draft: followed, recipients: { recipients: followed.to, unreadable: [] } }),
  updateOutboundMail: async (_companyId, _messageId, edit) => {
    if (edit.expectedVersion !== followed.version) return { success: false, offline: false, code: 'VERSION_CONFLICT', error: 'ほかの変更が先にありました。もう一度読み込んでください。' }
    followed = { ...followed, ...(edit.body === undefined ? {} : { body: edit.body }), version: followed.version + 1, hash: `sha256:${'e6'.repeat(32)}` }
    return { success: true, draft: followed }
  },
  sendOutboundMail: async (_companyId, _messageId, hash) => {
    report(hash, 'null')
    if (lostTo) {
      followed = { ...followed, state: lostTo }
      lostTo = null
      return { success: false, offline: true, code: SEND_RESULT_LOST, error: SEND_RESULT_LOST_TEXT }
    }
    return { success: true, outcome: 'sent', draft: { ...followed, state: 'sent', sentAt: '2026-11-05T06:52:00Z', providerMessageId: 'gm-f' } }
  },
})
else if (UNFILLED) installElectronAPI({
  getOutboundMail: async () => ({ success: true, draft: unfilledNow }),
  updateOutboundMail: async (_companyId, _messageId, edit) => {
    unfilledNow = { ...unfilledNow, subject: edit.subject ?? unfilledNow.subject, body: edit.body ?? unfilledNow.body, version: unfilledNow.version + 1, hash: `sha256:${'e5'.repeat(32)}` }
    return { success: true, draft: unfilledNow }
  },
  sendOutboundMail: async (_companyId, _messageId, hash, _awaitReply, _shown, _why, leaveUnfilled) => {
    report(hash, 'null', undefined, `${leaveUnfilled === true ? '残したまま' : '印なし'} ${unfilledNow.body}`)
    return { success: true, outcome: 'sent', draft: { ...unfilledNow, state: 'sent', sentAt: '2026-11-05T06:52:00Z', providerMessageId: 'gm-u' } }
  },
})
else if (MANUAL) installElectronAPI({
  getOutboundMailRecipients: async (_companyId, messageId) => ({ success: true, draft: messageId === mDraft.id ? mDraft : mSecond, recipients: { recipients: manualRecipients, unreadable: [] } }),
  openOutboundMailAttachment: async () => ({ success: true }),
  sendOutboundMail: async (_companyId, messageId, _hash, _awaitReply, _shown, resendReason) => (messageId === mSecond.id && !resendReason
    ? { success: false, offline: false, code: 'ALREADY_SENT_FOR_SOURCE', error: M_EARLIER.message, alreadySent: M_EARLIER }
    : { success: true, outcome: 'sent', draft: { ...mDraft, state: 'sent', sentAt: '2026-11-20T01:30:00Z', providerMessageId: 'gm-m' } }),
})
else if (NOREAD) installElectronAPI({
  sendOutboundMail: async () => ({ success: false, offline: false, code: 'RECIPIENTS_UNVERIFIABLE', needsGoogleConsent: NOREAD, error: '返事の宛先を確かめるには、Google で「受信を読む」の許可が要ります。「設定」→「Google」の［受信を読む許可も足す］を押してから、もう一度送ってください。何も送っていません。' }),
  connectGoogle: async (_companyId, features) => { document.body.dataset.askedFeatures = features.join(','); return { success: true } },
})
else if (MIRRORED) installElectronAPI({
  getOutboundMail: async (_companyId, messageId) => {
    if (messageId === asking.id) return { success: true, draft: sentElsewhere }
    if (messageId === goneElsewhere.id) return { success: true, draft: goneElsewhere }
    if (messageId === goneHere.id) return { success: true, draft: goneHere }
    racedReads++
    return { success: true, draft: racedReads === 1 ? draft : { ...draft, state: 'sent', sentAt: '2026-11-05T06:52:00Z', providerMessageId: 'gm-y', version: 3 } }
  },
  discardOutboundMail: async () => ({ success: true, draft: { ...goneHere, state: 'discarded' } }),
  sendOutboundMail: async (_companyId, _messageId, hash) => {
    report(hash, 'null')
    return { success: false, offline: false, code: 'NOT_DRAFT', error: 'この下書きはもう送ったか、捨てたか、結果を確かめている途中です。' }
  },
})
else installElectronAPI({
  // The card reads a draft with files as it opens: still there then, removed after.
  getOutboundMail: async (_companyId, messageId) => (!openedOnce.has(messageId) && openedOnce.add(messageId) && (messageId === staleFiles.id || messageId === staleOpen.id)
    ? { success: true, draft: messageId === staleOpen.id ? staleOpen : staleFiles }
    : messageId === staleFiles.id || messageId === staleOpen.id
    ? { success: true, draft: { ...(messageId === staleOpen.id ? staleOpen : staleFiles), attachments: idleFiles.attachments } }
    : { success: false, offline: false, code: 'MAIL_NOT_FOUND', error: 'メールの下書きが見つかりません' }),
  openOutboundMailAttachment: async (_companyId, messageId, sha256) => {
    if (messageId === staleOpen.id) return { success: false, offline: false, code: 'ATTACHMENT_GONE', error: FILE_GONE_WHY }
    opened(sha256)
    return { success: true }
  },
  getOutboundMailRecipients: async () => ({ success: true, draft: withFiles, recipients: { recipients: withFiles.to, unreadable: [] } }),
  // The second file's pages come only once the spec says so.
  readOutboundMailAttachmentPages: async (_companyId, _messageId, sha256) => {
    if (sha256 === ESTIMATE) await new Promise<void>(resolve => { (window as unknown as { givePages: () => void }).givePages = resolve })
    return { success: true, pages: [{ width: 1280, height: 720, src: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#eef"/></svg>')}` }] }
  },
  removeOutboundMailAttachment: async (_companyId, _messageId, sha256, expectedVersion) => (
    sha256 === ESTIMATE && expectedVersion === withFiles.version
      ? { success: true, draft: afterRemoval }
      : { success: false, offline: false, code: 'VERSION_CONFLICT', error: 'ほかの変更が先にありました。' }),
  sendOutboundMail: async (_companyId, messageId, hash, awaitReply, attachmentsShown, resendReason) => {
    report(hash, JSON.stringify(awaitReply ?? null), JSON.stringify(attachmentsShown ?? null), resendReason ?? undefined)
    if (CHANGED && messageId === draft.id && hash === draft.hash) return { success: false, offline: false, code: 'CONTENT_CHANGED', error: '内容が変わりました。もう一度確かめてください。', draft: rewritten }
    if (messageId === second.id && !resendReason) {
      return { success: false, offline: false, code: 'ALREADY_SENT_FOR_SOURCE', error: `${EARLIER.message}。それでも送るときは、アプリを新しくしてから…`, alreadySent: EARLIER }
    }
    if (messageId === second.id) return { success: true, outcome: 'sent', draft: { ...second, state: 'sent', sentAt: '2026-11-05T06:52:00Z', providerMessageId: 'gm-3' } }
    if (messageId === staleFiles.id) return { success: false, offline: false, code: 'ATTACHMENT_GONE', error: `${FILE_GONE_WHY}何も送っていません。` }
    if (messageId === withFiles.id) return { success: true, outcome: 'sent', draft: { ...afterRemoval, state: 'sent', sentAt: '2026-11-05T06:52:00Z', providerMessageId: 'gm-2' } }
    const shown = messageId === asking.id ? asking : draft
    return {
      success: true, outcome: 'sent',
      draft: { ...shown, state: 'sent', sentAt: '2026-11-05T06:52:00Z', providerMessageId: 'gm-1', awaitReply: { ...shown.awaitReply!, chosenUntil: awaitReply?.until ?? null } },
    }
  },
})

// A colleague's Slack reply whose result is unknown, opened read-only by this member (audit H01–H03): never 「あなたとして」,
// never asked to look in a thread that is not theirs, no 送られていた／送られていなかった (only its sender answers).
const othersUnknownSlack: OutboundMailView = {
  ...draft, id: 'outbound_message-0c0c0c0c0c0c0c0c', state: 'unknown', channel: 'slack', byMe: false, subject: '', to: [], cc: [],
  interactionId: 'interaction-0c0c0c0c0c0c0c0c', meetingId: null, awaitReply: undefined, body: '承知しました。明日までにお送りします。',
}
const othersUnknownSlackCard: MailDraftCard = { ...card, id: 'card-others-slack', draft: othersUnknownSlack }
// The member's own unknown mail on a card stored before the server said `byMe`: still theirs to answer.
const storedUnknown: OutboundMailView = { ...draft, id: 'outbound_message-0d0d0d0d0d0d0d0d', state: 'unknown', subject: '前に保存したカード', awaitReply: undefined }
delete storedUnknown.byMe
const storedUnknownCard: MailDraftCard = { ...card, id: 'card-stored-unknown', draft: storedUnknown }

const message: UIMessage = {
  id: 'm', role: 'assistant',
  parts: SLACK ? [{ type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-card-sl', data: { ...card, id: 'card-sl', draft: slackDraft } }] as UIMessage['parts'] : UNFILLED ? [{ type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-card-u', data: { ...card, id: 'card-u', draft: unfilled } }] as UIMessage['parts'] : [
    { type: 'text', text: 'お礼メールの下書きを作りました。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-card-1', data: card },
    { type: 'text', text: 'お見積りのメールも用意しました。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-card-2', data: askingCard },
    { type: 'text', text: '提案書を付けたメールです。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-card-3', data: filesCard },
    { type: 'text', text: 'お礼メールをもう1通作りました。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-card-4', data: secondCard },
    { type: 'text', text: '前に作った提案書のメールです。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-card-5', data: idleFilesCard },
    { type: 'text', text: '開いたままのカードです。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-card-6', data: staleFilesCard },
    { type: 'text', text: 'もう1枚、開いたままのカードです。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-card-7', data: staleOpenCard },
    { type: 'text', text: '同僚の Slack の返事です。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-card-8', data: othersUnknownSlackCard },
    { type: 'text', text: '前に保存したカードです。' }, { type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-card-9', data: storedUnknownCard },
  ] as UIMessage['parts'],
}

// `?theme=dark` for dark mode (the primary-action spec reads the buttons in both themes).
if (new URLSearchParams(location.search).get('theme') === 'dark') document.documentElement.classList.add('dark')

function Followed() {
  const [away, setAway] = useState(false)
  const card: MailDraftCard = { id: 'card-f', companyId: 'co-preview', conversationId: 'conv-1', draft: followedDrawn, byAi: true, at: '2026-11-05T06:50:00Z' }
  return <>
    <button type="button" onClick={() => setAway(a => !a)}>片付ける／出す</button>
    <section className="mx-auto max-w-xl" style={away ? { display: 'none' } : undefined}>
      {FOLLOW === 'prepared' ? <PreparedMailCard companyId="co-preview" messageId={followed.id} /> : <Card card={card} replyBox={FOLLOW === 'reply'} justRead={FOLLOW === 'reply'} />}
    </section>
  </>
}

function Preview() {
  const [received, setReceived] = useState<string | null>(null)
  const [awaited, setAwaited] = useState<string | null>(null)
  const [files, setFiles] = useState<string | null>(null)
  const [openedFile, setOpenedFile] = useState<string | null>(null)
  const [reason, setReason] = useState<string | null>(null)
  report = (hash, awaitReply, shown, why) => { setReceived(hash); setAwaited(awaitReply); setFiles(shown ?? null); setReason(why ?? null) }
  opened = setOpenedFile
  return (
    <main className="min-h-screen bg-white p-8 text-gray-900 dark:bg-zinc-900 dark:text-zinc-100">
      <p className="mb-4 text-xs text-gray-500">表示確認用の人工データ。本番のメールは送りません。</p>
      {FOLLOW ? <Followed /> : MIRRORED
        ? <section aria-label="頼んだことのカード" className="mx-auto max-w-xl">
          {appCardMirroredElement({ type: MAIL_DRAFT_PART_TYPE, data: askingCard }, 'm1')}
          {appCardMirroredElement({ type: MAIL_DRAFT_PART_TYPE, data: card }, 'm2')}
          {appCardMirroredElement({ type: MAIL_DRAFT_PART_TYPE, data: { ...card, id: 'gone-1', draft: { ...goneElsewhere, state: 'draft' } } }, 'm4')}
          {appCardMirroredElement({ type: MAIL_DRAFT_PART_TYPE, data: { ...card, id: 'gone-2', draft: goneHere } }, 'm5')}
          {/* A kind not mirrorable is never drawn outside its consultation, whoever asks. */}
          <div data-not-mirrorable>{appCardMirroredElement({ type: 'data-settle-proposal', data: { id: 's1', companyId: 'co-preview', conversationId: 'conv-1', items: [{ recordId: 'task-0000aa', action: 'complete', label: '完了にする', version: 1 }], at: '2026-12-04T00:00:00.000Z' } }, 'm3')}</div>
        </section>
        : <section className="mx-auto max-w-xl"><AssistantMessageParts parts={(MANUAL ? manualMessage : message).parts} isStreaming={false} markdown /></section>}
      {received !== null && <p aria-label="受け取った印">{received}</p>}
      {awaited !== null && <p aria-label="受け取った返事待ち">{awaited}</p>}
      {files !== null && <p aria-label="受け取ったファイル">{files}</p>}
      {openedFile !== null && <p aria-label="開いたファイル">{openedFile}</p>}
      {reason !== null && <p aria-label="受け取った理由">{reason}</p>}

    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
