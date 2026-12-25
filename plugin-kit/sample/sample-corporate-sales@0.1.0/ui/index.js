// 案件のタブ: 次に進める1件を一番上に大きく出し、ほか（AI の番の案件も）は1行ずつ並べる。
const CONFIDENCE = { a: 'A（高）', b: 'B（中）', c: 'C（低）' }
const { el, draw, card, rows, yen, day } = window.acbUi
const { errorText } = window.acbParts
let problem = '' // 押した操作が断られた時の文。次に押すまで残す
const show = (...parts) => draw(document.getElementById('app'), el('h1', { class: 'acb-title' }, '案件'), ...parts)
const open = r => ({ label: '開く', onclick: () => window.acb.call('ui.open', { target: 'record', recordId: r.id }) })
const next = r => (r.state === 'after_meeting' ? '打ち合わせのあと。AI が中身を反映しています'
  : r.fields.next_step ? `次は「${r.fields.next_step}」` : '次のアクションを決めてください')

async function load() {
  const answer = await window.acb.call('records.query', { type: 'deal', state: ['open', 'after_meeting'], limit: 50 })
  document.getElementById('app').setAttribute('aria-busy', 'false')
  if (!answer.ok) { show(el('p', { class: 'acb-error', role: 'alert' }, errorText(answer))); return }
  const { records, total } = answer.data
  const first = records.find(r => r.state === 'open')
  const rest = records.filter(r => r !== first)
  show(
    problem ? el('p', { class: 'acb-error', role: 'alert' }, problem) : null,
    first ? card({
      key: first.id, record: first.id, state: 'ask', title: '打ち合わせの結果を待っています',
      keyValues: [{ label: '相手と中身', value: first.title }, { label: '金額', value: yen(first.fields.amount) }],
      values: [{ label: '次のアクション', value: first.fields.next_step || 'まだ決まっていません' }, { label: '確度', value: CONFIDENCE[first.fields.confidence] }, { label: '受注予定日', value: day(first.fields.close_date) }],
      primary: { label: '打ち合わせをした', onclick: () => meetingHeld(first) }, others: [open(first)],
      note: '押すと、AI が打ち合わせの中身を反映します',
      more: first.fields.purpose ? el('p', {}, `なんのため：${first.fields.purpose}`) : null,
    }) : el('p', { class: 'acb-muted' }, 'いま、あなたが進める案件はありません'),
    rest.length ? el('span', { class: 'acb-muted' }, `ほかに ${total - (first ? 1 : 0)}件`) : null,
    rest.length ? rows(rest.map(r => ({ key: r.id, record: r.id, title: r.title, next: next(r), value: yen(r.fields.amount), open: open(r).onclick,
      action: r.state === 'open' ? { label: '打ち合わせをした', onclick: () => meetingHeld(r) } : null })), { label: 'ほかの案件' }) : null)
}

async function meetingHeld(r) {
  const answer = await window.acb.call('records.act', { recordId: r.id, action: 'meeting_held', expectedVersion: r.version })
  problem = errorText(answer)
  await load()
}

window.acb.ready.then(load)
