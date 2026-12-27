/* eslint-disable react-refresh/only-export-components -- standalone preview page entry, never hot-reloaded as a module */
// Preview page for 「ブラウザ操作」's inspection card (client/src/features/browser-plans/components/BrowserInspectionCard.tsx):
// a reply holding a `data-browser-inspection` reference; the card reads main's in-memory card through the fake preload API.
// `?state=all_ok` (default) | `ng` (a ✗ with its fields) | `not_read` (a row 「読み取れませんでした」, a check unreadable) |
// `gone` (main has no card: the app was restarted) | `other-window` (a consultation's own window); `?theme=dark`.
// `?manual=1`: the user manual's story — a made-up 配信ツール and 検証A社's seminar routes (no real site or service is
// named; shoot it later from client/tests/manual/scenes.ts). Fictional data only.
// `?aside=1`: something said under ［くわしく］ alone.
// `?frame=1`: a write run's card (`bf_…`, step ⑤b): the plan with the key values read and ［任せる］／［やめる］; after
// ［任せる］ main's card moves on by itself (running, then the after-read card), read again by the card's polling.
// `?press=1` (with `frame=1`): a running write run's card waiting for the person's ［申請する］ (`confirm: person`): the
// rows as sent, an AI-entered one marked; the press goes straight to main (`window.__calls`), then the card has no press.
import { createRoot } from 'react-dom/client'
import type { UIMessage } from 'ai'
import '../src/i18n'
import '../src/index.css'
import { AssistantMessageParts } from '../src/features/chat/components/MessageParts'
import { BROWSER_INSPECTION_CARD_WORDS, BROWSER_INSPECTION_PART_TYPE, type BrowserInspectionRef, type BrowserInspectionView } from '../shared/browser-inspection'
import type { BrowserWriteView } from '../shared/browser-line-writes'
import type { BrowserCard, BrowserCardValue } from '../../shared/core/browser-card'
import { framesUnreadOnCard } from '../shared/browser-browse'
import { installElectronAPI } from './ui/fixtures/electron-api'
import { CardWaitContext, type CardWait } from '../src/features/chat/cardWait'
import { ReviewActionsContext, type ReviewActions } from '../src/features/chat/review-context'
import { BROWSER_WORK_CARD_WORDS, workCardButtons, workPlanAddresses, workPlanSentences, workPreviewStoppedCard, workResultCard } from '../shared/browser-frame-writes'
import { browseCard } from '../shared/browser-browse'
import { createSeenPlaces, shownTargets, TARGET_WORDS } from '../shared/browser-plan-targets'
import { BROWSER_STOP_WORDS, type BrowserOperatorTrail, type BrowserStopNext } from '../shared/browser-operator-trail'

const params = new URLSearchParams(location.search)
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark')
const FRAME = params.get('frame') === '1'
const PLAN = FRAME ? `bf_${'4c'.repeat(16)}` : `bl_${'4c'.repeat(16)}`
const state = params.get('state') ?? 'all_ok'
const MANUAL = params.get('manual') === '1'
const read = (text: string): BrowserCardValue => ({ status: 'read', text })
const unreadable: BrowserCardValue = { status: 'unreadable' }

const NAME = MANUAL ? '12月 説明会の申し込み（12/3回）' : '見本セミナー 第2回の申し込み'
const SOURCE = MANUAL ? '11月 説明会の申し込み（11/26回）' : '見本セミナー 第1回の申し込み'
const rowUnread = state === 'not_read'

