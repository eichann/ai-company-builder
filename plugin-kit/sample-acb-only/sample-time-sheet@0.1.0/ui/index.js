// 作業時間のタブ: 案件ごとに作業の記録の時間を足して並べ、次の段へ進める（ACB の中だけの見本）。
// 一覧の答えにつながりが載らないので、案件ごとに link で絞って読む。
const STATE_LABELS = { hearing: '聞き取り', building: '作っている', checking: '確かめている', done: '終えた' }
// 状態ごとの次の一歩（操作の名前は types/job.md の actions にあるもの）。
const NEXT = { hearing: { action: 'start_building', label: '作り始める' }, building: { action: 'start_checking', label: '確かめに入る' }, checking: { action: 'finish', label: '終えた' } }
const { errorText, stateLabel } = window.acbParts
const { el, draw, table } = window.acbUi

async function hoursOf(job) {
  const answer = await window.acb.call('records.query', { type: 'work_entry', link: { name: 'job', id: job.id }, limit: 100 })
  if (!answer.ok) throw answer
  return answer.data.records.reduce((sum, r) => sum + (typeof r.fields.hours === 'number' ? r.fields.hours : 0), 0)
}

// 表は1回だけ作る。記録を渡し直しても、並べ替えと見ている所はそのまま。
const jobs = table({
  label: '案件ごとの作業時間',
  pin: 1,
  columns: [
    { key: 'title', label: '案件', value: job => job.title },
    { key: 'state', label: '進み', value: job => stateLabel(job.state, STATE_LABELS), cell: (job, shown) => el('span', { class: 'acb-chip' }, shown) },
    { key: 'hours', label: '時間', kind: 'number', value: job => job.hours, cell: (job, shown) => `作業 ${shown} 時間` },
    { key: 'next', label: '次の一歩', cell: job => {
      const next = Object.prototype.hasOwnProperty.call(NEXT, job.state) ? NEXT[job.state] : null
      return next ? el('button', { type: 'button', class: 'acb-button', onclick: () => step(job, next) }, next.label) : null
    } },
    { key: 'open', label: '記録', cell: job => el('button', { type: 'button', class: 'acb-button', 'aria-label': `${job.title}を開く`, onclick: () => window.acb.call('ui.open', { target: 'record', recordId: job.id }) }, '開く') },
  ],
  empty: '案件がまだありません。',
})

async function load(problem) {
  const app = document.getElementById('app')
  const answer = await window.acb.call('records.query', { type: 'job', limit: 50 })
  app.setAttribute('aria-busy', 'false')
  if (!answer.ok) { draw(app, el('p', { class: 'acb-error' }, errorText(answer))); return }
  try {
    jobs.set(await Promise.all(answer.data.records.map(async job => ({ ...job, hours: await hoursOf(job) }))))
  } catch (failed) {
    draw(app, el('p', { class: 'acb-error' }, errorText(failed)))
    return
  }
  draw(app,
    el('h1', { class: 'acb-title' }, '作業時間'),
    problem ? el('p', { class: 'acb-error', role: 'alert' }, problem) : null,
    el('p', { class: 'acb-muted' }, `案件 ${answer.data.total} 件`),
    jobs.el)
}

async function step(job, next) {
  const answer = await window.acb.call('records.act', { recordId: job.id, action: next.action, expectedVersion: job.version })
  await load(answer.ok ? '' : errorText(answer))
}

window.acb.ready.then(() => load())
