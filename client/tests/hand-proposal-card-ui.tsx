/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the 「渡す案」 card (client/shared/hand-proposals.ts; owner decision 2026-12-01): a reply with two cards the AI
// made — 担当を替える (the record still at the card's version) and 見てもらう (changed since). The fake main lists each action it
// received, so the spec checks that only a press acts, with exactly the card's version, person and the note as shown.
// Fictional data only.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { useAppStore } from '../src/stores/appStore'
import { HAND_PROPOSAL_PART_TYPE, type HandProposalCardRef } from '../shared/hand-proposals'
import { installElectronAPI } from './ui/fixtures/electron-api'

useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })

const SAME = 'task-aaaaaaaaaaaa'
const MOVED = 'task-bbbbbbbbbbbb'
const card = (id: string, recordId: string, action: string, actionLabel: string, arg: string, note: string | null, noteRequired: boolean): HandProposalCardRef =>
  ({ id, companyId: 'co-preview', conversationId: 'conv-preview', recordId, action, actionLabel, arg, person: 'u-nakamura', note, noteRequired, version: 3, at: '2026-12-01T01:00:00.000Z' })
const UNREAD = 'task-cccccccccccc'
const versions: Record<string, number> = { [SAME]: 3, [MOVED]: 4, [UNREAD]: 3 }
// The third record's title cannot be read the first time (window.__acbTitleOnce: answered after that).
let unreadOnce = true
const titles: Record<string, string> = { [SAME]: '研修資料の確認', [MOVED]: '見積書の見直し' }

let report: (line: string) => void = () => {}
installElectronAPI({
  getAbsences: async () => ({
    success: true, view: { userId: 'u-me', absences: [], canEdit: true, covering: [], today: '2026-12-01' },
    members: [{ userId: 'u-nakamura', name: '中村' }, { userId: 'u-me', name: '山田' }],
  }),
  getConsultationTopics: async (_companyId, ids) => {
    if (ids.includes(UNREAD) && unreadOnce) { unreadOnce = false; return { success: false, offline: true, error: 'つながりません' } as never }
    return {
    success: true,
    topics: Object.fromEntries(ids.map(id => [id, { own: { id, title: titles[id] ?? '請求の確認', version: versions[id] }, bundle: null }])),
  } as never
  },
  getTaskList: async () => ({ success: true, data: { available: true, listDepartmentIds: null, me: 'u-me', items: [] } }) as never,
  actOnTask: async (companyId, recordId, input) => {
    report(`${companyId} ${recordId} ${JSON.stringify(input)}`)
    return { success: true } as never
  },
})

const message: UIMessage = {
  id: 'm', role: 'assistant',
  parts: [
    { type: 'text', text: '中村さんに渡す案を出しました。' },
    { type: HAND_PROPOSAL_PART_TYPE, id: 'hand-proposal-1', data: card('1', SAME, 'assign', '担当を替える', 'assignee', '来週から担当してください', true) },
    { type: HAND_PROPOSAL_PART_TYPE, id: 'hand-proposal-2', data: card('2', MOVED, 'request_review', '終わったので見てもらう', 'reviewer', null, false) },
    { type: HAND_PROPOSAL_PART_TYPE, id: 'hand-proposal-3', data: card('3', UNREAD, 'set_reviewer', '確かめる人を決める', 'reviewer', null, false) },
  ] as UIMessage['parts'],
}

if (new URLSearchParams(location.search).get('theme') === 'dark') document.documentElement.classList.add('dark')

function Preview() {
  const [acts, setActs] = useState<string[]>([])
  report = line => setActs(p => [...p, line])
  return (
    <main className="min-h-screen bg-bg p-8 text-text">
      <p className="mb-4 text-caption text-text-muted">表示確認用の人工データ。本番の記録は変えません。</p>
      <section className="mx-auto max-w-xl"><AssistantMessageParts parts={message.parts} isStreaming={false} markdown /></section>
      <ul aria-label="受け取った操作">{acts.map((a, i) => <li key={i}>{a}</li>)}</ul>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
