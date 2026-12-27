// acb-kit ops: me.person, me.roles, people.names, records.query, records.create, records.act, records.ok_needed, records.request_ok, approvals.status
// 外のサイトに出す申請のタブ。一覧は「次にすること」だけを、自分の番の物から並べる。1件を開くと、次にすることと段の並びが出る。
// 言葉と申請の中身は words.js、次にすることと段は where.js、サイトで見た状況を入れる所は found.js、社内の OK は ok.js。
const { el, draw, ask, edit } = window.acbUi
const { errorText } = window.acbParts
const { type, step, heading, title, sentTo, contents } = window.request
const OPEN = ['returned', 'confirming', 'preparing', 'applied']
const DONE = ['approved', 'withdrawn']
const NUMBER = { key: 'number', label: '番号', kind: 'text' }
const APPLIED_ON = { key: 'applied_on', label: '出した日', kind: 'date' }

const now = { me: null, desk: false, names: {}, open: [], done: [], total: 0, problem: '', newKey: 0, shown: null }
/** この画面から始めた AI の回: 記録の id → 回の id。 */
const sending = new Map()
/** 準備中の申請で頼んだ社内の OK: 記録の id → ok.js の答え。 */
const oks = new Map()

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const seenNow = () => ({ seen_at: new Date().toISOString() })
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

