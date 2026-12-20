/* global document, window */
// The phone page (routes/phone.ts): the member's own session in this browser, nothing else. Every read and press goes to
// the server, which checks the member again each time (opening the page re-checks who may see what). The 任せた仕事
// operations go through the phone's one door (`/phone/ops/<name>`); an approval is the member's own press on the
// approval card, through the same session route the desktop app uses (`/approvals/<id>/approve` | `send-back`).
// Nothing here keeps a work's words: the page draws what the server answers, as text (never as HTML).
'use strict'

const $ = (id) => document.getElementById(id)
let company = null
// One id per request being written: sent twice (an answer lost), the server keeps one draft.
const newRef = () => crypto.randomUUID().replace(/-/g, '')
let askRef = newRef()

function notice(text) {
  const n = $('notice')
  n.textContent = text
  n.hidden = !text
}

async function api(path, init) {
  let res
  try {
    res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...init, headers: { 'Content-Type': 'application/json', ...(init && init.headers) } })
  } catch {
    return { ok: false, error: 'サーバーにつながりませんでした。電波のよい所で、もう一度お試しください。' }
  }
  if (res.status === 401) {
    window.location.href = '/login?redirect=' + encodeURIComponent('/m/')
    return { ok: false, error: '' }
  }
  const json = await res.json().catch(() => null)
  if (res.ok && json && json.success) return { ok: true, data: json.data }
  return { ok: false, error: (json && typeof json.error === 'string' && json.error.length <= 300) ? json.error : 'うまくいきませんでした。少し待ってから、もう一度お試しください。' }
}

const op = (name, body) => api('/api/companies/' + encodeURIComponent(company) + '/phone/ops/' + encodeURIComponent(name), { method: 'POST', body: JSON.stringify(body || {}) })

function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

function button(label, cls, onPress) {
  const b = el('button', cls, label)
  b.type = 'button'
  b.addEventListener('click', async () => {
    b.disabled = true
    try { await onPress() } finally { b.disabled = false }
  })
  return b
}

function workCard(w) {
  const li = el('li')
  li.append(el('div', 'title', w.title), el('div', 'line', w.line))
  if (w.due) li.append(el('div', 'meta', '期限 ' + w.due))
  const actions = el('div', 'actions')
  if (w.can.confirm) {
    actions.append(button('任せる', 'primary', async () => {
      const r = await op('works.confirm', { workId: w.id, version: w.version })
      notice(r.ok ? '任せました。' : r.error)
      await load()
    }))
  }
  if (w.can.drop) {
    actions.append(button('やめる', 'secondary', async () => {
      const r = await op('works.drop', { workId: w.id, version: w.version })
      notice(r.ok ? '任せずにやめました。' : r.error)
      await load()
    }))
  }
  if (w.can.stop) {
    actions.append(button('止める', 'danger', async () => {
      if (!window.confirm('この仕事を止めます。止めた仕事は、もう動きません。よろしいですか？')) return
      const r = await op('works.stop', { workId: w.id })
      notice(r.ok ? '止めました。' : r.error)
      await load()
    }))
  }
  if (actions.childElementCount > 0) li.append(actions)
  return li
}

function approvalCard(a) {
  const li = el('li')
  li.append(el('div', 'title', a.operationLabel + (a.recordTitle ? '：' + a.recordTitle : '')), el('div', 'line', a.summary))
  if (!a.viewerMayApprove) return li
  const reason = el('textarea')
  reason.rows = 2
  reason.maxLength = 500
  reason.setAttribute('aria-label', '理由（承認・差し戻しのどちらにも必要です）')
  reason.placeholder = '理由（必要です）'
  const actions = el('div', 'actions')
  // The member's own press: the card is read again for its fixed content's hash, then approved with that hash.
  actions.append(button('承認する', 'primary', async () => {
    const card = await api('/api/companies/' + encodeURIComponent(company) + '/approvals/' + encodeURIComponent(a.id))
    if (!card.ok) { notice(card.error); return }
    const r = await api('/api/companies/' + encodeURIComponent(company) + '/approvals/' + encodeURIComponent(a.id) + '/approve', { method: 'POST', body: JSON.stringify({ hash: card.data.hash, reason: reason.value }) })
    notice(r.ok ? '承認しました。' : r.error)
    await load()
  }))
  actions.append(button('差し戻す', 'secondary', async () => {
    const r = await api('/api/companies/' + encodeURIComponent(company) + '/approvals/' + encodeURIComponent(a.id) + '/send-back', { method: 'POST', body: JSON.stringify({ reason: reason.value }) })
    notice(r.ok ? '差し戻しました。' : r.error)
    await load()
  }))
  li.append(reason, actions)
  return li
}

function fill(list, items, draw, empty) {
  list.replaceChildren(...(items.length ? items.map(draw) : [el('li', 'empty', empty)]))
}

async function load() {
  if (!company) return
  const mine = await op('works.list', { view: 'mine' })
  if (mine.ok) fill($('works'), mine.data.works, workCard, 'まだ任せた仕事はありません。')
  else notice(mine.error)
  const checks = await op('works.list', { view: 'check' })
  if (checks.ok) fill($('checks'), checks.data.works, workCard, '確かめる仕事はありません。')
  const approvals = await api('/api/companies/' + encodeURIComponent(company) + '/approvals?scope=to-me&state=pending')
  if (approvals.ok) fill($('approvals'), approvals.data.approvals || [], approvalCard, '承認のお願いはありません。')
}

async function start() {
  const list = await api('/api/companies')
  if (!list.ok) { notice(list.error); return }
  const companies = list.data
  if (!companies.length) { notice('まだ会社に入っていません。'); return }
  const pick = $('company')
  pick.replaceChildren(...companies.map((c) => { const o = el('option', '', c.name); o.value = c.id; return o }))
  pick.hidden = companies.length < 2
  company = companies[0].id
  pick.addEventListener('change', () => { company = pick.value; notice(''); load() })
  await load()
}

$('ask').addEventListener('submit', async (e) => {
  e.preventDefault()
  const form = e.currentTarget
  const submit = form.querySelector('button[type=submit]')
  submit.disabled = true
  try {
    const place = (form.querySelector('input[name=place]:checked') || { value: 'auto' }).value
    const r = await op('works.request', {
      words: $('words').value, doneWhen: $('done-when').value, due: $('due').value || null, place,
      ref: askRef,
    })
    if (r.ok) {
      askRef = newRef()
      form.reset()
      notice('下書きにしました。内容を確かめて［任せる］を押すと始まります。')
      await load()
    } else notice(r.error)
  } finally {
    submit.disabled = false
  }
})
$('reload').addEventListener('click', () => { notice(''); load() })
start()
