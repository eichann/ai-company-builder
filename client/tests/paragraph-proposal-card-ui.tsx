/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the 「段落の書き換え案」 card (client/shared/paragraph-proposals.ts): a reply with one card of an HTML document
// (three places) and one of a document with a single place. The fake main lists each press it received. Fictional data only.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { useAppStore } from '../src/stores/appStore'
import { PARAGRAPH_PROPOSAL_PART_TYPE, type ParagraphChange, type ParagraphProposalCardRef } from '../shared/paragraph-proposals'
import { installElectronAPI } from './ui/fixtures/electron-api'

useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })

let report: (line: string) => void = () => {}
installElectronAPI({
  rewriteParagraph: async (companyId, cardId) => { report(`rewrite ${companyId} ${cardId}`); return { kind: 'done' } },
  undoParagraph: async (companyId, cardId) => { report(`undo ${companyId} ${cardId}`); return { kind: 'undone' } },
})

const row = (name: string, value: string) => `  <tr>\n    <td>${name}</td>\n    <td>${value}</td>\n  </tr>`
const card = (id: string, fileName: string, changes: ParagraphChange[]): ParagraphProposalCardRef =>
  ({ id, companyId: 'co-preview', conversationId: 'conv-preview', fileName, changes, at: '2026-12-24T10:00:00.000Z' })
const parts = [
  { type: 'text', text: '研修の回数・金額・日付を直す案を出しました。カードから書き換えられます。' },
  { type: PARAGRAPH_PROPOSAL_PART_TYPE, id: 'paragraph-proposal-1', data: card('p1', '見本商事様_研修_提案書.html', [
    { before: '<p>研修は全4回です。1回2時間、オンラインで行います。</p>', after: '<p>研修は全3回です。1回2時間、オンラインで行います。</p>' },
    { before: row('費用', '132万円'), after: row('費用', '120万円（税抜）') },
    { before: '<p>1月25日の部長会でご検討いただいたあと、2月3日に始めます。</p>', after: '<p>1月15日の部長会でご検討いただいたあと、2月3日に始めます。</p>' },
  ]) },
  { type: PARAGRAPH_PROPOSAL_PART_TYPE, id: 'paragraph-proposal-2', data: card('p2', '見本商事様_研修_提案書.md', [{ before: '研修は全4回です。', after: '研修は全3回です。' }]) },
] as UIMessage['parts']

if (new URLSearchParams(location.search).get('theme') === 'dark') document.documentElement.classList.add('dark')

function Preview() {
  const [acts, setActs] = useState<string[]>([])
  report = line => setActs(p => [...p, line])
  return (
    <main className="min-h-screen bg-bg p-8 text-text">
      <p className="mb-4 text-caption text-text-muted">表示確認用の人工データ。本番の記録は変えません。</p>
      <section className="mx-auto max-w-xl"><AssistantMessageParts parts={parts} isStreaming={false} markdown /></section>
      <ul aria-label="受け取った操作">{acts.map((a, i) => <li key={i}>{a}</li>)}</ul>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
