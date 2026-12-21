// 番組づくり（見本）の画面の外側: 収録の一覧、段階の見出し、いま AI がしていること。段階ごとの中身は stages/ に1つずつ。
// The AI's work arrives as run events (acb.runs.watch); a stage draws them as its own screen. Questions are answered on
// the stage's screen (acb.runs.answer); sending is never this screen's: it asks the core to open its own sheet
// (acb.runs.confirm). Consulting the AI is ACB's own chat, not this screen's: the screen tells ACB which stage's fields
// it shows (acb.screen.context) and draws what the consult AI's tools hand it (acb.consult.watch).
const { el, stages, ticksLeft } = window.show
const { errorText } = window.acbParts

const STATE_LABELS = { topic: 'ネタ', expert: '専門家', prep: '収録準備', script: '台本', ready: '収録待ち' }
const ICONS = { search: '🔍', read: '📖', check: '✓', write: '✎', calendar: '📅', mail: '✉', think: '…' }

const app = document.getElementById('app')
const newEpisode = () => ({ record: null, runs: [], events: new Map(), watching: new Map(), live: new Set(), consulted: [], unseen: new Set(), changed: new Set(), edits: new Map(), view: null, ui: stages.map(() => ({})), logOpen: false, busy: false, saving: Promise.resolve(), error: '' })
/** Corrections that could not be saved, by 収録, and answers being written, by question: they outlive looking elsewhere. */
const unsaved = []
const words = new Map()
const state = Object.assign({ episodes: [], selected: null }, newEpisode())

const stageOf = s => (s === 'ready' ? stages.length : stages.findIndex(x => x.state === s))
/** The stage on view: the one the person chose, or the one the 収録 is at (view: null follows it). */
const viewed = () => (state.view === null ? Math.min(stageOf(state.record.state), stages.length - 1) : state.view)
const runOf = stage => state.runs.filter(r => r.step === stage.step).pop() || null
const activeRun = () => state.runs.find(r => r.state === 'running' || r.state === 'waiting') || null

// ---- reading -------------------------------------------------------------------------------------------------

async function loadEpisodes() {
  const r = await acb.call('records.query', { type: 'episode' })
  if (!r.ok) { state.error = errorText(r); return }
  state.episodes = r.data.records.slice().sort((a, b) => b.title.localeCompare(a.title, 'ja', { numeric: true }))
  if (!state.selected && state.episodes.length) state.selected = (state.episodes.find(e => e.state !== 'ready') || state.episodes[0]).id
}

async function loadRecord() {
  const id = state.selected
  if (!id) return
  const r = await acb.call('records.get', { recordId: id })
  if (id !== state.selected) return
  if (!r.ok) { state.error = errorText(r); return }
  // Two readings may cross: an older answer never replaces a newer one.
  if (!state.record || r.data.record.version >= state.record.version) state.record = r.data.record
}

/** Follow every run of the selected record (the history and the one going on). */
async function loadRuns() {
  const id = state.selected
  let runs = []
  try { runs = await acb.runs.list(id) } catch (e) { state.error = e.message; return }
  if (id !== state.selected) return
  state.runs = runs.slice().reverse()
  // Only a run that is still going ends "live": one that ended before the screen opened is history, and its end
  // must not start the next step again.
  for (const run of state.runs) { if (run.state !== 'ended') state.live.add(run.runId); follow(run.runId) }
}

function follow(runId) {
  if (state.watching.has(runId)) return
  if (!state.events.has(runId)) state.events.set(runId, [])
  const events = state.events.get(runId)
  const stop = acb.runs.watch(runId, event => {
    events.push(event)
    if (event.kind === 'run_done' && state.live.delete(runId)) void onFinished()
    // The AI may have written to the record while it worked (the script, a date): read it before asking about it.
    if (event.kind === 'ask' || event.kind === 'confirm') void loadRecord().then(draw)
    draw()
  }, { onState: s => { const run = state.runs.find(r => r.runId === runId); if (run) run.state = s; draw() } })
  state.watching.set(runId, stop)
}

// ---- doing ---------------------------------------------------------------------------------------------------