const card: BrowserCard = {
  title: '流入経路を点検する',
  state: state === 'ng' ? 'ng' : state === 'not_read' ? 'not_read' : 'all_ok',
  headline: state === 'ng' ? '確かめで違いが見つかりました（✗ の行を見てください）。'
    : state === 'not_read' ? '読み取れなかったものがあります。読み取れなかった行は、サイトで確かめてください。' : '点検した項目は、すべて確かめられました。',
  ...(params.get('aside') === '1' ? { asides: [framesUnreadOnCard(2)] } : {}),
  account: { label: 'LINE アカウント', value: read(MANUAL ? '検証A社 公式' : '9001001') },
  sections: [
    { heading: '点検する流入経路', rows: [{ label: '名前', value: read(NAME) }, { label: '受付の終わりの日', value: read('2026-12-03') }, { label: '受付の終わりの時刻', value: read('17:00') }] },
    { heading: '点検する流入経路（一覧の行）', rows: [
      { label: '友だち追加の URL', value: rowUnread ? unreadable : read('https://example.invalid/follow/preview-2') },
      { label: 'QR コードの URL', value: rowUnread ? unreadable : read('https://example.invalid/qr/preview-2') },
    ] },
    { heading: '点検する流入経路のアクション', rows: [{ label: 'つけるタグ', value: read('3002') }, { label: '送るテンプレート', value: read('4001') }, { label: '止めるリマインダ（番号_止め方）', value: read('なし') }] },
    { heading: '複製元の流入経路', rows: [{ label: '名前', value: read(SOURCE) }, { label: '受付の終わりの日', value: read('2026-11-26') }, { label: '受付の終わりの時刻', value: read('17:00') }] },
    { heading: '複製元のアクション', rows: [{ label: 'つけるタグ', value: read(state === 'ng' ? '3002' : '3001') }] },
  ],
  checks: [
    { label: 'すべて同じアカウントで読みました', mark: 'ok', fields: [] },
    { label: '「点検する流入経路」は「複製元の流入経路」と、名前・受付の終わりの日・受付の終わりの時刻・アクションのほかは同じ', mark: 'ok', fields: [] },
    { label: '「点検する流入経路」のアクションは、「複製元の流入経路」と違う', mark: 'ok', fields: [] },
    { label: '「点検する流入経路のアクション」のつけるタグは、「複製元のアクション」と違う', mark: state === 'ng' ? 'ng' : 'ok', fields: state === 'ng' ? ['つけるタグ'] : [] },
    { label: '「点検する流入経路のアクション」は「複製元のアクション」と、アクションの名前・つけるタグのほかは同じ', mark: state === 'not_read' ? 'unreadable' : 'ok', fields: [] },
  ],
  notes: ['アクションは、ほかの流入経路と共有されていることがあります。同じアクションを指す流入経路は、どれも同じ動きをします。'],
}
// `?reading=1` | `unsure` | `unread` | `open` (asked without answers; two pages looked at) | `frames` (the same, and a page had a frame the AI could not read): what an AI understood of a site's page, with the page's lines and its picture.
const FRAMES = params.get('reading') === 'frames'
const READING = FRAMES ? 'open' : params.get('reading')
function pictured(title: string, rows: string[][]): string {
  const c = document.createElement('canvas')
  c.width = 1100; c.height = 700
  const g = c.getContext('2d')!
  const say = (text: string, x: number, y: number, font = '22px sans-serif', colour = '#223') => { g.font = font; g.fillStyle = colour; g.fillText(text, x, y) }
  g.fillStyle = '#fff'; g.fillRect(0, 0, 1100, 700)
  g.fillStyle = '#1f4e79'; g.fillRect(0, 0, 1100, 64)
  say('みほん備品 — ご注文の状況', 32, 42, 'bold 26px sans-serif', '#fff')
  say(title, 32, 128, 'bold 24px sans-serif')
  for (const [i, row] of rows.entries()) {
    g.strokeStyle = '#ccd'; g.strokeRect(32, 160 + i * 64, 1036, 64)
    row.forEach((t, n) => say(t, 56 + n * 380, 200 + i * 64))
  }
  return c.toDataURL('image/jpeg', 0.8).split(',')[1]
}
const SO_FAR = '注文の履歴に、会議用の机の注文が2件ありました。12月18日の2台はお届け済み、12月24日の1台は準備中です。'
const OPEN = '注文は、11月が3件、12月が5件でした。'
const readingView = (): BrowserInspectionView => ({
  card: browseCard({
    host: 'orders.example.test', items: READING === 'unread' ? ['お届け先'] : [], unread: READING === 'unread' ? [1] : [], reading: true, ...(FRAMES ? { framesUnread: 1 } : {}),
    outcome: { kind: 'done', result: READING === 'open' ? OPEN : READING === 'unsure' ? SO_FAR : '会議用の机は2台の注文。1台目は12月24日にお届け済み、2台目は破損で送り直し中。' },
  }),
  readAt: new Date().toISOString(), siteLabel: 'orders.example.test',
  trail: [{ phase: 'browse', steps: [{ action: 'click', page: '/orders', label: '注文の状況を見る', reason: '注文のページを開くため' }], more: 0, end: { kind: 'done', reason: null }, notes: null }],
  reading: READING === 'open'
    ? { says: '12月の注文は5件です。11月の件数は、この画面には書いてありません。', answer: null, asked: false, soFar: OPEN, grounds: ['12月のご注文 | 5件'], partOnly: false, screen: { mediaType: 'image/jpeg', base64: pictured('ご注文の履歴 12月', [['12月のご注文', '5件']]) } }
    : READING === 'unsure'
    ? { says: '会議用の机の注文が2件あり、どちらの事か決められません。', answer: null, asked: true, soFar: SO_FAR, grounds: ['12月18日 会議用の机 2台 | お届け済み', '12月24日 会議用の机 1台 | 準備中'], partOnly: true, screen: { mediaType: 'image/jpeg', base64: pictured('ご注文の履歴', [['12月18日 会議用の机 2台', 'お届け済み'], ['12月24日 会議用の机 1台', '準備中']]) } }
    : { says: '1台は届いていて、もう1台は破損で送り直し中です。', answer: '一部だけ届いた', asked: true, grounds: ['1台目 | お届け済み | 12月24日', '2台目 | 破損のため送り直し中 | 12月29日 予定'], partOnly: false, screen: { mediaType: 'image/jpeg', base64: pictured('ご注文 会議用の机（2台）', [['1台目', 'お届け済み', '12月24日'], ['2台目', '破損のため送り直し中', '12月29日 予定']]) } },
})
const view: BrowserInspectionView = READING ? readingView() : { card, readAt: new Date().toISOString(), siteLabel: MANUAL ? '配信ツール' : 'Lステップ' }

