// acb-kit ops: me.person, me.roles, people.names, records.query, records.create, records.act
// 外のサイトに出す申請のタブ。1件ごとに「今どこで止まっていて、次に何をするか」の1行と、次に押す物を出す。
// 言葉と申請の中身は words.js、1行の文は where.js、サイトで見た状況を入れる所は found.js。
const { el, draw, ask, edit } = window.acbUi
const { errorText } = window.acbParts
const { type, step, heading, title, sentTo, contents } = window.request
const STATES = { preparing: '準備中', confirming: '届いたか確かめ中', applied: '申請中', returned: '差し戻し', approved: '承認', withdrawn: '取り下げ' }
const OPEN = ['returned', 'confirming', 'preparing', 'applied']
const DONE = ['approved', 'withdrawn']
const NUMBER = { key: 'number', label: '番号', kind: 'text' }
const APPLIED_ON = { key: 'applied_on', label: '出した日', kind: 'date' }

const now = { me: null, desk: false, names: {}, open: [], done: [], total: 0, problem: '', newKey: 0 }
/** この画面から始めた AI の回: 記録の id → 回の id。 */
const sending = new Map()

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
async function call(op, args) {
  const answer = await window.acb.call(op, args)
  if (!answer.ok) throw new Error(errorText(answer))
  return answer.data
}
const button = (label, run, primary) => el('button', { type: 'button', class: 'acb-button', 'data-primary': primary === true, onclick: async () => {
  now.problem = ''
  try { await run() } catch (error) { now.problem = error.message; await load().catch(() => {}) }
  show()
} }, label)
async function act(r, action, args) {
  await call('records.act', { recordId: r.id, action, expectedVersion: r.version, ...(args ? { args } : {}) })
  await load()
}

/** 欄に書いてもらう窓。全部書いて押した時だけ { 欄: 値 }、やめたら null。 */
async function askFor(question, yes, fields, before = {}) {
  const inputs = fields.map(f => el(f.kind === 'long_text' ? 'textarea' : 'input', { 'aria-label': f.label, type: f.kind === 'date' ? 'date' : null, value: before[f.key] ?? '' }))
  const read = () => fields.map((f, i) => edit.read(f.kind, inputs[i].value.trim(), { required: true }))
  const check = () => read().map((v, i) => (v.error ? `${fields[i].label}: ${v.error}` : '')).filter(Boolean).join('。')
  const ok = await ask({ title: question, yes, check }, ...fields.map((f, i) => el('label', {}, f.label, inputs[i])))
  return ok ? Object.fromEntries(read().map((v, i) => [fields[i].key, v.value])) : null
}

/** AI の手順を始め、すぐに「届いたか確かめ中」へ移す（途中で止まっても、もう一度は出せないように）。 */
async function sendByAi(r) {
  const { runId } = await window.acb.runs.start(r.id, step)
  sending.set(r.id, runId)
  window.acb.runs.watch(runId, () => {}, { onState: state => {
    if (state === 'running' || state === 'waiting') return
    sending.delete(r.id)
    load().then(show, () => {})
  } })
  // AI が先に同じ印を付けていれば、断られてよい（読み直すと「届いたか確かめ中」になっている）。
  await act(r, 'start_sending', { applied_on: today(), applicant: now.me }).catch(load)
}
async function notArrived(r) {
  // AI がまだ入れている間は「届いていない」と言えない。
  const runs = await window.acb.runs.list(r.id)
  if (runs.some(run => run.state === 'running' || run.state === 'waiting')) throw new Error('AI がまだ作業しています。「AIへの相談」で終わるのを待つか、止めてから押してください')
  await act(r, 'not_arrived')
}
async function openTalk(r) {
  const answer = await window.acb.call('runs.open', { runId: sending.get(r.id) })
  if (!answer.ok) throw new Error('この画面からは開けませんでした。右の「AIへの相談」で見られます')
}

/** 次に押す物。最初の1つが、ふつうの続き。 */
const NEXT = {
  preparing: r => [
    button(r.fields.numbers_before ? 'AI に入れてもらって出し直す' : 'AI に入れてもらう', () => sendByAi(r), true),
    button('自分でサイトで出した', async () => {
      const said = await askFor(`${r.title}を、自分でサイトに出しましたか？`, '出した', [NUMBER, APPLIED_ON], { applied_on: today() })
      if (said) await act(r, 'sent_myself', { ...said, applicant: now.me })
    }),
    withdraw(r, '出すのをやめる'),
  ],
  confirming: r => (sending.has(r.id) ? [button('AIへの相談を開く', () => openTalk(r), true)] : [
    button('届いていた', async () => {
      const said = await askFor(`${r.title}は、サイトに届いていましたか？`, '届いていた', [NUMBER])
      if (said) await act(r, 'arrived', said)
    }, true),
    button('届いていなかった', () => notArrived(r)),
  ]),
  applied: r => [...window.found(r, { button, act, askFor }), fixNumber(r), withdraw(r, '取り下げた')],
  returned: r => [button('直して出し直す', () => act(r, 'fix_again', { numbers_before: window.where.numbersBefore(r.fields) }), true), fixNumber(r), withdraw(r, '取り下げた')],
}
const withdraw = (r, label) => button(label, async () => {
  const words = r.state === 'preparing' ? 'この申請は終わりになり、あとから戻せません。' : 'サイトで取り下げた後に押してください。ここで押しても、サイトの申請は取り下げられません。'
  if (await ask({ title: `${r.title}: ${label}`, yes: label, danger: true }, words)) await act(r, 'withdraw')
})
const fixNumber = r => button('番号を直す', async () => {
  const said = await askFor(`${r.title}の番号と出した日`, '直す', [NUMBER, APPLIED_ON], r.fields)
  if (said) await act(r, 'fix_number', said)
})