/** 出す直前に聞き直す: OK を待っている間は、前の値のまま出さない。 */
async function notWaiting(r) {
  oks.set(r.id, await window.ok.read(call, r.id))
  if (oks.get(r.id).waiting) throw new Error('OK を待っています。出るまで、サイトには出せません')
}
/** AI の手順を始め、すぐに「届いたか確かめ中」へ移す（途中で止まっても、もう一度は出せないように）。 */
async function sendByAi(r) {
  await notWaiting(r)
  const { runId } = await window.acb.runs.start(r.id, step)
  sending.set(r.id, runId)
  window.acb.runs.watch(runId, () => {}, { onState: state => {
    // 止めた後に、相談の続きからまた動くこともある。
    if (state === 'running' || state === 'waiting') sending.set(r.id, runId)
    else sending.delete(r.id)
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
  preparing: r => (oks.get(r.id)?.waiting ? [more(r, withdraw(r, '出すのをやめる'))] : [
    // 中身がそろうまで、AI には渡さない。
    window.where.missing(r).length ? null : button(window.where.cameBack(r) ? 'AI に入れてもらって出し直す' : 'AI に入れてもらう', () => sendByAi(r), true),
    button('自分でサイトで出した', async () => {
      await notWaiting(r)
      const said = await askFor(`${r.title}を、自分でサイトに出しましたか？`, '出した', [NUMBER, APPLIED_ON], { applied_on: today() })
      if (said) await act(r, 'sent_myself', { ...said, ...seenNow(), applicant: now.me })
    }),
    more(r, withdraw(r, '出すのをやめる')),
  ]),
  confirming: r => (sending.has(r.id) ? [button('AIへの相談を開く', () => openTalk(r), true)] : [
    button('届いていた', async () => {
      const said = await askFor(`${r.title}は、サイトに届いていましたか？`, '届いていた', [NUMBER])
      if (said) await act(r, 'arrived', { ...said, ...seenNow() })
    }, true),
    button('届いていなかった', () => notArrived(r)),
  ]),
  applied: r => [...window.found(r, { button, act, askFor, seenNow }), more(r, fixNumber(r), withdraw(r, '取り下げた'))],
  returned: r => [button('直して出し直す', () => act(r, 'fix_again', { numbers_before: window.where.numbersBefore(r.fields), number: '' }), true), more(r, fixNumber(r), withdraw(r, '取り下げた'))],
  approved: r => [more(r, button('押し間違いを戻す', async () => {
    if (await ask({ title: `${r.title}は、まだ承認されていませんか？`, yes: '申請中に戻す' }, '承認を待っている所に戻します。戻したことは、経緯に残ります。')) await act(r, 'mistaken', { number: r.fields.number, applied_on: r.fields.applied_on })
  }))],
  // いま出している番号が無い物（一度も出していない・出し直す前にやめた）は、申請中には戻さない。
  withdrawn: r => (r.fields.number ? [more(r, button('押し間違いを戻す', async () => {
    const said = await askFor(`${r.title}は、サイトでまだ申請中ですか？ 番号と出した日を確かめてください`, '申請中に戻す', [NUMBER, APPLIED_ON], r.fields)
    if (said) await act(r, 'mistaken', said)
  }))] : []),
}
/** たまにしか押さない物は、ふだんの物と並べない。 */
const more = (r, ...buttons) => el('details', { key: `more ${r.id} ${r.state}`, class: 'more' }, el('summary', {}, 'ほか'), el('div', { class: 'acb-row' }, buttons))
const withdraw = (r, label) => button(label, async () => {
  const words = r.state === 'preparing' ? 'この申請は終わりになります。' : 'サイトで取り下げた後に押してください。ここで押しても、サイトの申請は取り下げられません。'
  if (await ask({ title: `${r.title}: ${label}`, yes: label, danger: true }, words)) await act(r, 'withdraw')
})
const fixNumber = r => button('番号を直す', async () => {
  const said = await askFor(`${r.title}の番号と出した日`, '直す', [NUMBER, APPLIED_ON], r.fields)
  if (said) await act(r, 'fix_number', said)
})

/** 申請の中身。準備中の担当は、見えている値を押してその場で直せる。 */
const words = (f, v) => (v == null || v === '' ? '未記入' : f.kind === 'money' ? window.acbUi.money(v) : f.kind === 'date' ? window.acbUi.date(v) : String(v))
const content = (r, f, editable) => el('div', { key: f.key, class: 'content' }, el('span', { class: 'acb-muted' }, `${f.label}: `), editable ? edit({
  id: `${r.id} ${f.key}`, label: `${r.title}の${f.label}`, kind: f.kind, value: r.fields[f.key], empty: '未記入', required: true,
  save: next => setContent(r, f, next).catch(error => error.message),
}) : el('span', { class: 'content-words' }, words(f, r.fields[f.key])))

/** 1つの欄を直す。社内の OK が要る値なら、書かずに OK を頼む。 */
async function setContent(r, f, next) {
  const input = { expectedVersion: r.version, args: { [f.key]: next } }
  const why = await window.ok.needed(call, r.id, 'set_contents', input)
  if (!why) { await act(r, 'set_contents', input.args); show(); return }
  const rest = window.where.missing(r).filter(label => label !== f.label)
  if (rest.length) return `先に、${rest.join('と')}を書いてください。OK を出す人が見ます`
  if (!await ask({ title: `${r.title}の${f.label}を ${words(f, next)} にする OK を頼みますか？`, yes: 'OK を頼む' }, why)) return 'まだ変えていません'
  await call('records.request_ok', { recordId: r.id, action: 'set_contents', input })
  await load()
  show()
  return { note: 'OK を頼みました' }
}

const ctx = r => ({ ok: oks.get(r.id), me: now.me, nameOf: id => now.names[id], sending: sending.has(r.id) })
const go = id => { now.shown = id; now.problem = ''; show() }

/** 1件の画面: 次にすることを1つだけ大きく、その下に段の並び。 */
function one(r) {
  const mine = r.fields.assignee === now.me
  const next = window.where.next(r, ctx(r))
  return [
    el('div', { class: 'acb-row' }, el('button', { type: 'button', class: 'acb-button', onclick: () => go(null) }, '一覧へ')),
    el('h1', { class: 'acb-title' }, r.title),
    problem(),
    el('section', { class: 'next', 'data-wait': next.wait, 'aria-label': '次にすること' },
      el('p', { class: 'next-what' }, next.what), next.reason ? el('p', { class: 'next-reason' }, next.reason) : null, next.detail ? el('p', {}, next.detail) : null,
      el('div', { class: 'acb-row' },
        mine ? NEXT[r.state](r) : DONE.includes(r.state) ? null : now.desk ? button('引き継ぐ', () => act(r, 'take_over', { assignee: now.me }), true) : el('span', { class: 'acb-muted' }, '進めるのは担当です。'))),
    el('ol', { class: 'steps', 'aria-label': '段の並び' }, window.where.steps(r, id => now.names[id]).map((s, i) => el('li', { 'data-at': s.at, 'aria-current': s.at === 'now' ? 'step' : null },
      el('b', {}, s.at === 'done' ? '✓' : String(i + 1)),
      el('span', { class: 'step-label' }, s.label, s.date ? el('span', { class: 'acb-muted' }, `　${s.date}`) : null, s.at === 'now' ? el('span', { class: 'acb-muted' }, '　今ここ') : null),
      s.notes.map(n => el('p', {}, n))))),
    el('section', { class: 'acb-card contents' }, el('strong', {}, '申請の中身'), contents.map(f => content(r, f, mine && r.state === 'preparing' && !oks.get(r.id)?.waiting))),
  ]
}

const line = r => {
  const next = window.where.next(r, ctx(r))
  return el('li', { key: r.id, class: 'acb-card line', 'data-record': r.id }, el('button', { type: 'button', 'aria-describedby': `next-${r.id}`, onclick: () => go(r.id) }, r.title), el('span', { id: `next-${r.id}` }, next.what))
}
/** 一覧: 自分が動く番の物が上、待っている物はその下。 */
function all() {
  const mine = now.open.filter(r => r.fields.assignee === now.me && !window.where.next(r, ctx(r)).wait)
  const waiting = now.open.filter(r => !mine.includes(r))
  const group = (label, records) => (records.length ? [el('h2', { class: 'group' }, `${label}（${records.length}件）`), el('ul', { class: 'acb-list', 'aria-label': label }, records.map(line))] : null)
  return [
    el('h1', { class: 'acb-title' }, heading),
    problem(),
    newOne(),
    now.total > now.open.length ? el('p', { class: 'acb-muted' }, `${now.total}件のうち ${now.open.length}件を出しています。`) : null,
    now.open.length ? null : el('p', { class: 'acb-muted' }, `進んでいる申請はありません。${title}を書いて［用意する］を押すと始まります。`),
    group('あなたの番', mine), group('待っている物', waiting),
    now.done.length ? el('details', {}, el('summary', {}, '終わった申請'), el('ul', { class: 'acb-list' }, now.done.map(line))) : null,
  ]
}
const problem = () => (now.problem ? el('p', { class: 'acb-error', role: 'alert' }, now.problem) : null)

const newOne = () => el('div', { key: `new ${now.newKey}`, class: 'acb-row' }, el('input', { id: 'new-title', class: 'field', 'aria-label': title, placeholder: title }), button('用意する', async () => {
  const name = document.getElementById('new-title').value.trim()
  if (!name) throw new Error(`${title}を書いてください`)
  const { record } = await call('records.create', { type, title: name, requestId: `new-${crypto.randomUUID()}`, fields: { assignee: now.me, prepared_on: today(), sent_to: sentTo } })
  now.newKey += 1
  await load()
  now.shown = record.id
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
  const asked = now.open.filter(r => r.state === 'preparing')
  oks.clear()
  for (let i = 0; i < asked.length; i += 4) await Promise.all(asked.slice(i, i + 4).map(async r => oks.set(r.id, await window.ok.read(call, r.id))))
  now.total = open.total
}
function show() {
  const shown = [...now.open, ...now.done].find(r => r.id === now.shown)
  draw(document.getElementById('app'), el('div', { key: shown ? shown.id : 'all', class: 'acb-page' }, ...(shown ? one(shown) : all())))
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
