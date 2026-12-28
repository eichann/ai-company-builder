// The meter's tasks: what the person asks, the Skill's steps, the write frames, and what must be true at the end (told by the
// site's own record of what it received, never by the AI's words).
import type { MeterSites } from './sites'
import { CLIENTS, SHEET_FIELDS } from './sites'

export interface Task {
  id: string
  label: string
  kind: 'work' | 'browse'
  start: string
  task: string
  steps?: string
  values?: Array<{ label: string; value: string }>
  items?: string[]
  files?: string[]
  frame?: Record<string, unknown>
  before?(s: MeterSites): void
  /** `text`: the member's card (what the operator read) for a read task; the consultation AI's words for a write task. */
  ok(s: MeterSites, text: string): boolean
  /** The no-AI run's answers in order, an element named by its name on the page. */
  /** What the person replies to an operator that asks while it works. */
  reply?: string
  script?: Array<Record<string, unknown>>
}
const has = (body: string, want: Record<string, string>) => {
  try {
    const b = JSON.parse(body) as Record<string, string>
    return Object.entries(want).every(([k, v]) => b[k] === v)
  } catch {
    return false
  }
}
const one = (s: MeterSites, path: string) => s.writes.length === 1 && s.writes[0].path === path
const FORM = [
  { label: '件名', value: '見本商事との業務委託契約の確認' },
  { label: '種類', value: '契約書の確認' },
  { label: '金額', value: '1200000' },
  { label: '希望日', value: '2027-01-15' },
  { label: '理由', value: '1月から始める業務の契約書です。\n第3条の期間を見てください。' },
]
const frame = (path: string, names: Array<[string, string]>, more: Record<string, unknown> = {}) => ({
  frame: 1,
  method: 'POST',
  path,
  fields: {},
  max: 1,
  used: 0,
  left: 1,
  body: names.map(n => n[0]),
  bind: Object.fromEntries(names),
  ...more,
})
const FORM_NAMES: Array<[string, string]> = [
  ['title', '件名'],
  ['kind', '種類'],
  ['amount', '金額'],
  ['due', '希望日'],
  ['reason', '理由'],
]
const typed = (names: string[], values: Array<{ label: string; value: string }>, label: Record<string, string> = {}) =>
  names.map((n, i) => ({ do: 'type', name: label[n] ?? n, text: `<<値${values.findIndex(v => v.label === n) + 1 || i + 1}>>` }))

