// 法人営業（見本）の画面の外側: 案件の一覧と、開いた案件の「商談のあと・提案書・見積・お礼のメール」。画面ごとの中身は screens/ に1つずつ。
//
// Read once, then only what changed: changes.since says which records changed (no content) and they are read again, so
// an approval given on a phone or the AI's work shows on the open screen by itself. The AI's runs come as events
// (acb.runs.watch) and its questions are answered here (acb.runs.answer); sending is ACB's own window, never this
// screen's (acb.runs.confirm). Consulting the AI is ACB's chat: the screen tells it what is open (acb.screen.context),
// puts words into it (consult.open; the person sends them) and draws what it hands back (acb.consult.watch).
// acb-kit ops: records.query, records.get, records.count, records.sum, records.act, people.names, approvals.request, compute.run, ui.open
const { el, icon, call, button, screens, man, stageLabel, openWait } = window.desk
const { errorText } = window.acbParts

const app = document.getElementById('app')
const TABS = screens.filter(s => s.id !== 'list')
const state = { deals: [], sums: new Map(), people: {}, news: [], seen: new Set(), open: null, view: 'after', deal: null, uis: new Map(), marks: new Map(), arrived: null, error: '' }
const ui = (dealId, screen) => { const key = `${dealId}/${screen}`; if (!state.uis.has(key)) state.uis.set(key, {}); return state.uis.get(key) }
const watching = new Map()

// ---- reading -------------------------------------------------------------------------------------------------

const data = async (op, args) => { const r = await call(op, args); if (!r.ok) throw new Error(errorText(r)); return r.data }

async function loadList() {
  const [deals, counts, sums, news] = await Promise.all([
    data('records.query', { type: 'deal', state: ['open'], sort: { field: 'next_due', order: 'asc' }, limit: 200 }),
    data('records.count', { type: 'deal', by: 'stage', state: ['open'] }),
    data('records.sum', { type: 'deal', field: 'amount', by: 'stage', state: ['open'] }),
    data('records.history', {}),
  ])
  state.deals = deals.records
  state.sums = new Map((counts.groups || []).map(g => [g.value, { count: g.count, total: ((sums.groups || []).find(s => s.value === g.value) || { total: 0 }).total }]))
  state.news = news.changes
  const ids = [...new Set(state.deals.map(d => d.fields.assignee).filter(Boolean))]
  if (ids.some(id => !state.people[id])) state.people = (await data('people.names', { ids })).people
}

/** Everything about the open deal; `runs` are followed as they come. */
async function loadDeal(id) {
  const [got, linked, history, asked, docs] = await Promise.all([
    data('records.get', { recordId: id }), data('records.linked', { recordId: id }), data('records.history', { recordId: id }), data('approvals.status', { recordId: id }), data('documents.read', { recordId: id }),
  ])
  if (id !== state.open) return
  const before = state.deal && state.deal.record.id === id ? state.deal : null
  state.deal = {
    record: got.record, linked: linked.items, changes: history.changes, approvals: asked.approvals, approvers: asked.approvers, documents: docs.documents,
    runs: before ? before.runs : new Map(), marks: state.marks.get(id) || new Map(),
    run(step) { const all = [...this.runs.values()].filter(r => r.step === step); return all[all.length - 1] || null },
  }
  // A passage the consultation just changed is brought into view.
  const marks = d => (d ? d.documents.flatMap(x => x.blocks.filter(b => b.changedAt).map(b => b.id)) : [])
  if (before) state.reveal = marks(state.deal).find(b => !marks(before).includes(b)) || state.reveal
  if (!before) for (const r of (await acb.runs.list(id)).reverse()) if (id === state.open) follow(id, r.runId, r.step, r.state)
}

function follow(dealId, runId, step, at) {
  const runs = state.deal.runs
  if (runs.has(runId)) return
  const run = { runId, step, state: at || 'running', events: [], get wait() { return openWait(this.events) } }
  runs.set(runId, run)
  watching.set(runId, acb.runs.watch(runId, e => { run.events.push(e); draw() }, { onState: s => { run.state = s; draw() } }))
}

