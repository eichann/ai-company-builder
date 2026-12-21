/* acb-kit part: copy 1.0.0 needs base>=1.0 table>=1.3 parts.css>=1.4 sha256:394dd08f03aa7d6fef8830128831839aae00d72aeac6522ef65f227818a9e576 */
// A button that copies a table's rows for a spreadsheet: those the table was given, in the order shown now, also the
// ones not drawn. Files cannot be saved from a plugin's screen, so this is also the way to print or keep a list.
//
//   draw(app, acbUi.copy(list), list.el)          // list = acbUi.table({ … }); make the button once, like the table
//   acbUi.copy({ columns, rows: () => rows })     // the same without a table on screen
//
// A column goes when it has a `value`; `copy: false` leaves it out, `copy: row => …` gives something else.
// Numbers go as numbers (no commas, not rounded; the unit is in the heading), days as 2026/12/22, the rest as words.
// Words that a spreadsheet could take for a formula (= + - @ first) get a ' before them, and the button says so.
// The totals row does not go: the spreadsheet counts itself.
window.acbUi.copy = (() => {
  const { el, draw, own, date } = window.acbUi
  const escaped = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

  /** Rows of cells: { text, number }, and how many words were marked. */
  function cellsOf(source) {
    const { columns, rows } = source.shown || { columns: source.columns, rows: source.rows() }
    const used = columns.filter(c => c.copy !== false && (typeof c.copy === 'function' || c.value))
    let marked = 0
    const words = text => {
      if (!/^[\s\p{C}]*[=+\-@＝＋－＠−]/u.test(text)) return { text }
      marked++
      return { text: `'${text}` }
    }
    const cell = (c, r) => {
      const v = typeof c.copy === 'function' ? c.copy(r) : c.value(r)
      if (v == null) return { text: '' }
      // Digits given as words in a column of numbers are a number there too: -5 stays -5.
      if (typeof v === 'string' && (c.kind === 'number' || c.kind === 'money') && /^-?\d+(\.\d+)?$/.test(v.trim())) return { text: c.kind === 'money' && c.unit === '万円' ? String(v / 10_000) : v.trim(), number: true }
      if (typeof v === 'number') return Number.isFinite(v) ? { text: String(c.kind === 'money' && c.unit === '万円' ? v / 10_000 : v), number: true } : { text: '' }
      return words((c.kind === 'date' && date(v)) || String(v))
    }
    const heading = c => words(c.kind === 'money' && !c.label.normalize('NFKC').includes(`(${c.unit || '円'})`) ? `${c.label}（${c.unit || '円'}）` : c.label)
    return { head: used.map(heading), body: rows.map(r => used.map(c => cell(c, r))), marked: () => marked }
  }
  /** Tabs between cells; one with a tab, a line end or a quote in it is in quotes, as spreadsheets write it. */
  const plain = lines => lines.map(l => l.map(({ text }) => (/[\t\r\n"]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text)).join('\t')).join('\r\n')
  /** `mso-…` is how a spreadsheet is told that words stay words (0012, 1-2) and that a line end stays in its cell. */
  const html = lines => `<meta charset="utf-8"><table>${lines.map(l => `<tr>${l.map(({ text, number }) => `<td${number ? '' : ' style="mso-number-format:\'\\@\'"'}>${escaped(text).replace(/\r\n|\r|\n/g, '<br style="mso-data-placement:same-cell">')}</td>`).join('')}</tr>`).join('')}</table>`

  /** Only while a button is pressed; false when the browser did not take it. */
  function put(lines) {
    let taken = false
    const give = e => {
      e.preventDefault()
      e.stopImmediatePropagation()
      e.clipboardData.setData('text/plain', plain(lines))
      e.clipboardData.setData('text/html', html(lines))
      taken = true
    }
    window.addEventListener('copy', give, true)
    try { return document.execCommand('copy') && taken } catch { return false } finally { window.removeEventListener('copy', give, true) }
  }

  return function copy(source, { label = '表をコピー' } = {}) {
    if (!source?.shown && !(Array.isArray(source?.columns) && typeof source.rows === 'function')) throw new Error('copy: table か { columns, rows: () => … } を渡してください')
    const box = own(el('div', { class: 'acb-ui-copy' }))
    let round = 0
    function show(words, left) {
      draw(box, el('button', { type: 'button', class: 'acb-button', onclick: press }, label), el('span', { class: 'acb-muted', role: 'status' }, words),
        left ? el('textarea', { key: `left ${round}`, readonly: true, rows: 6, 'aria-label': 'コピーする中身', value: left }) : null)
    }
    function press() {
      round++
      let cells
      try { cells = cellsOf(source) } catch (error) {
        console.error(error)
        show('コピーする中身を作れませんでした')
        return
      }
      const { head, body, marked } = cells
      if (!body.length) { show('コピーする行がありません'); return }
      const lines = [head, ...body]
      if (put(lines)) { show(`${body.length.toLocaleString('ja-JP')}行をコピーしました${marked() ? `（式に見える文 ${marked()}か所は、頭に ' を付けました）` : ''}`); return }
      show('コピーできませんでした。下の文を選んでコピーしてください。', plain(lines))
      box.querySelector('textarea').select()
    }
    show('')
    return box
  }
})()