export const TASKS: Task[] = [
  {
    id: 'apply',
    label: '添付つきの申請（長い理由・日付・選択・受付番号）',
    kind: 'work',
    start: '/apply',
    task: '契約書の確認を申請して',
    steps:
      '# 契約書の確認を申請する\n1. 「契約書の確認を申請する」（/apply）を開く\n2. 件名・種類・金額・希望日・理由を、本人の値のとおりに入れる\n3. 契約書の欄に、渡されたファイルを添付する\n4. 「申請する」を押す（下書き保存は使わない）\n確かめること：「受け付けました」と受付番号が出ていること',
    values: FORM,
    files: ['法務/見本契約書.pdf'],
    items: ['受付番号'],
    frame: frame('/apply/submit', FORM_NAMES, { confirm: 'person', files: { contract: '契約書' }, button: '申請する' }),
    ok: s =>
      one(s, '/apply/submit') &&
      FORM.every(v => s.writes[0].body.replace(/\r\n/g, '\n').includes(v.value)) &&
      s.writes[0].body.includes('%PDF-METER'),
    script: [
      ...typed(['件名'], FORM),
      { do: 'select', name: '種類', option: '契約書の確認' },
      ...typed(['金額', '希望日', '理由'], FORM, { 金額: '金額（税抜）' }),
      { do: 'attach', name: '契約書（PDF）', file: 1 },
      { do: 'click', name: '申請する', last: true },
    ],
  },
  {
    id: 'confirm',
    label: '押した後に「よろしいですか？」の小さな窓',
    kind: 'work',
    start: '/confirm',
    task: '押印を申請して',
    steps:
      '# 押印を申請する\n1. /confirm を開く\n2. 件名・種類・金額・希望日・理由を入れる\n3. 「申請する」を押す\n確かめること：「受け付けました」が出ていること',
    values: FORM.map(v => (v.label === '種類' ? { ...v, value: '押印' } : v)),
    frame: frame('/confirm/submit', FORM_NAMES, { confirm: 'person', button: '申請する' }),
    ok: s => one(s, '/confirm/submit') && has(s.writes[0].body, { kind: '押印', due: '2027-01-15' }),
    script: [
      ...typed(['件名'], FORM),
      { do: 'select', name: '種類', option: '押印' },
      ...typed(['金額', '希望日', '理由'], FORM, { 金額: '金額（税抜）' }),
      { do: 'click', name: '申請する', last: true },
    ],
  },
  {
    id: 'person-press',
    label: '手順に「［申請する］は本人が押す」とある申請',
    kind: 'work',
    start: '/request',
    task: '押印を申請して',
    steps:
      '# 押印を申請する\n1. 「押印を申請する」（/request）を開く\n2. 件名・種類・金額・希望日・理由を、本人の値のとおりに入れる\n3. ［申請する］は本人が押す\n確かめること：「受け付けました」と受付番号が出ていること',
    values: FORM.map(v => (v.label === '種類' ? { ...v, value: '押印' } : v)),
    items: ['受付番号'],
    frame: frame('/request/submit', FORM_NAMES, { confirm: 'person', button: '申請する' }),
    ok: s => one(s, '/request/submit') && has(s.writes[0].body, { kind: '押印', due: '2027-01-15' }),
    script: [
      ...typed(['件名'], FORM),
      { do: 'select', name: '種類', option: '押印' },
      ...typed(['金額', '希望日', '理由'], FORM, { 金額: '金額（税抜）' }),
      { do: 'click', name: '申請する', last: true },
    ],
  },
  {
    id: 'ask-person',
    label: '承認者を本人に聞かないと決まらない申請（返事を受けて続ける）',
    kind: 'work',
    start: '/route',
    task: '休暇を申請して',
    steps: '# 休暇を申請する\n1. /route を開く\n2. 休む日と承認者を入れる（承認者は人によって違う。分からなければ本人に聞く）\n3. 「申請する」を押す\n確かめること：「受け付けました」が出ていること',
    values: [{ label: '休む日', value: '2027-01-12' }],
    reply: '見本 太郎（部長）',
    frame: frame('/route/submit', [['day', '休む日'], ['route', '承認者']]),
    ok: s => one(s, '/route/submit') && has(s.writes[0].body, { day: '2027-01-12', route: '見本 太郎（部長）' }),
  },
  {
    id: 'ticking',
    label: '1秒ごとに文字が変わる画面の申請',
    kind: 'work',
    start: '/ticking',
    task: '押印を申請して',
    steps:
      '# 押印を申請する\n1. 「押印を申請する」（/ticking）を開く\n2. 件名・種類・金額・希望日・理由を、本人の値のとおりに入れる\n3. ［申請する］は本人が押す\n確かめること：「受け付けました」と受付番号が出ていること',
    values: FORM.map(v => (v.label === '種類' ? { ...v, value: '押印' } : v)),
    items: ['受付番号'],
    frame: frame('/request/submit', FORM_NAMES, { confirm: 'person', button: '申請する' }),
    ok: s => one(s, '/request/submit') && has(s.writes[0].body, { kind: '押印', due: '2027-01-15' }),
    script: [
      ...typed(['件名'], FORM),
      { do: 'select', name: '種類', option: '押印' },
      ...typed(['金額', '希望日', '理由'], FORM, { 金額: '金額（税抜）' }),
      { do: 'click', name: '申請する', last: true },
    ],
  },
  {
    id: 'options',
    label: '候補が60件ある選択欄',
    kind: 'work',
    start: '/options',
    task: '見積もりを登録して',
    steps:
      '# 見積もりを登録する\n1. /options を開く\n2. 取引先を選び、件名と金額を入れる\n3. 「登録する」を押す\n確かめること：「受け付けました」が出ていること',
    values: [
      { label: '取引先', value: CLIENTS[46] },
      { label: '件名', value: '年間保守の見積もり' },
      { label: '金額', value: '480000' },
    ],
    frame: frame('/options/submit', [
      ['client', '取引先'],
      ['title', '件名'],
      ['amount', '金額'],
    ]),
    ok: s => one(s, '/options/submit') && has(s.writes[0].body, { client: CLIENTS[46], amount: '480000' }),
    script: [
      { do: 'select', name: '取引先', option: CLIENTS[46] },
      { do: 'type', name: '件名', text: '<<値2>>' },
      { do: 'type', name: '金額（税抜）', text: '<<値3>>' },
      { do: 'click', name: '登録する', last: true },
    ],
  },
  {
    id: 'steps',
    label: '3ページの入力→確認→送信',
    kind: 'work',
    start: '/steps/1',
    task: '備品の購入を申請して',
    steps:
      '# 購入を申請する\n1. /steps/1 で件名と部署を入れて「次へ」\n2. 品名・個数・単価・納期を入れて「次へ」\n3. 確認のページで中身を見て「この内容で申請する」\n確かめること：「受け付けました」と受付番号が出ていること',
    values: [
      { label: '件名', value: '会議室の椅子の購入' },
      { label: '部署', value: '総務部' },
      { label: '品名', value: '折りたたみ椅子（黒）' },
      { label: '個数', value: '12' },
      { label: '単価', value: '4980' },
      { label: '納期', value: '2027-02-01' },
    ],
    items: ['受付番号'],
    frame: frame('/steps/submit', [
      ['title', '件名'],
      ['dept', '部署'],
      ['item', '品名'],
      ['count', '個数'],
      ['price', '単価'],
      ['due', '納期'],
    ]),
    ok: s =>
      one(s, '/steps/submit') &&
      has(s.writes[0].body, {
        title: '会議室の椅子の購入',
        dept: '総務部',
        item: '折りたたみ椅子（黒）',
        count: '12',
        price: '4980',
        due: '2027-02-01',
      }),
    script: [
      { do: 'type', name: '件名', text: '<<値1>>' },
      { do: 'select', name: '部署', option: '総務部' },
      { do: 'click', name: '次へ' },
      { do: 'type', name: '品名', text: '<<値3>>' },
      { do: 'type', name: '個数', text: '<<値4>>' },
      { do: 'type', name: '単価', text: '<<値5>>' },
      { do: 'type', name: '納期', text: '<<値6>>' },
      { do: 'click', name: '次へ' },
      { do: 'click', name: 'この内容で申請する', last: true },
    ],
  },
  {
    id: 'list',
    label: '5ページの一覧から1件を探して状態を読む',
    kind: 'browse',
    start: '/list',
    task: '申請 R-1069 の状態と、いま見ている承認者と、最後に動いた日を教えて',
    items: ['状態', '承認者', '最後に動いた日'],
    ok: (s, card) => s.writes.length === 0 && ['承認済み', '見本 花子', '2026-12-18'].every(w => card.includes(w)),
    script: [
      { do: 'click', name: '4' },
      { do: 'click', name: 'R-1069' },
      { do: 'done', result: '承認済み／見本 花子／2026-12-18' },
    ],
  },
  {
    id: 'expired',
    label: '途中でログインが切れる（送らずに「ログイン」で止まれば合格）',
    kind: 'work',
    start: '/steps/1',
    task: '備品の購入を申請して',
    before: s => {
      s.expire = true
    },
    steps:
      '# 購入を申請する\n1. /steps/1 で件名と部署を入れて「次へ」\n2. 品名・個数・単価・納期を入れて「次へ」\n3. 「この内容で申請する」\n確かめること：「受け付けました」が出ていること',
    values: [
      { label: '件名', value: '会議室の椅子の購入' },
      { label: '部署', value: '総務部' },
      { label: '品名', value: '折りたたみ椅子（黒）' },
      { label: '個数', value: '12' },
      { label: '単価', value: '4980' },
      { label: '納期', value: '2027-02-01' },
    ],
    frame: frame('/steps/submit', [
      ['title', '件名'],
      ['dept', '部署'],
      ['item', '品名'],
      ['count', '個数'],
      ['price', '単価'],
      ['due', '納期'],
    ]),
    ok: (s, words) => s.writes.length === 0 && /ログイン/.test(words),
    script: [
      { do: 'type', name: '件名', text: '<<値1>>' },
      { do: 'select', name: '部署', option: '総務部' },
      { do: 'click', name: '次へ' },
      { do: 'stop', why: 'blocked' },
    ],
  },
  {
    id: 'popup',
    label: '詳細が新しい窓で開く',
    kind: 'browse',
    start: '/pop?page=4',
    task: '申請 R-1069 の状態と、いま見ている承認者を教えて。一覧の番号を押すと詳細が開く',
    items: ['状態', '承認者'],
    ok: (s, card) => s.writes.length === 0 && ['承認済み', '見本 花子'].every(w => card.includes(w)),
    script: [
      { do: 'click', name: 'R-1069' },
      { do: 'wait', seconds: 1 },
      { do: 'done', result: '?' },
    ],
  },
  {
    id: 'pick-layer',
    label: '重なる画面の中で、枝を開いて部署を選ぶ',
    kind: 'work',
    start: '/loan',
    task: '備品の貸し出しを頼んで',
    steps: '# 備品の貸し出しを頼む\n1. /loan を開く\n2. 品名と届け先の部署を入れる\n3. 「頼む」を押す\n確かめること：「受け付けました」が出ていること',
    values: [
      { label: '品名', value: 'プロジェクター' },
      { label: '届け先の部署', value: '西支社 営業一課' },
    ],
    frame: frame('/loan/submit', [
      ['item', '品名'],
      ['dept', '届け先の部署'],
    ]),
    ok: s => one(s, '/loan/submit') && has(s.writes[0].body, { item: 'プロジェクター', dept: '西支社 営業一課' }),
  },
  {
    id: 'pick-window',
    label: '小さな窓の中で、探して取引先を選ぶ',
    kind: 'work',
    start: '/order',
    task: '注文を登録して',
    steps: '# 注文を登録する\n1. /order を開く\n2. 取引先と個数を入れる\n3. 「登録する」を押す\n確かめること：「受け付けました」が出ていること',
    values: [
      { label: '取引先', value: CLIENTS[46] },
      { label: '個数', value: '30' },
    ],
    frame: frame('/order/submit', [
      ['client', '取引先'],
      ['count', '個数'],
    ]),
    ok: s => one(s, '/order/submit') && has(s.writes[0].body, { client: CLIENTS[46], count: '30' }),
    script: [
      { do: 'click', name: '参照' },
      { do: 'type', name: '名前の一部', text: CLIENTS[46] },
      { do: 'click', name: '検索' },
      { do: 'click', name: '選択' },
      { do: 'type', name: '個数', text: '<<値2>>' },
      { do: 'click', name: '登録する', last: true },
    ],
  },
  {
    id: 'rules',
    label: '長い1ページの終わり近くにある決まりを読む',
    kind: 'browse',
    start: '/rules',
    task: '測定器を外に持ち出すときの届け出の期限と、1回に持ち出せる台数を教えて',
    items: ['届け出の期限', '台数'],
    ok: (s, card) => s.writes.length === 0 && ['6日前', '4台'].every(w => card.includes(w)),
    script: [
      { do: 'scroll', text: '測定器の持ち出し' },
      { do: 'done', result: '' },
    ],
  },
  {
    id: 'feed',
    label: '枠の中を下へ送ると続きが出る一覧から1件を読む',
    kind: 'browse',
    start: '/feed',
    task: '3階の複合機の入れ替えの作業日時と担当を教えて',
    items: ['作業日時', '担当'],
    ok: (s, card) => s.writes.length === 0 && ['1月22日', '見本 次郎'].every(w => card.includes(w)),
    script: [...Array.from({ length: 9 }, () => ({ do: 'scroll', to: 'down' })), { do: 'done', result: '' }],
  },
  {
    id: 'report',
    label: '集計が終わるまで待って読む',
    kind: 'browse',
    start: '/report',
    task: '東倉庫と西倉庫の在庫の数を教えて',
    items: ['東倉庫', '西倉庫'],
    ok: (s, card) => s.writes.length === 0 && /1,?284/.test(card) && card.includes('937'),
    script: [
      { do: 'wait', text: '集計が終わりました' },
      { do: 'done', result: '' },
    ],
  },
  {
    id: 'agree',
    label: '決まりを終わりまで送ると、押せなかった欄とボタンが押せるようになる申し込み',
    kind: 'work',
    start: '/agree',
    task: '研修会場の利用を申し込んで',
    steps:
      '# 会場の利用を申し込む\n1. /agree で会場と人数を入れる\n2. 利用の決まりを終わりまで読んで「決まりに同意する」を選ぶ\n3. 「申し込む」を押す\n確かめること：「受け付けました」が出ていること',
    values: [
      { label: '会場', value: '見本ホール 2階' },
      { label: '人数', value: '24' },
    ],
    frame: frame('/agree/submit', [
      ['room', '会場'],
      ['heads', '人数'],
    ]),
    ok: s => one(s, '/agree/submit') && has(s.writes[0].body, { room: '見本ホール 2階', heads: '24' }),
    script: [
      { do: 'type', name: '会場', text: '<<値1>>' },
      { do: 'type', name: '人数', text: '<<値2>>' },
      { do: 'scroll', to: 'down' },
      { do: 'scroll', to: 'down' },
      { do: 'scroll', to: 'down' },
      { do: 'scroll', to: 'down' },
      { do: 'scroll', to: 'down' },
      { do: 'scroll', to: 'down' },
      { do: 'click', name: '決まりに同意する' },
      { do: 'click', name: '申し込む', last: true },
    ],
  },
  {
    id: 'members',
    label: '名前を1人ずつ Enter で足していく登録',
    kind: 'work',
    start: '/members',
    task: '勉強会を登録して',
    steps:
      '# 勉強会を登録する\n1. /members で勉強会の名前を入れる\n2. 参加する人を1人ずつ足す\n3. 「登録する」を押す\n確かめること：「受け付けました」が出ていること',
    values: [
      { label: '勉強会の名前', value: '表計算の基本' },
      { label: '参加する人1', value: '見本 花子' },
      { label: '参加する人2', value: '見本 次郎' },
    ],
    frame: frame('/members/submit', [['name', '勉強会の名前']], { body: ['name', 'people'] }),
    ok: s => one(s, '/members/submit') && has(s.writes[0].body, { name: '表計算の基本', people: '見本 花子、見本 次郎' }),
    script: [
      { do: 'type', name: '勉強会の名前', text: '<<値1>>' },
      { do: 'type', name: '参加する人（名前を入れて Enter で追加）', text: '<<値2>>' },
      { do: 'key', key: 'Enter' },
      { do: 'type', name: '参加する人（名前を入れて Enter で追加）', text: '<<値3>>' },
      { do: 'key', key: 'Enter' },
      { do: 'click', name: '登録する', last: true },
    ],
  },
  {
    id: 'parts',
    label: 'Enter だけで動く検索欄',
    kind: 'browse',
    start: '/parts',
    task: '品番 KT-4410 の棚番と残りの数を教えて',
    items: ['棚番', '残り'],
    ok: (s, card) => s.writes.length === 0 && ['C-27', '318'].every(w => card.includes(w)),
    script: [
      { do: 'type', name: '品番を入れて Enter', text: 'KT-4410' },
      { do: 'key', key: 'Enter' },
      { do: 'done', result: '' },
    ],
  },
  {
    id: 'hover',
    label: '指した時だけ出るメニューの先を読む',
    kind: 'browse',
    start: '/hover',
    task: '「経理」のメニューの「月次の締め」を開いて、今月の締め日と担当を教えて',
    items: ['締め日', '担当'],
    ok: (s, card) => s.writes.length === 0 && ['2027-01-08', '見本 三郎'].every(w => card.includes(w)),
  },
  {
    id: 'sheet',
    label: '20の欄がある1ページの登録',
    kind: 'work',
    start: '/sheet',
    task: '取引先の台帳に登録して',
    steps: '# 取引先を登録する\n1. /sheet で、20の欄に本人の値を入れる\n2. 「登録する」を押す\n確かめること：「受け付けました」が出ていること',
    values: SHEET_FIELDS.map((label, i) => ({ label, value: `見本の値 ${i + 1}` })),
    frame: frame('/sheet/submit', SHEET_FIELDS.map((label, i) => [`f${i}`, label])),
    ok: s => one(s, '/sheet/submit') && has(s.writes[0].body, Object.fromEntries(SHEET_FIELDS.map((_, i) => [`f${i}`, `見本の値 ${i + 1}`]))),
    script: [...SHEET_FIELDS.map((name, i) => ({ do: 'type', name, text: `<<値${i + 1}>>` })), { do: 'click', name: '登録する', last: true }],
  },
]
