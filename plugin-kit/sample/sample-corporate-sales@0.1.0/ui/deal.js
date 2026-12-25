// 案件の記録の中の「案件の進み」: 次のアクションを決める・金額の変更を承認に出す。
const NOW = { open: '進めています', after_meeting: '打ち合わせのあと。AI が中身を反映しています', won: '受注しました', lost: '失注しました' }
const MARK = { open: 'ask', after_meeting: 'running', won: 'done' }
const { el, draw, card, yen } = window.acbUi
const { errorText } = window.acbParts
let recordId = null

async function load(notice, failed = false) {
  const app = document.getElementById('app')
  const answer = await window.acb.call('records.get', { recordId })
  app.setAttribute('aria-busy', 'false')
  if (!answer.ok) { draw(app, el('p', { class: 'acb-error', role: 'alert' }, errorText(answer))); return }
  const { record, links } = answer.data
  const customer = links.find(l => l.name === 'customer' && l.record)
  const deciding = record.state === 'open'
  draw(app,
    notice ? el('p', failed ? { class: 'acb-error', role: 'alert' } : { class: 'acb-muted', role: 'status' }, notice) : null,
    card({
      state: MARK[record.state], title: NOW[record.state], where: record.title,
      keyValues: [{ label: '金額', value: yen(record.fields.amount) || 'まだ決まっていません' }],
      values: [{ label: '顧客', value: customer && customer.record.title }, { label: '次のアクション', value: deciding ? el('input', { id: 'next', class: 'acb-ui-input', 'aria-label': '次のアクション', value: record.fields.next_step || '' }) : record.fields.next_step }],
      primary: deciding ? { label: '決める', onclick: () => setNext(record, document.getElementById('next').value) } : null,
      more: [
        el('label', { for: 'amount' }, '金額を変える（承認のお願いになります）'),
        el('div', { class: 'acb-row' }, el('input', { id: 'amount', class: 'acb-ui-input', type: 'number', value: record.fields.amount ?? '' }),
          el('button', { type: 'button', class: 'acb-button', onclick: () => askAmount(record, Number(document.getElementById('amount').value)) }, '承認を頼む')),
      ],
    }))
}

async function setNext(record, text) {
  const answer = await window.acb.call('records.act', { recordId: record.id, action: 'set_next', expectedVersion: record.version, args: { next_step: text } })
  await load(answer.ok ? '次のアクションを決めました' : errorText(answer), !answer.ok)
}

async function askAmount(record, amount) {
  const answer = await window.acb.call('approvals.request', { recordId: record.id, operation: 'update_deal', input: { expectedVersion: record.version, fields: { amount } } })
  await load(answer.ok ? '金額の変更を承認に出しました' : errorText(answer), !answer.ok)
}

window.acb.ready.then(context => { recordId = context.recordId; return load() })
