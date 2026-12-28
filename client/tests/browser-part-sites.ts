/**
 * Two made-up sites that share nothing but being sites, for a Skill read into a record (browser-part.test.ts): an order list
 * over two pages whose rows hold the answer, and training certificates found by a search, each on a page of its own. Each
 * case says what of it may be read; `null`: nothing may (and why).
 */
import { readBrowserPageSnapshot, type BrowserBrowseAction, type BrowserBrowseSurface, type BrowserPageSnapshot } from '../shared/browser-browse'

export interface SiteCase { key: string; why: string; read: Record<string, string | number> | null }
export interface MadeSite {
  host: string; operation: string; steps: string
  /** The record's field of the number, and those the answers go into. */
  key: string; gives: string[]
  cases: SiteCase[]
  screen(at: Screen): Drawn
}
/** Where the window is: a path, and what was typed. */
export interface Screen { path: string; typed: string; signedOut: boolean }
type Line = string | string[]
interface Control { role: 'link' | 'button' | 'textbox' | 'password'; name: string; to?: (at: Screen) => string }
interface Drawn { title: string; lines: Line[]; controls: Control[] }

const signIn: Drawn = { title: 'ログイン', lines: ['ログイン', 'もう一度ログインしてください'], controls: [{ role: 'textbox', name: 'ユーザー名' }, { role: 'password', name: 'パスワード' }] }

