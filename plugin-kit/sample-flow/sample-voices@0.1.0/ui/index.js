// acb-kit ops: me.roles, records.query, records.act
// 社内の声のタブ: AI が作り終えた案のうち、はっきりしない物だけを見て、まとめて1回で決める。
// 上から、1行の要約・案の表とボタン・決まった声の一覧・AI の案との違いの件数。並べ方は自由に変えてよい。
const { el, draw, table, batch, copy } = window.acbUi
const { errorText } = window.acbParts
const { FIELDS, OPTIONS, reasonsToLook, putRight } = window.voices
const STATES = { handling: '係が対応中', replied: '返事をした' }
/** 決まった声は、新しく決めた順にここまで読む。 */
const MOST = 1000

const dayOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const today = () => dayOf(new Date())
const monthAgo = () => { const d = new Date(); d.setDate(d.getDate() - 30); return dayOf(d) }

async function call(op, args) {
  const answer = await window.acb.call(op, args)
  if (!answer.ok) throw new Error(errorText(answer))
  return answer.data
}
/** 一度に読めるのは 200 件なので、続きを読む。 */
async function readAll(query, most = Infinity) {
  const records = []
  for (;;) {
    const page = await call('records.query', { type: 'voice', ...query, limit: 200, offset: records.length })
    records.push(...page.records)
    if (!page.records.length || records.length >= Math.min(page.total, most)) {
      // 読んでいる間に進んだ記録があっても、同じ物を2つ出さない。
      return { records: [...new Map(records.map(r => [r.id, r])).values()], total: page.total }
    }
  }
}

const plan = batch({
  label: 'AI が作った案', verb: '決める', empty: '確かめる案はありません。',
  fields: FIELDS.map(f => ({ ...f, required: true, empty: '選ぶ' })),
  // 見てほしい物は、人が直すか「入れる」に印を付けるまで決まらない。
  hold: p => p.look.length > 0,
  // 見てほしい物を上に。はっきりしている物は、件数のボタンの下に閉じておく（一緒に決まる）。
  order: (p, { state }) => (state === 'refused' ? 0 : p.look.length ? 1 : 2),
  aside: { label: 'はっきりしている物', when: p => !p.look.length },
  columns: [
    { key: 'look', label: '見てほしい訳', value: p => p.look.join('・') },
    { key: 'body', label: '声の本文', value: p => p.body },
  ],
  send: p => window.acb.call('records.act', { recordId: p.id, action: 'decide', expectedVersion: p.version, args: { ...p.after, decided_on: today() } }),
  load: () => load(),
})
const proposalOf = v => ({
  id: v.id, version: v.version, title: v.title, body: v.fields.body, why: v.fields.ai_reason, look: reasonsToLook(v, today()),
  before: Object.fromEntries(FIELDS.map(f => [f.key, v.fields[f.key]])),
  after: Object.fromEntries(FIELDS.map(f => [f.key, v.fields[`ai_${f.key}`]])),
})

const decided = table({
  label: '決まった声', pin: 1, empty: '決まった声は、まだありません。', sort: { key: 'due', dir: 'asc' },
  columns: [
    { key: 'title', label: '件名', value: v => v.title },
    { key: 'state', label: '進み', value: v => STATES[v.state] },
    { key: 'category', label: '分け方', value: v => OPTIONS.category[v.fields.category] },
    { key: 'section', label: '受け持つ係', value: v => OPTIONS.section[v.fields.section] },
    { key: 'due', label: '返事の期限', kind: 'date', value: v => v.fields.due },
    { key: 'right', label: '案から直した所', value: v => putRight(v).join('・') },
    { key: 'next', label: '次の一歩', cell: v => (v.state === 'handling' ? el('button', { type: 'button', class: 'acb-button', 'aria-label': `${v.title}に返事をした`, onclick: () => replied(v) }, '返事をした') : null) },
  ],
})
const copyDecided = copy(decided)

let organizer = false
let problem = ''

async function load() {
  const [arrived, checking, done, month] = await Promise.all([
    call('records.query', { type: 'voice', state: ['arrived'], countOnly: true }),
    readAll({ state: ['checking'] }),
    readAll({ state: Object.keys(STATES), sort: { field: 'decided_on', order: 'desc' } }, MOST),
    readAll({ state: Object.keys(STATES), fields: { decided_on: { gte: monthAgo() } } }),
  ])
  const proposals = checking.records.map(proposalOf)
  plan.set(proposals)
  decided.set(done.records)
  const look = proposals.filter(p => p.look.length).length
  // AI の案があった物だけ（自分で分けた声は数えない）。
  const proposed = month.records.filter(v => v.fields.ai_reason)
  const right = proposed.filter(v => putRight(v).length).length
  draw(document.getElementById('app'),
    el('h1', { class: 'acb-title' }, '社内の声'),
    el('p', {}, proposals.length
      ? `AI の案が ${proposals.length}件できています。見てほしい物は ${look}件、はっきりしている物は ${proposals.length - look}件です。`
      : '確かめる案はありません。', arrived.total ? `AI が案を作っている声が ${arrived.total}件あります。` : ''),
    problem ? el('p', { class: 'acb-error', role: 'alert' }, problem) : null,
    el('div', { class: 'acb-row' }, el('button', { type: 'button', class: 'acb-button', onclick: () => again() }, '読み直す')),
    organizer ? plan.el : el('p', { class: 'acb-muted' }, '案を決めるのは、声の取りまとめ役です。'),
    el('h2', { class: 'acb-title' }, '決まった声'),
    done.total > done.records.length ? el('p', { class: 'acb-muted' }, `${done.total}件のうち、新しく決めた ${done.records.length}件を出しています。`) : null,
    copyDecided, decided.el,
    el('p', { class: 'acb-muted' }, `この1か月、AI の案のまま決まった物 ${proposed.length - right}件・直した物 ${right}件`))
}

async function replied(voice) {
  const answer = await window.acb.call('records.act', { recordId: voice.id, action: 'replied', expectedVersion: voice.version })
  await again(answer.ok ? '' : errorText(answer))
}

async function again(said = '') {
  problem = said
  try { await load() } catch (error) { document.getElementById('app').prepend(el('p', { class: 'acb-error', role: 'alert' }, error.message)) }
}

window.acb.ready.then(async () => {
  const app = document.getElementById('app')
  try {
    organizer = (await call('me.roles', {})).roles.includes('organizer')
    await load()
  } catch (error) { draw(app, el('p', { class: 'acb-error', role: 'alert' }, error.message)) }
  app.setAttribute('aria-busy', 'false')
})