/** A run ended: read the record again; when it moved on to a stage with a step, the AI goes on with it (no tap). */
async function onFinished() {
  const id = state.selected
  const before = state.stateSeen
  await loadRecord()
  await loadEpisodes()
  // The person may have chosen another 収録 meanwhile: then nothing starts here.
  if (id !== state.selected) return
  const now = state.record && state.record.state
  state.stateSeen = now
  if (now !== before) state.changed.clear()
  draw()
  if (now !== before && stages[stageOf(now)]) await start()
}

async function start() {
  const stage = stages[stageOf(state.record.state)]
  if (!stage || state.busy) return
  state.busy = true
  state.error = ''
  draw()
  try {
    const id = state.record.id
    const { runId } = await acb.runs.start(id, stage.step)
    if (id === state.selected) {
      if (!state.runs.some(r => r.runId === runId)) state.runs.push({ runId, step: stage.step, state: 'running' })
      state.live.add(runId)
      follow(runId)
    }
  } catch (e) { state.error = e.message }
  state.busy = false
  draw()
}

const tell = message => { state.error = message; draw() }

/** An action of the record as it is at the press (`args(fields)`); what someone else changed first is shown, not written over. */
async function act(action, args) {
  const { id, version, fields } = state.record
  const r = await acb.call('records.act', { recordId: id, expectedVersion: version, action, args: args(fields) })
  if (id !== state.selected) return
  state.error = r.ok ? '' : errorText(r)
  await loadRecord()
  draw()
}

/** Corrections are saved one after another, each to the 収録 it was made in; a step that rests on them (［この台本で進める］) waits. */
function edit(...correction) {
  const id = state.selected
  state.saving = state.saving.then(() => save(id, ...correction))
}

/** Correct one text field in place: `change(now)` gives the new text (null: the words it corrects are gone). */
async function save(id, action, field, change, typed) {
  let problem = ''
  for (let tries = 0; tries < 3; tries++) {
    // The person may be looking at another 収録 by now: the correction still goes where it was made.
    const r = await acb.call('records.get', { recordId: id })
    if (!r.ok) { problem = errorText(r); break }
    const now = r.data.record
    const text = change(now.fields[field])
    if (text === null) { problem = 'ほかの人か AI が、この行を先に直していました。'; break }
    const done = await acb.call('records.act', { recordId: id, expectedVersion: now.version, action, args: { [field]: text } })
    problem = done.ok ? '' : errorText(done)
    if (done.ok || !/VERSION|conflict/i.test(done.error.code)) break
  }
  // What was typed is never lost silently: it stays on the screen until the person closes it, whatever is saved next.
  if (problem) unsaved.push({ id, text: `直せませんでした。${problem} 書いた文：「${typed}」` })
  if (id === state.selected) await loadRecord()
  draw()
}

/** Go on with the open wait, once what was corrected is saved; one that could not be saved stops here until it is seen to. */
async function goOn(run, now, send) {
  const id = state.selected
  await state.saving
  if (id !== state.selected || unsaved.some(u => u.id === id)) return
  // The stage's own view starts over with the answer (whom the person was looking at before choosing).
  state.ui[now] = {}
  try { await send(run.runId) } catch (e) { tell(e.message) }
}

async function select(id) {
  if (id === state.selected) return
  for (const stop of state.watching.values()) stop()
  Object.assign(state, newEpisode(), { selected: id })
  await loadRecord()
  state.stateSeen = state.record && state.record.state
  await loadRuns()
  draw()
}

function openStage(i) {
  state.view = i === Math.min(stageOf(state.record.state), stages.length - 1) ? null : i
  state.unseen.delete(i)
  state.logOpen = false
  scrollTo = 0
  draw()
}

// ---- drawing -------------------------------------------------------------------------------------------------

/** The open wait of a run (the last ask / confirm not closed yet). */
function openWait(events) {
  let wait = null
  for (const e of events) {
    if (e.kind === 'ask' || e.kind === 'confirm') wait = e
    if ((e.kind === 'answered' || e.kind === 'confirmed' || e.kind === 'cancelled') && wait && wait.waitId === e.waitId) wait = null
    if (e.kind === 'run_done' || e.kind === 'run_failed') wait = null
  }
  return wait
}