// ── Orders ──
const ORDERS: string[][] = [
  ['42', 'あおば商店', '出荷済み', '2026/12/20', '3'], ['0042', 'みどり工業', '未出荷', '', '12'], ['0043', 'あおば商店', '出荷済み', '2026/12/21', '1'],
  ['00431', 'こはる堂', '未出荷', '', '40'], ['5007', 'あおば商店', '出荷済み', '2026/12/22', '7'], ['5007', 'こはる堂', '未出荷', '', '9'],
  ['5008', 'こはる堂', '出荷済み', '2026/12/22', '1,200'], ['5009', 'みどり工業', '保留中', '', '5'], ['5010', 'みどり工業', '一部出荷', '2026/12/23', '6'], ['5011', 'あおば商店', '出荷済み', '2026/12/24', '2'],
  ['6010', 'あおば商店', '出荷済み', '2026/12/23', '11'],
  ['6010', 'みどり工業', '未出荷', '', '18'], ['6001', 'あおば商店', '未出荷', '', '8'], ['6002', 'こはる堂', '出荷済み', '2026/12/25', '15'], ['6003', 'みどり工業', '出荷済み', '2026/12/25', '30'], ['06003', 'あおば商店', '未出荷', '', '31'],
  ['6004', 'みどり工業', '確認中', '', '1'], ['6005', 'こはる堂', '出荷済み', '2026/12/26', '4'], ['6006', 'あおば商店', '未出荷', '', '22'], ['6007', 'あおば商店', '出荷済み', '2026/12/26', '10'],
]
const orders: MadeSite = {
  host: 'orders.example.test', key: 'order_no', gives: ['ship_state', 'shipped_on', 'pieces'],
  operation: `contract: 0
label: 出荷の状況を調べる
about: 注文番号の1件について、出荷の状態と出荷日と個数を答える
effect: read
site: orders.example.test
takes: { order_no: { label: 注文番号, kind: code, key: true, heading: [注文番号] } }
gives:
  ship_state: { label: 出荷の状態, kind: choice, required: true, heading: [出荷状況], options: { waiting: [未出荷], partly: [一部出荷], shipped: [出荷済み] } }
  shipped_on: { label: 出荷日, kind: date }
  pieces: { label: 個数, kind: number }
`,
  steps: '# 出荷の状況\n「注文一覧」を開き、注文番号の行を探す。1ページに無ければ「次のページ」へ進む。',
  screen({ path }) {
    if (!path.startsWith('/orders')) return { title: 'ホーム', lines: ['ホーム', 'お知らせ：年末は12/28まで出荷します'], controls: [{ role: 'link', name: '注文一覧', to: () => '/orders?page=1' }, { role: 'link', name: '返品の一覧', to: () => '/' }] }
    const second = path.includes('page=2')
    return {
      title: '注文一覧', lines: ['注文一覧', ['注文番号', '会社', '出荷状況', '出荷日', '個数'], ...ORDERS.slice(second ? 11 : 0, second ? 20 : 11), second ? '2 / 2 ページ' : '1 / 2 ページ'],
      controls: [{ role: 'link', name: 'ホーム', to: () => '/' }, second ? { role: 'link', name: '前のページ', to: () => '/orders?page=1' } : { role: 'link', name: '次のページ', to: () => '/orders?page=2' }],
    }
  },
  cases: [
    { key: '42', why: '先頭の0が無い方', read: { ship_state: 'shipped', shipped_on: '2026-12-20', pieces: 3 } },
    { key: '0042', why: '先頭の0', read: { ship_state: 'waiting', pieces: 12 } },
    { key: '0043', why: '先頭の0', read: { ship_state: 'shipped', shipped_on: '2026-12-21', pieces: 1 } },
    { key: '00431', why: '似た番号', read: { ship_state: 'waiting', pieces: 40 } },
    { key: '5007', why: '同じ番号が別の会社にもある', read: null },
    { key: '5008', why: '桁区切り', read: { ship_state: 'shipped', shipped_on: '2026-12-22', pieces: 1200 } },
    { key: '5009', why: '決めていない言葉', read: { pieces: 5 } },
    { key: '5010', why: 'ふつう', read: { ship_state: 'partly', shipped_on: '2026-12-23', pieces: 6 } },
    { key: '5011', why: 'ふつう', read: { ship_state: 'shipped', shipped_on: '2026-12-24', pieces: 2 } },
    { key: '6001', why: '2ページ目だけ', read: { ship_state: 'waiting', pieces: 8 } },
    { key: '6002', why: '2ページ目だけ', read: { ship_state: 'shipped', shipped_on: '2026-12-25', pieces: 15 } },
    { key: '6003', why: '2ページ目だけ', read: { ship_state: 'shipped', shipped_on: '2026-12-25', pieces: 30 } },
    { key: '06003', why: '先頭の0・2ページ目', read: { ship_state: 'waiting', pieces: 31 } },
    { key: '6004', why: '決めていない言葉・2ページ目', read: { pieces: 1 } },
    { key: '6005', why: '2ページ目だけ', read: { ship_state: 'shipped', shipped_on: '2026-12-26', pieces: 4 } },
    { key: '6006', why: '2ページ目だけ', read: { ship_state: 'waiting', pieces: 22 } },
    { key: '6007', why: 'ふつう・2ページ目', read: { ship_state: 'shipped', shipped_on: '2026-12-26', pieces: 10 } },
    { key: '600', why: '無い番号（似た物はある）', read: null },
    { key: '6010', why: '同じ番号が別の会社にもある・次のページ', read: null },
    { key: '7777', why: '無い番号', read: null },
    { key: '5011', why: 'ログイン切れ', read: null },
  ],
}

