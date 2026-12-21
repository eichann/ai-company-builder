/* acb-kit part: edit 1.1.0 needs base>=1.0 parts.css>=1.2 sha256:efd70d8e4b226a4d73a8df5aa74bcf0c5a5db65c082af4b99acd08c5cedfd5a9 */
// Words that are put right where they stand: press them, and the same place is a field.
//
//   acbUi.edit({ id: `${r.id} amount`, label: `${r.title}の金額`, kind: 'money', unit: '万円', value: r.fields.amount,
//     save: async next => {
//       const a = await acb.call('records.act', { recordId: r.id, action: 'set_amount', args: { amount: next }, expectedVersion: r.version })
//       if (!a.ok) return errorText(a)
//       await load()
//     } })
//
// Call it in every draw, in a table's `cell` or anywhere; the same `id` is the same place, and what is half-typed stays.
// Enter or leaving the field saves, Esc does not (long words: ⌘/Ctrl+Enter). Nothing changed = nothing is sent.
// id · label: what it is, for reading aloud · value · kind 'text' | 'long_text' | 'number' | 'money' | 'date' | 'choice' ·
// 'person' (a choice too: hand over the people who may be chosen) · 'boolean' (はい・いいえ) · unit '円' | '万円' (money, always kept in yen) · options: ['…'] or [{ value, label }] (choice, person) · required · empty: the words when there is no value · show(value): your own content instead of the value's words.
// save(next): next is null when emptied. Give back nothing when it is saved (draw again before that), a sentence when it
// is not (the field stays open with it), or { note } when it was taken but not done yet, such as an approval asked for.
// What somebody was looking at when they began is what is saved over: `save` is the one given then, with its version.
// For a form of your own: acbUi.edit.read('money', '１２０万円') → { value: 1200000 } or { error: '…' };
// acbUi.edit.words({ kind: 'money', unit: '万円' }, 1200000) → '120', not rounded.
window.acbUi.edit = (() => {
  const { el, draw, own, number, money, date } = window.acbUi
  const places = new Map()
  let made = 0
  const KINDS = ['text', 'long_text', 'number', 'money', 'date', 'choice']
  /** How many places a unit moves the point. */
  const PLACES = { 円: 0, 千円: 3, 万: 4, 万円: 4 }

  /** Words → a value, or what to write instead. An empty field is null, never 0. */
  function read(kind, words, { unit = '円', required = false } = {}) {
    const text = kind === 'text' || kind === 'long_text' ? words : words.normalize('NFKC').trim()
    if (text.trim() === '') return required ? { error: '空のままにはできません' } : { value: null }
    if (kind === 'number' || kind === 'money') {
      const m = /^([-−‐ー]?)(\d*)(?:\.(\d+))?(千円|万円|万|円)?$/.exec(text.replace(/[,、\s]/g, ''))
      if (!m || !(m[2] || m[3]) || (m[4] && kind === 'number')) return { error: kind === 'money' ? `金額は「120」や「120万円」のように書いてください（何も付けないと${unit}）` : '数字で書いてください（例: 1200）' }
      const [, minus, whole, part = '', mark] = m
      // By the digits themselves: a number as the machine counts it would change the last ones without a word.
      const places = kind === 'money' ? PLACES[mark || unit] : part.length
      if (/[1-9]/.test(part.slice(places))) return { error: '1円より細かい金額は書けません' }
      const digits = (whole + part.slice(0, places).padEnd(places, '0')).replace(/^0+/, '')
      if (digits.length > 15 || places > 15) return { error: '桁が多すぎます。15桁までで書いてください' }
      const n = kind === 'money' ? Number(digits) : Number(`${whole || 0}.${part || 0}`)
      return { value: n === 0 ? 0 : minus ? -n : n }
    }
    if (kind === 'date') {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
      if (!m || Number(m[1]) < 1900) return { error: '年は4桁で書いてください（例: 2026年）' }
      const day = new Date(`${text}T00:00:00Z`)
      if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== text) return { error: 'その日付はありません' }
    }
    return { value: text }
  }
  /** The value as it is typed: never rounded, so opening and closing changes nothing. */
  function typed(o) {
    if (o.value == null) return ''
    if (o.kind === 'money') return String(o.unit === '万円' ? Number((o.value / 10_000).toFixed(4)) : o.value)
    return o.kind === 'date' ? String(o.value).slice(0, 10) : String(o.value)
  }
  /** The choices; a value that is no longer one of them stays choosable, so leaving the field does not empty it. */
  function listOf(o) {
    const list = (o.options || []).map(x => (typeof x === 'object' ? x : { value: x, label: x }))
    return o.value == null || o.value === '' || list.some(x => x.value === o.value) ? list : [...list, { value: o.value, label: String(o.value) }]
  }
  function wordsOf(o, value) {
    if (value == null || value === '') return ''
    if (o.kind === 'money') return money(value, o.unit)
    if (o.kind === 'number') return number(value)
    if (o.kind === 'date') return date(value)
    if (o.kind === 'choice') return listOf(o).find(x => x.value === value)?.label ?? String(value)
    return String(value)
  }

  function make() {
    // The name is what the words over the page are placed by (parts.css).
    const anchor = `--acb-ui-edit-${++made}`
    const node = own(el('span', { class: 'acb-ui-edit', style: `anchor-name:${anchor}` }))
    /** Given last, and given when the field was opened: that one is what is saved over. */
    let now
    let from
    let open = false
    let session = 0
    let saving = false
    let sent
    let words = ''
    let byKeys = false

    const field = () => node.querySelector('input, textarea, select')
    function show() {
      const long = from?.kind === 'long_text'
      const input = () => {
        const attrs = { key: `field ${session}`, 'aria-label': now.label, 'aria-invalid': words ? 'true' : null, value: typed(from), onkeydown: keys, onfocusout: left, oninput: () => { if (words) { words = ''; show() } } }
        if (long) return el('textarea', { ...attrs, rows: 4 })
        if (from.kind === 'choice') return el('select', { ...attrs, onpointerdown: () => { byKeys = false }, oninput: () => { if (!byKeys) decide(true) } }, from.value == null || !from.required ? el('option', { value: '' }, 'なし') : null, listOf(from).map(x => el('option', { key: x.value, value: x.value }, x.label)))
        // With a `max` the year takes four digits and goes on to the month; without, it waits for six.
        return el('input', { ...attrs, type: from.kind === 'date' ? 'date' : 'text', max: from.kind === 'date' ? '9999-12-31' : null, inputmode: from.kind === 'number' || from.kind === 'money' ? 'decimal' : null })
      }
      const value = saving || sent !== undefined ? sent : now.value
      const said = wordsOf(now, value)
      const button = () => el('button', { type: 'button', key: 'words', class: 'acb-ui-edit-words', 'data-empty': !said, 'aria-busy': saving ? 'true' : null, 'aria-label': `${now.label}: ${said || 'まだありません'}${saving ? '（保存しています）' : '（押して直す）'}`, onclick: start },
        now.show ? now.show(value) : said || now.empty || '—')
      const beside = words ? el('span', { key: 'said', class: open ? 'acb-ui-edit-said' : 'acb-ui-edit-note', role: open ? 'alert' : 'status' }, words) : null
      // Over the cell, not in it: a row's height is fixed, and long words and what to put right must be seen whole.
      const over = open && (long || words)
      draw(node, open && !long ? input() : button(), over ? el('span', { key: 'over', class: 'acb-ui-edit-over', 'data-long': long, style: `position-anchor:${anchor}`, popover: 'manual' }, long ? input() : null, long ? el('span', { key: 'how', class: 'acb-ui-edit-note' }, '⌘Enter（Ctrl+Enter）か、ほかの所を押すと保存。Esc でやめる') : null, beside) : beside)
      // In the page only after the draw that asked for this one.
      if (over) { float(); queueMicrotask(float) }
    }
    function float() {
      const box = node.querySelector('.acb-ui-edit-over')
      if (box?.isConnected && !box.matches(':popover-open')) box.showPopover()
    }

    function start() {
      if (saving || open) return
      from = now
      open = true
      words = ''
      sent = undefined
      byKeys = false
      session++
      show()
      const f = field()
      f.focus()
      if (f.select && from.kind !== 'long_text') f.select()
    }
    /** `back`: the person is still here, so the focus goes to the words the field was; else it stays where they went. */
    function close(back) {
      open = false
      show()
      if (back) node.querySelector('button').focus({ preventScroll: true })
    }
    function keys(e) {
      byKeys = true
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') { e.preventDefault(); words = ''; close(true) } else if (e.key === 'Enter' && (from.kind !== 'long_text' || e.metaKey || e.ctrlKey)) { e.preventDefault(); if (!e.repeat) decide(true) }
    }
    function left(e) { if (open && !saving && !node.contains(e.relatedTarget)) decide(false) }

    async function decide(back) {
      if (!open || saving) return
      const f = field()
      const half = f.validity?.badInput
      if (!half && f.value === typed(from) && (from.kind !== 'choice' || f.value === '')) { words = ''; close(back); return }
      const got = half ? { error: '日付を、日まで入れてください' }
        : from.kind === 'choice' && f.value !== '' ? { value: listOf(from)[[...f.options].filter(x => x.value !== '').indexOf(f.selectedOptions[0])].value } : read(from.kind, f.value, from)
      if (got.error) { words = got.error; show(); return }
      const was = from.value == null || from.value === '' ? null : from.kind === 'date' ? String(from.value).slice(0, 10) : from.value
      if (got.value === was) { words = ''; close(back); return }
      const asked = now
      saving = true
      sent = got.value
      words = ''
      const text = f.value
      close(back)
      let answer
      try { answer = await from.save(got.value) } catch (error) {
        console.error(error)
        answer = '保存できませんでした。もう一度お試しください。'
      }
      saving = false
      // Drawn again meanwhile: what the screen gives is what is so.
      if (now !== asked) sent = undefined
      // A table keeps the row of a save under way; now it may go (after what is drawn below).
      queueMicrotask(() => node.dispatchEvent(new Event('acb-ui-settled', { bubbles: true })))
      if (typeof answer === 'string' && answer !== '') {
        // Not saved: the words come back to be put right, over what is so now.
        const here = node.contains(document.activeElement)
        words = answer + (now.value !== from.value ? `（いまは「${wordsOf(now, now.value) || 'なし'}」です）` : '')
        from = { ...now }
        sent = undefined
        open = true
        session++
        show()
        field().value = text
        if (here) field().focus()
        return
      }
      if (answer?.note) { words = answer.note; sent = undefined }
      show()
    }
    return { node, busy: () => open || saving, give(o) {
      // What was said of the value before is not true of another one.
      if (!open && now && now.value !== o.value) words = ''
      now = o
      if (!saving) sent = undefined
      show()
    } }
  }

  /** `person` and `boolean` are choices. */
  function asKind(o) {
    const kind = o.kind || 'text'
    if (kind === 'person') return { ...o, kind: 'choice' }
    if (kind === 'boolean') return { ...o, kind: 'choice', options: [{ value: true, label: 'はい' }, { value: false, label: 'いいえ' }] }
    if (!KINDS.includes(kind)) throw new Error(`edit: kind「${kind}」は、まだありません（${[...KINDS, 'person', 'boolean'].join('・')}）`)
    return { ...o, kind }
  }

  function edit(o) {
    if (!o.id || !o.label || typeof o.save !== 'function') throw new Error('edit: id（どこの値か）・label（読み上げる名前）・save を書いてください')
    const given = asKind(o)
    // Places no longer on screen and not half-typed are let go.
    if (places.size > 400) for (const [id, p] of places) if (!p.node.isConnected && !p.busy()) places.delete(id)
    const place = places.get(String(o.id)) || make()
    places.set(String(o.id), place)
    place.give(given)
    return place.node
  }
  edit.read = read
  /** Not rounded, unlike what a table shows: for saying exactly what will be sent. */
  edit.words = (o, value) => (o.kind === 'money' && o.unit === '万円' && typeof value === 'number' ? number(Number((value / 10_000).toFixed(4))) : wordsOf(asKind(o), value))
  return edit
})()
