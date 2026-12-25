/* acb-kit part: base 1.0.0 sha256:3301767809a22f6cccd83ef990d6e47a93a6312557d720c03654f8c40e2f641d */
// What the other parts stand on: elements that keep their state when a screen is drawn again, and how numbers and dates
// are written. Load it after acb-bridge.js. A part makes no bridge call; the screen's own files do, where `check` reads them.
//
//   const { el, draw } = window.acbUi
//   draw(app, el('h1', {}, '案件'), list.map(r => el('li', { key: r.id }, r.title)), table.el)
//
// Call `draw` as often as you like. What is the same (its `key`, or its kind and its place in the call) is not made again,
// so its scroll place, focus, opened <details> and half-typed words stay. `cond ? el(…) : null` keeps its place while null.
// A field that must be empty again after it was sent: give it another `key`.
// An element you made once and keep to show again later: acbUi.own(el(…)), or another draw may fill it with something else.
window.acbUi = (() => {
  /** What `el` made: the handlers, attributes and values given last. A node made another way is never changed, only placed. */
  const made = new WeakMap()
  /** Where a node that is on screen now stands inside a new element, until that element is placed (so it is not taken out before). */
  const holds = new WeakMap()
  /** The values a person changes themselves. */
  const LIVE = ['value', 'checked', 'open']
  let drawing = false

  /** A node's place in the call that gave it ('0', '2.1'): one left out this time (null) leaves its place, so the next is not taken for it. */
  const places = new WeakMap()
  /** Children (lists of them, text, null) → nodes, each with its place. */
  function nodesOf(children, before = '') {
    return children.flatMap((c, i) => {
      const place = `${before}${i}`
      if (c == null || c === '' || typeof c === 'boolean') return []
      if (Array.isArray(c)) return nodesOf(c, `${place}.`)
      if (c instanceof DocumentFragment) return nodesOf([...c.childNodes], `${place}.`)
      const node = c instanceof Node ? c : document.createTextNode(String(c))
      places.set(node, place)
      return [node]
    })
  }

  const isField = n => /^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName)
  const isEditable = n => n.hasAttribute('contenteditable') && n.getAttribute('contenteditable') !== 'false'
  const ticks = n => n.tagName === 'INPUT' && (n.type === 'checkbox' || n.type === 'radio')
  /** The options chosen: by value, and by which one of those with the same value. */
  function choices(select) {
    const seen = new Map()
    return [...select.options].map(o => {
      const nth = (seen.get(o.value) || 0) + 1
      seen.set(o.value, nth)
      return { option: o, name: `${nth} ${o.value}` }
    })
  }
  const chosenIn = select => new Set(choices(select).filter(c => c.option.selected).map(c => c.name))
  /** What a field holds, as the browser gives it back (its own line ends, no choice that is not there). */
  const held = n => (isEditable(n) ? n.innerHTML : ticks(n) ? String(n.checked) : n.tagName === 'SELECT' ? JSON.stringify([...chosenIn(n)]) : n.value)
  /** The person changed it and the screen has not taken it yet; a date typed halfway has no value to compare. */
  const changedByPerson = n => made.has(n) && (isField(n) || isEditable(n)) && (held(n) !== made.get(n).given || n.validity?.badInput === true)

  function listen(node, type) {
    node.addEventListener(type, e => {
      // Placing nodes blurs them; that is not the person leaving the field.
      if (drawing && (type === 'blur' || type === 'focusout' || type === 'change')) return
      const run = made.get(node).on[type]
      if (run) return run.call(node, e)
    })
  }

  /**
   * An element. Text is always text, never HTML. `key` tells the same thing apart from its brothers. null, false and '' are left out.
   * `value`, `checked` and `open` are what to show at first and when they change; what the person did meanwhile stays.
   */
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag)
    const m = { on: {}, attrs: {}, live: {}, given: '', own: false }
    made.set(node, m)
    for (const [name, v] of Object.entries(attrs || {})) {
      if (name === 'key') { if (v != null) m.attrs['data-key'] = String(v) }
      else if (name.startsWith('on') && typeof v === 'function') { m.on[name.slice(2)] = v; listen(node, name.slice(2)) }
      else if (LIVE.includes(name)) m.live[name] = name === 'value' ? (v ?? '') : v === true || v === ''
      else if (v !== false && v != null) m.attrs[name] = v === true ? '' : String(v)
    }
    for (const [k, v] of Object.entries(m.attrs)) node.setAttribute(k, v)
    for (const c of nodesOf(children)) {
      if (!c.isConnected) { node.append(c); continue }
      const mark = document.createComment('')
      places.set(mark, places.get(c))
      holds.set(mark, c)
      node.append(mark)
      // Placed without `draw` (append): it moves then.
      queueMicrotask(() => { if (mark.isConnected) mark.replaceWith(c) })
    }
    for (const [k, v] of Object.entries(m.live)) node[k] = typeof v === 'boolean' ? v : String(v)
    if (isField(node) || isEditable(node)) m.given = held(node)
    return node
  }

  const keyOf = n => (n.nodeType === 1 ? n.getAttribute('data-key') : null)
  const same = (o, n) => (n.nodeType === 3 ? o.nodeType === 3
    : made.has(o) && made.has(n) && !made.get(o).own && !made.get(n).own && o.tagName === n.tagName && o.getAttribute('type') === n.getAttribute('type'))

  /** The new element's words, handlers and values onto the one that is on screen. */
  function update(o, n) {
    if (n.nodeType === 3) { if (o.data !== n.data) o.data = n.data; return }
    const was = made.get(o)
    const now = made.get(n)
    for (const [k, v] of Object.entries(now.attrs)) if (was.attrs[k] !== v) o.setAttribute(k, v)
    for (const k of Object.keys(was.attrs)) if (!(k in now.attrs)) o.removeAttribute(k)
    for (const type of Object.keys(now.on)) if (!(type in was.on)) listen(o, type)
    // A handler that is gone stays known as null, so the listener is not added a second time later.
    was.on = { ...Object.fromEntries(Object.keys(was.on).map(k => [k, null])), ...now.on }
    was.attrs = now.attrs
    const kept = changedByPerson(o)
    const chosen = o.tagName === 'SELECT' ? chosenIn(o) : null
    const given = chosen && chosenIn(n)
    if (!(kept && isEditable(o))) patch(o, [...n.childNodes])
    if (isField(o)) {
      // A choice that is sent when it is made shows what is so, not what was pressed: refused, it goes back.
      const sent = now.on.change && (chosen || ticks(o))
      if (chosen) {
        // Its options may be others now: the choice is put back by its value, not by where it stood.
        const back = kept && !sent && choices(o).some(c => chosen.has(c.name)) ? chosen : given
        for (const { option, name } of choices(o)) if (option.selected !== back.has(name)) option.selected = back.has(name)
        if (back.size === 0) o.selectedIndex = -1
      } else if (ticks(o)) { if (sent || !kept) { if (o.checked !== n.checked) o.checked = n.checked } }
      else if (!kept && now.given !== was.given) o.value = now.given
    }
    for (const [k, v] of Object.entries(now.live)) {
      if (k !== 'open' && isField(o) && (!ticks(o) || k === 'checked')) continue
      if (was.live[k] !== v) o[k] = typeof v === 'boolean' ? v : String(v)
    }
    was.live = now.live
    was.given = isEditable(o) && !kept ? held(o) : now.given
  }

  /** Marks inside a new element → the nodes they stand for. */
  function settle(node) {
    if (node.nodeType !== 1) return
    const marks = []
    const walk = document.createTreeWalker(node, NodeFilter.SHOW_COMMENT)
    while (walk.nextNode()) if (holds.has(walk.currentNode)) marks.push(walk.currentNode)
    for (const m of marks) m.replaceWith(holds.get(m))
    if (marks.length) for (const n of [node, ...node.querySelectorAll('[contenteditable]')]) if (made.has(n) && isEditable(n)) made.get(n).given = held(n)
  }

  function patch(parent, wanted) {
    const next = wanted.map(n => holds.get(n) || n)
    const staying = new Set(next)
    const old = [...parent.childNodes]
    const keyed = new Map(old.filter(o => keyOf(o) !== null).map(o => [keyOf(o), o]))
    const byPlace = new Map(old.filter(o => keyOf(o) === null && !staying.has(o)).map(o => [places.get(o), o]))
    const keys = new Set()
    const use = next.map((n, i) => {
      if (n.parentNode === parent) return n
      const place = places.get(wanted[i])
      const key = keyOf(n)
      if (key !== null && keys.has(key)) { console.error(`同じ key が2つあります: ${key}`); return n }
      if (key !== null) keys.add(key)
      const o = key === null ? byPlace.get(place) : keyed.get(key)
      if (!o || !same(o, n)) return n
      update(o, n)
      places.set(o, place)
      return o
    })
    const kept = new Set(use)
    for (const o of old) if (!kept.has(o)) o.remove()
    // Words being put together (Japanese input) break when their field moves: the others move around the one with the focus.
    const still = document.activeElement && use.find(n => n.parentNode === parent && n.contains(document.activeElement))
    let at = parent.firstChild
    for (const n of use) {
      if (n === still) while (at !== n) { const before = at; at = at.nextSibling; parent.insertBefore(before, n.nextSibling) }
      if (n === at) { at = at.nextSibling; continue }
      settle(n)
      parent.insertBefore(n, at)
    }
  }

  // Where each scrolled place stands, so that a node that had to move comes back to it.
  const scrolled = new Map()
  document.addEventListener('scroll', e => {
    if (e.target instanceof Element && !drawing) scrolled.set(e.target, [e.target.scrollTop, e.target.scrollLeft])
  }, true)

  /** Show exactly these inside `root` (elements, text, lists of them), changing only what differs. */
  function draw(root, ...children) {
    const active = document.activeElement
    for (const n of scrolled.keys()) if (n.isConnected) scrolled.set(n, [n.scrollTop, n.scrollLeft]); else if (!holdsAny(children, n)) scrolled.delete(n)
    const outer = drawing
    drawing = true
    try {
      patch(root, nodesOf(children))
      if (active && active !== document.activeElement && active !== document.body && active.isConnected) active.focus({ preventScroll: true })
    } finally { drawing = outer }
    for (const [n, [top, left]] of scrolled) {
      if (n.scrollTop !== top) n.scrollTop = top
      if (n.scrollLeft !== left) n.scrollLeft = left
    }
  }
  const holdsAny = (children, n) => children.flat(Infinity).some(c => c instanceof Node && c.contains(n))

  /** Whether something inside was typed, chosen or ticked and is not what the screen gave. */
  const typing = root => [...root.querySelectorAll('input, textarea, select, [contenteditable]')].some(changedByPerson)

  const number = n => (typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('ja-JP', { maximumFractionDigits: 10 }) : '')
  return {
    el, draw, typing,
    /** A part's own element: another draw places it, never fills or reuses it. */
    own(node) { made.get(node).own = true; return node },
    number,
    /** Whole yen, shown in 円 or 万円 (one place after the point; for showing only, never to send back). */
    money: (yen, unit = '円') => (typeof yen !== 'number' || !Number.isFinite(yen) ? '' : unit === '万円' ? (Math.round(yen / 1000) / 10).toLocaleString('ja-JP') : number(yen)),
    /** 2026-12-22 → 2026/12/22. The words of the date itself, so no time zone can move it. */
    date: d => (/^\d{4}-\d{2}-\d{2}/.test(d || '') ? d.slice(0, 10).replaceAll('-', '/') : ''),
  }
})()
