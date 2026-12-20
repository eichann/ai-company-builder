// 作業時間のタブ: 案件ごとに作業の記録の時間を足して並べ、次の段へ進める（ACB の中だけの見本）。
// 一覧の答えにつながりが載らないので、案件ごとに link で絞って読む。
const STATE_LABELS = { hearing: '聞き取り', building: '作っている', checking: '確かめている', done: '終えた' }
// 状態ごとの次の一歩（操作の名前は types/job.md の actions にあるもの）。
const NEXT = { hearing: { action: 'start_building', label: '作り始める' }, building: { action: 'start_checking', label: '確かめに入る' }, checking: { action: 'finish', label: '終えた' } }
const { el, errorText, stateLabel } = window.acbParts

async function hoursOf(job) {
  const answer = await window.acb.call('records.query', { type: 'work_entry', link: { name: 'job', id: job.id }, limit: 100 })
  if (!answer.ok) throw answer
  return answer.data.records.reduce((sum, r) => sum + (typeof r.fields.hours === 'number' ? r.fields.hours : 0), 0)
}

async function load() {
  const app = document.getElementById('app')
  const answer = await window.acb.call('records.query', { type: 'job', limit: 50 })
  app.setAttribute('aria-busy', 'false')
  if (!answer.ok) { app.replaceChildren(el('p', { class: 'acb-error' }, errorText(answer))); return }
  let rows
  try {
    rows = await Promise.all(answer.data.records.map(async job => {
      const next = Object.prototype.hasOwnProperty.call(NEXT, job.state) ? NEXT[job.state] : null
      return el('li', { class: 'acb-card', 'data-record': job.id },
        el('div', { class: 'acb-row' },
          el('strong', {}, job.title),
          el('span', { class: 'acb-chip' }, stateLabel(job.state, STATE_LABELS))),
        el('span', { class: 'acb-muted' }, `作業 ${await hoursOf(job)} 時間`),
        el('div', { class: 'acb-row' },
          next ? el('button', { class: 'acb-button', onclick: () => step(job, next) }, next.label) : null,
          el('button', { class: 'acb-button', onclick: () => window.acb.call('ui.open', { target: 'record', recordId: job.id }) }, '開く')))
    }))
  } catch (failed) {
    app.replaceChildren(el('p', { class: 'acb-error' }, errorText(failed)))
    return
  }
  app.replaceChildren(
    el('h1', { class: 'acb-title' }, '作業時間'),
    el('p', { class: 'acb-muted' }, `案件 ${answer.data.total} 件`),
    el('ul', { class: 'acb-list' }, rows))
}

async function step(job, next) {
  const answer = await window.acb.call('records.act', { recordId: job.id, action: next.action, expectedVersion: job.version })
  if (!answer.ok) document.getElementById('app').prepend(el('p', { class: 'acb-error', role: 'alert' }, errorText(answer)))
  await load()
}

window.acb.ready.then(load)