// A write run's card: ready (the plan) → after ［任せる］ running → on the next read finished with the after-read card.
const HASH = `sha256:${'a'.repeat(64)}`
let frameStep: 'ready' | 'running' | 'finished' | 'cancelled' = 'ready'
const afterCard: BrowserCard = {
  title: 'AI がサイトで書いたこと', state: 'ng', headline: '済みました。読み直した結果を確かめてください。',
  sections: [
    { heading: '書いたこと', rows: [{ label: '1. POST /coupons', value: read('サイトが成功を返しました（機械で確かめた）') }] },
    { heading: '読み直し：/coupons/{created}', rows: [
      { label: 'title', before: read('なし（この作業で作ったもの）'), after: read('冬のクーポン'), compared: read('冬のクーポン'), by: 'machine', mark: 'ok' },
      { label: 'id', before: read('なし（この作業で作ったもの）'), after: read('4242'), by: 'none' },
      { label: '', value: read(BROWSER_WORK_CARD_WORDS.notShown(['memo'])) },
    ] },
    { heading: 'ブラウザ操作の係の AI が確かめたこと（係の AI の判断です。機械で確かめた値ではありません）', rows: [
      { label: '名前', before: read('秋のクーポン'), after: read('冬のクーポン'), compared: read('秋のクーポン'), by: 'ai', mark: 'ng' },
    ] },
  ],
  checks: [{ label: '「前の回」と違う項目があります。意図した変更か確かめてください。', mark: 'ng', fields: ['名前'] }],
  notes: [],
}
// `?rows=6` | `30` | `long` | `file` (with `press=1`): how the card holds many rows, a long text and an attached file; `odd`: a given value left out, one in another's field.
const ROWS = params.get('rows')
type PressRow = NonNullable<BrowserWriteView['press']>['items'][number]
function pressRows(kind: string): PressRow[] {
  const six: PressRow[] = [
    { label: '金額（税込・円）', value: '88,000 円', byAi: true, money: true, sent: '88000' }, { label: '申請の種類', value: '契約・発注', byAi: true }, { label: '件名', value: '社内報の印刷 500部', byAi: true },
    { label: '取引先', value: '株式会社みほん食品', byAi: true }, { label: 'level（画面で見た覚えのない項目）', value: 'standard', byAi: true }, { label: '備考', value: '（空）', byAi: true }, { label: '希望日', value: '2027-01-29', byAi: true },
  ]
  if (kind === '30') return [...six, ...Array.from({ length: 23 }, (_, i): PressRow => ({ label: `明細 ${i + 1}`, value: `品目 ${i + 1}・見本`, byAi: i === 10 }))]
  if (kind === 'long') return [...six, { label: '申請の理由', value: Array.from({ length: 45 }, (_, i) => `${i + 1}行目：取引先から依頼が来たため、社内報の印刷をお願いします。`).join('\n'), byAi: true }]
  if (kind === 'odd') return [{ label: '備考', value: '（空）', byAi: true, leftOut: true }, { label: '開始日（サイトの欄：終了日。欄が違うかもしれません）', value: '2027-01-12', byAi: false, wrongField: true }, { label: '件名', value: '研修', byAi: false }]
  if (kind === 'file') return [...six, { label: '付けるファイル', value: '見積書_みほん食品.pdf\n1.2 MB・営業部/見積・12/20 更新', byAi: false }]
  return six
}
const PRESS = FRAME && params.get('press') === '1'
// `?carried=calc`: a value a site said beside one a 業務の関数 answered (the text it was asked on holds two spaces and a line break).
const CALC_MINE: NonNullable<BrowserWriteView['mine']> = [
  { label: '合計', value: '1200000', from: { site: 'keihi.example.test', at: '2026-12-24T01:12:00.000Z', line: '合計 | 1,200,000円' } },
  { label: '値引き後', value: '1080000', from: { calc: '値引きの計算', answer: '税抜', at: '2026-12-24T01:13:00.000Z', given: [{ label: '合計', value: '1200000' }, { label: '区分', value: '特別  会員\n継続' }], reads: false } },
  { label: '残りの枠', value: '320000', from: { calc: '枠の計算', answer: null, at: '2026-12-24T01:14:00.000Z', given: [], reads: true } },
  { label: '件名', value: '冬の研修の申し込み' },
]
let pressed: boolean | null = null
const pressView = (): BrowserWriteView['press'] => (PRESS && pressed === null ? {
  seq: 7, does: '送る（作る・保存する）', address: '/api/orders/register', verb: '申請する',
  items: ROWS ? pressRows(ROWS) : [{ label: '金額', value: '12,000 円', byAi: false, money: true, sent: '12000' }, { label: '件名', value: '冬の研修の申し込み', byAi: false }, { label: '承認経路', value: '部長', byAi: true }, ...(params.get('carried') === '1' ? [{ label: '申請番号', value: 'R-1042', byAi: false }] : [])],
} : undefined)
// `?result=receipt` | `unread` | `differ` | `unknown` | `running` (with `frame=1`): how a write run ended — a number from the
// site, nothing read back, an amount read back otherwise, nobody knows — or one still going on. `fix=1`: with the ask to mend the draft.
const RESULT = params.get('result')
function endedView(kind: string): BrowserWriteView {
  const base = { title: 'ブラウザ操作：AI が書く作業', siteLabel: 'shiharai.example.test', values: [], sentences: ['支払いを1件頼みます', 'サイトへ書くこと：送る（作る・保存する） 1回まで'], addresses: ['書く先：/payments に送る（作る・保存する）：1回まで'], contentHash: null, message: null }
  // ［済んでいた］ was pressed for one of two writes in doubt.
  if (kind === 'answered') return { ...base, phase: 'finished', card: null, readAt: null, result: { outcome: 'unknown', headline: BROWSER_WORK_CARD_WORDS.confirmedDone, done: ['POST /payments'], notDone: [], unknown: ['POST /payments'], byHand: [], confirm: null } }
  if (kind === 'running') return { ...base, phase: 'running', card: null, readAt: null, result: null }
  const receipts = kind === 'receipt' || kind === 'differ' ? [{ label: '受付番号', value: 'PY-0312' }] : []
  const unknown = kind === 'unknown'
  const writes = [{ line: 'POST /payments', outcome: unknown ? 'unknown' as const : 'done' as const, status: null }]
  const checks = kind === 'differ' ? [{ item: '金額', before: null, after: '231,000円', compared: '23,100円', ok: false }] : []
  const card = workResultCard({ end: unknown ? { kind: 'unknown' } : { kind: 'done', business: 'unconfirmed' }, summary: unknown ? null : '送った後の画面に「受け付けました」と出ました。', writes, inDoubt: unknown ? writes.map(w => w.line) : [], afterReads: [], checks, comparedName: null, receipts })
  return {
    ...base, phase: 'finished', card, ...(params.get('fix') === '1' ? { fixDraft: true as const } : {}), readAt: new Date().toISOString(),
    result: { outcome: unknown ? 'unknown' : 'succeeded', headline: card.headline, done: unknown ? [] : ['POST /payments'], notDone: [], unknown: unknown ? ['POST /payments', ...(params.has('two') ? ['POST /receipts', 'POST /payments'] : [])] : [], byHand: unknown ? card.notes.slice() : [], confirm: unknown ? { from: null, canNow: true, line: 'POST /payments' } : null, ...(receipts.length > 0 ? { receipts } : {}) },
    mine: params.get('carried') === 'calc' ? CALC_MINE : [{ label: '稟議の番号', value: 'RG-2043', from: { site: 'ringi.example.test', at: '2026-12-25T01:13:00.000Z', line: '番号 | RG-2043' } }, ...(params.get('carried') === 'money' ? [{ label: '見積の金額', value: '88000', money: true as const, from: { site: 'ringi.example.test', at: '2026-12-25T01:13:00.000Z', line: '金額 | 88,000' } }] : []), { label: '支払い先', value: '株式会社みほん電器' }, { label: '金額', value: '23100', money: true }],
  }
}
// `?plan=query`: one record whose number stands after a `?`; `?plan=mix`: a reply to one and the deletion of another, whose name is not
// found. The card's words are the app's own, of what a preview would have read.
const planned = (kind: string | null): Pick<BrowserWriteView, 'values' | 'targets' | 'sentences' | 'addresses'> | null => {
  if (kind !== 'query' && kind !== 'mix') return null
  const seen = createSeenPlaces(), write = { method: 'POST' as const, fields: {}, max: 1, used: 0, left: 1, query: null }
  const page = (address: string, title: string, sends?: string) => seen.saw({ address, title, text: title, elements: sends ? [{ ref: 0, role: 'button', name: '保存', path: null, logLabel: '', sends: { method: 'POST', path: '/shops/update', query: sends } }] : [] } as unknown as Parameters<typeof seen.saw>[0])
  const query = kind === 'query'
  const frames = (query ? [{ ...write, frame: 1, path: '/shops/update', query: 'id=13' }] : [{ ...write, frame: 1, path: '/tickets/{n}/reply' }, { ...write, frame: 2, path: '/tickets/{n}/delete' }]) as unknown as Parameters<typeof workPlanSentences>[0]['frames']
  if (query) page('/shops/edit?id=13', '取引先を直す — 株式会社みほん食品', 'id=13')
  else page('/tickets/4', '人数を増やした時の料金')
  const rows = shownTargets(query ? [{ path: '/shops/edit?id=13', name: '株式会社みほん食品' }] : [{ path: '/tickets/4', name: '人数を増やした時の料金', write: 1 }, { path: '/tickets/7', name: '7', write: 2 }], seen, frames, query ? [] : [{ value: '7' }])
  return {
    values: [{ name: 'v1', label: query ? '電話番号' : '本文', value: query ? '000-1111-2222' : '担当から今日中に連絡します。', needsConfirm: false, confirmed: false }],
    targets: TARGET_WORDS.values(rows), sentences: workPlanSentences({ summary: query ? '取引先の電話番号を直します' : '4番の問い合わせに返信し、7番を削除します', affects: '', frames, oneOff: true }), addresses: workPlanAddresses(frames, [], true),
  }
}
const frameView = (): BrowserWriteView => ({
  title: 'ブラウザ操作：AI が書く作業', siteLabel: 'shop.example.test',
  phase: frameStep === 'ready' ? 'ready' : frameStep === 'running' ? 'running' : frameStep === 'cancelled' ? 'failed' : 'finished',
  values: [{ name: 'v1', label: '複製元', value: '秋のクーポン（番号 3001）', needsConfirm: false, confirmed: false }],
  targets: ['送る：/coupons'],
  // `?summary=long`: what the AI wrote of the work, as main hands it to the card (its value numbers already put as the values).
  sentences: [params.get('summary') === 'long' ? '新しい申請の画面で、『件名』に「社内報の印刷 500部」、『取引先』に「株式会社みほん食品」、『金額』に「88000」を入れて、［確認へ］、［申請する］の順に押します' : '秋のクーポンを複製して、冬のクーポンを作ります', 'サイトへ書くこと：送る（作る・保存する） 1回まで', '書く先の決まった項目：status=公開'],
  addresses: ['書く先：/coupons に送る（作る・保存する）：1回まで'],
  ...planned(params.get('plan')),
  card: frameStep === 'finished' ? afterCard : null, readAt: frameStep === 'finished' ? new Date().toISOString() : null,
  contentHash: frameStep === 'ready' ? HASH : null, message: null,
  result: frameStep === 'finished' ? { outcome: 'succeeded', headline: afterCard.headline, done: ['POST /coupons'], notDone: [], unknown: [], byHand: [], confirm: null } : null,
  ...(frameStep === 'ready' ? { cancellable: true } : {}),
  ...(pressView() ? { press: pressView() } : {}),
  // `?ask=1`: a write outside the run's promise waits for ［書いてよい］; `unseen`: one whose value nobody was shown; `new`: two that no value was shown of.
  ...(params.get('ask') === 'unseen' ? { phase: 'running' as const, contentHash: null, cancellable: false, ask: { does: '送る（作る・保存する）', address: '/coupons/3001', items: [], unseen: [{ label: '金額', shown: '12,000', value: '120,000' }] } } : {}),
  ...(params.get('ask') === 'new' ? { phase: 'running' as const, contentHash: null, cancellable: false, ask: { does: '送る（作る・保存する）', address: '/coupons/3001', items: [], unseen: [{ label: '理由', shown: null, value: '在庫が少ないため' }, { label: '知らせる', shown: null, value: '印を外しました' }] } } : {}),
  ...(params.get('ask') === '1' ? { phase: 'running' as const, contentHash: null, cancellable: false, ask: { does: '送る（作る・保存する）', address: '/coupons/3001/publish', items: ['状態：公開'] } } : {}),
  // `?own=16` | `40` | `41`: how the card holds many values the member gave, and more than it takes; the 20th left empty.
  ...(params.has('own') ? { mine: Array.from({ length: Number(params.get('own')) }, (_, i) => ({ label: `寸法 ${i + 1}`, value: i === 19 ? '' : String(1200 + i) })) } : {}),
  ...(params.get('carried') === 'calc' ? { mine: CALC_MINE } : {}),
  // `?carried=1`: values the app carried from another site, beside one the member gave.
  ...(params.get('carried') === '1' ? { mine: [
    { label: '合計', value: '1200000', from: { site: 'keihi.example.test', at: '2026-12-24T01:12:00.000Z', line: '合計 | 1,200,000円' } },
    { label: '申請番号', value: 'R-1042', from: { site: 'keihi.example.test', at: '2026-12-24T01:12:00.000Z', line: '申請番号 | R-1042' } },
    { label: '件名', value: '冬の研修の申し込み' },
  ] } : {}),
})
if (PRESS) frameStep = 'running'

