// acb-kit ops: me.roles, records.query, records.create, records.act, compute.run, ui.open
// 備品の購入のタブ: 金額を入れて登録し、OK が要るものは承認者が OK を出す。
// 自分の番の1件を一番上に大きく出し、ほかは1行ずつ。名前を押すと、その1件が上に出る。
const STATE_LABELS = { checking: '金額を確かめる', waiting_ok: 'OK を待つ', writing: '注文の文を用意する', ready: '確かめて注文する' }
const { el, draw, ask: askFirst, card, rows, yen } = window.acbUi
const { errorText } = window.acbParts
let shown = null // 名前を押して上に出した1件の id
/** 書いている途中の登録の控え。同じ控えなら、何度押しても1件。登録できたら替える（欄も空になる）。 */
let requestId = `buy-${crypto.randomUUID()}`

async function ask(op, args) {
  const answer = await window.acb.call(op, args)
  if (!answer.ok) throw new Error(errorText(answer))
  return answer.data
}
/** 押した後にうまくいかなければ、その文を一番上に出す。 */
const pressed = run => async () => { try { await run() } catch (err) { await load(err.message) } }
const button = (label, run) => el('button', { type: 'button', class: 'acb-button', onclick: pressed(run) }, label)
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
  // 描き直しても打ちかけの欄は残るので、値は画面にある欄から読む。
  const typed = id => document.getElementById(id).value.trim()
  return el('details', { key: requestId }, el('summary', {}, '買いたい物を登録する'), el('div', { class: 'acb-row' },
    el('input', { id: 'new-title', class: 'acb-ui-input', 'aria-label': '買う物', placeholder: '買う物' }),
    el('input', { id: 'new-amount', class: 'acb-ui-input', 'aria-label': '金額（円）', placeholder: '金額（円）', type: 'number', min: '1' }), button('登録する', async () => {
    const id = requestId // 計算を待つ間にもう一度押されても、同じ登録のまま
    const title = typed('new-title')
    if (!title || !(Number(typed('new-amount')) > 0)) throw new Error('買う物と金額を入れてください')
    const input = { amount: Number(typed('new-amount')) }
    const { answer } = await ask('compute.run', { name: 'amount_check', input })
    const { coordinator, approver } = rule.fields
    await ask('records.create', { type: 'purchase', title, requestId: id, fields: { ...input, level: answer.level, assignee: coordinator, approver }, computed: { name: 'amount_check', input, answer } })
    requestId = `buy-${crypto.randomUUID()}`
    await load()
  })))
}

async function sendBack(r) {
  const note = el('textarea', { 'aria-label': '戻す理由' })
  const yes = await askFirst({ title: `「${r.title}」を戻しますか？`, yes: '戻す', check: () => (note.value.trim() ? '' : '理由を書いてください') }, note)
  if (yes) await act(r, 'send_back', null, { note: note.value })
}

/** 次の一歩。待つだけの物には無い。 */
const next = (r, manager) => ({
  checking: () => (r.fields.level === 'over' ? { label: 'OK をお願いする', onclick: pressed(() => act(r, 'ask_ok')) } : { label: '進める', onclick: pressed(() => act(r, 'proceed')) }),
  waiting_ok: () => (manager ? { label: `${yen(r.fields.amount)}で OK`, onclick: pressed(() => act(r, 'approve', { approved_amount: r.fields.amount })) } : null),
  writing: () => ({ label: '自分で書く', onclick: pressed(() => act(r, 'write_myself')) }),
  ready: () => ({ label: '注文した', onclick: pressed(() => act(r, 'mark_ordered')) }),
}[r.state]())
const open = r => pressed(() => ask('ui.open', { target: 'record', recordId: r.id }))

/** いまどうなっているか。青いボタンと同じ一歩の話にする。 */
const now = r => (r.state !== 'checking' ? STATE_LABELS[r.state] : r.fields.level === 'over' ? '決まりの金額を超えるので、承認者の OK が要ります' : '決まりの金額の中なので、進められます')

/** 自分の番か。承認者には OK を待つ物、担当にはそのほか。 */
const mine = (r, manager) => (r.state === 'waiting_ok') === manager

function screen(records, manager) {
  if (!records.length) return [el('p', { class: 'acb-muted' }, '進んでいる買い物はありません')]
  const first = records.find(r => r.id === shown) || records.find(r => mine(r, manager)) || records[0]
  const rest = records.filter(r => r !== first)
  return [
    card({
      key: first.id, record: first.id, state: next(first, manager) ? 'ask' : 'awaiting', title: now(first),
      keyValues: [{ label: '買う物', value: first.title }, { label: '金額', value: yen(first.fields.amount) || 'まだ決まっていません' }],
      primary: next(first, manager),
      others: [first.state === 'waiting_ok' && manager ? { label: '戻す', onclick: pressed(() => sendBack(first)) } : null, { label: '開く', onclick: open(first) }],
    }),
    rest.length ? el('span', { class: 'acb-muted' }, `ほかに ${rest.length}件`) : null,
    rest.length ? rows(rest.map(r => ({
      key: r.id, record: r.id, title: r.title, next: now(r), value: yen(r.fields.amount),
      action: next(r, manager), open: () => { shown = r.id; load() },
    })), { label: 'ほかの買い物' }) : null,
  ]
}

async function load(problem = '') {
  const app = document.getElementById('app')
  try {
    const [{ roles }, { records: rules }, { records }] = await Promise.all([
      ask('me.roles', {}), ask('records.query', { type: 'order_rule', state: ['draft', 'active'] }), ask('records.query', { type: 'purchase', state: Object.keys(STATE_LABELS), limit: 100 }),
    ])
    const manager = roles.includes('manager')
    const rule = rules.find(r => r.state === 'active')
    const missed = rule ? (await ask('compute.run', { name: 'missed_ok', input: {} })).answer.found : []
    draw(app, el('h1', { class: 'acb-title' }, '備品の購入'),
      problem ? el('p', { class: 'acb-error', role: 'alert' }, problem) : null,
      missed.length ? el('p', { class: 'acb-error', role: 'alert' }, `OK をもらわずに進んだ高い買い物が ${missed.length}件あります`) : null,
      ...(rule ? [...screen(records, manager), newPurchase(rule)] : setup(rules, manager)))
  } catch (err) { draw(app, el('p', { class: 'acb-error', role: 'alert' }, err.message)) }
  app.setAttribute('aria-busy', 'false')
}

window.acb.ready.then(() => load())
