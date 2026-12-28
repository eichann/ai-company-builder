/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the 「予定の案」 card (client/shared/calendar-entry.ts) over a small fake calendar (event by card id).
// `?case=`: `ready`, `overlap`, `consent` (no write permission until the consent), `lost` (the first press's answer never
// comes, the event made), `guests` (someone was invited on the calendar: not deleted), `changed` (already there, moved on the calendar since), `old` (a server without the route). Every write is listed. Fictional data only.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { useAppStore } from '../src/stores/appStore'
import { CALENDAR_ENTRY_PART_TYPE, type CalendarEntryCardRef } from '../shared/calendar-entry'
import { installElectronAPI } from './ui/fixtures/electron-api'

useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })

const CASE = new URLSearchParams(location.search).get('case') ?? 'ready'
const card: CalendarEntryCardRef = {
  id: '11111111-2222-4333-8444-555555555555', companyId: 'co-preview', title: '見積もりの打ち合わせ', date: '2026-12-23',
  start: '14:00', end: '15:00', location: '会議室A', memo: '持ち物：資料2部',
}

let there = false
let allowed = CASE !== 'consent'
let presses = 0
let report: (line: string) => void = () => {}
installElectronAPI({
  checkCalendarEntry: async () => CASE === 'old' ? { success: false, offline: false, status: 404 }
    : { success: true, data: { state: CASE === 'changed' ? 'changed' : there ? 'added' : allowed ? 'ready' : 'not-allowed', overlap: there || !allowed ? null : CASE === 'overlap' } },
  putCalendarEntry: async (_companyId, _id, entry) => {
    report(`入れる ${entry.date} ${entry.start}-${entry.end} ${entry.title}`)
    there = true
    return CASE === 'lost' && ++presses === 1 ? { success: false, offline: true, status: null } : { success: true, data: { outcome: 'added' } }
  },
  removeCalendarEntry: async () => { report('取り消す'); if (CASE === 'guests') return { success: true, data: { outcome: 'has-guests' } }; there = false; return { success: true, data: { outcome: 'removed' } } },
  connectGoogle: async (_companyId, features) => { report(`許可 ${features.join(',')}`); allowed = true; return { success: true } as never },
})

const parts = [{ type: 'text', text: '予定の案を出しました。' }, { type: CALENDAR_ENTRY_PART_TYPE, id: `calendar-entry-${card.id}`, data: card }] as UIMessage['parts']

function Preview() {
  const [acts, setActs] = useState<string[]>([])
  const [opened, setOpened] = useState(0)
  report = line => setActs(p => [...p, line])
  return (
    <main className="min-h-screen bg-bg p-8 text-text">
      <p className="mb-4 text-caption text-text-muted">表示確認用の人工データ。本物の予定表は変えません。</p>
      <button type="button" onClick={() => setOpened(n => n + 1)}>開き直す</button>
      <section key={opened} className="mx-auto max-w-xl"><AssistantMessageParts parts={parts} isStreaming={false} markdown /></section>
      <ul aria-label="受け取った操作">{acts.map((a, i) => <li key={i}>{a}</li>)}</ul>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
