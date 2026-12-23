// 番組づくり（見本）の画面: 収録の一覧と、選んだ収録の「AI と進める流れ」。
// The AI's work arrives as run events (acb.runs.watch); this screen only draws them. Questions are answered here
// (acb.runs.answer); sending is never this screen's: it asks the core to open its own sheet (acb.runs.confirm). Consulting the AI is ACB's
// own chat (とまり, the consultation panel), not this screen's: the screen tells ACB what it shows (acb.screen.context)
// and draws what the consult AI's tools hand it (acb.consult.watch).
const { el, errorText } = window.acbParts

const STAGES = [
  { state: 'topic', no: '①', label: 'ネタ', step: 'topic_pick', start: 'AI にネタを探してもらう' },
  { state: 'expert', no: '②', label: '専門家', step: 'expert_ask', start: 'AI に専門家を探してもらう' },
  { state: 'prep', no: '③', label: '準備', step: 'prep', start: 'AI に準備をまとめてもらう' },
  { state: 'script', no: '④', label: '台本', step: 'script_write', start: 'AI に台本を書いてもらう' },
]
const STATE_LABELS = { topic: 'ネタ', expert: '専門家', prep: '収録準備', script: '台本', ready: '収録待ち' }
const FACTS = [['topic', 'ネタ'], ['angle', '切り口'], ['guest', '出演'], ['guest_title', '肩書き'], ['record_date', '収録日'], ['studio', '場所']]
const ICONS = { search: '🔍', read: '📖', check: '✓', write: '✎', calendar: '📅', mail: '✉', think: '…' }

const app = document.getElementById('app')
const state = { marks: new Map(), episodes: [], selected: null, record: null, runs: [], events: new Map(), watching: new Map(), live: new Set(), consulted: [], busy: false, error: '' }

const stageOf = s => STAGES.findIndex(x => x.state === s)
const stepLabel = step => (STAGES.find(s => s.step === step) || {}).label || ''

async function loadEpisodes() {
  const r = await acb.call('records.query', { type: 'episode' })
  if (!r.ok) { state.error = errorText(r); return }
  state.episodes = r.data.records.slice().sort((a, b) => b.title.localeCompare(a.title, 'ja', { numeric: true }))
  if (!state.selected && state.episodes.length) state.selected = (state.episodes.find(e => e.state !== 'ready') || state.episodes[0]).id
}

async function loadRecord() {
  if (!state.selected) return
  const r = await acb.call('records.get', { recordId: state.selected })
  if (!r.ok) { state.error = errorText(r); return }
  state.record = r.data.record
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
  const stop = acb.runs.watch(runId, event => {
    state.events.get(runId).push(event)
    if (event.kind === 'run_done' && state.live.delete(runId)) void onFinished()
    draw()
  }, { onState: s => { const run = state.runs.find(r => r.runId === runId); if (run) run.state = s; draw() } })
  state.watching.set(runId, stop)
}

/** A run ended: read the record again; when it moved on to a stage with a step, the AI goes on with it (no tap). */
async function onFinished() {
  const id = state.selected
  const before = state.record && state.record.state
  await loadRecord()
  await loadEpisodes()
  // The person may have chosen another 収録 meanwhile: then nothing starts here.
  if (id !== state.selected) return
  draw()
  const now = state.record && state.record.state
  if (now && now !== before && STAGES[stageOf(now)]) await start()
}

