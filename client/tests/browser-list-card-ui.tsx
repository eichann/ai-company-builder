/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for the card of the rest of a list (src/features/browser-plans/components/BrowserListCard.tsx).
// `?at=live` | `live-login`: the card with main stood in for (BrowserListWork.tsx); `rest` (default) | `running` | `unknown` | `login` | `refusals` | `finished`; `?table=training`: another subject;
// `?seen=1`: the
// first row's result was the member's own word; `many=1` | `foreign=all` | `foreign=changed` | `foreign=by-ai` (given by hand, made by an AI) | `foreign=none` (given by hand): rows that are not the member's own; `ended=1`: a newer list took over; `?theme=dark`. Every name is made up. What the member does lands in `window.__calls`.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/i18n'
import '../src/index.css'
import { BrowserListCard } from '../src/features/browser-plans/components/BrowserListCard'
import { BrowserListWork } from '../src/features/browser-plans/components/BrowserListWork'
import { BROWSER_LIST_TOOL_WORDS, type BrowserListAction, type BrowserListView } from '../shared/browser-list-card'
import { LIST_WORDS, NO_LIST_EDITS, type ListRowNow, type ListStop, type ListTable } from '../shared/browser-list'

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
/** Writes a person sends, marked by the company for a list: laptops lent to fifty people, and twelve payments. */
const loans = (): ListTable => ({
  columns: ['借りる人', '機種', '貸出日', '返却予定日'],
  rows: Array.from({ length: 50 }, (_, i) => [`${['見本', '例田', '仮野', '試川', '練木'][i % 5]} ${['一郎', '花子', '次郎', '三葉', '四季', '五月', '六花', '七海', '八重', '九美'][Math.floor(i / 5)]}`, i % 3 === 2 ? 'ノートPC 15型' : 'ノートPC 13型', '2027/02/01', i === 33 ? '' : '2027/03/31']),
})
const payments = (): ListTable => ({
  columns: ['支払先', '内容', '金額', '支払日'],
  rows: ['見本印刷', '例文具', '仮デザイン', '試験清掃', '練習運送', 'サンプル電気', '見本通信', '例示警備', '仮会場', '試作工房', '練習翻訳', 'サンプル保守']
    .map((name, i) => [name, ['社内報の印刷', '文房具', 'ポスターの制作', '床の清掃', '荷物の配送', '電球の交換', '回線の利用料', '受付の警備', '会場の利用料', '見本の制作', '資料の翻訳', 'コピー機の保守'][i], `${(i === 8 ? 1_280_000 : 24_000 + i * 3_500).toLocaleString('ja-JP')}円`, '2027/01/29']),
})
/** Ten rows more that are not in the member's request, one of them changed since they gave the table. */
const MANY = params.get('many') === '1'
const DEMOS = {
  loans: { table: loans(), title: 'ノートPCの貸出を申請する', site: '備品の貸出サイト', verb: '申請する', file: '総務/貸出の一覧.csv', person: MANY ? { foreign: [10, 11, 12, 13, 14, 15, 16, 17, 18, 19], firsts: [0, 2], money: [] } : { foreign: [], firsts: [0, 2], money: [] }, firsts: [0, 2], beside: [{ name: '申請の種類', value: '貸出' }] },
  payments: { table: payments(), title: '支払いを依頼する', site: '支払いの依頼サイト', verb: '依頼する', file: '経理/1月の支払い.csv', person: { foreign: [10], firsts: [0, 1], money: [2] }, firsts: [0, 1], beside: [{ name: '通貨', value: '円' }] },
} as const
const demo = DEMOS[params.get('table') as keyof typeof DEMOS] as (typeof DEMOS)[keyof typeof DEMOS] | undefined
const table: ListTable = demo?.table ?? (TRAINING ? training() : suppliers())

