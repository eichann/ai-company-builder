// acb-kit ops: me.person, people.names, records.query, records.act, ui.open
// 日を聞いて決める仕事のタブ: 担当の番の1件を一番上に大きく出し、ほかは1行ずつ。名前を押すと、その1件が上に出る。

// ── 仕事ごとに変える所 ──
const WORK = {
  type: 'order_line',
  heading: '納期の確認',
  /** 決める日の名前（型の settled_on と同じ言葉） */
  day: '全部がこちらに届く日',
  whatIs: '品名',
  what: r => `${r.title}（数量 ${r.fields.quantity}）`,
  facts: r => [{ label: '発注番号', value: `${r.fields.order_no} の ${r.fields.line_no}` }],
  none: '確かめている納期はありません',
}

// ── ここから下は、どの仕事でも同じ ──
const { el, draw, ask: askFirst, card, rows, day } = window.acbUi
const { errorText } = window.acbParts
const OPEN = ['replied', 'to_write', 'to_send', 'waiting', 'preparing'] // 担当が動く順
const MOST = 200 // 1回に読める数
let shown = null // 名前を押して上に出した1件の id

async function ask(op, args) {
  const answer = await window.acb.call(op, args)
  if (!answer.ok) throw new Error(errorText(answer))
  return answer.data
}
/** 押した後にうまくいかなければ、その文を一番上に出す。 */
const pressed = run => async () => { try { await run() } catch (err) { await load(err.message) } }
async function act(r, action, extra = {}) {
  await ask('records.act', { recordId: r.id, action, expectedVersion: r.version, ...extra })
  shown = r.id // 押した後の様子を、そのまま見せる
  await load()
}

const lines = text => (text || '').split('\n')
/** 答えの1行目が読み取り、その下が相手の言葉。 */
const reading = r => lines(r.fields.answer)[0]
const words = r => lines(r.fields.answer).slice(1).join('\n').trim()
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10) }
function late(r, date) {
  const days = r.fields.wished && date ? Math.round((Date.parse(date) - Date.parse(r.fields.wished)) / 86_400_000) : 0
  return days > 0 ? `希望より${days}日遅い` : ''
}

/** 長い文を1つ書いてもらって、操作に渡す。 */
async function write(r, action, { title, yes, label, start = '', hint, pass }) {
  const text = el('textarea', { 'aria-label': label, rows: '6' })
  text.value = start
  if (await askFirst({ title, yes, check: () => (text.value.trim() ? '' : `${label}を書いてください`) }, hint ? el('p', { class: 'acb-muted' }, hint) : null, text)) await act(r, action, pass(text.value.trim()))
}
const again = r => ({ label: 'もう一度聞く', onclick: pressed(() => write(r, 'ask_again', {
  title: 'もう一度聞きますか？', yes: '聞く文に戻す', label: '聞き直すわけ', start: r.state === 'replied' ? reading(r) : '', hint: 'これを見て、AI が聞く文を書き直します。', pass: note => ({ note }),
})) })
const inquiry = (r, label) => ({ label, onclick: pressed(() => write(r, 'write_myself', { title: '聞く文', yes: 'この文にする', label: '聞く文', start: r.fields.inquiry || '', pass: text => ({ args: { inquiry: text } }) })) })

/** 日を入れる欄。過ぎた日は選べない。希望より遅ければ、入れたその場で言う。 */
const field = r => `day-${r.id}`
/** 日が入るまで青いボタンは無い: 決めるか聞き直すかは、答えを読んでから。入ったら［この日で決める］（並びの1つ目）が青い。 */
const dayIn = r => Boolean(document.getElementById(field(r))?.value)
const dayField = r => el('div', { class: 'acb-row' }, el('span', { 'aria-hidden': 'true' }, WORK.day),
  el('input', { id: field(r), type: 'date', class: 'acb-ui-input', style: 'width: auto', 'aria-label': WORK.day, min: today(), oninput: e => {
    document.getElementById(`${field(r)}-late`).textContent = late(r, e.target.value)
    e.target.closest('.acb-ui-card').querySelector('.acb-ui-card-press button').toggleAttribute('data-primary', dayIn(r))
  } }),
  el('span', { id: `${field(r)}-late`, class: 'acb-muted', role: 'status' }))
async function settle(r) {
  const date = document.getElementById(field(r)).value
  if (!date) throw new Error(`「${WORK.day}」を入れてください`)
  if (date < today()) throw new Error('過ぎた日では決められません')
  await act(r, 'settle', { args: { settled_on: date } })
}