// `?stop=decide` | `login` | `blocked`: a write task's preview that stopped (a `bo_` card), asking the operator's question,
// the window, or nothing; `?stop=work`: a write run (`bf_`) that stopped for a decision after ［任せる］ (agent-browser.md
// "The stopped card asks one thing"); `?stop=wrote`: the same after the run already sent a write (the question, no answers).
// The answers go to the conversation's send (`window.__said`); every call that could write or open anything is recorded
// (`window.__calls`).
const STOP = params.get('stop')
const STILL_SIGN_IN = params.get('still') === '1'
// `doubt` / `doubt-later`: a write nobody knows the end of, its two answers now or from their time; `fix`: a draft's stop.
const DOUBT = STOP === 'doubt' || STOP === 'doubt-later'
const WORK_STOP = STOP === 'work' || STOP === 'wrote' || DOUBT
const STOP_ID = WORK_STOP ? `bf_${'5d'.repeat(16)}` : `bo_${'5d'.repeat(16)}`
const QUESTION = '同じ名前のタグ「見本セミナー参加」がもうあります。そのタグを使ってよいですか？'
const stopWhy = STOP === 'login' || STOP === 'look' || STOP === 'resume' ? 'need-login' : STOP === 'blocked' || STOP === 'fix' ? 'blocked' : 'need-person'
const stopNext: BrowserStopNext | undefined = STOP === 'login' ? { kind: 'login' } : STOP === 'look' ? { kind: 'login', look: true } : STOP === 'resume' ? { kind: 'login', resume: true } : STOP === 'decide' || STOP === 'work' ? { kind: 'decide', question: QUESTION } : undefined
const stopTrail: BrowserOperatorTrail = [{
  phase: WORK_STOP ? 'work' : 'preview', steps: [{ action: 'click', page: '/tags', label: 'タグを作る', reason: 'タグの一覧を開くため' }, { action: 'fill', page: '/tags/new', label: '色', reason: null, fill: { names: ['会社名', '金額', null], of: 12, gone: ['住所'], unsure: ['電話'], otherForm: 1, last: 'cut' } }, { action: 'type', page: '/tags/new', label: '電話', reason: null, saveUnknown: true }], more: 0,
  end: { kind: 'stop', reason: STOP === 'blocked' ? '保存ボタンが押せないため' : QUESTION }, notes: null,
}]
/** The screen the operator stopped on (a tiny JPEG: only that it is drawn matters here). */
const STOP_SCREEN = { mediaType: 'image/jpeg' as const, base64: '/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==' }
const stoppedPreview: BrowserInspectionView = {
  card: workPreviewStoppedCard({ kind: 'stopped', why: stopWhy }), readAt: new Date().toISOString(), siteLabel: 'shop.example.test', trail: stopTrail,
  ...(stopNext ? { next: stopNext, screen: STOP_SCREEN } : {}), ...(STOP === 'fix' ? { fixDraft: true as const } : {}),
}
const stoppedWork = (): BrowserWriteView => {
  const wrote = STOP === 'wrote'
  const writes = wrote ? [{ line: 'POST /tags', outcome: 'done' as const, status: null }] : []
  const card = workResultCard({ end: { kind: 'stopped', why: 'need-person', ...(wrote ? {} : { nothingWritten: true as const }) }, summary: null, writes, inDoubt: [], afterReads: [], checks: [], comparedName: null })
  return {
    title: 'ブラウザ操作：AI が書く作業', siteLabel: 'shop.example.test', phase: 'finished', values: [], sentences: ['見本セミナーの申し込みに付けるタグを作ります'],
    card, readAt: new Date().toISOString(), contentHash: null, message: null,
    result: { outcome: wrote ? 'partial' : 'stopped', headline: card.headline, done: wrote ? ['POST /tags'] : [], notDone: [], unknown: [], byHand: [], confirm: DOUBT ? { from: new Date(2026, 11, 24, 11, 17).toISOString(), canNow: STOP === 'doubt' } : null },
    trail: stopTrail, ...(DOUBT ? {} : { next: { kind: wrote ? 'question' as const : 'decide' as const, question: QUESTION }, screen: STOP_SCREEN }),
  }
}
const calls: string[] = []
const said: string[] = []
// `__buttons`: what the consultation AI would be told stands on this very card.
Object.assign(window, { __calls: calls, __said: said, __buttons: STOP ? workCardButtons(WORK_STOP ? stoppedWork() : stoppedPreview).now : null })

