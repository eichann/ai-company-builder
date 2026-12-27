// acb-kit ops: me.person, records.query, records.act, ui.open
// 訪問の日のタブ: 決める番の訪問を1件大きく出し、ほかは1行ずつ。返信の答えは AI が選び、担当が日を決める。返信の文は、担当が記録から読む。
const { el, draw, ask: askFirst, card, rows } = window.acbUi
const { errorText } = window.acbParts
const MOST = 200 // 1回に読める数
let shown = null

async function ask(op, args) {
  const answer = await window.acb.call(op, args)
  if (!answer.ok) throw new Error(errorText(answer))
  return answer.data
}
const pressed = run => async () => { try { await run() } catch (err) { await load(err.message) } }
async function act(r, action, args) {
  await ask('records.act', { recordId: r.id, action, expectedVersion: r.version, ...(args ? { args } : {}) })
  await load()
}
const dayText = d => (d ? new Date(`${d}T00:00`).toLocaleDateString('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' }) : '')
/** 返信の中身が書かれているか、もう終わったか。 */
const at = r => (r.state === 'fixed' ? 'fixed' : r.state === 'dropped' ? 'dropped' : r.fields.wished_on ? 'wished' : r.fields.answer ? 'unclear' : 'waiting')
const NEXT = { wished: '日を決める', unclear: '返信を確かめる', waiting: '返信を待っています', fixed: '決まった', dropped: '取りやめた' }
const ORDER = Object.keys(NEXT)
const SAID = { one_day: '希望の日が1つ', several: '候補が2つ以上', no_day: '日は書いていなかった' }

async function another(r) {
  const day = el('input', { type: 'date', class: 'acb-ui-input', 'aria-label': '訪問の日' })
  if (await askFirst({ title: `${r.title}の訪問の日`, yes: '決める', check: () => (day.value === '' ? '日を選んでください' : '') }, day)) await act(r, 'fix', { day: day.value })
}

function one(r, me) {
  const mine = r.fields.assignee === me
  const s = at(r)
  const open = r.state === 'asking' && mine
  const said = [SAID[r.fields.answer], r.fields.terms ? '日のほかにも書いてあります。返信を読んでから決めてください' : ''].filter(Boolean).join('。')
  return card({
    key: `${r.id}-${r.version}`, record: r.id, where: r.title,
    title: { wished: mine ? '希望の日を確かめて、決める番です' : '担当の人の番です', unclear: r.fields.answer === 'several' ? '返信に候補が2つ以上ありました' : '返信に日がありませんでした', waiting: '返信を待っています', fixed: '決まりました', dropped: '取りやめました' }[s],
    state: { wished: mine ? 'ask' : 'awaiting', unclear: mine ? 'ask' : 'awaiting', waiting: 'awaiting', fixed: 'done', dropped: 'done' }[s],
    keyValues: s === 'fixed' ? [{ label: '決めた日', value: dayText(r.fields.day) }] : s === 'wished' ? [{ label: '希望の日', value: dayText(r.fields.wished_on) }] : [{ label: '訪問の目的', value: r.fields.purpose || 'まだ書いていません' }],
    values: said && s !== 'fixed' ? [{ label: '返信の答え', value: said, long: true }] : [],
    primary: open && s === 'wished' ? { label: 'この日に決める', onclick: pressed(() => act(r, 'fix', { day: r.fields.wished_on })) } : null,
    others: [...(open ? [{ label: '別の日に決める', onclick: pressed(() => another(r)) }] : []), { label: '記録を開く', onclick: pressed(() => ask('ui.open', { target: 'record', recordId: r.id })) }],
    more: [],
  })
}

async function load(problem = '') {
  const app = document.getElementById('app')
  try {
    const { id: me } = await ask('me.person', {})
    const { records } = await ask('records.query', { type: 'visit', limit: MOST })
    const all = [...records].sort((a, b) => ORDER.indexOf(at(a)) - ORDER.indexOf(at(b)) || a.id.localeCompare(b.id))
    const first = all.find(r => r.id === shown) || all[0]
    if (first) shown = first.id
    const rest = all.filter(r => r !== first)
    draw(app, el('h1', { class: 'acb-title' }, '訪問の日'),
      problem ? el('p', { class: 'acb-error', role: 'alert' }, problem) : null,
      first ? one(first, me) : el('p', { class: 'acb-muted' }, '訪問の予定はありません'),
      rest.length ? rows(rest.map(r => ({ key: r.id, record: r.id, title: r.title, next: NEXT[at(r)], open: () => { shown = r.id; load() } })), { label: 'ほかの訪問' }) : null)
  } catch (err) { draw(app, el('p', { class: 'acb-error', role: 'alert' }, err.message)) }
  app.setAttribute('aria-busy', 'false')
}
window.acb.ready.then(() => load())
// AI が書いた後、画面に戻った時に新しくする。
window.addEventListener('focus', () => load())
