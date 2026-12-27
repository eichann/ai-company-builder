/* global document, window */
// The phone page (routes/phone.ts): the member's own session in this browser, nothing else. Every read and press goes to
// the server, which checks the member again each time (opening the page re-checks who may see what). The 任せた仕事
// operations go through the phone's one door (`/phone/ops/<name>`); an approval is the member's own press on the
// approval card, through the same session route the desktop app uses (`/approvals/<id>/approve` | `send-back`), after
// the card's whole content is shown. Nothing here keeps a work's words: the page draws what the server answers, as text.
'use strict'

const $ = (id) => document.getElementById(id)
let company = null
// Each load takes a number: an answer for an older load (another company chosen meanwhile) is dropped.
let loadSeq = 0
// One id per request being written: sent twice (an answer lost), the server keeps one draft.
// (getRandomValues: also where the page is not on https, which randomUUID needs.)
const newRef = () => Array.from(window.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
let askRef = newRef()
// What was last sent with `askRef`: a changed request gets a new id (else the server would answer the first draft).
let askSent = null
const PLACE_WORDS = { auto: 'クラウド', pc: 'このPCのみ', cloud: 'クラウド' }
// Where a work can start right now, as the server says (`GET /me/work-start`): the page offers nothing else.
let startPlaces = []
// ［続けて頼む］ words being written, by work (and the version they were written on): kept while the lists are drawn again
// (another card pressed, ［読み直す］), dropped once sent or when the work changed. In this page only, never stored.
const followUpDrafts = new Map()

function notice(text) {
  const n = $('notice')
  n.textContent = text
  n.hidden = !text
}

async function api(path, init) {
  let res
  try {
    res = await window.fetch(path, { credentials: 'same-origin', cache: 'no-store', ...init, headers: { 'Content-Type': 'application/json', ...(init && init.headers) } })
  } catch {
    return { ok: false, error: 'サーバーにつながりませんでした。電波のよい所で、もう一度お試しください。' }
  }
  if (res.status === 401) {
    window.location.href = '/login?redirect=' + encodeURIComponent('/m/')
    return { ok: false, error: '' }
  }
  const json = await res.json().catch(() => null)
  if (res.ok && json && json.success) return { ok: true, data: json.data }
  // An OK whose reasons this page does not show (the PC app's card does): said for the phone, not "update the app".
  if (json && json.code === 'OK_NEEDS_APP') return { ok: false, error: 'このお願いは、OK が要る理由を確かめてから押すものです。PC の ACB アプリで承認してください。' }
  return { ok: false, error: (json && typeof json.error === 'string' && json.error.length <= 300) ? json.error : 'うまくいきませんでした。少し待ってから、もう一度お試しください。' }
}

const companyPath = () => '/api/companies/' + encodeURIComponent(company)
const op = (name, body) => api(companyPath() + '/phone/ops/' + encodeURIComponent(name), { method: 'POST', body: JSON.stringify(body || {}) })

function el(tag, cls, text) {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

function row(label, value) {
  const d = el('div', 'meta')
  d.append(el('span', 'label', label + '：'), document.createTextNode(value))
  return d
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
  // A draft shows everything it would hand over, before ［任せる］.
  if (w.state === 'draft') li.append(row('頼みたいこと', w.goal), row('何ができたら終わりか', w.doneWhen), row('動く場所', PLACE_WORDS[w.place] || ''))
  if (w.due) li.append(row('期限', w.due))
  // What the cloud made (クラウド実行): shown as text (el() sets textContent), for the requester and the one who checks it.
  // The turns (クラウド実行 付録F, the requester's only): the follow-up asked, and while it waits or runs, what the turn before made
  // (said to be the earlier one). The full conversation view is a later screen.
  const turns = w.turns || []
  const last = turns.length ? turns[turns.length - 1] : null
  if (last && last.request && w.state !== 'check') li.append(row('続けて頼んだこと', last.request))
  const answered = turns.filter((t) => t.result)
  if (w.result) li.append(row('できたもの', w.result))
  else if (answered.length && w.state !== 'check') li.append(row('前回のできたもの', answered[answered.length - 1].result))
  const actions = el('div', 'actions')
  // ［続けて頼む］: a few words under the work; it goes on in the cloud as the same conversation.
  if (w.can.followUp) {
    const more = el('textarea')
    more.rows = 2
    more.maxLength = 1000
    more.setAttribute('aria-label', '続けて頼むこと')
    more.placeholder = '例：価格の列も足してください'
    const draftKey = company + ' ' + w.id + ' ' + w.version
    more.value = followUpDrafts.get(draftKey) || ''
    more.addEventListener('input', () => { followUpDrafts.set(draftKey, more.value) })
    li.append(more)
    actions.append(button('続けて頼む', 'primary', async () => {
      const r = await op('works.continue', { workId: w.id, version: w.version, note: more.value })
      notice(r.ok ? '続けて頼みました。' + r.data.line : r.error)
      if (r.ok) {
        followUpDrafts.delete(draftKey)
        await load()
      }
    }))
  }
  if (w.can.confirm) {
    actions.append(button('任せる', 'primary', async () => {
      const r = await op('works.confirm', { workId: w.id, version: w.version })
      notice(r.ok ? '任せました。' + r.data.line : r.error)
      await load()
    }))
  }
  // Kept for the PC only, which nothing starts: it goes to the cloud only when the member says so.
  if (w.can.toCloud) {
    actions.append(button('クラウドで始める', 'primary', async () => {
      const r = await op('works.confirm', { workId: w.id, version: w.version, place: 'cloud' })
      notice(r.ok ? 'クラウドに任せました。' + r.data.line : r.error)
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

// Said on the approve of a card drawn with the OK's reasons above its button (shared/types/approvals.ts `ok-reasons`).
const OK_REASONS_SHOWN = { 'X-ACB-Approval-Kinds': 'ok-reasons' }

/**
 * The approval's whole content, as the app's card shows it: what changes (before → after), what stays (a field a rule
 * speaks of), why an OK is needed (the rules' own words), or what would be made. `reasons`: how many of the OK's reasons
 * were drawn into the box (only these let the press give the OK).
 */
function approvalDetail(a) {
  const box = el('div')
  let reasons = 0
  // The record is not theirs to read now (or gone): said, never an empty card (the desktop card's words).
  if (a.contentHidden) {
    box.append(el('div', 'line', (a.recordGone ? '対象の記録が消されたため、中身を出していません。' : '対象の記録を今は読めないため、中身を出していません。') + (a.viewerIsRequester ? '' : '差し戻しはできます。')))
  }
  // The meeting it rests on is not theirs to read now (client approvalCard.ts `askForReasonText`).
  if (a.reasonHidden) box.append(el('div', 'line', (a.proposedReason ? '根拠' : '理由') + 'は、頼んだ人に聞いてください（元の会議を、今は見られないためです）。'))
  for (const c of a.changes || []) box.append(row(c.label, c.beforeShown + ' → ' + c.afterShown))
  const glance = a.glance || null
  for (const x of (glance && glance.steady) || []) box.append(row(x.label, x.shown + '（変わりません）'))
  const says = a.okRequest && Array.isArray(a.okRequest.says) ? a.okRequest.says.filter((t) => typeof t === 'string' && t) : []
  if (says.length > 0) {
    const why = el('div', 'reasons')
    why.append(el('div', 'label', 'OK が要る理由'))
    const list = el('ul')
    for (const t of says) list.append(el('li', '', t))
    why.append(list)
    box.append(why)
    reasons = list.childElementCount
  }
  if (a.create) {
    box.append(row('作るもの', a.create.title))
    for (const f of a.create.fields || []) box.append(row(f.label, f.shown))
  }
  return { box, reasons }
}

function approvalCard(item) {
  const li = el('li')
  li.append(el('div', 'title', item.operationLabel + (item.recordTitle ? '：' + item.recordTitle : '')), el('div', 'line', item.summary))
  if (!item.viewerMayApprove) return li
  const bar = el('div', 'actions')
  const open = button('中身を見て決める', 'secondary', async () => {
    // The card read now (the member's permission checked again); its fixed content's hash is what the approve sends.
    const card = await api(companyPath() + '/approvals/' + encodeURIComponent(item.id))
    if (!card.ok) { notice(card.error); return }
    const a = card.data.approval
    bar.remove()
    // Decided by the card as read now: no longer waiting, or no longer theirs to decide → nothing to press here.
    if (a.state !== 'pending' || !a.viewerMayApprove) {
      li.append(el('div', 'line', 'このお願いは、もう決まっているか、あなたが決めるものではなくなりました。'))
      return
    }
    const reason = el('textarea')
    reason.rows = 2
    reason.maxLength = 500
    // Its reason is kept from them: none is asked of them to approve (client approvalCard.ts `mayLeaveReasonEmpty`).
    const mayLeaveEmpty = a.reasonHidden === true && !a.proposedReason
    reason.setAttribute('aria-label', mayLeaveEmpty ? '理由（差し戻す時に必要です）' : '理由（承認・差し戻しのどちらにも必要です）')
    reason.placeholder = mayLeaveEmpty ? '理由（承認は、空のままで押せます）' : '理由（必要です）'
    // The request's draft reason, as the app's card starts with it: changed or pressed as it is (the server tells an
    // unchanged draft from the approver's own words). No draft: an empty field, as before.
    const draft = typeof a.proposedReason === 'string' ? a.proposedReason : ''
    reason.value = draft
    const detail = approvalDetail(a)
    // An OK request (`okRequest`): approved here only with its reasons drawn above the button, and only while the rules are
    // the ones it was asked under; else no ［承認する］, and where to do it instead (sending back stays).
    const needsOk = !!a.okRequest
    const rulesChanged = !!(a.glance && a.glance.rulesChanged)
    const okShown = needsOk && detail.reasons > 0 && !rulesChanged
    const actions = el('div', 'actions')
    if (!needsOk || okShown) actions.append(button('承認する', 'primary', async () => {
      const r = await api(companyPath() + '/approvals/' + encodeURIComponent(a.id) + '/approve', { method: 'POST', body: JSON.stringify({ hash: a.hash, reason: reason.value }), ...(okShown ? { headers: OK_REASONS_SHOWN } : {}) })
      if (!r.ok) { notice(r.error); return }
      const state = r.data && r.data.approval ? r.data.approval.state : null
      notice(state === 'approved' ? '承認しました。' : '承認しましたが、うまく反映されませんでした。PCのアプリで状態を確かめてください。')
      await load()
    }))
    actions.append(button('差し戻す', 'secondary', async () => {
      const r = await api(companyPath() + '/approvals/' + encodeURIComponent(a.id) + '/send-back', { method: 'POST', body: JSON.stringify({ reason: reason.value }) })
      if (!r.ok) { notice(r.error); return }
      notice('差し戻しました。')
      await load()
    }))
    // A create with similar records already there: the app's 「これと同じ…です（作らない）」 choice is needed first.
    if (a.similar && a.similar.items && a.similar.items.length > 0) {
      li.append(detail.box, el('div', 'line', '似た' + a.similar.typeLabel + 'がすでにあります。同じものでないか、PCのアプリで確かめてから決めてください。'))
      return
    }
    li.append(detail.box)
    // The app card's words (client approvalCard.ts `rulesChangedText`): the request can no longer be approved.
    if (needsOk && rulesChanged) li.append(el('div', 'line', a.viewerIsRequester ? 'お願いの後で決まりが書き換わりました。このお願いはもう承認されません。取り下げて、もう一度お願いしてください。' : 'お願いの後で決まりが書き換わりました。このお願いはもう承認できません。お願いした人に、もう一度お願いしてもらってください。'))
    // (A card whose content is hidden already says why and that sending back stays: the PC app could not approve it either.)
    else if (needsOk && !okShown && !a.contentHidden) li.append(el('div', 'line', 'OK が要る理由をここに出せないため、スマホでは承認できません。PC の ACB アプリで確かめてください。'))
    if (draft) li.append(el('div', 'meta', a.requestedByAi ? 'AI の下書きが入っています。直せます' : 'お願いした人の下書きが入っています。直せます'))
    li.append(reason, actions)
  })
  bar.append(open)
  li.append(bar)
  return li
}

function fill(list, items, draw, empty) {
  list.replaceChildren(...(items.length ? items.map(draw) : [el('li', 'empty', empty)]))
}

function failed(list, text) {
  list.replaceChildren(el('li', 'empty', text))
}

/** Whether a request can be handed over now, and where: said, and ［下書きにする］ opened, before anything is written or pressed. */
async function readStart(seq) {
  startPlaces = []
  $('ask-submit').disabled = true
  $('ask-start').textContent = 'いま任せられるか確かめています…'
  const r = await api(companyPath() + '/me/work-start')
  if (seq !== loadSeq) return
  if (r.ok) startPlaces = r.data.places
  $('ask-submit').disabled = startPlaces.length === 0
  // This server hands no work to the cloud at all: the form is not offered (nothing the member could do would open it).
  $('ask-section').hidden = r.ok && r.data.reason === 'NOT_OFFERED'
  $('ask-start').textContent = !r.ok ? r.error : startPlaces.length === 0 ? r.data.text : '動く場所：' + (PLACE_WORDS[startPlaces[0]] || '') + '（PCを閉じていても進みます）'
}

async function load() {
  if (!company) return
  const seq = ++loadSeq
  // Apart from the lists: it asks the member's runner, and the lists do not wait for it.
  void readStart(seq)
  const [mine, checks, approvals] = await Promise.all([
    op('works.list', { view: 'mine' }),
    op('works.list', { view: 'check' }),
    api(companyPath() + '/approvals?scope=to-me&state=pending'),
  ])
  if (seq !== loadSeq) return
  if (mine.ok) fill($('works'), mine.data.works, workCard, 'まだ任せた仕事はありません。')
  else failed($('works'), mine.error)
  if (checks.ok) fill($('checks'), checks.data.works, workCard, '確かめる仕事はありません。')
  else failed($('checks'), checks.error)
  if (approvals.ok) fill($('approvals'), approvals.data.approvals || [], approvalCard, '承認のお願いはありません。')
  else failed($('approvals'), approvals.error)
  // Requests waiting for this member come first (above the form to ask for work); none: back in their place, last.
  if (approvals.ok && (approvals.data.approvals || []).length > 0) $('notice').after($('approvals-section'))
  else $('checks-section').after($('approvals-section'))
}

function clearLists() {
  for (const id of ['works', 'checks', 'approvals']) $(id).replaceChildren()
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
  pick.addEventListener('change', () => {
    company = pick.value
    notice('')
    clearLists()
    // A request being written belongs to the company it was written for: start again.
    $('ask').reset()
    askRef = newRef()
    askSent = null
    load()
  })
  await load()
}

$('ask').addEventListener('submit', async (e) => {
  e.preventDefault()
  const form = e.currentTarget
  const submit = $('ask-submit')
  if (startPlaces.length === 0) return
  submit.disabled = true
  try {
    const forCompany = company
    const body = { words: $('words').value, doneWhen: $('done-when').value, due: $('due').value || null, place: startPlaces[0] }
    const sent = JSON.stringify(body)
    if (askSent !== null && askSent !== sent) askRef = newRef()
    askSent = sent
    const r = await op('works.request', { ...body, ref: askRef })
    if (forCompany !== company) return
    if (r.ok) {
      askSent = null
      askRef = newRef()
      form.reset()
      notice('下書きにしました。内容を確かめて［任せる］を押すと始まります。')
      await load()
    } else notice(r.error)
  } finally {
    submit.disabled = startPlaces.length === 0
  }
})
$('reload').addEventListener('click', () => { notice(''); load() })
start()
