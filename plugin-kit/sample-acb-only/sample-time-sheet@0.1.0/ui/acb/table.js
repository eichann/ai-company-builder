/* acb-kit part: table 1.0.0 needs base>=1.0 parts.css>=1.0 sha256:d7e1f5100da3c5980ad5538c687910dd0c4568a025ca4e034875e294ca3e1dcd */
// A table: heading and left columns that stay, sorting, only the rows in view drawn (thousands of rows), and the arrow keys.
//
//   const table = acbUi.table({
//     label: '案件', pin: 1,
//     columns: [
//       { key: 'title', label: '案件', value: r => r.title },
//       { key: 'amount', label: '金額（万円）', kind: 'money', unit: '万円', value: r => r.fields.amount },
//       { key: 'next', label: '次', value: r => r.fields.next_step, cell: (r, shown) => [shown, el('button', { … }, '直す')] },
//     ],
//     empty: '案件がまだありません。',
//   })
//   draw(app, table.el); table.set(records)
//
// Column: key · label · value(row) · kind 'text' | 'number' | 'money' | 'date' · unit '円' | '万円' (money) · cell(row, shown)
// your own content in the cell · width: the name of its width in acb-look.css (--acb-col-<name>, default the key) ·
// sort: false, or row => what to sort by.
// Table: label · columns · empty · pin: how many left columns stay · sort: { key, dir: 'asc' | 'desc' } at first ·
// foot: rows => [{ key, cells: { <column key>: content } }] · row: r => attributes of its <tr> · wrap: true = long words
// wrap and every row is drawn (up to about 1,000 rows).
// Rows need an `id`. Every row has one height (--acb-row) unless `wrap`; longer content is cut.
window.acbUi.table = options => {
  const { el, draw, own, typing, number, money, date } = window.acbUi
  const { label, empty = 'まだありません。', pin = 0, wrap = false } = options
  if (!label) throw new Error('table: label（読み上げる名前）を書いてください')
  const OVER = 8
  const CONTROLS = 'a[href], button, input, select, textarea, summary, [contenteditable]'
  let columns = []
  let rows = []
  let shownRows = []
  let sort = options.sort || null
  let rowHeight = 36
  let seen = []
  /** The cell the arrow keys stand on: a row's part ('thead', 'tbody', 'tfoot') and key, and the column's. */
  let at = null
  /** The rows the arrow keys go through: those kept that left the list, the list, the totals. */
  let lines = 0
  let goneCount = 0
  let drawn = 0
  let waiting = 0

  function useColumns(list) {
    const keys = list.map(c => c.key)
    if (keys.some(k => !k) || new Set(keys).size !== keys.length) throw new Error('table: columns の key は、全部に、ちがう名前で書いてください')
    columns = list
    seen = []
  }
  useColumns(options.columns)

  const box = own(el('div', { class: 'acb-ui-table', 'data-wrap': wrap }))
  const valueOf = (c, r) => (c.value ? c.value(r) : undefined)
  function shownOf(c, r) {
    const v = valueOf(c, r)
    if (v == null) return ''
    if (c.kind === 'money') return money(v, c.unit)
    if (c.kind === 'number') return number(v)
    return c.kind === 'date' ? date(v) : String(v)
  }

  const words = new Intl.Collator('ja', { numeric: true })
  function sortRows() {
    const c = sort && columns.find(x => x.key === sort.key)
    if (!c) { shownRows = rows; return }
    const by = r => (typeof c.sort === 'function' ? c.sort(r) : valueOf(c, r))
    const blank = v => v == null || v === '' || Number.isNaN(v)
    const turn = sort.dir === 'desc' ? -1 : 1
    shownRows = rows.map(r => ({ r, v: by(r) })).sort((a, b) => {
      // Empty ones are last whichever way it is sorted.
      if (blank(a.v) || blank(b.v)) return Number(blank(a.v)) - Number(blank(b.v))
      return turn * (typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : words.compare(String(a.v), String(b.v)))
    }).map(x => x.r)
  }
  function pressSort(key) {
    sort = sort?.key !== key ? { key, dir: 'asc' } : sort.dir === 'asc' ? { key, dir: 'desc' } : null
    sortRows()
    render()
  }

  const widthOf = c => `var(--acb-col-${String(c.width || c.key).replace(/[^A-Za-z0-9_-]/g, '-')}, `
  const cellAttrs = (c, i) => ({ key: c.key, 'data-cell': c.key, 'data-kind': c.kind, 'data-pin': i < pin ? i : null, style: `width:${widthOf(c)}auto);min-width:${widthOf(c)}0);max-width:${widthOf(c)}var(--acb-col, 20rem))` })
  function headCell(c, i) {
    const dir = sort?.key === c.key ? sort.dir : null
    const sorts = c.sort !== false && (c.value || typeof c.sort === 'function')
    return el('th', { ...cellAttrs(c, i), scope: 'col', 'aria-sort': dir ? `${dir}ending` : sorts ? 'none' : null },
      sorts ? el('button', { type: 'button', class: 'acb-ui-sort', onclick: () => pressSort(c.key) }, c.label, el('span', { 'aria-hidden': 'true' }, dir === 'asc' ? '▲' : dir === 'desc' ? '▼' : '')) : c.label)
  }
  function bodyRow(r, line, gone) {
    return el('tr', { 'data-record': r.id, ...(options.row ? options.row(r) : {}), key: r.id, 'data-gone': gone, 'aria-rowindex': line + 2 },
      columns.map((c, i) => {
        const shown = shownOf(c, r)
        return el(i === 0 ? 'th' : 'td', { ...cellAttrs(c, i), scope: i === 0 ? 'row' : null, title: !c.cell && !wrap && shown.length > 12 ? shown : null },
          gone && i === 0 ? el('small', {}, 'いまの一覧にない行') : null, c.cell ? c.cell(r, shown) : shown)
      }))
  }
  const gap = (key, count) => (count > 0 ? el('tr', { key: `gap ${key}`, class: 'acb-ui-gap', 'aria-hidden': 'true' }, el('td', { colspan: columns.length, style: `height:${count * rowHeight}px` })) : null)

  /** The rows somebody is in or has half-typed words in: drawn wherever the table is scrolled to, and kept when they left the list. */
  function busyRows() {
    return [...box.querySelectorAll('tr[data-key]:not(.acb-ui-gap)')].filter(tr => tr.contains(document.activeElement) || typing(tr)).map(tr => tr.getAttribute('data-key'))
  }
  /** The rows drawn now: a busy one that left the list is still shown from here. */
  let known = new Map()

  const firstRow = () => Math.max(0, Math.floor(box.scrollTop / rowHeight) - goneCount - OVER)
  function render() {
    waiting = 0
    const focused = box.contains(document.activeElement)
    const view = box.clientHeight || 600
    const from = wrap ? 0 : firstRow()
    const to = wrap ? shownRows.length : Math.min(shownRows.length, from + Math.ceil(view / rowHeight) + OVER * 2)
    const busy = busyRows()
    const places = new Map(busy.length ? shownRows.map((r, i) => [String(r.id), i]) : [])
    const gone = busy.filter(id => !places.has(id) && known.has(id))
    const indexes = [...new Set([...busy.map(id => places.get(id)).filter(i => i !== undefined), ...Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k)])].sort((a, b) => a - b)
    goneCount = gone.length
    const body = gone.map((id, i) => bodyRow(known.get(id), i, true))
    let next = 0
    for (const i of indexes) {
      body.push(gap(`before ${i}`, i - next), bodyRow(shownRows[i], goneCount + i, false))
      next = i + 1
    }
    body.push(gap('end', shownRows.length - next))
    known = new Map([...gone.map(id => [id, known.get(id)]), ...indexes.map(i => [String(shownRows[i].id), shownRows[i]])])
    const foot = shownRows.length && options.foot ? options.foot(shownRows) : []
    lines = goneCount + shownRows.length + foot.length
    draw(box, el('table', { role: 'grid', 'aria-label': label, 'aria-rowcount': lines + 1, 'aria-colcount': columns.length },
      el('colgroup', {}, columns.map((c, i) => el('col', { key: c.key, style: seen[i] ? `width:${seen[i]}px` : null }))),
      el('thead', {}, el('tr', { 'aria-rowindex': 1 }, columns.map(headCell))),
      el('tbody', {}, body.some(Boolean) ? body : el('tr', { key: 'gap none' }, el('td', { class: 'acb-ui-none', colspan: columns.length }, empty))),
      foot.length ? el('tfoot', {}, foot.map((f, n) => el('tr', { key: f.key, 'aria-rowindex': goneCount + shownRows.length + 2 + n }, columns.map((c, i) => el(i === 0 ? 'th' : 'td', { ...cellAttrs(c, i), scope: i === 0 ? 'row' : null }, f.cells[c.key]))))) : null))
    drawn = from
    measure()
    tabs()
    // The button somebody pressed may be gone from its cell: the keys go on from that cell.
    if (focused && document.activeElement === document.body) stoppedAt()?.focus({ preventScroll: true })
  }

  /** The rows' real height (the size of words is the screen's to choose) and the widest each column has been, so columns do not jump while scrolling. */
  function measure() {
    if (!box.clientWidth) return
    const heads = [...box.querySelectorAll('thead th')]
    const widths = heads.map(h => h.getBoundingClientRect().width)
    let left = 0
    for (let i = 0; i < pin; i++) { box.style.setProperty(`--acb-pin-${i}`, `${left}px`); left += widths[i] || 0 }
    box.style.setProperty('--acb-pinned', `${left}px`)
    box.style.setProperty('--acb-head', `${box.querySelector('thead').getBoundingClientRect().height}px`)
    if (wrap) return
    seen = widths.map((w, i) => Math.max(seen[i] || 0, Math.ceil(w)))
    const one = box.querySelector('tbody tr[data-record]:not([data-gone])')
    const h = one ? one.getBoundingClientRect().height : rowHeight
    if (h > 0 && Math.abs(h - rowHeight) > 0.5) { rowHeight = h; seen = []; later() }
  }

  const rowAt = i => box.querySelector(`tr[aria-rowindex="${i + 2}"]`)
  const placeOf = cell => ({ part: cell.closest('thead, tbody, tfoot').tagName, id: cell.parentElement.getAttribute('data-key'), key: cell.dataset.cell })
  const stoppedAt = () => at && [...box.querySelectorAll(`${at.part} [data-cell]`)].find(c => { const p = placeOf(c); return p.id === at.id && p.key === at.key })
  const cellAt = (i, key) => [...(rowAt(i)?.children || [])].find(c => c.dataset.cell === key) || null
  const controlsOf = cell => [...cell.querySelectorAll(CONTROLS)]
  /** A cell that holds one button is that button; any other cell is itself, and Enter goes inside. */
  const standOn = cell => { const all = controlsOf(cell); return all.length === 1 && all[0].tagName === 'BUTTON' ? all[0] : cell }
  /** One stop for Tab: the cell the arrow keys stand on, and what is inside it. */
  function tabs() {
    const here = stoppedAt() || cellAt(-1, columns[0].key)
    for (const cell of box.querySelectorAll('[data-cell]')) {
      const on = cell === here
      const stand = standOn(cell)
      cell.tabIndex = on && stand === cell ? 0 : -1
      for (const c of controlsOf(cell)) c.tabIndex = on ? 0 : -1
    }
  }
  function go(i, c) {
    const row = Math.max(-1, Math.min(lines - 1, i))
    const col = Math.max(0, Math.min(columns.length - 1, c))
    const key = columns[col].key
    const listed = row >= 0 && row < goneCount + shownRows.length
    if (listed && !wrap) {
      const head = box.querySelector('thead').offsetHeight
      const foot = box.querySelector('tfoot')?.offsetHeight || 0
      const top = row * rowHeight
      if (top < box.scrollTop) box.scrollTop = top
      else if (top + rowHeight + head + foot > box.scrollTop + box.clientHeight) box.scrollTop = top + rowHeight + head + foot - box.clientHeight
      render()
    }
    const cell = cellAt(row, key)
    if (!cell) return
    if (listed && !wrap) {
      // Kept rows and rounding: where it really stands.
      const [c, b] = [cell.getBoundingClientRect(), box.getBoundingClientRect()]
      const [top, bottom] = [b.top + box.querySelector('thead').offsetHeight, b.top + box.clientHeight - (box.querySelector('tfoot')?.offsetHeight || 0)]
      if (c.top < top) box.scrollTop -= top - c.top
      else if (c.bottom > bottom) box.scrollTop += c.bottom - bottom
    }
    at = placeOf(cell)
    standOn(cell).focus({ preventScroll: true })
    if (wrap) cell.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    else if (col >= pin) {
      const pinned = columns.slice(0, pin).reduce((n, _, k) => n + (cellAt(row, columns[k].key)?.offsetWidth || 0), 0)
      if (cell.offsetLeft - pinned < box.scrollLeft) box.scrollLeft = cell.offsetLeft - pinned
      else if (cell.offsetLeft + cell.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = cell.offsetLeft + cell.offsetWidth - box.clientWidth
    }
  }

  box.addEventListener('keydown', e => {
    const cell = e.target.closest('[data-cell]')
    if (!cell || e.isComposing || e.defaultPrevented) return
    const inside = e.target !== cell && standOn(cell) !== e.target
    if (inside && e.key === 'Escape') { e.preventDefault(); cell.tabIndex = 0; cell.focus(); return }
    if (inside && (e.target.matches('input, select, textarea') || e.target.isContentEditable)) return
    if (e.key === 'Enter' && e.target === cell) { const first = controlsOf(cell)[0]; if (first) { e.preventDefault(); first.focus() } return }
    const i = Number(cell.parentElement.getAttribute('aria-rowindex')) - 2
    const c = columns.findIndex(x => x.key === cell.dataset.cell)
    const page = Math.max(1, Math.floor(box.clientHeight / rowHeight) - 2)
    const all = e.ctrlKey || e.metaKey
    const to = { ArrowDown: [i + 1, c], ArrowUp: [i - 1, c], ArrowRight: [i, c + 1], ArrowLeft: [i, c - 1], PageDown: [i + page, c], PageUp: [Math.max(0, i - page), c], Home: [all ? 0 : i, 0], End: [all ? lines - 1 : i, columns.length - 1] }[e.key]
    if (!to || e.altKey || e.shiftKey) return
    e.preventDefault()
    go(...to)
  })
  box.addEventListener('focusin', e => {
    const cell = e.target.closest('[data-cell]')
    if (!cell) return
    at = placeOf(cell)
    tabs()
  })

  function later() { if (!waiting) waiting = requestAnimationFrame(render) }
  box.addEventListener('focusout', () => { if (box.querySelector('tr[data-gone]')) later() })
  box.addEventListener('scroll', () => {
    if (wrap) return
    if (drawn !== firstRow()) later()
  }, { passive: true })
  // Shown, or another size of screen or words: measured again.
  let width = 0
  new ResizeObserver(() => { if (box.clientWidth !== width) { width = box.clientWidth; seen = [] } later() }).observe(box)
  render()

  return {
    el: box,
    /** Show these rows (each with its `id`); the order given is the order shown until a heading is pressed. */
    set(list) {
      const ids = new Set(list.map(r => (r && r.id != null ? String(r.id) : '')))
      if (ids.has('') || ids.size !== list.length) throw new Error('table: 行には、ちがう id が1つずつ要ります')
      rows = list
      sortRows()
      render()
    },
    /** Other columns (a year's months); the rows stay. */
    columns(list) { useColumns(list); sortRows(); render() },
    /** The rows in the order shown now. */
    get rows() { return [...shownRows] },
  }
}
