// acb-kit ops: me.roles, records.query, records.create, records.act, compute.run, ui.open
// 備品の購入のタブ: 金額を入れて登録し、OK が要るものは承認者が OK を出す。次の一歩のボタンだけを出す。
const STATE_LABELS = { checking: '金額を確かめる', waiting_ok: 'OK を待つ', writing: '注文の文を用意する', ready: '確かめて注文する' }
const { el, errorText, stateLabel } = window.acbParts
const yen = n => (typeof n === 'number' ? `${n.toLocaleString('ja-JP')} 円` : '金額はまだ決まっていません')

async function ask(op, args) {
  const answer = await window.acb.call(op, args)
  if (!answer.ok) throw new Error(errorText(answer))
  return answer.data
}
const button = (label, run) => el('button', { class: 'acb-button', onclick: async () => {
  try { await run() } catch (err) { document.getElementById('app').prepend(el('p', { class: 'acb-error', role: 'alert' }, err.message)) }
} }, label)
async function act(r, action, args, extra = {}) {
  await ask('records.act', { recordId: r.id, action, expectedVersion: r.version, ...(args ? { args } : {}), ...extra })
  await load()
}

/** 入れた日: 決まりがまだないので、画面から作って使い始めるところまで進める。 */
function setup(rules, manager) {
  if (!manager) return [el('p', {}, '購入の承認者が、はじめの決まりを用意しています')]
  const draft = rules.find(r => r.state === 'draft')
  if (draft && draft.fields.approver && draft.fields.coordinator) return [button('この決まりを使う', () => act(draft, 'start'))]
  return [el('p', {}, '「購入の決まり」の記録を開き、「承認者と担当を決める」で2人を入れてください'), draft ? button('決まりを開く', () => ask('ui.open', { target: 'record', recordId: draft.id })) : el('p', { class: 'acb-muted' }, '記録「購入の決まり」を1件作ってください')]
}

function newPurchase(rule) {
  const requestId = `buy-${crypto.randomUUID()}`
  const title = el('input', { 'aria-label': '買う物' })
  const amount = el('input', { 'aria-label': '金額（円）', type: 'number', min: '1' })
  return el('div', { class: 'acb-row' }, title, amount, button('登録する', async () => {
    if (!title.value.trim() || !(Number(amount.value) > 0)) throw new Error('買う物と金額を入れてください')
    const input = { amount: Number(amount.value) }
    const { answer } = await ask('compute.run', { name: 'amount_check', input })
    const { coordinator, approver } = rule.fields
    await ask('records.create', { type: 'purchase', title: title.value.trim(), requestId, fields: { ...input, level: answer.level, assignee: coordinator, approver }, computed: { name: 'amount_check', input, answer } })
    await load()
  }))
}

function row(r, manager) {
  const note = el('input', { 'aria-label': '戻す理由' })
  const next = {
    checking: () => [r.fields.level === 'over' ? button('OK をお願いする', () => act(r, 'ask_ok')) : button('進める', () => act(r, 'proceed'))],
    waiting_ok: () => (manager ? [button(`${yen(r.fields.amount)}で OK`, () => act(r, 'approve', { approved_amount: r.fields.amount })), note, button('戻す', () => act(r, 'send_back', null, { note: note.value }))] : []),
    writing: () => [button('自分で書く', () => act(r, 'write_myself'))],
    ready: () => [button('注文した', () => act(r, 'mark_ordered'))],
  }[r.state]
  return el('li', { class: 'acb-card', 'data-record': r.id },
    el('div', { class: 'acb-row' }, el('strong', {}, r.title), el('span', { class: 'acb-chip' }, stateLabel(r.state, STATE_LABELS)), el('span', { class: 'acb-muted' }, yen(r.fields.amount))),
    el('div', { class: 'acb-row' }, ...(next ? next() : []), button('開く', () => ask('ui.open', { target: 'record', recordId: r.id }))))
}

async function load() {
  const app = document.getElementById('app')
  try {
    const [{ roles }, { records: rules }, { records }] = await Promise.all([
      ask('me.roles', {}), ask('records.query', { type: 'order_rule', state: ['draft', 'active'] }), ask('records.query', { type: 'purchase', state: Object.keys(STATE_LABELS), limit: 100 }),
    ])
    const manager = roles.includes('manager')
    const rule = rules.find(r => r.state === 'active')
    const missed = rule ? (await ask('compute.run', { name: 'missed_ok', input: {} })).answer.found : []
    const warning = missed.length ? el('p', { class: 'acb-error', role: 'alert' }, `OK をもらわずに進んだ高い買い物が ${missed.length} 件あります`) : null
    app.replaceChildren(el('h1', { class: 'acb-title' }, '備品の購入'), ...(warning ? [warning] : []), ...(rule ? [newPurchase(rule), el('ul', { class: 'acb-list' }, records.map(r => row(r, manager)))] : setup(rules, manager)))
  } catch (err) { app.replaceChildren(el('p', { class: 'acb-error' }, err.message)) }
  app.setAttribute('aria-busy', 'false')
}

window.acb.ready.then(load)
