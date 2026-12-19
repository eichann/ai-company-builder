// 案件のタブ: 進めている案件と、打ち合わせのあと（AI の番）の案件を並べる。
const STATE_LABELS = { open: '進めている', after_meeting: '打ち合わせのあと', won: '受注', lost: '失注' }
const { el, errorText, stateLabel } = window.acbParts

async function load() {
  const app = document.getElementById('app')
  const answer = await window.acb.call('records.query', { type: 'deal', state: ['open', 'after_meeting'], limit: 50 })
  app.setAttribute('aria-busy', 'false')
  if (!answer.ok) { app.replaceChildren(el('p', { class: 'acb-error' }, errorText(answer))); return }
  const { records, total } = answer.data
  const rows = records.map(r => el('li', { class: 'acb-card', 'data-record': r.id },
    el('div', { class: 'acb-row' },
      el('strong', {}, r.title),
      el('span', { class: 'acb-chip', 'data-tone': r.state === 'after_meeting' ? 'ai' : null }, stateLabel(r.state, STATE_LABELS))),
    el('span', { class: 'acb-muted' }, r.fields.next_step || '次のアクションはまだありません'),
    el('div', { class: 'acb-row' },
      r.state === 'open' ? el('button', { class: 'acb-button', onclick: () => meetingHeld(r) }, '打ち合わせをした') : null,
      el('button', { class: 'acb-button', onclick: () => window.acb.call('ui.open', { target: 'record', recordId: r.id }) }, '開く'))))
  app.replaceChildren(
    el('h1', { class: 'acb-title' }, '案件'),
    el('p', { class: 'acb-muted' }, `進めている案件 ${total} 件`),
    el('ul', { class: 'acb-list' }, rows))
}

async function meetingHeld(r) {
  const answer = await window.acb.call('records.act', { recordId: r.id, action: 'meeting_held', expectedVersion: r.version })
  if (!answer.ok) document.getElementById('app').prepend(el('p', { class: 'acb-error', role: 'alert' }, errorText(answer)))
  await load()
}

window.acb.ready.then(load)
