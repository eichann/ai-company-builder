/* acb-kit part: acb-bridge.js sha256:e63e1a98c66983de82cdd18addb870a975bf093484ab06ec4bf3adf39cd12e22 */
// The screen's end of the bridge (copied into a plugin's ui/ by `acb-kit create`; do not edit there).
// The core app hands the frame one MessagePort with a hello ({ type: 'acb-bridge', bridge: 1, context }).
// `acb.call(op, args)` → Promise<{ ok: true, data } | { ok: false, error: { code, message } }>.
// Ops: records.query, records.get, records.act, approvals.request (the server's) and ui.open (the app's).
// Any other op of the app's own (screen.context, consult.*, documents.*, a later ui.*) is called only when the hello lists it in
// `appOps`: an older app does not, and would pass it on to the server, which does not know it. Not listed, the call
// is answered here ({ ok: false, error: { code: 'UNKNOWN_OP' } }) and nothing is sent. `acb.can(op)` asks first.
// No network, no storage: the frame has neither (sandbox + CSP).
window.acb = (() => {
  let port = null
  let context = {}
  let appOps = []
  let next = 1
  const pending = new Map()
  const ready = new Promise(resolve => {
    window.addEventListener('message', event => {
      if (port || !event.ports[0] || !event.data || event.data.type !== 'acb-bridge') return
      port = event.ports[0]
      context = event.data.context || {}
      appOps = Array.isArray(event.data.appOps) ? event.data.appOps.filter(op => typeof op === 'string') : []
      port.onmessage = e => {
        const m = e.data
        const done = m && pending.get(m.id)
        if (done) { pending.delete(m.id); delete m.id; done(m) }
      }
      resolve(context)
    })
  })
  /** The app's own ops, ui.open aside: these need the hello's word that this app has them. */
  const needsHello = op => op !== 'ui.open' && (op.startsWith('ui.') || op === 'screen.context' || op.startsWith('consult.') || op.startsWith('documents.'))
  const can = op => typeof op !== 'string' || !needsHello(op) || appOps.includes(op)
  return {
    /** Resolves with where the screen is shown: { slot: 'tab' } | { slot: 'record_section', recordId } | { slot: 'file_action', path, isFolder }. */
    ready,
    get context() { return context },
    /** Whether this app handles `op` (after `ready`; an op of the server's is always passed on). */
    can,
    call(op, args) {
      return ready.then(() => !can(op)
        ? { ok: false, error: { code: 'UNKNOWN_OP', message: 'この画面の操作は、この ACB ではまだ使えません' } }
        : new Promise(resolve => {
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