installElectronAPI({
  getBrowserWriteCard: async () => {
    if (WORK_STOP) return { ok: true, view: stoppedWork() }
    if (RESULT) return { ok: true, view: endedView(RESULT) }
    const v = frameView()
    if (frameStep === 'running' && !PRESS) frameStep = 'finished'
    return { ok: true, view: v }
  },
  runBrowserWrite: async (_c, _id, hash) => { calls.push('runBrowserWrite'); if (hash === HASH) frameStep = 'running'; return { ok: true, view: frameView() } },
  cancelBrowserWrite: async () => { calls.push('cancelBrowserWrite'); frameStep = 'cancelled'; return { ok: true, view: frameView() } },
  confirmBrowserWrite: async () => { calls.push('confirmBrowserWrite'); return { ok: false, message: 'x' } },
  confirmBrowserWriteValue: async () => { calls.push('confirmBrowserWriteValue'); return { ok: false, message: 'x' } },
  runBrowserPlan: async () => { calls.push('runBrowserPlan'); return { ok: false, message: 'x' } as never },
  cancelBrowserPlan: async () => { calls.push('cancelBrowserPlan'); return { ok: false, message: 'x' } as never },
  openBrowserSite: async (_c, host) => { calls.push(`openBrowserSite ${host}`); return { ok: true } as never },
  // The stopped card's answer is kept in main, bound to the card (agent-browser.md "The stopped card's answer").
  // `?still=1` (with `stop=resume`): the site's window is still on its sign-in page when the member comes back (D-2).
  decideBrowserStop: async (_c, id, choice) => {
    calls.push(`decideBrowserStop ${id} ${choice}`)
    return STILL_SIGN_IN && choice === 'returned' ? { ok: false, waiting: true, message: BROWSER_STOP_WORDS.loginNotYet } : { ok: true }
  },
  allowBrowserWrite: async (_c, _id, yes) => { calls.push(`allowBrowserWrite ${yes}`); return { ok: false, message: 'x' } },
  pressBrowserWrite: async (_c, _id, seq, yes) => { calls.push(`pressBrowserWrite ${seq} ${yes}`); pressed = yes; return { ok: true, view: frameView() } },
  getBrowserInspection: async () => (STOP ? { ok: true, view: stoppedPreview } : state === 'gone' ? { ok: false, message: BROWSER_INSPECTION_CARD_WORDS.gone }
    : state === 'other-window' ? { ok: false, message: BROWSER_INSPECTION_CARD_WORDS.notMainWindow } : { ok: true, view }),
})

