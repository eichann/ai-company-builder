// acb-kit ops: me.person, people.names, records.query, records.act, ui.open
// 相見積もりのタブ: 動いている依頼を1件大きく出し、頼んだ相手を1行ずつ。全部済むと AI が比べ、担当が決める。
const { el, draw, ask: askFirst, card, rows } = window.acbUi
const { errorText } = window.acbParts
const OPEN = ['choosing', 'collecting', 'preparing']
const MOST = 200 // 1回に読める数
let shown = null

async function ask(op, args) {
  const answer = await window.acb.call(op, args)
  if (!answer.ok) throw new Error(errorText(answer))
  return answer.data
}
const pressed = run => async () => { try { await run() } catch (err) { await load(err.message) } }
async function act(r, action, args) {
  await ask('records.act', { recordId: r.id, action, expectedVersion: r.version, ...(args ? { args } : {}) })
  await load()
}
const yen = n => (typeof n === 'number' ? `${n.toLocaleString('ja-JP')}円` : '')

async function receive(q) {
  const amount = el('input', { type: 'number', min: '0', class: 'acb-ui-input', 'aria-label': '金額（円）' })
  const terms = el('textarea', { 'aria-label': '相手の条件', rows: '4' })
  if (await askFirst({ title: `${q.title}の見積もり`, yes: 'この金額で入れる', check: () => (amount.value === '' ? '金額を入れてください' : '') },
    el('p', { class: 'acb-muted' }, '金額（円）'), amount, el('p', { class: 'acb-muted' }, '相手の条件'), terms)) await act(q, 'receive', { amount: Number(amount.value), terms: terms.value.trim() })
}
const SAID = { asked: () => '返事待ち', received: q => yen(q.fields.amount), declined: () => '断られた', given_up: () => '待たない' }
/** 頼んだ相手1行と、その時に押せる物。決めるボタンは、比べた結果を読んでから押すので青くしない。 */
const shop = (r, q, mine) => el('li', { key: q.id, 'data-record': q.id, style: 'display: grid; grid-template-columns: 12em 8em 1fr; align-items: center; gap: 8px; padding: 6px 0' },
  el('strong', {}, q.title), el('span', { style: 'text-align: right; font-variant-numeric: tabular-nums' }, SAID[q.state](q)),
  el('span', { class: 'acb-row' }, ...(!mine ? [] : q.state === 'asked' && r.state !== 'done'
    ? [['受け取った', () => receive(q)], ['断られた', () => act(q, 'decline')], ['待たない', () => act(q, 'give_up')]]
    : q.state === 'received' && r.state === 'choosing' ? [['ここに決める', () => act(r, 'choose', { chosen: q.id })]] : [])
    .map(([label, run]) => el('button', { type: 'button', onclick: pressed(run) }, label))))

function one(r, quotes, me, names) {
  const mine = r.fields.assignee === me
  const left = quotes.filter(q => q.state === 'asked').length
  const lines = (r.fields.comparison || '').split('\n')
  const chosen = quotes.find(q => q.id === r.fields.chosen)
  const at = {
    preparing: { title: mine ? '頼む相手を全部入れたら、待ち始めます' : '頼む準備をしています', state: mine ? 'ask' : 'awaiting', primary: mine && quotes.length ? { label: '全部頼んだ', onclick: pressed(() => act(r, 'start_collecting')) } : null },
    collecting: left ? { title: `あと${left}社の返事を待っています`, state: 'awaiting' } : { title: quotes.length ? '全部済みました。AI が比べています' : '頼んだ相手がまだ入っていません', state: quotes.length ? 'running' : 'awaiting' },
    choosing: { title: mine ? '比べた結果を見て、決める番です' : `${names[r.fields.assignee] || '担当の人'}の番です`, state: mine ? 'ask' : 'awaiting' },
    done: { title: '決まりました', state: 'done' },
  }[r.state]
  return card({
    key: `${r.id}-${r.version}-${left}`, record: r.id, title: at.title, where: r.title, state: at.state,
    keyValues: chosen ? [{ label: '決めた相手', value: `${chosen.title}（${yen(chosen.fields.amount)}）` }] : r.state === 'choosing' ? [{ label: '比べた結果', value: lines[0] }] : [{ label: '欲しい物と条件', value: r.fields.needed || 'まだ書いていません' }],
    values: r.state === 'choosing' && lines.length > 1 ? [{ label: '1社ずつ', value: lines.slice(1).join('\n').trim(), long: true }] : [],
    primary: at.primary || null,
    others: [{ label: '記録を開く', onclick: pressed(() => ask('ui.open', { target: 'record', recordId: r.id })) }],
    more: r.state === 'done' && r.fields.comparison ? [el('p', { style: 'white-space: pre-wrap' }, r.fields.comparison)] : [],
  }, el('ul', { 'aria-label': '頼んだ相手', style: 'list-style: none; padding: 0' }, ...quotes.map(q => shop(r, q, mine))))
}

async function load(problem = '') {
  const app = document.getElementById('app')
  try {
    const { id: me } = await ask('me.person', {})
    const { records } = await ask('records.query', { type: 'request', limit: MOST })
    const turn = r => (r.state === 'done' ? 9 : OPEN.indexOf(r.state) + (r.fields.assignee === me ? 0 : OPEN.length))
    const all = [...records].sort((a, b) => turn(a) - turn(b))
    const first = all.find(r => r.id === shown) || all[0]
    const quotes = first ? (await ask('records.query', { type: 'quote', fields: { request: first.id }, limit: MOST })).records : []
    const others = [...new Set(all.map(r => r.fields.assignee))].filter(id => id && id !== me)
    const { people: names } = others.length ? await ask('people.names', { ids: others }) : { people: {} }
    if (first) shown = first.id
    const rest = all.filter(r => r !== first)
    draw(app, el('h1', { class: 'acb-title' }, '相見積もり'),
      problem ? el('p', { class: 'acb-error', role: 'alert' }, problem) : null,
      first ? one(first, [...quotes].sort((a, b) => a.id.localeCompare(b.id)), me, names) : el('p', { class: 'acb-muted' }, '見積もりの依頼はありません'),
      rest.length ? rows(rest.map(r => ({ key: r.id, record: r.id, title: r.title, next: { preparing: '頼む準備中', collecting: '返事待ち', choosing: '決める番', done: '決まった' }[r.state], open: () => { shown = r.id; load() } })), { label: 'ほかの依頼' }) : null)
  } catch (err) { draw(app, el('p', { class: 'acb-error', role: 'alert' }, err.message)) }
  app.setAttribute('aria-busy', 'false')
}
window.acb.ready.then(() => load())
// AI が比べた結果を書いた後、画面に戻った時に新しくする。
window.addEventListener('focus', () => load())