/** What changed since the last read (ids only), then those are read again. */
async function watchChanges(after) {
  const r = await call('changes.since', after === null ? {} : { after })
  if (!r.ok) { setTimeout(() => void watchChanges(after), 3000); return }
  if (r.data.recordIds.length) await refresh(r.data.recordIds)
  setTimeout(() => void watchChanges(r.data.seq), Math.max(200, r.data.retryAfterMs))
}
async function refresh(ids) {
  try {
    await loadList()
    if (state.open && ids.includes(state.open)) await loadDeal(state.open)
  } catch (e) { state.error = e.message }
  draw()
}

// ---- doing ---------------------------------------------------------------------------------------------------

/** Run one thing the person pressed: what went wrong is said on the screen, and the deal is read again. */
async function doing(fn) {
  state.error = ''
  try { await fn() } catch (e) { state.error = e.message }
  if (state.open) await refresh([state.open])
}

Object.assign(window.desk.app, {
  redraw: () => draw(true),
  /** Something came in by itself: drawn, but never from under a press. */
  update: () => draw(),
  deals: () => state.deals,
  open: (id, view) => void openDeal(id, view),
  show(view) { state.view = view; state.error = ''; scrollTo = 0; draw(true) },
  openRecord: id => void call('ui.open', { target: 'record', recordId: id }),
  correct: (field, value) => doing(async () => { await data('records.correct', { recordId: state.open, field, value, expectedVersion: state.deal.record.version }) }),
  undo: changeId => doing(async () => { await data('records.undo', { changeId }) }),
  /** The outside systems' side of the open deal. */
  outside: () => doing(async () => { const r = await data('outside.open', { recordId: state.open }); if (!r.opened) throw new Error('外での見え方は、書き出したデモの中でだけ見られます') }),
  act: (action, args) => doing(async () => { await data('records.act', { recordId: state.open, action, expectedVersion: state.deal.record.version, args }) }),
  askApproval: (operation, fields) => doing(async () => { await data('approvals.request', { recordId: state.open, operation, input: { expectedVersion: state.deal.record.version, fields } }) }),
  start: step => doing(async () => { const id = state.open; const { runId } = await acb.runs.start(id, step); if (id === state.open) follow(id, runId, step) }),
  answer: (run, choice) => doing(() => acb.runs.answer(run.runId, run.wait.waitId, { choice })),
  confirm: run => doing(() => acb.runs.confirm(run.runId, run.wait.waitId)),
  compute: async (name, input) => (await data('compute.run', { name, input })).answer,
  /** Words for ACB's consultation, and the part of the document they are about. The person sends them there. */
  consult: (text, documentId, blockId, done) => doing(async () => { const r = await data('consult.open', { recordId: state.open, text, documentId, blockId }); if (!r.opened) throw new Error('ここからは「AIへの相談」を開けません'); done() }),
  person: id => (state.people[id] || '').replace(/（.*）$/, ''),
})

async function openDeal(id, view) {
  if (id !== state.open) {
    for (const stop of watching.values()) stop()
    watching.clear()
    state.open = id
    state.deal = null
  }
  Object.assign(state, { view: view || 'after', error: '' })
  state.seen.add(id)
  scrollTo = 0
  if (state.arrived === id) state.arrived = null
  draw(true)
  if (!state.deal) await refresh([id])
}

function showList() {
  for (const stop of watching.values()) stop()
  watching.clear()
  Object.assign(state, { open: null, deal: null, error: '' })
  ui('', 'list').stage = null
  scrollTo = 0
  draw(true)
  void refresh([])
}

// ---- drawing -------------------------------------------------------------------------------------------------

function head() {
  const back = el('button', { type: 'button', class: 'crumb', 'aria-current': state.open ? false : 'page', onclick: showList }, '案件の一覧')
  return el('header', { class: 'desk-head' },
    el('nav', { class: 'crumbs', 'aria-label': '今いる所' }, back, state.open ? [icon('right'), el('span', { 'aria-current': 'true', 'aria-label': (state.deals.find(d => d.id === state.open) || {}).title }, (state.deals.find(d => d.id === state.open) || { fields: {} }).fields.customer)] : null),
    state.open && state.deal ? dealHead(state.deal) : null)
}
function dealHead(deal) {
  const f = deal.record.fields
  const fact = (label, value) => el('div', {}, el('dt', {}, label), el('dd', {}, value))
  return el('div', { class: 'deal-head' },
    el('div', { class: 'deal-title' }, el('h1', {}, f.customer), el('p', {}, f.purpose)),
    el('dl', { class: 'deal-facts' }, fact('段階', stageLabel(f.stage)), fact('確度', window.desk.CONFIDENCE[f.confidence] || '—'), fact('金額', man(f.amount)), fact('受注予定日', window.desk.day(f.close_date) || '—')),
    el('nav', { class: 'tabs', 'aria-label': 'この案件の画面' }, TABS.map(s => {
      const note = s.note(deal)
      return el('button', { type: 'button', class: 'tab', 'aria-label': s.label, 'aria-current': s.id === state.view ? 'page' : false, 'data-tone': note.tone || false, onclick: () => window.desk.app.show(s.id) }, el('b', {}, s.label), el('span', {}, note.text))
    })))
}

