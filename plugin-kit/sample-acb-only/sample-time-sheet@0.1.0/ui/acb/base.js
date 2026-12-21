/* acb-kit part: base 1.0.0 sha256:891d4d2ccdbfb6f3de8c772a888f995c33e8909f2d7e98a9491cf1f3fa67c0d5 */
// What the other parts stand on: elements that keep their state when a screen is drawn again, and how numbers and dates
// are written. Load it after acb-bridge.js. A part makes no bridge call; the screen's own files do, where `check` reads them.
//
//   const { el, draw } = window.acbUi
//   draw(app, el('h1', {}, '案件'), list.map(r => el('li', { key: r.id }, r.title)), table.el)
//
// Call `draw` as often as you like. What is the same (its `key`, or its kind and order) is not made again, so its
// scroll place, focus, opened <details> and half-typed words stay.
// An element you made once and keep to show again later: acbUi.own(el(…)), or another draw may fill it with something else.
window.acbUi = (() => {
  /** What `el` made: the handlers, attributes and values given last. A node made another way is never changed, only placed. */
  const made = new WeakMap()
  /** Where a node that is on screen now stands inside a new element, until that element is placed (so it is not taken out before). */
  const holds = new WeakMap()
  /** The values a person changes themselves. */
  const LIVE = ['value', 'checked', 'open']
  let drawing = false

  const flat = children => children.flat(Infinity).filter(c => c != null && c !== '' && typeof c !== 'boolean')
    .flatMap(c => (c instanceof DocumentFragment ? [...c.childNodes] : [c]))
  const nodeOf = c => (c instanceof Node ? c : document.createTextNode(String(c)))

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
    const m = { on: {}, attrs: {}, live: {}, own: false }
    made.set(node, m)
    for (const [name, v] of Object.entries(attrs || {})) {
      if (name === 'key') { if (v != null) m.attrs['data-key'] = String(v) }
      else if (name.startsWith('on') && typeof v === 'function') { m.on[name.slice(2)] = v; listen(node, name.slice(2)) }
      else if (LIVE.includes(name)) m.live[name] = name === 'value' ? (v ?? '') : v === true || v === ''
      else if (v !== false && v != null) m.attrs[name] = v === true ? '' : String(v)
    }
    for (const [k, v] of Object.entries(m.attrs)) node.setAttribute(k, v)
    for (const c of flat(children)) {
      if (!(c instanceof Node) || !c.isConnected) { node.append(c); continue }
      const mark = document.createComment('')
      holds.set(mark, c)
      node.append(mark)
      // Placed without `draw` (append): it moves then.
      queueMicrotask(() => { if (mark.isConnected) mark.replaceWith(c) })
    }
    if (tag === 'select' && m.live.value === undefined && !node.multiple) {
      const chosen = [...node.options].find(o => o.hasAttribute('selected'))
      if (chosen) m.live.value = chosen.value
    }
    for (const [k, v] of Object.entries(m.live)) node[k] = typeof v === 'boolean' ? v : String(v)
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
    patch(o, [...n.childNodes])
    for (const [k, v] of Object.entries(now.live)) {
      const before = was.live[k]
      const shown = typeof v === 'boolean' ? v : String(v)
      // A choice that is sent when it is made shows what is so, not what was pressed: refused, it goes back.
      const sent = now.on.change && (o.tagName === 'SELECT' || k === 'checked')
      const typed = k === 'value' && before !== undefined && o[k] !== String(before)
      if (sent ? o[k] !== shown : before !== v && !typed) o[k] = shown
    }
    was.live = now.live
  }

  /** Marks inside a new element → the nodes they stand for. */
  function settle(node) {
    if (node.nodeType !== 1) return
    const marks = []
    const walk = document.createTreeWalker(node, NodeFilter.SHOW_COMMENT)
    while (walk.nextNode()) if (holds.has(walk.currentNode)) marks.push(walk.currentNode)
    for (const m of marks) m.replaceWith(holds.get(m))
  }

  function patch(parent, wanted) {
    const next = wanted.map(n => holds.get(n) || n)
    const staying = new Set(next)
    const old = [...parent.childNodes]
    const keyed = new Map(old.filter(o => keyOf(o) !== null).map(o => [keyOf(o), o]))
    const free = old.filter(o => keyOf(o) === null && !staying.has(o))
    const keys = new Set()
    const use = next.map(n => {
      if (n.parentNode === parent) return n
      const key = keyOf(n)
      if (key !== null && keys.has(key)) { console.error(`同じ key が2つあります: ${key}`); return n }
      if (key !== null) keys.add(key)
      const at = key === null ? free.findIndex(o => same(o, n)) : -1
      const o = key === null ? (at < 0 ? null : free.splice(at, 1)[0]) : keyed.get(key)
      if (!o || !same(o, n)) return n
      update(o, n)
      return o
    })
    const kept = new Set(use)
    for (const o of old) if (!kept.has(o)) o.remove()
    let at = parent.firstChild
    for (const n of use) {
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
      patch(root, flat(children).map(nodeOf))
      if (active && active !== document.activeElement && active !== document.body && active.isConnected) active.focus({ preventScroll: true })
    } finally { drawing = outer }
    for (const [n, [top, left]] of scrolled) {
      if (n.scrollTop !== top) n.scrollTop = top
      if (n.scrollLeft !== left) n.scrollLeft = left
    }
  }
  const holdsAny = (children, n) => flat(children).some(c => c instanceof Node && c.contains(n))

  /** Whether something typed inside is not what the screen gave (half-typed words). */
  const typing = root => [...root.querySelectorAll('input, textarea')].some(n => made.has(n) && made.get(n).live.value !== undefined && n.value !== String(made.get(n).live.value))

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
