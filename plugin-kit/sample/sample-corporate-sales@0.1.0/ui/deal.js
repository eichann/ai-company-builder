// 案件の記録の中の「案件の進み」: 次のアクション・確度をその場で直す（外の CRM に書いてから ACB に入る）、金額の変更を承認に出す。
// 欄は外の CRM が正なので、案件の操作では変えない: records.correct（つなぎ先の更新の操作）で直し、
// 承認が要る欄（金額）は approvals.request でお願いにする。書くのは人が押したときだけ（読み込みやタイマーでは書かない）。
const STATE_LABELS = { open: '進めている', after_meeting: '打ち合わせのあと', won: '受注', lost: '失注' }
const CONFIDENCE = [['a', 'A（高）'], ['b', 'B（中）'], ['c', 'C（低）']]
const UPDATE = 'update_deal'
const { el, errorText, stateLabel } = window.acbParts
let recordId = null
/** The last change this screen made, for ［元に戻す］ (records.undo): only while it may be undone. */
let lastChange = null

async function load(notice) {
  const app = document.getElementById('app')
  const answer = await window.acb.call('records.get', { recordId })
  app.setAttribute('aria-busy', 'false')
  if (!answer.ok) { app.replaceChildren(el('p', { class: 'acb-error' }, errorText(answer))); return }
  const { record, links } = answer.data
  const customer = links.find(l => l.name === 'customer' && l.record)
  const confidenceLabel = (CONFIDENCE.find(([v]) => v === record.fields.confidence) || [null, ''])[1]
  // replaceChildren writes a null argument as the text 「null」: leave the absent parts out.
  app.replaceChildren(...[
    notice ? el('p', { class: 'acb-muted', role: 'status' }, notice) : null,
    lastChange ? el('div', { class: 'acb-row' }, el('button', { class: 'acb-button', onclick: () => undo() }, '元に戻す')) : null,
    el('div', { class: 'acb-row' }, el('strong', {}, record.title), el('span', { class: 'acb-chip' }, stateLabel(record.state, STATE_LABELS))),
    customer ? el('p', { class: 'acb-muted' }, `顧客: ${customer.record.title}`) : null,
    el('div', { class: 'acb-card' },
      el('label', {}, '次のアクション'),
      inPlace(record, 'next_step', record.fields.next_step || '', () => el('input', { 'aria-label': '次のアクション', value: record.fields.next_step || '' }), input => input.value.trim() || null),
      el('label', {}, '確度'),
      inPlace(record, 'confidence', confidenceLabel, () => el('select', { 'aria-label': '確度' },
        ...CONFIDENCE.map(([v, label]) => el('option', v === record.fields.confidence ? { value: v, selected: true } : { value: v }, label))), input => input.value),
      el('label', {}, '金額（変えるときは承認のお願いになります）'),
      inPlace(record, 'amount', record.fields.amount ?? '', () => el('input', { 'aria-label': '金額', type: 'number', value: record.fields.amount ?? '' }), input => (input.value === '' ? null : Number(input.value)))),
  ].filter(Boolean))
}

/**
 * The value itself is the button (その場で直す): pressing it shows the editor and ［保存］ in its place. The screen
 * declares `ui.bridge: 4` (records.correct): an app from before bridge 4 does not show it at all, so there is never a
 * button that cannot work.
 */
function inPlace(record, field, shown, makeInput, valueOf) {
  const text = shown === '' || shown === null ? '未入力' : String(shown)
  const box = el('div', {})
  const view = el('button', { class: 'acb-button', title: '押すと直せます', onclick: () => {
    const input = makeInput()
    box.replaceChildren(input, el('div', { class: 'acb-row' },
      el('button', { class: 'acb-button', 'data-primary': true, onclick: () => save(record, field, valueOf(input)) }, '保存'),
      el('button', { class: 'acb-button', onclick: () => box.replaceChildren(view) }, 'やめる')))
    input.focus()
  } }, text)
  box.replaceChildren(view)
  return box
}

async function save(record, field, value) {
  const fields = { [field]: value }
  const answer = await window.acb.call('records.correct', { recordId: record.id, operation: UPDATE, expectedVersion: record.version, fields })
  if (answer.ok) {
    lastChange = answer.data.operation && answer.data.operation.undoable ? answer.data.operation.id : null
    return load('外の CRM に書いて、案件に入れました')
  }
  // A field that asks first (the amount): the same change as an approval request.
  if (answer.error.code === 'APPROVAL_REQUIRED') {
    const asked = await window.acb.call('approvals.request', { recordId: record.id, operation: UPDATE, input: { expectedVersion: record.version, fields } })
    return load(asked.ok ? '承認をお願いしました（承認されるまで、外の CRM も案件も変えていません）' : errorText(asked))
  }
  return load(errorText(answer))
}

async function undo() {
  const answer = await window.acb.call('records.undo', { recordId, operationId: lastChange })
  lastChange = null
  await load(answer.ok ? '前の値に戻しました' : errorText(answer))
}

window.acb.ready.then(context => { recordId = context.recordId; return load() })
