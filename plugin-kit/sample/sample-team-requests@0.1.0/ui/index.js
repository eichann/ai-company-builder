// 頼みごとのタブ: 受けた・やっている頼みごとを並べ、次の一歩（引き受ける / 終えた）を押せる。
const STATE_LABELS = { open: '受けた', doing: 'やっている', done: '終えた', dropped: '取りやめ' }
// 状態ごとの次の一歩（表から引く。操作の名前は types/request.md の actions にあるもの）。
const NEXT = { open: { action: 'take', label: '引き受ける' }, doing: { action: 'finish', label: '終えた' } }
const { el, errorText, stateLabel } = window.acbParts

async function load() {
  const app = document.getElementById('app')
  const answer = await window.acb.call('records.query', { type: 'request', state: ['open', 'doing'], limit: 50 })
  app.setAttribute('aria-busy', 'false')
  if (!answer.ok) { app.replaceChildren(el('p', { class: 'acb-error' }, errorText(answer))); return }
  const { records, total } = answer.data
  const rows = records.map(r => {
    const next = Object.prototype.hasOwnProperty.call(NEXT, r.state) ? NEXT[r.state] : null
    return el('li', { class: 'acb-card', 'data-record': r.id },
      el('div', { class: 'acb-row' },
        el('strong', {}, r.title),
        el('span', { class: 'acb-chip' }, stateLabel(r.state, STATE_LABELS))),
      // 期日のない頼みごとに「null」と出さない（値のない欄は null で届くか、項目ごと無い）。
      el('span', { class: 'acb-muted' }, r.fields.due ? `期日 ${r.fields.due}` : '期日はまだ決まっていません'),
      el('div', { class: 'acb-row' },
        next ? el('button', { class: 'acb-button', onclick: () => step(r, next) }, next.label) : null,
        el('button', { class: 'acb-button', onclick: () => window.acb.call('ui.open', { target: 'record', recordId: r.id }) }, '開く')))
  })
  app.replaceChildren(
    el('h1', { class: 'acb-title' }, '頼みごと'),
    el('p', { class: 'acb-muted' }, `受けた・やっている頼みごと ${total} 件`),
    el('ul', { class: 'acb-list' }, rows))
}

async function step(r, next) {
  const answer = await window.acb.call('records.act', { recordId: r.id, action: next.action, expectedVersion: r.version })
  if (!answer.ok) document.getElementById('app').prepend(el('p', { class: 'acb-error', role: 'alert' }, errorText(answer)))
  await load()
}

window.acb.ready.then(load)
