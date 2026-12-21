/* acb-kit part: acb-bridge.js sha256:0d815d1c96b92e0f7a836919efb99e4b2e8b14e1cdea07cfa8a09e7d8165d70f */
// The screen's end of the bridge (copied into a plugin's ui/ by `acb-kit create`; do not edit there).
// The core app hands the frame one MessagePort with a hello ({ type: 'acb-bridge', bridge: 1, context }).
// `acb.call(op, args)` → Promise<{ ok: true, data } | { ok: false, error: { code, message } }>.
// Ops: records.query, records.get, records.act, approvals.request (the server's) and ui.open (the app's).
// No network, no storage: the frame has neither (sandbox + CSP).
window.acb = (() => {
  let port = null
  let context = {}
  let next = 1
  const pending = new Map()
  const ready = new Promise(resolve => {
    window.addEventListener('message', event => {
      if (port || !event.ports[0] || !event.data || event.data.type !== 'acb-bridge') return
      port = event.ports[0]
      context = event.data.context || {}
      port.onmessage = e => {
        const m = e.data
        const done = m && pending.get(m.id)
        if (done) { pending.delete(m.id); delete m.id; done(m) }
      }
      resolve(context)
    })
  })
  return {
    /** Resolves with where the screen is shown: { slot: 'tab' } | { slot: 'record_section', recordId } | { slot: 'file_action', path, isFolder }. */
    ready,
    get context() { return context },
    call(op, args) {
      return ready.then(() => new Promise(resolve => {
        const id = next++
        pending.set(id, resolve)
        port.postMessage({ id, op, args: args || {} })
      }))
    },
  }
})()

// Small helpers for the common shapes (optional).
window.acbParts = {
  /** A record's state shown with the type's own words (pass the type's state_labels). */
  stateLabel(state, labels) { return (labels && labels[state]) || state },
  /** Build an element: el('div', { class: 'acb-card' }, child, 'text'). Text is always text, never HTML. */
  el(tag, attrs, ...children) {
    const e = document.createElement(tag)
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v)
      else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : String(v))
    }
    for (const c of children.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c))
    return e
  },
  /** One sentence for a refused or failed call, in the words the app uses. */
  errorText(answer) {
    if (!answer || answer.ok) return ''
    const code = answer.error && answer.error.code
    if (code === 'PLUGIN_BRIDGE_REFUSED') return 'この画面からはできない操作です'
    if (code === 'OFFLINE') return 'サーバーにつながりません。あとでもう一度お試しください'
    return (answer.error && answer.error.message) || 'うまくいきませんでした'
  },
}
