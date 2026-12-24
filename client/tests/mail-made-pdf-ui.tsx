/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for a mail card whose PDF was made from a document (features/outbound-mail/made-pdfs.ts). The fake main:
// the first reading answers only once the spec says so (`window.answer()`), with the PDF made again; the first send finds
// the document changed (`?gone=1`: and it cannot be made again), the next reading gives what the card shows then.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { useAppStore } from '../src/stores/appStore'
import { DOCUMENT_CHANGED, DOCUMENT_CHANGED_TEXT, MAIL_DRAFT_PART_TYPE } from '../shared/outbound-mail'
import type { OutboundMailView } from '../../shared/types/outbound-mail'
import { installElectronAPI } from './ui/fixtures/electron-api'

useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })

// `?record=1`: the PDF is of a record's document, the record settled at another amount after the draft was written.
const RECORD = new URLSearchParams(location.search).get('record') === '1'
const GONE = new URLSearchParams(location.search).get('gone') === '1'
// `?unfilled=1`: the document still shows two places marked 「要確認」.
const UNFILLED = new URLSearchParams(location.search).get('unfilled') === '1'
const version = (n: number, made?: { at: string; remade?: true; asOf?: true; unfilled?: number }): OutboundMailView => ({
  id: 'outbound_message-0123456789abcdef', state: 'draft', version: n, hash: `sha256:${String(n).repeat(64)}`, channel: 'email', interactionId: null, from: 'sato@kensho-a.example', byMe: true,
  to: [{ ref: `r${'1'.repeat(24)}`, email: 'suzuki@a-corp.example', name: '鈴木 一郎', source: 'calendar', firstTime: false }], cc: [], subject: '提案書のご送付', body: '鈴木様\n\n提案書をお送りします。\n',
  bodyDeleted: false, linkCount: 0, meetingId: null, bundleId: null, sentAt: null, providerMessageId: null, lastChangedBy: 'ai', updatedAt: '2026-12-24T05:05:00Z',
  attachments: [{ name: '提案書.pdf', size: 52_000, sha256: String(n).repeat(64), bytesDeleted: false, ...(made ? { made } : {}) }],
})
const ofRecord = (n: number, changed: boolean): OutboundMailView => {
  const v = version(n)
  return { ...v, basis: { lookedUp: true, sources: [], unconfirmed: ['お支払いの時期'], leftOut: [] }, body: '鈴木様\n\nお見積もりは 1,800,000 円です。\n', attachments: [{ ...v.attachments![0], name: '見積書_見本の案件.pdf', record: { id: 'deal-0123456789', plugin: 'sample-flow', document: 'quote', digest: String(n).repeat(64), ...(changed ? { changed: true as const } : {}) } }] }
}
const at = (hour: number, minute: number) => new Date(2026, 11, 24, hour, minute).toISOString()
const drawn = RECORD ? ofRecord(1, false) : version(1)
let now = RECORD ? ofRecord(2, true) : version(2, { at: at(14, 5), ...(UNFILLED ? { unfilled: 2 } : {}) })
let reads = 0
let report: (hash: string) => void = () => {}

installElectronAPI({
  getOutboundMail: async () => {
    if (++reads === 1) await new Promise<void>(resolve => { (window as unknown as { answer: () => void }).answer = resolve })
    return { success: true, draft: now }
  },
  sendOutboundMail: async (_companyId, _messageId, hash, _awaitReply, _shown, _reason, leaveUnfilled, asOfShown) => {
    if (UNFILLED) { report(leaveUnfilled ? `印つき ${hash}` : hash); return { success: true, outcome: 'sent', draft: { ...now, state: 'sent', sentAt: at(15, 31), providerMessageId: 'gm-1' } } }
    if (RECORD) { report(hash); return { success: true, outcome: 'sent', draft: { ...ofRecord(2, false), state: 'sent', sentAt: at(15, 31), providerMessageId: 'gm-1' } } }
    if (now.version === 2 && !now.attachments![0].made!.asOf) {
      now = GONE ? version(2, { at: at(14, 5), asOf: true }) : version(3, { at: at(15, 30), remade: true })
      return { success: false, offline: false, code: DOCUMENT_CHANGED, error: DOCUMENT_CHANGED_TEXT }
    }
    if (now.attachments![0].made!.asOf && !asOfShown?.includes(now.attachments![0].sha256)) return { success: false, offline: false, code: DOCUMENT_CHANGED, error: DOCUMENT_CHANGED_TEXT }
    report(hash)
    return { success: true, outcome: 'sent', draft: { ...now, state: 'sent', sentAt: at(15, 31), providerMessageId: 'gm-1' } }
  },
})

const parts = [{ type: MAIL_DRAFT_PART_TYPE, id: 'mail-draft-card-1', data: { id: 'card-1', companyId: 'co-preview', conversationId: 'conv-1', draft: drawn, byAi: true, at: at(14, 5) } }] as UIMessage['parts']

function Preview() {
  const [sent, setSent] = useState<string | null>(null)
  report = setSent
  return (
    <main className="min-h-screen bg-white p-8 text-gray-900 dark:bg-zinc-900 dark:text-zinc-100">
      <section className="mx-auto max-w-xl"><AssistantMessageParts parts={parts} isStreaming={false} markdown /></section>
      {sent !== null && <p aria-label="送った版">{sent}</p>}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
