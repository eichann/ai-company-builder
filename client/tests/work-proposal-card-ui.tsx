/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the 「任せる案」 card (client/shared/work-proposals.ts) over a small fake server: works by card id, made by
// `createWork`. `?case=`: `can` (the cloud starts it), `this-pc` (needs this PC), `kept` (the card already made a work kept for
// the PC only), `lost-*` (the press's answer never comes: `lost-made` the server made the work, `lost-seen` the same and it answers
// again at once, `lost-late` the press is still on its way: a lookup finds none yet, `slow` the first lookup's answer comes only by the button,
// after the member stopped the work, `lost-none` the press never reached it, `lost-dead` it never answers again). Every call is listed, so the spec checks what a press sent. Fictional data only.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { useAppStore } from '../src/stores/appStore'
import { WORK_PROPOSAL_PART_TYPE, WORKS_NOT_READ_TEXT, WORKS_OFFLINE_TEXT, type WorkBrief, type WorkProposalCardRef, type WorkStartResult } from '../shared/work-proposals'
import { workLine, workStart, type WorkKind, type WorkRunPlace } from '../../shared/core/works'
import { installElectronAPI } from './ui/fixtures/electron-api'

useAppStore.setState({ currentCompany: { id: 'co-preview', name: 'プレビュー株式会社', rootPath: '/preview', departments: [], createdAt: new Date() } })

const CASE = new URLSearchParams(location.search).get('case') ?? 'can'
const card: WorkProposalCardRef = {
  id: 'card-1', companyId: 'co-preview', conversationId: 'conv-preview', title: '競合30社の比較表', goal: '競合30社の料金を調べて比較表にする', inputs: ['営業部'],
  doneWhen: '30社の比較表がある', due: null, checker: null, place: 'auto', kind: CASE === 'this-pc' ? 'this_pc' : 'company', at: '2026-12-21T01:00:00.000Z',
}
const brief = (state: 'waiting' | 'stopped', place: WorkRunPlace, version: number): WorkBrief => {
  const kept = state === 'waiting' && place === 'pc'
  return {
    id: `wk_${'a'.repeat(32)}`, state, version, can: { stop: state === 'waiting', toCloud: kept },
    line: workLine({ state, place, kind: 'company', runner: null, progress: null, cloud: kept ? 'PC_ONLY' : null, readerChecks: false, toCloud: kept }),
  }
}
let made: WorkBrief | null = CASE === 'kept' ? brief('waiting', 'pc', 1) : null

const LOST = { success: false as const, offline: true, code: null, error: WORKS_OFFLINE_TEXT }
/** The server cannot be reached: from the lost answer on (`lost-seen`: only that one). */
let down = false

let report: (line: string) => void = () => {}
const lookup = (kind: string, ref: string): WorkStartResult => down || ref !== card.id ? { success: false, error: WORKS_NOT_READ_TEXT } : ({ success: true, ...workStart({ kind: kind as WorkKind, offered: true, connected: true, stopped: false }), work: CASE === 'lost-late' ? null : made })
let answerFirst: () => void = () => {}
let first = CASE === 'slow' ? new Promise<void>(r => { answerFirst = r }) : null
if (CASE === 'slow') made = brief('waiting', 'cloud', 1)
installElectronAPI({
  getWorkStart: async (_companyId, kind, ref) => {
    const then = made
    await first
    first = null
    return CASE === 'slow' ? { success: true, places: ['cloud'], text: '', work: then } : lookup(kind, ref)
  },
  createWork: async (_companyId, input) => {
    report(`任せる ${(input as { place: string }).place}`)
    if (CASE !== 'lost-none') made ??= brief('waiting', 'cloud', 1)
    if (CASE.startsWith('lost')) {
      down = CASE !== 'lost-seen' && CASE !== 'lost-late'
      return LOST
    }
    return { success: true, work: made! }
  },
  withdrawWork: async (_companyId, input) => {
    report(`やめたい ${(input as { ref: string }).ref}`)
    return CASE === 'lost-dead' ? { success: false } : { success: true, work: made }
  },
  actOnWork: async (_companyId, workId, act, version) => {
    if (workId !== made?.id) return LOST
    report(`${act} ${version}`)
    made = act === 'stop' ? brief('stopped', 'cloud', version + 1) : brief('waiting', 'cloud', version + 1)
    return { success: true, work: made }
  },
})

const parts = [{ type: 'text', text: '任せる案を出しました。' }, { type: WORK_PROPOSAL_PART_TYPE, id: 'work-proposal-1', data: card }] as UIMessage['parts']

function Preview() {
  const [acts, setActs] = useState<string[]>([])
  const [opened, setOpened] = useState(0)
  report = line => setActs(p => [...p, line])
  return (
    <main className="min-h-screen bg-bg p-8 text-text">
      <p className="mb-4 text-caption text-text-muted">表示確認用の人工データ。本番の記録は変えません。</p>
      <button type="button" onClick={() => setOpened(n => n + 1)}>開き直す</button>
      <button type="button" onClick={() => answerFirst()}>遅い答えを届ける</button>
      <section key={opened} className="mx-auto max-w-xl"><AssistantMessageParts parts={parts} isStreaming={false} markdown /></section>
      <ul aria-label="受け取った操作">{acts.map((a, i) => <li key={i}>{a}</li>)}</ul>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