/** 申請の中身。準備中の担当は、見えている値を押してその場で直せる。 */
const content = (r, f) => el('div', { key: f.key }, el('span', { class: 'acb-muted' }, `${f.label}: `), edit({
  id: `${r.id} ${f.key}`, label: `${r.title}の${f.label}`, kind: f.kind, value: r.fields[f.key], empty: '未記入', required: true,
  save: async next => { try { await act(r, 'set_contents', { [f.key]: next }); show() } catch (error) { return error.message } },
}))
const words = (r, f) => { const v = r.fields[f.key]; return v == null || v === '' ? '未記入' : f.kind === 'money' ? window.acbUi.money(v) : f.kind === 'date' ? window.acbUi.date(v) : String(v) }
const fact = (label, value) => (value ? el('div', {}, el('span', { class: 'acb-muted' }, `${label}: `), value) : null)

function card(r) {
  const mine = r.fields.assignee === now.me
  const editable = mine && r.state === 'preparing'
  return el('li', { key: r.id, class: 'acb-card', 'data-record': r.id },
    el('div', { class: 'acb-row' }, el('strong', {}, r.title), el('span', { class: 'acb-chip', 'data-tone': r.state === 'approved' ? 'done' : null }, STATES[r.state]), el('span', { class: 'acb-muted' }, `担当: ${now.names[r.fields.assignee] || '分かりません'}`)),
    el('p', { class: 'where' }, window.where.line(r, id => now.names[id], sending.has(r.id))),
    fact('差し戻しの理由', ['returned', 'preparing'].includes(r.state) ? r.fields.return_reason : ''),
    fact('前の番号', r.fields.numbers_before),
    el('div', { class: 'acb-row' }, contents.map(f => (editable ? content(r, f) : fact(f.label, words(r, f))))),
    DONE.includes(r.state) ? null : el('div', { class: 'acb-row' },
      mine ? NEXT[r.state](r) : now.desk ? button('引き継ぐ', () => act(r, 'take_over', { assignee: now.me }), true) : el('span', { class: 'acb-muted' }, '進めるのは担当です。')))
}

const newOne = () => el('div', { key: `new ${now.newKey}`, class: 'acb-row' }, el('input', { id: 'new-title', 'aria-label': title, placeholder: title }), button('用意する', async () => {
  const name = document.getElementById('new-title').value.trim()
  if (!name) throw new Error(`${title}を書いてください`)
  await call('records.create', { type, title: name, requestId: `new-${crypto.randomUUID()}`, fields: { assignee: now.me, sent_to: sentTo } })
  now.newKey += 1
  await load()
}))

async function load() {
  const [open, done] = await Promise.all([
    call('records.query', { type, state: OPEN, limit: 200 }),
    call('records.query', { type, state: DONE, limit: 20 }),
  ])
  const ids = [...new Set([...open.records, ...done.records].flatMap(r => [r.fields.assignee, r.fields.applicant]).filter(Boolean))].slice(0, 200)
  if (ids.length) now.names = (await call('people.names', { ids })).people
  now.open = open.records.sort((a, b) => OPEN.indexOf(a.state) - OPEN.indexOf(b.state))
  now.done = done.records
  now.total = open.total
}
function show() {
  draw(document.getElementById('app'),
    el('h1', { class: 'acb-title' }, heading),
    now.problem ? el('p', { class: 'acb-error', role: 'alert' }, now.problem) : null,
    newOne(),
    now.total > now.open.length ? el('p', { class: 'acb-muted' }, `${now.total}件のうち ${now.open.length}件を出しています。`) : null,
    now.open.length ? el('ul', { class: 'acb-list' }, now.open.map(card)) : el('p', { class: 'acb-muted' }, `進んでいる申請はありません。${title}を書いて［用意する］を押すと始まります。`),
    now.done.length ? el('details', {}, el('summary', {}, '終わった申請'), el('ul', { class: 'acb-list' }, now.done.map(card))) : null)
}

window.acb.ready.then(async () => {
  try {
    const [person, held] = await Promise.all([call('me.person', {}), call('me.roles', {})])
    now.me = person.id
    now.desk = held.roles.includes('desk')
    await load()
  } catch (error) { now.problem = error.message }
  show()
  document.getElementById('app').setAttribute('aria-busy', 'false')
})