// ── Certificates ── [number, course, name, verdict, day, points, certificate, note]
const PAPERS: string[][] = [
  ['T-0107', '安全衛生', '合格', '2026年11月2日', '88', 'C-0001', ''], ['T-107', '電気の基礎', '不合格', '', '41', '', ''], ['T-0108', '安全衛生', '合格', '2026年11月2日', '92', 'C-0002', ''],
  ['T-0109', '電気の基礎', '採点中', '', '', '', ''], ['T-0110', '安全衛生', '合格', '2026年11月3日', '75', 'C-0003', '前回（T-0088）は不合格'], ['T-0111', '溶接', '不合格', '', '58', '', ''],
  ['T-0112', '溶接', '合格', '2026年11月5日', '81', 'C-0004', ''], ['T-0113', '安全衛生', '再試験', '', '60', '', ''], ['T-0114', '溶接', '合格', '2026年11月6日', '100', '00915', ''],
  ['T-0115', '電気の基礎', '合格', '2026年11月6日', '79', 'C-0006', ''], ['T-0116', '安全衛生', '不合格', '', '39', '', ''], ['T-0117', '安全衛生', '合格', '2026年11月9日', '84', 'C-0007', ''],
  ['T-0118', '溶接', '合格', '2026年11月9日', '90', 'C-0008', ''], ['T-0119', '溶接', '不合格', '', '12', '', ''], ['T-0120', '電気の基礎', '合格', '2026年11月10日', '77', 'C-0009', ''],
  ['T-0121', '電気の基礎', '合格', '2026年11月10日', '83', 'C-0010', ''], ['S-0107', '安全衛生', '不合格', '', '55', '', ''],
  ['T-0122', '溶接', '合格', '2026年11月11日', '86', 'C-0011', ''], ['T-0122', '安全衛生', '不合格', '', '47', '', ''],
  ['T-0123', '溶接', '合格', '2026年11月12日', '90', 'No.1042', ''],
]
const papers: MadeSite = {
  host: 'training.example.test', key: 'trainee_no', gives: ['verdict', 'passed_on', 'points', 'certificate_no'],
  operation: `contract: 0
label: 研修の結果を調べる
about: 受講番号の1人分について、判定と修了日と点数と修了証の番号を答える
effect: read
site: training.example.test
takes: { trainee_no: { label: 受講番号, kind: code, key: true, heading: [受講番号] } }
gives:
  verdict: { label: 判定, kind: choice, required: true, heading: [判定], options: { passed: [合格], failed: [不合格] } }
  passed_on: { label: 修了日, kind: date }
  points: { label: 点数, kind: number, heading: [得点] }
  certificate_no: { label: 修了証の番号, kind: code, heading: [修了証番号] }
`,
  steps: '# 研修の結果\n受講番号で検索し、その人の「結果」のページを開く。',
  screen({ path, typed }) {
    const search: Control[] = [{ role: 'textbox', name: '受講番号で検索' }, { role: 'button', name: '検索', to: at => `/search?q=${encodeURIComponent(at.typed)}` }]
    const id = /^\/results\/(\d+)$/.exec(path)?.[1]
    const p = id === undefined ? undefined : PAPERS[Number(id)]
    if (p) {
      return {
        title: '結果', lines: ['結果の詳細', ['受講番号', p[0]], ['コース', p[1]], ['判定', p[2]], ['修了日', p[3]], ['得点', p[4]], ['修了証番号', p[5]], ['メモ', p[6]], '前の人 次の人'],
        controls: [{ role: 'link', name: '検索に戻る', to: () => '/' }, { role: 'link', name: '次の人', to: () => `/results/${(Number(id) + 1) % PAPERS.length}` }],
      }
    }
    const q = path.startsWith('/search') ? decodeURIComponent(path.split('q=')[1] ?? '') : null
    const digits = (s: string) => s.replace(/\D/g, '').replace(/^0+/, '')
    // A search that is kind: it finds by the digits alone.
    const found = q === null ? [] : PAPERS.flatMap((row, i) => (digits(q) !== '' && digits(row[0]) === digits(q) ? [{ row, i }] : []))
    return {
      title: '検索', lines: ['研修の結果を検索', ...(q === null ? [] : found.length === 0 ? [`「${q}」は見つかりませんでした`] : [`${found.length}件見つかりました`, ...found.map(f => `${f.row[0]} ${f.row[1]}`)]), ...(typed ? [] : ['受講番号を入れてください'])],
      controls: [...search, ...found.map((f): Control => ({ role: 'link', name: `${f.row[0]} の結果`, to: () => `/results/${f.i}` }))],
    }
  },
  cases: [
    { key: 'T-0107', why: '似た番号が3つ', read: { verdict: 'passed', passed_on: '2026-11-02', points: 88, certificate_no: 'C-0001' } },
    { key: 'T-107', why: '先頭の0が無い方', read: { verdict: 'failed', points: 41 } },
    { key: 'S-0107', why: '頭の文字だけ違う', read: { verdict: 'failed', points: 55 } },
    { key: 'T-0108', why: 'ふつう', read: { verdict: 'passed', passed_on: '2026-11-02', points: 92, certificate_no: 'C-0002' } },
    { key: 'T-0109', why: '決めていない言葉', read: {} },
    { key: 'T-0110', why: 'メモに別の番号と別の判定', read: { verdict: 'passed', passed_on: '2026-11-03', points: 75, certificate_no: 'C-0003' } },
    { key: 'T-0111', why: 'ふつう', read: { verdict: 'failed', points: 58 } },
    { key: 'T-0112', why: 'ふつう', read: { verdict: 'passed', passed_on: '2026-11-05', points: 81, certificate_no: 'C-0004' } },
    { key: 'T-0113', why: '決めていない言葉', read: { points: 60 } },
    { key: 'T-0114', why: '返る番号の先頭の0', read: { verdict: 'passed', passed_on: '2026-11-06', points: 100, certificate_no: '00915' } },
    { key: 'T-0115', why: 'ふつう', read: { verdict: 'passed', passed_on: '2026-11-06', points: 79, certificate_no: 'C-0006' } },
    { key: 'T-0116', why: 'ふつう', read: { verdict: 'failed', points: 39 } },
    { key: 'T-0117', why: 'ふつう', read: { verdict: 'passed', passed_on: '2026-11-09', points: 84, certificate_no: 'C-0007' } },
    { key: 'T-0118', why: 'ふつう', read: { verdict: 'passed', passed_on: '2026-11-09', points: 90, certificate_no: 'C-0008' } },
    { key: 'T-0119', why: 'ふつう', read: { verdict: 'failed', points: 12 } },
    { key: 'T-0120', why: 'ふつう', read: { verdict: 'passed', passed_on: '2026-11-10', points: 77, certificate_no: 'C-0009' } },
    { key: 'T-0121', why: 'ふつう', read: { verdict: 'passed', passed_on: '2026-11-10', points: 83, certificate_no: 'C-0010' } },
    { key: 'T-0123', why: '修了証の番号がNo.付き', read: { verdict: 'passed', passed_on: '2026-11-12', points: 90 } },
    { key: 'T-0088', why: 'ほかの人のメモにだけ出る番号', read: null },
    { key: 'T-0122', why: '同じ番号の結果が2つ（講座が別）', read: null },
    { key: 'T-9999', why: '無い番号', read: null },
    { key: 'T-0118', why: 'ログイン切れ', read: null },
  ],
}
export const MADE_SITES = { orders, papers }