function sidebar() {
  return el('nav', { class: 'show-side', 'aria-label': '収録' },
    el('h1', { class: 'show-brand' }, '番組づくり'),
    el('ul', { class: 'show-episodes' }, state.episodes.map(e => el('li', {},
      el('button', { class: 'show-episode', 'aria-current': e.id === state.selected ? 'true' : false, onclick: () => void select(e.id) },
        el('span', { class: 'show-episode-title' }, e.title),
        el('span', { class: 'show-episode-state' }, STATE_LABELS[e.state]))))))
}

/** The stage tabs: every one opens, also a finished one and one not begun. */
function tabs(at, now) {
  return el('nav', { class: 'stage-tabs', 'aria-label': '段階' }, stages.map((s, i) =>
    el('button', { class: 'stage-tab', 'data-at': i < at ? 'done' : i === at ? 'now' : 'later', 'data-new': state.unseen.has(i), 'aria-current': i === now ? 'step' : false, title: i < at ? '終わりました' : i === at ? 'いまの段階' : 'まだです', onclick: () => openStage(i) }, `${s.no} ${s.label}`)))
}

const LOG_LINE = {
  said_ai: e => `「${e.text}」`, milestone: e => e.text, run_done: e => e.text || '終わりました', run_failed: e => e.text, run_stopped: () => '止めました', run_resumed: () => '続きから始めました',
  deliverable: e => `${e.title} ができました`, show: e => (e.title ? `${e.title} を出しました` : null), confirmed: e => (e.outcome === 'sent' ? '送りました' : '承認されました'), cancelled: () => '送らずに止めました',
  confirm_unsure: () => '送れたかどうか確かめています', ask: e => `聞きました：${e.question}`,
}

/** What the AI is doing: one quiet line under the stage's own content, opened for the whole record of the stage on view. */
function progress(stage) {
  const run = activeRun()
  const events = run ? state.events.get(run.runId) || [] : []
  const wait = openWait(events)
  const last = events.filter(e => e.kind === 'activity').pop()
  const at = run ? stages.findIndex(s => s.step === run.step) : -1
  const elsewhere = run && stages[at] !== stage
  const text = !run ? 'AI は待っています' : `${elsewhere ? `${stages[at].no} ${stages[at].label}：` : ''}${wait ? 'あなたが決めるのを待っています' : last ? last.text : '始めています'}`
  const mine = runOf(stage)
  const lines = (mine ? state.events.get(mine.runId) || [] : []).flatMap(e => {
    const words = e.kind === 'activity' ? `${e.text}${e.detail ? `（${e.detail}）` : ''}` : LOG_LINE[e.kind] ? LOG_LINE[e.kind](e) : null
    return words ? [el('li', {}, el('span', { 'aria-hidden': 'true' }, (e.kind === 'activity' && ICONS[e.icon]) || '・'), words)] : []
  })
  return el('footer', { class: 'progress', 'data-working': !!run && !wait },
    el('div', { class: 'progress-line' }, el('span', { class: 'progress-dot', 'aria-hidden': 'true' }), el('span', { class: 'progress-text', role: 'status' }, text),
      elsewhere ? el('button', { class: 'acb-button', onclick: () => openStage(at) }, 'その画面を開く') : null,
      lines.length ? el('button', { class: 'progress-more', 'aria-expanded': state.logOpen ? 'true' : 'false', onclick: () => { state.logOpen = !state.logOpen; draw() } }, state.logOpen ? '閉じる' : `AI がしたこと（${lines.length}）`) : null),
    state.logOpen ? el('ol', { class: 'progress-log' }, lines) : null)
}

/** A stage that has not begun: what it is for, what the AI will do and what the person will. */
function notYet(stage, startable) {
  const before = stages[stages.indexOf(stage) - 1]
  return el('section', { class: 'not-yet' }, el('h3', {}, startable ? `${stage.no} ${stage.label}を始めます` : `${stage.no} ${stage.label}は、${before.label}のあとに始まります`), el('p', {}, stage.next.what),
    el('div', { class: 'not-yet-who' }, el('div', {}, el('h4', {}, 'AI がすること'), el('ul', {}, stage.next.ai.map(x => el('li', {}, x)))), el('div', {}, el('h4', {}, 'あなたがすること'), el('ul', {}, stage.next.you.map(x => el('li', {}, x))))),
    startable ? startButton(stage.start) : null)
}
const startButton = label => el('button', { class: 'acb-button show-start', 'data-primary': true, disabled: state.busy, onclick: () => void start() }, label)