/** その状態で、担当に見せる物と次の一歩。 */
const AT = {
  replied: r => { const decide = { label: 'この日で決める', onclick: pressed(() => settle(r)) }; return { title: '答えを見て、決める番です', big: [{ label: '相手の答え', value: reading(r) }], values: [{ label: '相手の言葉', value: words(r), long: true }], own: dayField(r), primary: dayIn(r) ? decide : null, others: [dayIn(r) ? null : decide, again(r)] } },
  to_write: r => ({ title: '聞く文を書く番です', primary: inquiry(r, '聞く文を書く'), note: '足りない事は、記録の経緯にあります' }),
  to_send: r => ({ title: '聞く文を送る番です', values: [{ label: '宛先', value: r.fields.mail_to }, { label: '聞く文', value: r.fields.inquiry, long: true }],
    primary: { label: '送った', onclick: pressed(() => act(r, 'sent')) }, others: [inquiry(r, '文を直す')], note: '自分のメールで送ってから押します' }),
  waiting: r => ({ title: '返事を待っています', values: [{ label: '電話', value: r.fields.phone }, { label: '聞いた文', value: r.fields.inquiry, long: true }],
    primary: { label: '相手の答えを書く', onclick: pressed(() => write(r, 'answered', { title: '相手の答え', yes: '書いておく', label: '相手の答え', hint: '1行目に分かった事を1文で、その下に相手の言葉をそのまま。', pass: text => ({ args: { answer: text } }) })) },
    others: [again(r)], note: '返事を横の相談に貼って頼むと、AI が読んで書きます' }),
  preparing: r => ({ title: '聞く文を用意しています', running: true, others: [inquiry(r, '自分で書く')] }),
  settled: r => ({ title: '決まりました', done: true, big: [{ label: WORK.day, value: day(r.fields.settled_on), from: late(r, r.fields.settled_on) }], values: [{ label: '相手の答え', value: r.fields.answer, long: true }], others: [again(r)] }),
}

const turnOf = (r, names) => `${names[r.fields.assignee] || '担当の人'}の番です`

function one(r, me, names) {
  const mine = r.fields.assignee === me
  const at = AT[r.state](r)
  const wished = { label: '希望の日', value: day(r.fields.wished) }
  const old = !['replied', 'settled'].includes(r.state) && r.fields.answer
  return card({
    key: `${r.id}-${r.version}`, record: r.id, title: mine || at.done ? at.title : turnOf(r, names), where: r.fields.counterpart,
    state: at.done ? 'done' : at.running ? 'running' : mine && r.state !== 'waiting' ? 'ask' : 'awaiting',
    // まだ答えの無い間は、希望の日が一番大事な値
    keyValues: at.big || [wished],
    values: [{ label: WORK.whatIs, value: WORK.what(r) }, at.big ? wished : null, ...(at.values || [])],
    primary: mine ? at.primary : null,
    others: [...(mine ? at.others : []), { label: `「${r.title}」を開く`, onclick: pressed(() => ask('ui.open', { target: 'record', recordId: r.id })) }],
    note: mine ? at.note : '',
    more: [...WORK.facts(r).map(f => el('p', {}, `${f.label}: ${f.value}`)), old ? el('p', { style: 'white-space: pre-wrap' }, `前に聞いた時の答え: ${r.fields.answer}`) : null],
  }, mine ? at.own : null)
}
const row = (r, me, names) => ({ key: r.id, record: r.id, title: WORK.what(r), next: r.state === 'settled' ? AT.settled(r).title : r.fields.assignee !== me ? turnOf(r, names) : r.state === 'replied' ? reading(r) : AT[r.state](r).title, value: r.state === 'settled' ? day(r.fields.settled_on) : '', open: () => { shown = r.id; load() } })

async function load(problem = '') {
  const app = document.getElementById('app')
  try {
    const { id: me } = await ask('me.person', {})
    // 自分の物を別に読む: 全体が多くても、自分の番が抜けない
    const [{ records: own }, { records: all }, { records: done }] = await Promise.all([
      ask('records.query', { type: WORK.type, state: OPEN, fields: { assignee: me }, limit: MOST }), ask('records.query', { type: WORK.type, state: OPEN, limit: MOST }), ask('records.query', { type: WORK.type, state: ['settled'], sort: { field: 'settled_on', order: 'desc' }, limit: 20 }),
    ])
    const records = [...new Map([...own, ...all].map(r => [r.id, r])).values()]
    const turn = r => OPEN.indexOf(r.state) + (r.fields.assignee === me ? 0 : OPEN.length)
    const open = [...records].sort((a, b) => turn(a) - turn(b) || (a.fields.wished || '9').localeCompare(b.fields.wished || '9'))
    const first = [...open, ...done].find(r => r.id === shown) || open[0]
    const others = [...new Set([...open, ...done].map(r => r.fields.assignee))].filter(id => id && id !== me)
    const { people: names } = others.length ? await ask('people.names', { ids: others }) : { people: {} }
    const rest = open.filter(r => r !== first), settled = done.filter(r => r !== first)
    draw(app, el('h1', { class: 'acb-title' }, WORK.heading),
      problem ? el('p', { class: 'acb-error', role: 'alert' }, problem) : null,
      first ? one(first, me, names) : el('p', { class: 'acb-muted' }, WORK.none),
      rest.length ? rows(rest.map(r => row(r, me, names)), { label: 'ほかの物' }) : null,
      all.length === MOST ? el('p', { class: 'acb-muted' }, '多いので、一部だけ出しています') : null,
      settled.length ? el('details', { key: 'settled' }, el('summary', {}, `決まった物（${done.length === 20 ? '一部の' : ''}${settled.length}件）`), rows(settled.map(r => row(r, me, names)), { label: '決まった物' })) : null)
  } catch (err) { draw(app, el('p', { class: 'acb-error', role: 'alert' }, err.message)) }
  app.setAttribute('aria-busy', 'false')
}

window.acb.ready.then(() => load())
// 横の相談で AI が答えを書いた後、画面に戻った時に新しくする。
window.addEventListener('focus', () => load())