const actions: ReviewActions = { confirm: () => {}, requestChanges: () => {}, say: (text: string) => { said.push(text) } }

// What the consultation around the card knows (ChatConversation hands it in): the member's own words and the time it ends.
const cardWait: CardWait = {
  until: () => (PRESS ? new Date(2026, 11, 24, 11, 17).toISOString() : null),
  written: () => (ROWS ? ['株式会社みほん食品に、社内報の印刷 500部を 88,000円で頼みたい。契約・発注で、2027年1月29日までに。'] : []),
  onWaits: () => {},
}

function Preview() {
  const id = STOP ? STOP_ID : PLAN
  const ref: BrowserInspectionRef = { id, companyId: 'co-preview', conversationId: 'conv-1', planId: id, at: new Date().toISOString() }
  const parts = [{ type: 'text', text: '流入経路を点検しました。結果はカードを見てください。' }, { type: BROWSER_INSPECTION_PART_TYPE, id: `browser-inspection-${id}`, data: ref }] as UIMessage['parts']
  return (
    <main className="min-h-screen bg-bg p-8 text-text">
      <p className="mb-4 text-small text-text-muted">表示確認用の人工データ。本番の相談やサイトには接続しません。</p>
      <ReviewActionsContext.Provider value={actions}>
        <CardWaitContext.Provider value={cardWait}><section className="mx-auto max-w-xl"><AssistantMessageParts parts={parts} isStreaming={false} markdown /></section></CardWaitContext.Provider>
      </ReviewActionsContext.Provider>
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<Preview />)