function main() {
  const rec = state.record
  if (!rec) return el('main', { class: 'show-main' }, el('p', { class: 'acb-muted' }, state.error || '収録を選んでください'))
  const at = stageOf(rec.state)
  const now = viewed()
  const stage = stages[now]
  const run = runOf(stage)
  const events = run ? state.events.get(run.runId) || [] : []
  const going = !!activeRun()
  const consulted = state.consulted.filter(e => stage.shapes.includes(e.shape))
  const mode = now < at ? 'done' : now === at ? 'now' : 'later'
  // Only the stage the record is at can be answered: a finished one shows what was decided.
  const wait = mode === 'now' && run && run.state !== 'ended' ? openWait(events) : null
  const unsure = !!wait && events.some(e => e.kind === 'confirm_unsure' && e.seq > wait.seq)
  const said = mode === 'now' ? events.filter(e => e.kind === 'said_ai').pop() : null
  const failed = mode === 'now' && run ? events.filter(e => e.kind === 'run_failed').pop() : null
  const ctx = { record: rec, mode: mode === 'done' ? 'done' : 'now', run, events, going, open: wait, unsure, consulted, changed: state.changed, edits: state.edits, ui: state.ui[now], words, redraw: draw, act, edit,
    answer: a => void goOn(run, now, id => acb.runs.answer(id, wait.waitId, a)), confirm: () => void goOn(run, now, id => acb.runs.confirm(id, wait.waitId)) }
  const content = stage.render(ctx).filter(Boolean)
  const began = mode !== 'later' && (run || mode === 'done')
  const elsewhere = [...state.unseen].filter(i => i !== now)
  return el('main', { class: 'show-main' },
    el('header', { class: 'show-head' }, el('h2', {}, rec.title), tabs(at, now)),
    el('div', { class: 'stage', 'data-stage': stage.state, 'data-mode': mode },
      state.error ? el('p', { class: 'acb-error', role: 'alert' }, state.error) : null,
      unsaved.filter(u => u.id === rec.id).map(u => el('p', { class: 'acb-error unsaved', role: 'alert' }, u.text, el('button', { class: 'acb-button', onclick: () => { unsaved.splice(unsaved.indexOf(u), 1); draw() } }, '閉じる'))),
      rec.state === 'ready' ? el('p', { class: 'show-ready' }, ticksLeft(rec.fields) ? `台本まで送りました。③ 準備で人がすることが、あと ${ticksLeft(rec.fields)} つあります。` : '台本まで送りました。あとは収録の日を待つだけです。') : null,
      mode === 'done' && rec.state !== 'ready' ? el('p', { class: 'finished' }, `${stage.no} ${stage.label}は終わりました。決まったことを見られます。`) : null,
      elsewhere.map(i => el('p', { class: 'arrived' }, `AIへの相談から「${state.consulted.filter(e => stages[i].shapes.includes(e.shape)).pop().title || stages[i].label}」が、${stages[i].no} ${stages[i].label}の画面に届きました。`, el('button', { class: 'acb-button', onclick: () => openStage(i) }, '見る'))),
      failed ? el('p', { class: 'acb-error', role: 'alert' }, failed.text) : null,
      said ? el('p', { class: 'said' }, el('b', {}, 'AI'), said.text) : null,
      began ? null : notYet(stage, mode === 'now' && !going),
      content,
      began && !content.length && going ? el('p', { class: 'working' }, 'AI が作業しています。できた物から、ここに並びます。') : null,
      began && mode === 'now' && !going && rec.state !== 'ready' ? el('div', { class: 'again' }, startButton(run ? stage.again : stage.start)) : null),
    progress(stage))
}

