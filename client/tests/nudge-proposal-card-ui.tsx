/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for とまり's 「知らせる案」 card (client/shared/nudge-proposals.ts, piece U2): a reply with four cards the AI
// made. The fake main answers ［知らせる］ by the やること — sent, already today, no longer waiting — and lists each press it
// received, so the spec checks that only a press sends, with exactly the card's ids. Fictional data only.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { useAppStore } from '../src/stores/appStore'
import { NUDGE_PROPOSAL_PART_TYPE, type NudgeOutcome, type NudgeProposalCardRef } from '../shared/nudge-proposals'
import { installElectronAPI } from './ui/fixtures/electron-api'

useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })

const card = (id: string, recordId: string, recordTitle: string, person = 'u-nakamura'): NudgeProposalCardRef =>
  ({ id, companyId: 'co-preview', conversationId: 'tomari-co-preview', person, recordId, recordTitle, at: '2026-12-01T01:00:00.000Z' })
const SENT = 'task-aaaaaaaaaaaa'
const TODAY = 'task-bbbbbbbbbbbb'
const MOVED = 'task-cccccccccccc'
const answers: Record<string, NudgeOutcome> = { [SENT]: { kind: 'sent' }, [TODAY]: { kind: 'alreadyToday' }, [MOVED]: { kind: 'notWaiting' } }

let report: (line: string) => void = () => {}
installElectronAPI({
  getAbsences: async () => ({
    success: true, view: { userId: 'u-me', absences: [], canEdit: true, covering: [], today: '2026-12-01' },
    members: [{ userId: 'u-nakamura', name: '中村' }, { userId: 'u-me', name: '山田' }],
  }),
  sendNudge: async (companyId, recordId, to) => {
    report(`${companyId} ${recordId} ${to}`)
    return answers[recordId] ?? { kind: 'error', text: 'サーバーにつながりませんでした。' }
  },
})

const message: UIMessage = {
  id: 'm', role: 'assistant',
  parts: [
    { type: 'text', text: '中村さんで止まっている「研修資料の確認」に、知らせる案を出しました。' },
    { type: NUDGE_PROPOSAL_PART_TYPE, id: 'nudge-proposal-1', data: card('1', SENT, '研修資料の確認') },
    { type: NUDGE_PROPOSAL_PART_TYPE, id: 'nudge-proposal-2', data: card('2', TODAY, '見積書の見直し') },
    { type: NUDGE_PROPOSAL_PART_TYPE, id: 'nudge-proposal-3', data: card('3', MOVED, '来週の会議の議題') },
    { type: NUDGE_PROPOSAL_PART_TYPE, id: 'nudge-proposal-4', data: card('4', SENT, '前にいた人の件', 'u-gone') },
  ] as UIMessage['parts'],
}

if (new URLSearchParams(location.search).get('theme') === 'dark') document.documentElement.classList.add('dark')

function Preview() {
  const [presses, setPresses] = useState<string[]>([])
  report = line => setPresses(p => [...p, line])
  return (
    <main className="min-h-screen bg-white p-8 text-gray-900 dark:bg-zinc-900 dark:text-zinc-100">
      <p className="mb-4 text-xs text-gray-500">表示確認用の人工データ。本番の知らせは送りません。</p>
      <section className="mx-auto max-w-xl"><AssistantMessageParts parts={message.parts} isStreaming={false} markdown /></section>
      <ul aria-label="受け取った押下">{presses.map((p, i) => <li key={i}>{p}</li>)}</ul>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