let pressing = false
let waitingDraw = false
let scrollTo = null
// A redraw between pressing and letting go would take the button away from under the finger: it waits.
addEventListener('pointerdown', () => { pressing = true }, true)
for (const name of ['pointerup', 'pointercancel']) addEventListener(name, () => setTimeout(() => { pressing = false; if (waitingDraw) draw() }), true)
// Nor while words are being put together with an input method.
let composing = false
addEventListener('compositionstart', () => { composing = true }, true)
addEventListener('compositionend', () => { composing = false; if (waitingDraw) setTimeout(draw) }, true)

function draw(now) {
  if ((pressing && now !== true) || composing) { waitingDraw = true; return }
  waitingDraw = false
  app.removeAttribute('aria-busy')
  const old = app.querySelector('.desk-body')
  const top = scrollTo === null && old ? old.scrollTop : 0
  scrollTo = null
  // The field being typed in stays the same field: its place, what is chosen in it, the focus.
  const at = document.activeElement
  const typing = at && at.dataset && at.dataset.key ? { key: at.dataset.key, from: at.selectionStart, to: at.selectionEnd } : null
  const screen = screens.find(s => s.id === (state.open ? state.view : 'list'))
  const body = !state.open ? screen.render(state, ui('', 'list')) : state.deal ? screen.render(state.deal, ui(state.open, screen.id)) : el('p', { class: 'acb-muted loading' }, '読み込んでいます…')
  const other = state.arrived && state.arrived !== state.open ? state.deals.find(d => d.id === state.arrived) : null
  app.replaceChildren(head(), el('main', { class: 'desk-body', 'data-screen': screen.id },
    state.error ? el('p', { class: 'acb-error', role: 'alert' }, state.error) : null,
    other ? el('p', { class: 'arrived' }, icon('chat'), el('span', {}, `「AIへの相談」から届きました：${state.marks.get(other.id).title}（${other.fields.customer}）`), button('見る', () => void openDeal(other.id, 'after'))) : null,
    body))
  if (typing) {
    const again = app.querySelector(`[data-key="${typing.key}"]`)
    if (again) { again.focus(); if (typing.from !== null && again.setSelectionRange) again.setSelectionRange(typing.from, typing.to) }
  }
  app.querySelector('.desk-body').scrollTop = top
  const changed = state.reveal && app.querySelector(`[data-block="${state.reveal}"]`)
  if (changed) { state.reveal = null; const r = changed.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) changed.scrollIntoView({ block: 'center' }) }
  tellContext(screen)
}

/** Tell ACB's consultation what is on view (the record and the names of its fields; ACB reads the values itself). */
let told = ''
function tellContext(screen) {
  const ctx = state.open && state.deal ? { recordId: state.open, fields: screen.fields } : {}
  const key = JSON.stringify(ctx)
  if (key === told) return
  told = key
  void acb.screen.context(ctx)
}

/** What the consult AI handed this screen: a mark on one field of a deal. */
function followConsult() {
  acb.consult.watch(e => {
    if (e.kind !== 'consult_show' || e.shape !== 'mark' || !e.data) return
    const { recordId, field, note } = e.data
    if (!state.deals.some(d => d.id === recordId)) return
    const marks = state.marks.get(recordId) || new Map()
    marks.title = e.title
    marks.set(field, note)
    state.marks.set(recordId, marks)
    if (state.open === recordId) { if (state.deal) state.deal.marks = marks; if (state.view !== 'after') state.view = 'after' } else state.arrived = recordId
    draw()
    const mark = app.querySelector('[data-marked]')
    if (mark) mark.scrollIntoView({ block: 'nearest' })
  })
}

acb.ready.then(async () => {
  try { state.me = (await data('me.person', {})).id; await loadList() } catch (e) { state.error = e.message }
  draw()
  void watchChanges(null)
  followConsult()
})
