// Two fictional sites with long forms that are not alike (tests/browser-long-forms-electron.test.ts). Everything about a
// site is here, as data: its pages, its declaration (what a company Skill's browser.yaml says) and the values put in. The
// app's code knows neither: a third site is another entry here, never a branch there.
//
// `request`: 56 fields named by a table's cells, a choice from a layer over the page, five files, a draft, and a second
// page to check before the last send (it carries every field again). `fair`: 60 fields with labels, one page, sent by the
// page's script as JSON, a choice from a <dialog> list.
export interface FormSite {
  start: string
  declaration: { domain: string; writes: Array<Record<string, unknown>> }
  values: Array<{ label: string; value: string }>
  /** What is done on the page, each by the name the snapshot gives the element. `text`: what goes in (a file's name). `see`: the page's words waited for first. */
  steps: Array<{ do: 'click' | 'type' | 'select' | 'attach'; name: string; text?: string; see?: string }>
  /** The page of an address (GET), or the answer to a write. */
  answer(method: string, path: string, fields: Readonly<Record<string, string>>): { body: string; type?: string } | null
}

const page = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title><style>td,th{border:1px solid #999}</style><h1>${title}</h1>${body}`
const esc = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)
const labelled = (names: readonly string[], label: (n: string) => string) => Object.fromEntries(names.map(n => [n, label(n)]))

// ── request ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const PARTY = ['会社名', '区分', '審査番号', '管理番号', '完了日', '旧番号', '条件']
const ROWS: Array<[string, string]> = [
  ...['題', '部署', '申請日', '会社', '申請者', '部署の番号', '管理番号', '決裁日', '規定', '区分', '件名'].map((l, i): [string, string] => [`f${i + 1}`, l]),
  ...[1, 2].flatMap(p => PARTY.map((l, i): [string, string] => [`f${11 + (p - 1) * 7 + i + 1}`, `取引先${p}の${l}`])),
  ...['個人情報', '金額（一時）', '一時の税', '金額（毎月）', '月数', '毎月の税', '合計', '合計の税', '実施日', '遅れた理由', '趣旨'].map((l, i): [string, string] => [`f${26 + i}`, l]),
  ...[1, 2, 3, 4, 5].flatMap(n => ['番号', '件名', '旧番号'].map((l, i): [string, string] => [`f${36 + (n - 1) * 3 + i + 1}`, `関連${n}の${l}`])),
]
const PREFILLED: Record<string, string> = { f2: '営業部', f4: '架空商事', f5: '佐倉 葵', f6: 'D-000' }
const RADIO: Record<string, string[]> = { f10: ['計画', '実施', '報告'], f26: ['あり', 'なし'], f28: ['税込', '税抜'] }
const FILES = ['a1', 'a2', 'a3', 'a4', 'a5']
const requestField = ([name, label]: [string, string]) => {
  if (name === 'f9') return `<input name="f9" readonly> <button type="button" id="pick">参照</button>`
  if (RADIO[name]) return RADIO[name].map(v => `<label><input type="radio" name="${name}" value="${v}">${v}</label>`).join(' ')
  if (label === '趣旨') return `<textarea name="${name}"></textarea>`
  return `<input name="${name}" value="${PREFILLED[name] ?? ''}">`
}
const REQUEST_FORM = page('購入の申請', `<form method="post" enctype="multipart/form-data" action="/request/check">
<button>内容の確認</button> <button type="button">入力内容クリア</button> <button formaction="/request/draft">下書きに保存</button>
<table>${ROWS.map(r => `<tr><td>${r[1]}</td><td>${requestField(r)}</td></tr>`).join('')}</table>
<table>${FILES.map((f, i) => `<tr><td>添付${i + 1}</td><td><input type="file" name="${f}"></td></tr>`).join('')}</table></form>
<div id="layer" role="dialog" style="display:none;position:fixed;inset:40px;z-index:9;background:#fff"><table>
<tr><td><button type="button" data-v="R-1 3万円まで">3万円まで</button></td></tr><tr><td><button type="button" data-v="R-2 10万円まで">10万円まで</button></td></tr></table></div>
<script>
const layer = document.getElementById('layer')
document.getElementById('pick').onclick = () => { layer.style.display = 'block' }
layer.onclick = e => { const v = e.target.dataset.v; if (v) { document.getElementsByName('f9')[0].value = v; layer.style.display = 'none' } }
</script>`)
const requestNames = ROWS.map(([n]) => n)
const requestLabel = (n: string) => ROWS.find(r => r[0] === n)![1]
const requestShow = labelled(requestNames.filter(n => n !== 'f11'), requestLabel)