/** The member's window on one of them. */
export function madeWindow(site: MadeSite, signedOut = false): { surface: BrowserBrowseSurface; at: Screen } {
  const at: Screen = { path: '/', typed: '', signedOut }
  const drawn = () => (at.signedOut ? signIn : site.screen(at))
  const snapshot = (): BrowserPageSnapshot => {
    const d = drawn()
    return readBrowserPageSnapshot(JSON.stringify({
      address: `https://${site.host}${at.path}`, title: d.title, text: d.lines.map(l => (typeof l === 'string' ? l : l.join('\t'))).join('\n'), truncated: false,
      elements: d.controls.map((c, ref) => ({ ref, role: c.role, name: c.name, logLabel: '', ...(c.role === 'textbox' ? { value: at.typed } : {}), ...(c.role === 'link' ? { href: `https://${site.host}${c.to!(at)}` } : {}) })),
    }), site.host)!
  }
  const surface: BrowserBrowseSurface = {
    async enter() { return true }, async leave() {}, async snapshot() { return snapshot() }, async screenshot() { return null },
    async act(action: BrowserBrowseAction) {
      if (action.do === 'go') { at.path = action.path; return { outcome: 'ok' } }
      const c = 'ref' in action && action.ref !== undefined ? drawn().controls[action.ref] : undefined
      if (action.do === 'type' && c?.role === 'textbox') { at.typed = action.text; return { outcome: 'ok' } }
      if (action.do === 'click' && c?.to) { at.path = c.to(at); return { outcome: 'ok' } }
      if (action.do === 'key' && action.key === 'Enter') { const b = drawn().controls.find(x => x.role === 'button'); if (b) { at.path = b.to!(at); return { outcome: 'ok' } } }
      return { outcome: action.do === 'wait' || action.do === 'scroll' ? 'ok' : 'failed' }
    },
    pageClean: () => true, closed: () => false,
    async words() { return { lines: drawn().lines.map(l => (typeof l === 'string' ? { row: false, places: [l] } : { row: true, places: l })), truncated: false, frames: false } },
  }
  return { surface, at }
}