/** Where the keyboard is: a control by its name (and which of that name), so a redraw does not lose the person's place. */
const CONTROLS = 'button, summary, [contenteditable]'
const nameOf = x => `${x.tagName} ${x.getAttribute('aria-label') || x.textContent}`
const focusKey = x => (x && app.contains(x) && x.matches(CONTROLS) ? { name: nameOf(x), nth: [...app.querySelectorAll(CONTROLS)].filter(y => nameOf(y) === nameOf(x)).indexOf(x) } : null)

let waitingDraw = false
let pressing = false
let scrollTo = null
// A redraw between pressing and letting go would take the button away from under the finger: it waits.
addEventListener('pointerdown', () => { pressing = true }, true)
for (const name of ['pointerup', 'pointercancel']) addEventListener(name, () => setTimeout(() => { pressing = false; if (waitingDraw) draw() }), true)

function draw() {
  // Nor while words are being corrected in place: the AI's next event must not take them away.
  if (pressing || (document.activeElement && document.activeElement.isContentEditable)) { waitingDraw = true; return }
  waitingDraw = false
  app.removeAttribute('aria-busy')
  const top = scrollTo === null && app.querySelector('.stage') ? app.querySelector('.stage').scrollTop : 0
  scrollTo = null
  // Keep what the person is typing in a free answer across a redraw (its words, the cursor, the focus).
  const typing = app.querySelector('.show-free')
  const typed = typing ? { value: typing.value, focused: document.activeElement === typing, from: typing.selectionStart, to: typing.selectionEnd } : null
  const focus = focusKey(document.activeElement)
  app.replaceChildren(sidebar(), main())
  if (focus) { const same = [...app.querySelectorAll(CONTROLS)].filter(x => nameOf(x) === focus.name)[focus.nth]; if (same) same.focus({ preventScroll: true }) }
  const again = app.querySelector('.show-free')
  if (again && typed) {
    again.value = typed.value
    if (typed.focused) { again.focus(); again.setSelectionRange(typed.from, typed.to) }
  }
  const stage = app.querySelector('.stage')
  if (stage) stage.scrollTop = top
  tellContext()
}

/** Tell ACB's consultation what this screen shows (the stage's fields, by name; ACB reads the values itself), when it changes. */
let toldContext = ''
function tellContext() {
  const ctx = state.record ? { recordId: state.record.id, fields: stages[viewed()].fields } : {}
  const key = JSON.stringify(ctx)
  if (key === toldContext) return
  toldContext = key
  void acb.screen.context(ctx)
}

/** Which lines and fields the consult AI changed, so the stage can mark them (a line's old words, by its new ones). */
function markChanges(before, after) {
  for (const [field, value] of Object.entries(after)) {
    if (value === before[field]) continue
    state.changed.add(field)
    if (typeof value !== 'string') continue
    const [was, now] = [String(before[field] || '').split('\n'), value.split('\n')]
    const marks = new Map()
    now.forEach((l, i) => { if (!was.includes(l)) marks.set(l, now.length === was.length ? was[i] : '') })
    state.edits.set(field, marks)
  }
}

/** The consult AI's tool results for this screen: cards to show, or records it changed (read again). */
function followConsult() {
  acb.consult.watch(async e => {
    if (e.kind === 'consult_show') {
      const at = stages.findIndex(s => s.shapes.includes(e.shape))
      if (at < 0) return
      state.consulted.push(e)
      if (at !== viewed()) state.unseen.add(at)
      draw()
    }
    if (e.kind === 'consult_changed' && state.record && e.recordIds.includes(state.record.id)) {
      const [id, before] = [state.record.id, state.record.fields]
      await loadRecord()
      if (id === state.selected) markChanges(before, state.record.fields)
      await loadEpisodes()
      draw()
      // What the AI changed is brought into view, unless the person is writing there.
      const mark = !waitingDraw && app.querySelector('.stage [data-ai], .stage [data-changed]')
      if (mark) mark.scrollIntoView({ block: 'center' })
    }
  })
}

acb.ready.then(async () => {
  await loadEpisodes()
  await loadRecord()
  state.stateSeen = state.record && state.record.state
  await loadRuns()
  draw()
  followConsult()
})