const at = params.get('at') ?? 'rest'
const states: Record<number, ListRowNow> = { 0: { state: 'done' }, [TRAINING ? 1 : 7]: { state: 'done' } }
const ODD = [16, 30, 41]
if (at !== 'rest' && at !== 'before') for (let i = 0; i < (at === 'finished' ? table.rows.length : 22); i++) if (!ODD.includes(i)) states[i] = { state: 'done' }
if (at !== 'rest' && at !== 'before') states[12] = { state: 'refused', why: 'サイトの返事：同じ名前の取引先があります' }
if (params.get('seen') === '1') states[0] = { state: 'done', byPerson: true }
if (at === 'finished') states[20] = { state: 'done', unseen: true }
// `page=1`: the rows from the fifth on were seen on the site's own list, which shows no amount; `checking=1`: it is being looked at; `alike=1`: the unseen row had its like there before.
if (params.get('alike') === '1') states[20] = { state: 'done', unseen: true, alike: true }
if (params.get('page') === '1') for (const i of Object.keys(states).map(Number)) if (i >= 4 && states[i].state === 'done' && !states[i].unseen) states[i] = { state: 'done', page: { saw: table.columns.slice(0, 2), not: table.columns.slice(2) } as never }
if (at === 'running') states[22] = { state: 'sending' }
if (at === 'unknown') states[22] = { state: 'unknown' }
if (at === 'refusals') { states[20] = { state: 'refused' }; states[21] = { state: 'refused' } }
const stop: ListStop | undefined = at === 'unknown' ? { kind: 'unknown', row: 22 } : at === 'login' ? { kind: 'login', row: 22 } : at === 'refusals' ? { kind: 'could-not', why: 'サイトに続けて断られました' } : at === 'other-account' ? { kind: 'could-not', why: BROWSER_LIST_TOOL_WORDS.otherAccount, account: true } : at === 'account-unread' ? { kind: 'could-not', why: BROWSER_LIST_TOOL_WORDS.accountUnread, openSite: true } : undefined
if (demo) {
  for (const k of Object.keys(states)) delete states[Number(k)]
  if (at === 'first') states[demo.firsts[0]] = { state: 'sending' }
  else for (const i of at === 'finished' && params.get('ended') !== '1' ? table.rows.keys() : demo.firsts) states[i] = { state: 'done' }
}
const DEMO: Partial<Parameters<typeof BrowserListCard>[0]> = demo ? {
  person: ['by-ai', 'none'].includes(params.get('foreign') ?? '') ? { ...demo.person, foreign: [], copied: true as const, ...(params.get('foreign') === 'by-ai' ? { byAi: true as const } : {}) } : params.get('foreign') === 'all' ? { ...demo.person, foreign: [...table.rows.keys()] } : params.get('foreign') === 'changed' ? { ...demo.person, copied: true, foreign: [5], changed: { 5: { column: table.columns[2], from: '4,150円', to: table.rows[5][2] } } } : demo.person,
  ...(params.get('ended') === '1' ? { ended: true as const } : {}), file: { path: demo.file, byAi: false }, onOpenFile: () => calls.push('open file'), beside: at === 'first' ? [] : [...demo.beside],
  ...(at === 'first' ? { first: { row: demo.firsts[0], nth: 1, places: [...table.columns.map((c, i) => ({ column: c, name: c === '貸出日' ? '利用開始日' : c, value: table.rows[demo.firsts[0]][i] })), ...demo.beside.map(b => ({ column: null, name: b.name, value: b.value }))] } } : {}),
} : {}
// A day later, one more row: the fifty of yesterday stay out.
if (at === 'before') for (let i = 0; i < table.rows.length; i++) if (!states[i]) states[i] = { state: 'todo', before: true, why: LIST_WORDS.sentBefore }
// Two rows (`there=many`: all but the odd ones) the site has already, seen before the first went in; `look=not-seen` | `looking` | `part` | `anew` (looked at again, at the press); `changed=1`: two rows put right since, one of them there; `there=in`: both of them sent since.
const THERE = params.get('there')
if (THERE) for (const i of THERE === 'many' ? table.rows.keys() : [3, 5]) if (!states[i]) states[i] = { state: THERE === 'in' ? 'done' : 'todo', there: { line: `${i + 101} | ${table.rows[i].join(' | ')}` } }
const LOOK = params.get('look') ?? (THERE ? 'seen' : null)
const look: BrowserListView['look'] = LOOK === null ? undefined : LOOK === 'anew' ? { state: 'looking' } : LOOK === 'looking' || LOOK === 'not-seen' ? { state: LOOK } : { state: 'seen', at: '2026-12-27T01:05:00.000Z', pages: 2, all: LOOK !== 'part', upTo: LOOK === 'part' ? '60件中40件まで' : '60件中60件まで', changed: params.has('changed') ? { 1: ['x'], 3: ['x'] } : {} }
if (LOOK === 'looking') for (const k of Object.keys(states)) delete states[Number(k)]
const phase: BrowserListView['phase'] = LOOK === 'looking' ? 'first' : at === 'first' ? 'first' : at === 'before' ? 'finished' : at === 'rest' || at === 'running' || at === 'finished' ? at : 'stopped'

