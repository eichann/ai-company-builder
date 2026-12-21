// DEMO ONLY: how a deal would look in the two outside systems — a plain deal card and a plain spreadsheet, neither copied
// from any product. The demo's page hands what each system holds now (demo/assumed-ops.ts `outsideOf`), which a change
// made in ACB reaches a moment later: { recordId, systems: [{ label, rows: [{ id, title, fields: { name: { label, value,
// changedAt, writing } } }] }] }.
(() => {
  const CARD = ['stage', 'confidence', 'amount', 'next_step']
  const RATE = { a: 0.8, b: 0.5, c: 0.2 }
  const WORDS = { confidence: { a: 'A', b: 'B', c: 'C' }, stage: { first_talk: '初回の商談', proposal: '提案', quoted: '見積の返事待ち', closing: '最後の詰め' } }
  const el = (tag, attrs, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) if (v) e.setAttribute(k, v === true ? '' : v); for (const k of kids.flat()) if (k != null) e.append(k); return e }
  const word = (name, v) => (WORDS[name] && WORDS[name][v]) || (typeof v === 'number' ? v.toLocaleString('ja-JP') : v == null || v === '' ? '—' : String(v))
  const time = iso => new Date(iso).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' })
  const mark = (...cells) => (cells.some(c => c.writing) ? 'writing' : cells.some(c => c.changedAt) ? 'changed' : false)

  const card = row => el('dl', {}, Object.entries(row.fields).filter(([name]) => CARD.includes(name)).map(([name, c]) => el('div', { 'data-cell': mark(c) }, el('dt', {}, c.label), el('dd', {}, word(name, c.value)), el('dd', { class: 'when' }, c.writing ? '書いています…' : c.changedAt ? `${time(c.changedAt)} に変わりました` : ''))))

  const sheet = (rows, here) => el('table', {},
    el('thead', {}, el('tr', {}, ['お客さま', '確度', '係数', '金額', '見込み'].map(h => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, rows.map(r => {
      const { confidence, amount } = r.fields
      const rate = RATE[confidence.value] || 0
      return el('tr', { 'data-here': r.id === here }, el('th', { scope: 'row' }, r.title.split(' ')[0]),
        el('td', { 'data-cell': mark(confidence) }, word('confidence', confidence.value)), el('td', { 'data-cell': mark(confidence) }, rate.toFixed(1)),
        el('td', { 'data-cell': mark(amount) }, word('amount', amount.value)), el('td', { 'data-cell': mark(confidence, amount) }, Math.round(rate * amount.value).toLocaleString('ja-JP')))
    })))

  addEventListener('message', e => {
    if (e.source !== parent || !e.data || e.data.type !== 'acb-demo-look') return
    const { recordId, systems } = e.data
    document.getElementById('look').replaceChildren(...systems.map((s, i) => {
      const row = s.rows.find(r => r.id === recordId)
      return el('section', {}, el('h2', {}, s.label, el('span', {}, i === 0 ? `取引：${row.title}` : '12月の見込み表')), i === 0 ? card(row) : sheet(s.rows.slice(0, 5), recordId))
    }))
  })
})()