async function start() {
  const stage = STAGES[stageOf(state.record.state)]
  if (!stage || state.busy) return
  state.busy = true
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

async function answer(runId, waitId, a) {
  try { await acb.runs.answer(runId, waitId, a) } catch (e) { state.error = e.message; draw() }
}

async function select(id) {
  if (id === state.selected) return
  for (const stop of state.watching.values()) stop()
  Object.assign(state, { marks: new Map(), selected: id, record: null, runs: [], events: new Map(), watching: new Map(), live: new Set(), consulted: [], error: '' })
  await loadRecord()
  await loadRuns()
  draw()
}

// ---- drawing -------------------------------------------------------------------------------------------------

function sidebar() {
  return el('nav', { class: 'show-side', 'aria-label': '収録' },
    el('h1', { class: 'show-brand' }, '番組づくり'),
    el('ul', { class: 'show-episodes' }, state.episodes.map(e => el('li', {},
      el('button', { class: 'show-episode', 'aria-current': e.id === state.selected ? 'true' : false, onclick: () => void select(e.id) },
        el('span', { class: 'show-episode-title' }, e.title),
        el('span', { class: 'show-dots', 'aria-label': STATE_LABELS[e.state] },
          STAGES.map((s, i) => el('i', { 'data-on': i < stageOf(e.state) || e.state === 'ready' ? 'done' : i === stageOf(e.state) ? 'now' : false }))),
        el('span', { class: 'show-episode-state' }, STATE_LABELS[e.state]))))),
  )
}

function tracker(rec) {
  const at = rec.state === 'ready' ? STAGES.length : stageOf(rec.state)
  return el('ol', { class: 'show-tracker' }, STAGES.map((s, i) =>
    el('li', { 'data-at': i < at ? 'done' : i === at ? 'now' : 'later' }, el('b', {}, i < at ? '✓' : String(i + 1)), s.label)))
}

function facts(rec) {
  const shown = FACTS.filter(([k]) => rec.fields[k] != null && rec.fields[k] !== '')
  if (!shown.length) return null
  // A mark the consultation's AI put on a field (acb_marks): said beside its name.
  const MARK_WORDS = { look: 'AI が見てほしい所', check: '確かめてください', changed: 'AI が直しました' }
  return el('dl', { class: 'show-facts' }, shown.map(([k, label]) => el('div', { 'data-mark': state.marks.get(k) || null },
    el('dt', {}, label, state.marks.has(k) ? el('span', { class: 'show-mark' }, MARK_WORDS[state.marks.get(k)]) : null), el('dd', {}, String(rec.fields[k])))))
}

/** The open wait of a run (the last ask / confirm not closed yet). */
function openWait(events) {
  let open = null
  for (const e of events) {
    if (e.kind === 'ask' || e.kind === 'confirm') open = e
    if ((e.kind === 'answered' || e.kind === 'confirmed' || e.kind === 'cancelled') && open && open.waitId === e.waitId) open = null
    if (e.kind === 'run_done' || e.kind === 'run_failed') open = null
  }
  return open
}

function cards(e) {
  const data = Array.isArray(e.data) ? e.data : []
  if (e.shape === 'topic_cards') return el('div', { class: 'show-cards' }, data.map((c, i) => el('article', { class: 'show-card' },
    el('span', { class: 'show-card-no' }, `案${i + 1}`), el('h4', {}, c.title),
    el('p', {}, el('b', {}, 'なぜ今 '), c.why), el('p', {}, el('b', {}, '切り口 '), c.angle),
    c.risk ? el('p', { class: 'show-risk' }, el('b', {}, '気をつけること '), c.risk) : null)))
  if (e.shape === 'guest_cards') return el('div', { class: 'show-cards' }, data.map(c => el('article', { class: 'show-card show-guest' },
    el('div', { class: 'show-face', 'aria-hidden': 'true' }, c.name.replace(/^見本\s*/, '').slice(0, 1)),
    el('h4', {}, c.name), el('p', { class: 'acb-muted' }, c.title), el('p', {}, el('b', {}, 'なぜこの人 '), c.why),
    c.risk ? el('p', { class: 'show-risk' }, el('b', {}, '気をつけること '), c.risk) : null)))
  if (e.shape === 'script_outline') return el('ol', { class: 'show-outline' }, data.map(ch => el('li', {}, el('b', {}, ch.title), el('ul', {}, (ch.questions || []).map(q => el('li', {}, q))))))
  // A shape this screen does not know: say so quietly rather than guess.
  return el('p', { class: 'acb-muted' }, `（${e.title || '出した物'}をこの画面ではまだ表示できません）`)
}

function eventView(run, e, open, answers) {
  switch (e.kind) {
    case 'run_started': return el('div', { class: 'show-divider' }, `${stepLabel(e.step.name) ? STAGES.find(s => s.step === e.step.name).no + ' ' : ''}${e.step.label}`)
    case 'milestone': return el('div', { class: 'show-divider show-milestone' }, e.text)
    case 'said_ai': return el('div', { class: 'show-say' }, el('span', { class: 'show-ai-dot', 'aria-hidden': 'true' }), el('p', {}, e.text))
    case 'show': return el('section', { class: 'show-shown' }, e.title ? el('h3', {}, e.title) : null, cards(e))
    case 'ask': {
      const chosen = answers.get(e.waitId)
      if (open !== e) return el('div', { class: 'show-asked' }, el('span', {}, e.question), chosen ? el('span', { class: 'acb-chip', 'data-tone': 'done' }, chosen) : null)
      const text = el('input', { type: 'text', class: 'show-free', placeholder: 'ほかの考えを書いて答える', 'aria-label': 'ほかの考えを書いて答える' })
      return el('section', { class: 'show-ask', 'aria-live': 'polite' },
        el('h3', {}, el('span', { class: 'show-pulse', 'aria-hidden': 'true' }), e.question),
        el('div', { class: 'show-choices' }, e.choices.map(c => el('button', { class: 'show-choice', title: c.hint || false, onclick: () => void answer(run.runId, e.waitId, { choice: c.id }) }, c.label))),
        e.freeText ? el('form', { class: 'show-free-row', onsubmit: ev => { ev.preventDefault(); if (text.value.trim()) void answer(run.runId, e.waitId, { text: text.value.trim() }) } }, text, el('button', { class: 'acb-button', type: 'submit' }, '書いて答える')) : null)
    }
    case 'answered': return null
    case 'deliverable': return el('details', { class: 'show-made' },
      el('summary', {}, el('span', { class: 'show-made-icon', 'aria-hidden': 'true' }, e.form === 'mail_draft' ? '✉' : '📄'), el('span', {}, e.title), el('span', { class: 'acb-muted' }, 'できました')),
      e.preview && e.preview.lines ? el('div', { class: 'show-made-body' }, e.preview.lines.map(l => el('p', {}, l))) : null)
    case 'confirm':
      if (open !== e) return null
      return el('section', { class: 'show-confirm' },
        el('div', {}, el('h3', {}, e.title), el('p', { class: 'acb-muted' }, '送る前に、本体の確かめの窓で中身を見てから送ります。')),
        el('button', { class: 'acb-button', 'data-primary': true, onclick: () => void acb.runs.confirm(run.runId, e.waitId).catch(err => { state.error = err.message; draw() }) }, '確かめて送る'))
    case 'confirm_unsure': return el('p', { class: 'acb-error' }, '送れたかどうか確かめています。分かるまで先へ進みません。')
    case 'confirmed': return el('p', { class: 'show-done' }, e.outcome === 'sent' ? '送りました' : '承認されました')
    case 'cancelled': return el('p', { class: 'show-note' }, '送らずに止めました')
    case 'run_stopped': return el('p', { class: 'show-note' }, '止めました')
    case 'run_done': return e.text ? el('p', { class: 'show-done' }, e.text) : null
    case 'run_failed': return el('p', { class: 'acb-error' }, e.text)
    default: return e.notYet ? el('p', { class: 'acb-muted' }, '（この画面ではまだ表示できない出来事です）') : null
  }
}

/** One run's events: progress lines grouped, the rest one by one. */
function runView(run) {
  const events = state.events.get(run.runId) || []
  const open = openWait(events)
  const answers = new Map()
  for (const e of events) if (e.kind === 'answered') {
    const ask = events.find(a => a.kind === 'ask' && a.waitId === e.waitId)
    answers.set(e.waitId, e.choice ? (ask.choices.find(c => c.id === e.choice) || {}).label : `「${e.text}」`)
  }
  const out = []
  let group = null
  const running = run.state === 'running'
  events.forEach((e, i) => {
    if (e.kind === 'activity') {
      if (!group) { group = el('ul', { class: 'show-activity' }); out.push(group) }
      const last = running && !events.slice(i + 1).some(x => x.kind !== 'activity')
      group.append(el('li', { 'data-now': last ? 'true' : false }, el('span', { class: 'show-icon', 'aria-hidden': 'true' }, ICONS[e.icon] || '•'), e.text, e.detail ? el('span', { class: 'acb-muted' }, ` ${e.detail}`) : null))
      return
    }
    group = null
    const v = eventView(run, e, open, answers)
    if (v) out.push(v)
  })
  if (running && !open) out.push(el('p', { class: 'show-thinking' }, el('span', { class: 'show-dots-anim', 'aria-hidden': 'true' }, el('i'), el('i'), el('i')), 'AI が作業しています'))
  return el('div', { class: 'show-run', 'data-step': run.step }, out)
}

function main() {
  const rec = state.record
  if (!rec) return el('main', { class: 'show-main' }, el('p', { class: 'acb-muted' }, '収録を選んでください'))
  const stage = STAGES[stageOf(rec.state)]
  const going = state.runs.some(r => r.state === 'running' || r.state === 'waiting')
  return el('main', { class: 'show-main' },
    el('header', { class: 'show-head' }, el('div', {}, el('p', { class: 'acb-muted' }, '収録'), el('h2', {}, rec.title)), tracker(rec)),
    facts(rec),
    state.error ? el('p', { class: 'acb-error', role: 'alert' }, state.error) : null,
    el('div', { class: 'show-feed' }, state.runs.map(runView),
      // What the consult AI (in ACB's panel) handed this screen: drawn here like the run's own cards.
      state.consulted.map(e => el('section', { class: 'show-shown show-consulted' }, el('h3', {}, el('span', { class: 'show-from' }, 'AIへの相談から'), e.title || ''), cards(e)))),
    rec.state === 'ready'
      ? el('p', { class: 'show-ready' }, '台本まで送りました。あとは収録の日を待つだけです。')
      : stage && !going
        ? el('div', { class: 'show-next' }, el('button', { class: 'acb-button show-start', 'data-primary': true, disabled: state.busy, onclick: () => void start() }, stage.start),
          el('span', { class: 'acb-muted' }, `${stage.no} ${stage.label}を AI が進め、決めるところで聞きます`))
        : null,
  )
}

function draw() {
  app.removeAttribute('aria-busy')
  const feed = app.querySelector('.show-feed')
  const atBottom = !feed || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80
  // Keep what the person is typing in a free answer across a redraw (its words, the cursor, the focus).
  const typing = app.querySelector('.show-free')
  const typed = typing ? { value: typing.value, focused: document.activeElement === typing, from: typing.selectionStart, to: typing.selectionEnd } : null
  app.replaceChildren(sidebar(), main())
  const again = app.querySelector('.show-free')
  if (again && typed) {
    again.value = typed.value
    if (typed.focused) { again.focus(); again.setSelectionRange(typed.from, typed.to) }
  }
  const now = app.querySelector('.show-feed')
  if (now && atBottom) now.scrollTop = now.scrollHeight
  tellContext()
}

/** Tell ACB's consultation what this screen shows (names only; ACB reads the values itself), when it changes. */
let toldContext = ''
function tellContext() {
  const rec = state.record
  const ctx = rec ? { recordId: rec.id, fields: FACTS.map(([k]) => k).filter(k => rec.fields[k] != null && rec.fields[k] !== '') } : {}
  const key = JSON.stringify(ctx)
  if (key === toldContext) return
  toldContext = key
  void acb.screen.context(ctx)
}

/** The consult AI's tool results for this screen: cards to show, or records it changed (read again). */
function followConsult() {
  acb.consult.watch(async e => {
    if (e.kind === 'consult_show' && e.shape === 'acb_marks') {
      if (state.record && e.data.recordId === state.record.id) { for (const f of e.data.fields) state.marks.set(f, e.data.mark); draw() }
    } else if (e.kind === 'consult_show') { state.consulted.push(e); draw() }
    if (e.kind === 'consult_changed' && state.record && e.recordIds.includes(state.record.id)) { await loadRecord(); await loadEpisodes(); draw() }
  })
}

acb.ready.then(async () => {
  await loadEpisodes()
  await loadRecord()
  await loadRuns()
  draw()
  followConsult()
})
