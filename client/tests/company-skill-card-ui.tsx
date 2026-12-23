/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for 「手順ができました」 (client/shared/browser-show/company-skill-card.ts; owner decision 2026-12-23): a reply
// with three cards the AI drew — a draft not asked yet, one already waiting for the admins, one a member's press asks for.
// The fake main lists each press it received, so the spec checks that only a press acts, with exactly the card's version.
// Fictional data only.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { useAppStore } from '../src/stores/appStore'
import { COMPANY_SKILL_PART_TYPE, type CompanySkillCardRef } from '../shared/browser-show/company-skill-card'
import { installElectronAPI } from './ui/fixtures/electron-api'
import { ReviewActionsContext } from '../src/features/chat/review-context'

useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })

const NEW = `bd_${'a'.repeat(32)}`
const WAITING = `bd_${'b'.repeat(32)}`
const ASKS = `bd_${'c'.repeat(32)}`
const V = (n: number) => `sha256:${String(n).repeat(64)}`
const card = (id: string, draftId: string, name: string, version: string, title: string | null = null): CompanySkillCardRef => ({
  id, companyId: 'co-preview', conversationId: 'conv-preview', draftId, version, name, title, domain: 'shop.example.test',
  writes: ['/api/orders に送る（作る・保存する）：1回まで'], at: '2026-12-23T01:00:00.000Z',
})

let report: (line: string) => void = () => {}
installElectronAPI({
  // Each card's latest 送らない試し: passed with a person's check (order-entry), not passed (stock-entry), and one of an older
  // version (invoice-entry: the draft was changed after it).
  companySkillState: async (_companyId, draftId) => {
    const trial = draftId === NEW ? { draftId, draftVersion: V(1), outcome: 'would_permit' as const, code: null, card: ['件名', '金額'] }
      : draftId === WAITING ? { draftId, draftVersion: V(2), outcome: 'refused' as const, code: 'BROWSER_FRAME_MISMATCH', card: null }
        : { draftId, draftVersion: V(9), outcome: 'would_permit' as const, code: null, card: null }
    return draftId === WAITING ? { kind: 'state', state: 'pending', mine: true, trial } : { kind: 'none', trial }
  },
  makeCompanySkill: async (companyId, draftId, version) => {
    report(`${companyId} ${draftId} ${version}`)
    return draftId === ASKS ? { kind: 'asked', name: 'invoice-entry' } : { kind: 'approved', name: 'order-entry' }
  },
})

const message: UIMessage = {
  id: 'm', role: 'assistant',
  parts: [
    { type: 'text', text: '手順をまとめました。' },
    { type: COMPANY_SKILL_PART_TYPE, id: 'browser-company-skill-1', data: card('1', NEW, 'order-entry', V(1), '注文の登録') },
    { type: COMPANY_SKILL_PART_TYPE, id: 'browser-company-skill-2', data: card('2', WAITING, 'stock-entry', V(2)) },
    { type: COMPANY_SKILL_PART_TYPE, id: 'browser-company-skill-3', data: card('3', ASKS, 'invoice-entry', V(3)) },
  ] as UIMessage['parts'],
}

if (new URLSearchParams(location.search).get('theme') === 'dark') document.documentElement.classList.add('dark')

function Preview() {
  const [presses, setPresses] = useState<string[]>([])
  const [said, setSaid] = useState<string[]>([])
  report = line => setPresses(p => [...p, line])
  return (
    <main className="min-h-screen bg-bg p-8 text-text">
      <p className="mb-4 text-caption text-text-muted">表示確認用の人工データ。本番の Skill は変えません。</p>
      <ReviewActionsContext.Provider value={{ confirm: () => {}, requestChanges: () => {}, say: text => setSaid(s => [...s, text]) }}>
        <section className="mx-auto max-w-xl"><AssistantMessageParts parts={message.parts} isStreaming={false} markdown /></section>
      </ReviewActionsContext.Provider>
      <ul aria-label="受け取った押し">{presses.map((a, i) => <li key={i}>{a}</li>)}</ul>
      <ul aria-label="相談に送った言葉">{said.map((a, i) => <li key={i}>{a}</li>)}</ul>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
