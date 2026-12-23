// 案件の記録の中の「案件の進み」: 次のアクションを決める・金額の変更を承認に出す。
const STATE_LABELS = { open: '進めている', after_meeting: '打ち合わせのあと', won: '受注', lost: '失注' }
const { el, errorText, stateLabel } = window.acbParts
let recordId = null

async function load(notice) {
  const app = document.getElementById('app')
  const answer = await window.acb.call('records.get', { recordId })
  app.setAttribute('aria-busy', 'false')
  if (!answer.ok) { app.replaceChildren(el('p', { class: 'acb-error' }, errorText(answer))); return }
  const { record, links } = answer.data
  const customer = links.find(l => l.name === 'customer' && l.record)
  const next = el('input', { 'aria-label': '次のアクション', value: record.fields.next_step || '' })
  const amount = el('input', { 'aria-label': '金額', type: 'number', value: record.fields.amount ?? '' })
  // replaceChildren writes a null argument as the text 「null」: leave the absent parts out.
  app.replaceChildren(...[
    notice ? el('p', { class: 'acb-muted', role: 'status' }, notice) : null,
    el('div', { class: 'acb-row' }, el('strong', {}, record.title), el('span', { class: 'acb-chip' }, stateLabel(record.state, STATE_LABELS))),
    customer ? el('p', { class: 'acb-muted' }, `顧客: ${customer.record.title}`) : null,
    record.state === 'open' ? el('div', { class: 'acb-card' },
      el('label', {}, '次のアクション'), next,
      el('div', { class: 'acb-row' }, el('button', { class: 'acb-button', 'data-primary': true, onclick: () => setNext(record, next.value) }, '決める'))) : null,
    el('div', { class: 'acb-card' },
      el('label', {}, '金額（変えるときは承認のお願いになります）'), amount,
      el('div', { class: 'acb-row' }, el('button', { class: 'acb-button', onclick: () => askAmount(record, Number(amount.value)) }, '承認を頼む'))),
  ].filter(Boolean))
}

async function setNext(record, text) {
  const answer = await window.acb.call('records.act', { recordId: record.id, action: 'set_next', expectedVersion: record.version, args: { next_step: text } })
  await load(answer.ok ? '次のアクションを決めました' : errorText(answer))
}

async function askAmount(record, amount) {
  const answer = await window.acb.call('approvals.request', { recordId: record.id, operation: 'update_deal', input: { expectedVersion: record.version, fields: { amount } } })
  await load(answer.ok ? '金額の変更を承認に出しました' : errorText(answer))
}

window.acb.ready.then(context => { recordId = context.recordId; return load() })