export const REQUEST: FormSite = {
  start: '/request/new',
  declaration: {
    domain: 'op.test',
    writes: [
      // The files go with the form's first send, so the person presses there; what the last send carries is shown again.
      { method: 'POST', path: '/request/check', max: 1, body: requestNames, bind: { f11: '件名' }, show: requestShow, money: ['f27'], files: Object.fromEntries(FILES.map((f, i) => [f, `添付${i + 1}`])), confirm: 'person', button: '確認へ進む' },
      { method: 'POST', path: '/request/apply', max: 1, body: requestNames, bind: { f11: '件名' }, show: requestShow, money: ['f27'], confirm: 'person', button: '申請する' },
    ],
  },
  values: [{ label: '件名', value: '研修教材の購入' }],
  steps: [
    { do: 'type', name: 'f11', text: '研修教材の購入' },
    { do: 'click', name: '参照' },
    { do: 'click', name: '10万円まで' },
    { do: 'click', name: '計画' },
    { do: 'type', name: 'f27', text: '48000' },
    { do: 'click', name: '税抜' },
    { do: 'type', name: 'f36', text: '新人の研修で使う教材です。\n12冊を買います。' },
    ...FILES.map((name, i) => ({ do: 'attach' as const, name, text: `資料${i + 1}.pdf` })),
    { do: 'click', name: '内容の確認' },
    { do: 'click', name: 'この内容で申請', see: 'ユーザー未選択' },
  ],
  answer(method, path, fields) {
    if (method === 'GET' && path === '/request/new') return { body: REQUEST_FORM }
    if (method !== 'POST') return null
    if (path === '/request/check') {
      return { body: page('内容の確認', `<form method="post" action="/request/apply"><button>この内容で申請</button>${requestNames.map(n => `<input type="hidden" name="${n}" value="${esc(fields[n] ?? '')}">`).join('')}</form>
<p>ユーザー未選択の段階があります。</p><table><tr><th>段階</th><th>担当者</th></tr><tr><td>上長</td><td>柏木 一郎</td></tr><tr><td>回議者</td><td>ユーザー未選択です</td></tr></table>`) }
    }
    if (path === '/request/apply') return { body: page('申請しました', '<p>番号 R-1042</p>') }
    return { body: page('保存しました', '') }
  },
}

// ── fair ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const DAYS = Array.from({ length: 14 }, (_, i) => i + 1)
const FAIR: Array<[string, string]> = [
  ['shop', '店の名前'], ['kind', '売る物の種類'], ['fee', '出店料'], ['note', '伝えたいこと'],
  ...DAYS.flatMap((d): Array<[string, string]> => [[`d${d}_from`, `${d}日目の開始`], [`d${d}_to`, `${d}日目の終了`], [`d${d}_staff`, `${d}日目の人数`], [`d${d}_car`, `${d}日目の車の番号`]]),
]
const FAIR_FORM = page('秋の市 出店の申し込み', `<div id="form">${FAIR.map(([n, l]) => `<p><label for="${n}">${l}</label> ${n === 'kind' ? `<input id="kind" readonly><a href="#" id="choose">一覧から選ぶ</a>` : `<input id="${n}">`}</p>`).join('')}
<button id="send">申し込む</button><p id="done"></p></div>
<dialog id="list"><ul>${['焼き菓子', '木の器', '花'].map(v => `<li tabindex="0">${v}</li>`).join('')}</ul></dialog>
<script>
const $ = id => document.getElementById(id)
$('choose').onclick = e => { e.preventDefault(); $('list').showModal() }
$('list').onclick = e => { if (e.target.tagName === 'LI') { $('kind').value = e.target.textContent; $('list').close() } }
$('send').onclick = async () => {
  const body = Object.fromEntries(Array.from(document.querySelectorAll('#form input')).map(i => [i.id, i.value]))
  const r = await fetch('/fair/entries', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
  $('done').textContent = r && r.ok ? '受け付けました' : '送れませんでした'
}
</script>`)
const fairNames = FAIR.map(([n]) => n)

export const FAIR_ENTRY: FormSite = {
  start: '/fair/new',
  declaration: {
    domain: 'op.test',
    writes: [{ method: 'POST', path: '/fair/entries', max: 1, body: fairNames, bind: { shop: '店の名前' }, show: labelled(fairNames.filter(n => n !== 'shop'), n => FAIR.find(f => f[0] === n)![1]), money: ['fee'], confirm: 'person', button: '申し込む' }],
  },
  values: [{ label: '店の名前', value: 'こもれび堂' }],
  steps: [
    { do: 'type', name: '店の名前', text: 'こもれび堂' },
    { do: 'click', name: '一覧から選ぶ' },
    { do: 'click', name: '木の器' },
    { do: 'type', name: '出店料', text: '6000' },
    { do: 'type', name: '3日目の開始', text: '10:00' },
    { do: 'type', name: '3日目の人数', text: '2' },
    { do: 'click', name: '申し込む' },
  ],
  answer(method, path) {
    if (method === 'GET' && path === '/fair/new') return { body: FAIR_FORM }
    return method === 'POST' && path === '/fair/entries' ? { body: '{"id":7}', type: 'application/json' } : null
  },
}
