// 頼みごとのタブ: 次にする1件を一番上に大きく出し、ほかは1行ずつ並べる（期日の早い順）。
// 状態ごとの次の一歩（表から引く。操作の名前は types/request.md の actions にあるもの）。
const NEXT = {
  open: { now: '引き受ける人を待っています', action: 'take', label: '引き受ける' },
  doing: { now: '引き受けて、進めています', action: 'finish', label: '終えた' },
}
const { el, draw, card, rows, day } = window.acbUi
const { errorText } = window.acbParts
let problem = '' // 押した操作が断られた時の文。次に押すまで残す
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const late = r => Boolean(r.fields.due) && r.fields.due < today()
const open = r => window.acb.call('ui.open', { target: 'record', recordId: r.id })
const show = (...parts) => draw(document.getElementById('app'), el('h1', { class: 'acb-title' }, '頼みごと'), ...parts)

async function load() {
  const answer = await window.acb.call('records.query', { type: 'request', state: ['open', 'doing'], limit: 50 })
  document.getElementById('app').setAttribute('aria-busy', 'false')
  if (!answer.ok) { show(el('p', { class: 'acb-error', role: 'alert' }, errorText(answer))); return }
  const [first, ...rest] = answer.data.records.sort((a, b) => (a.fields.due || '9999').localeCompare(b.fields.due || '9999'))
  show(
    problem ? el('p', { class: 'acb-error', role: 'alert' }, problem) : null,
    first ? card({
      key: first.id, record: first.id, state: 'ask', title: NEXT[first.state].now,
      alerts: [late(first) ? '期日を過ぎています' : null],
      keyValues: [{ label: '頼みごと', value: first.title }, { label: '期日', value: day(first.fields.due) || 'まだ決まっていません' }],
      primary: { label: NEXT[first.state].label, onclick: () => step(first) },
      others: [{ label: '開く', onclick: () => open(first) }],
      more: first.fields.detail ? el('p', {}, first.fields.detail) : null,
    }) : el('p', { class: 'acb-muted' }, '進んでいる頼みごとはありません'),
    rest.length ? el('span', { class: 'acb-muted' }, `ほかに ${answer.data.total - 1}件`) : null,
    rest.length ? rows(rest.map(r => ({
      key: r.id, record: r.id, title: r.title, next: `${NEXT[r.state].now}${late(r) ? '。期日を過ぎています' : ''}`,
      value: day(r.fields.due), action: { label: NEXT[r.state].label, onclick: () => step(r) }, open: () => open(r),
    })), { label: 'ほかの頼みごと' }) : null)
}

async function step(r) {
  const answer = await window.acb.call('records.act', { recordId: r.id, action: NEXT[r.state].action, expectedVersion: r.version })
  problem = errorText(answer)
  await load()
}

window.acb.ready.then(load)
