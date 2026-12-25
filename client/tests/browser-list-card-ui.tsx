/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the card of the rest of a list (src/features/browser-plans/components/BrowserListCard.tsx).
// `?at=live` | `live-login`: the card with main stood in for (BrowserListWork.tsx); `rest` (default) | `running` | `unknown` | `login` | `refusals` | `finished`; `?table=training`: another subject;
// `?seen=1`: the
// first row's result was the member's own word; `?theme=dark`. Every name is made up. What the member does lands in `window.__calls`.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import { BrowserListCard } from '../src/features/browser-plans/components/BrowserListCard'
import { BrowserListWork } from '../src/features/browser-plans/components/BrowserListWork'
import type { BrowserListAction, BrowserListView } from '../shared/browser-list-card'
import { NO_LIST_EDITS, type ListRowNow, type ListStop, type ListTable } from '../shared/browser-list'

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
const calls: string[] = []
;(window as unknown as { __calls: string[] }).__calls = calls

const A = ['あおば', 'みなと', 'さくら', 'ひかり', 'やまと', 'こだま', 'つばさ', 'みどり', 'はやて', 'いずみ']
const B = ['製作所', '物流', '印刷', '電機', '食品']
const suppliers = (): ListTable => {
  const rows = Array.from({ length: 50 }, (_, i) => [A[i % 10] + B[Math.floor(i / 10)], i % 7 === 0 && i > 0 ? '外注先' : '仕入先', i % 4 === 3 ? '翌々月末' : '月末締め翌月末', `${(600_000 + ((i * 370_000) % 1_900_000)).toLocaleString('ja-JP')}円`])
  rows[16][3] = ''
  rows[30][2] = ''
  rows[41][0] = rows[8][0]
  return { columns: ['会社名', '種類', '支払条件', '年間見込み'], rows }
}
const training = (): ListTable => {
  const rows = Array.from({ length: 24 }, (_, i) => [String(1001 + i), ['午前', '午後', '夕方'][i % 3], String(1 + (i % 3))])
  rows[9][0] = '1002'
  return { columns: ['社員番号', '時間帯', '人数'], rows }
}
const TRAINING = params.get('table') === 'training'
const table = TRAINING ? training() : suppliers()

const at = params.get('at') ?? 'rest'
const states: Record<number, ListRowNow> = { 0: { state: 'done' }, [TRAINING ? 1 : 7]: { state: 'done' } }
const ODD = [16, 30, 41]
if (at !== 'rest') for (let i = 0; i < (at === 'finished' ? table.rows.length : 22); i++) if (!ODD.includes(i)) states[i] = { state: 'done' }
if (at !== 'rest') states[12] = { state: 'refused', why: 'サイトの返事：同じ名前の取引先があります' }
if (params.get('seen') === '1') states[0] = { state: 'done', byPerson: true }
if (at === 'finished') states[20] = { state: 'done', unseen: true }
if (at === 'running') states[22] = { state: 'sending' }
if (at === 'unknown') states[22] = { state: 'unknown' }
if (at === 'refusals') { states[20] = { state: 'refused' }; states[21] = { state: 'refused' } }
const stop: ListStop | undefined = at === 'unknown' ? { kind: 'unknown', row: 22 } : at === 'login' ? { kind: 'login', row: 22 } : at === 'refusals' ? { kind: 'could-not', why: 'サイトに続けて断られました' } : undefined
const phase: BrowserListView['phase'] = at === 'rest' || at === 'running' || at === 'finished' ? at : 'stopped'

/** Main's half stood in for: the first row waits for its press, then the rest; a login stop goes on when the window comes back. */
let live: BrowserListView = {
  title: TRAINING ? '研修の席を予約する' : '取引先を登録する', siteLabel: 'daicho.example.test', verb: '入れる', table, edits: NO_LIST_EDITS, states: { 0: { state: 'sending' } }, phase: 'first', busy: false, file: { path: '取引先/一覧.csv', byAi: true }, leftOut: ['メモ'], respelled: [{ column: '年間見込み', from: '1,200', to: '1200' }],
  first: { row: 0, nth: 1, places: [...table.columns.map((c, i) => ({ column: c, name: c, value: table.rows[0][i] })), { column: null, name: 'status', value: 'open' }] },
}
if (at === 'live-login') live = { ...live, first: undefined, phase: 'stopped', stop: { kind: 'login', row: 22 }, states }
if (at === 'live-pausing') live = { ...live, first: undefined, phase: 'running', states: { ...states, 22: { state: 'sending' } } }
const port = {
  async getBrowserList() { return { ok: true as const, view: live } },
  async actBrowserList(_c: string, _id: string, a: BrowserListAction) {
    calls.push(JSON.stringify(a))
    if (a.do === 'first') live = { ...live, first: undefined, phase: 'rest', beside: [{ name: 'status', value: 'open' }, { name: 'title', column: '会社名' }], states: { 0: { state: 'done' }, 7: { state: 'done' } } }
    if (a.do === 'pause') {
      live = { ...live, phase: 'stopped', stop: { kind: 'person' } }
      setTimeout(() => { live = { ...live, stop: { kind: 'unknown', row: 22 }, states: { ...states, 22: { state: 'unknown' } } } }, 300)
    }
    if (a.do === 'edit') live = { ...live, edits: a.edits }
    if (a.do === 'press') live = { ...live, phase: 'running' }
    if (a.do === 'go-on') live = { ...live, phase: 'running', stop: undefined }
    return { ok: true as const, view: live }
  },
}

function Preview() {
  if (at.startsWith('live')) return <main className="min-h-screen bg-bg p-6"><div className="mx-auto max-w-3xl"><BrowserListWork companyId="co-1" cardId={`bq_${'0'.repeat(32)}`} port={port} /></div></main>
  return <Rest />
}
function Rest() {
  const [edits, setEdits] = useState(NO_LIST_EDITS)
  return (
    <main className="min-h-screen bg-bg p-6">
      <div className="mx-auto max-w-3xl">
        <BrowserListCard title={TRAINING ? '研修の席を予約する' : '取引先を登録する'} siteLabel={TRAINING ? '研修の予約サイト' : '取引先の登録サイト'} verb={TRAINING ? '予約する' : '登録する'}
          table={table} edits={edits} states={states} phase={phase} stop={stop} onEdits={setEdits} onFirst={() => calls.push('first')}
          onPress={() => calls.push(`press ${JSON.stringify(edits)}`)} onCancel={() => calls.push('cancel')} onPause={() => calls.push('pause')}
          onAnswer={(row, was) => calls.push(`answer ${row} ${was}`)} onOpenSite={() => calls.push('open')} onGoOn={() => calls.push('go on')} />
      </div>
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<Preview />)