/** Main's half stood in for: the first row waits for its press, then the rest; a login stop goes on when the window comes back. */
let live: BrowserListView = {
  title: TRAINING ? '研修の席を予約する' : '取引先を登録する', siteLabel: 'daicho.example.test', verb: '入れる', table, edits: NO_LIST_EDITS, states: { 0: { state: 'sending' } }, phase: 'first', busy: false, file: { path: '取引先/一覧.csv', byAi: true }, leftOut: ['メモ'], respelled: [{ column: '年間見込み', from: '1,200', to: '1200' }], ...(params.get('chosen') === '1' ? { chosen: [{ column: '種類', from: '仕入', to: '仕入先' }, { column: '種類', from: '外注', to: '外注先' }] } : params.get('chosen') === 'many' ? { chosen: Array.from({ length: 40 }, (_, i) => ({ column: '種類', from: `区分${i + 1}`, to: `取引区分 ${i + 1}` })) } : {}),
  first: { row: 0, nth: 1, places: [...table.columns.map((c, i) => ({ column: c, name: c, value: table.rows[0][i] })), { column: null, name: 'status', value: 'open' }] },
}
if (at.startsWith('live-login')) live = { ...live, first: undefined, phase: 'stopped', stop: { kind: 'login', row: 22 }, ...(at === 'live-login' ? { accountUnchecked: true as const } : {}), states }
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
    if (a.do === 'go-on') live = { ...live, phase: 'running', stop: undefined, accountUnchecked: undefined }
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
        <BrowserListCard title={demo?.title ?? (TRAINING ? '研修の席を予約する' : '取引先を登録する')} siteLabel={demo?.site ?? (TRAINING ? '研修の予約サイト' : '取引先の登録サイト')} verb={demo?.verb ?? (TRAINING ? '予約する' : '登録する')}
          table={table} edits={edits} states={states} phase={phase} stop={stop} look={look} {...(params.get('checking') === '1' ? { checking: true as const } : {})} {...DEMO} {...(params.get('for') === '1' ? { about: { line: 'この作業は「架空商事の申し込み」のためです。' } } : {})} onEdits={setEdits} onFirst={() => calls.push('first')} onSkip={() => calls.push('skip')} onTakeBefore={() => calls.push('take before')}
          onPress={() => calls.push(`press ${JSON.stringify(edits)}`)} onCancel={() => calls.push('cancel')} onPause={() => calls.push('pause')}
          onAnswer={(row, was) => calls.push(`answer ${row} ${was}`)} onOpenSite={() => calls.push('open')} onGoOn={() => calls.push('go on')} />
      </div>
    </main>
  )
}
createRoot(document.getElementById('root')!).render(<Preview />)
