/* acb-kit part: acb-bridge.js sha256:5424678c3b9c34657c69a0301f3b9b014789c4d8c8dafcab9a8c43c59b0c3a8d */
// The screen's end of the bridge (copied into a plugin's ui/ by `acb-kit create`; do not edit there).
// The core app hands the frame one MessagePort with a hello ({ type: 'acb-bridge', bridge: 1, context }).
// `acb.call(op, args)` → Promise<{ ok: true, data } | { ok: false, error: { code, message } }>.
// Ops: records.query, records.get, records.act, approvals.request (the server's) and ui.open (the app's).
// Any other op of the app's own (screen.context, consult.*, documents.*, a later ui.*) is called only when the hello lists it in
// `appOps`: an older app does not, and would pass it on to the server, which does not know it. Not listed, the call
// is answered here ({ ok: false, error: { code: 'UNKNOWN_OP' } }) and nothing is sent. `acb.can(op)` asks first.
// No network, no storage: the frame has neither (sandbox + CSP).
// `acb.runs` (below): watch a run of (record × step) and answer its questions — the run-event contract
// (shared/core/run-events.ts). `acb.screen.context` and `acb.consult.watch`: ACB's own consultation beside the screen.
// Where the app or the server does not have them yet, they answer UNKNOWN_OP; the kit's preview and demo answer them.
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

// Runs: the AI working on a record's step, as events (run-event contract version 1). The screen draws them as it likes.
window.acb.runs = (() => {
  const VERSION = 1
  // The kinds of version 1. A kind outside it reaches `onEvent` as { kind, notYet: true } (draw nothing, or a quiet line).
  const KNOWN = ['run_started', 'activity', 'said_ai', 'show', 'ask', 'answered', 'deliverable', 'confirm', 'confirm_unsure', 'confirmed', 'cancelled', 'milestone', 'run_stopped', 'run_resumed', 'run_done', 'run_failed']
  // Refusals that asking again will not change (the run is not this person's, the app has no runs yet): stop reading.
  const FINAL = ['PLUGIN_BRIDGE_REFUSED', 'UNKNOWN_OP', 'BAD_REQUEST']
  const requestId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, '0')).join('')
  const ok = answer => { if (answer && answer.ok) return answer.data; const e = new Error(window.acbParts ? window.acbParts.errorText(answer) : 'うまくいきませんでした'); e.answer = answer; throw e }
  return {
    VERSION,
    /** Start the plugin's step on a record. Resolves { runId, reused? } (a run already going on it is answered, not doubled). */
    start(recordId, step) { return window.acb.call('runs.start', { recordId, step, requestId: requestId() }).then(ok) },
    /** The record's runs, newest first: [{ runId, step, state: 'running' | 'waiting' | 'ended' }]. */
    list(recordId) { return window.acb.call('runs.list', { recordId }).then(ok).then(d => d.runs) },
    /** Answer the open question: { choice: id } or { text } (when it takes words). */
    answer(runId, waitId, answer) { return window.acb.call('runs.answer', Object.assign({ runId, waitId }, answer)).then(ok) },
    stop(runId) { return window.acb.call('runs.stop', { runId }).then(ok) },
    /** Ask the core to show its own send / approve sheet for the open confirm. The screen never draws that sheet. */
    confirm(runId, waitId) { return window.acb.call('ui.confirm', { runId, waitId }).then(ok) },
    /**
     * Follow a run: `onEvent(event)` once per event, in order (from `after`, default 0 = all of it); also once for an
     * unknown kind as { kind, notYet: true, seq }. `onState(state)` when it changes ('running' | 'waiting' | 'stopped' |
     * 'ended'). Reads again as often as the answer says (the app: every 2–3 s), also while stopped (the person may go
     * on from the core). Stops by itself once the run has ended and all is read, or on a refusal that asking again will
     * not change (`onError(answer)`); a passing trouble (busy, offline) is read again later. Returns stop().
     */
    watch(runId, onEvent, opts) {
      const o = opts || {}
      let after = o.after || 0
      let stopped = false
      let state = null
      let timer = null
      const tick = () => {
        if (stopped) return
        window.acb.call('runs.events', { runId, after, version: VERSION }).then(answer => {
          if (stopped) return
          if (!answer.ok) {
            if (o.onError) o.onError(answer)
            if (!FINAL.includes(answer.error && answer.error.code)) timer = setTimeout(tick, 3000)
            return
          }
          const events = answer.data.events
          for (const e of events) {
            if (e.seq <= after) continue
            after = e.seq
            onEvent(KNOWN.includes(e.kind) ? e : { kind: e.kind, seq: e.seq, at: e.at, notYet: true })
          }
          if (answer.data.state && answer.data.state !== state) { state = answer.data.state; if (o.onState) o.onState(state) }
          // Ended and read to the last: done. (A long record comes in parts: read on until an answer brings nothing new.)
          if (state === 'ended' && events.length === 0) return
          timer = setTimeout(tick, state === 'ended' ? 0 : Math.max(200, answer.data.retryAfterMs || 2000))
        })
      }
      tick()
      return () => { stopped = true; clearTimeout(timer) }
    },
  }
})()

// Consulting the AI is ACB's own chat (とまり, the consultation panel beside the screen), never this screen's: do not
// build a chat here. The screen only tells ACB what it shows, and draws what the consult AI's tools hand it.
window.acb.screen = {
  /**
   * Tell ACB's consultation what this screen shows now: { recordId, fields: [handed field names on view], selected:
   * [record ids] }. Names only — ACB reads the values again with the person's rights. Call it when what is shown changes.
   */
  context(ctx) { return window.acb.call('screen.context', ctx || {}) },
}
window.acb.consult = (() => {
  const VERSION = 2
  const KNOWN = ['consult_show', 'consult_changed']
  const FINAL = ['PLUGIN_BRIDGE_REFUSED', 'UNKNOWN_OP', 'BAD_REQUEST']
  return {
    /**
     * Follow the consult AI's tool results for this screen: `onEvent(e)` once each — { kind: 'consult_show', shape, title,
     * data } (draw it as you like) or { kind: 'consult_changed', recordIds } (read those records again). Returns stop().
     */
    watch(onEvent, opts) {
      const o = opts || {}
      let after = 0, stopped = false, timer = null
      const tick = () => {
        if (stopped) return
        window.acb.call('consult.events', { after, version: VERSION }).then(answer => {
          if (stopped) return
          if (!answer.ok) { if (o.onError) o.onError(answer); if (!FINAL.includes(answer.error && answer.error.code)) timer = setTimeout(tick, 3000); return }
          for (const e of answer.data.events) {
            if (e.seq <= after) continue
            after = e.seq
            onEvent(KNOWN.includes(e.kind) ? e : { kind: e.kind, seq: e.seq, notYet: true })
          }
          timer = setTimeout(tick, Math.max(200, answer.data.retryAfterMs || 2000))
        })
      }
      tick()
      return () => { stopped = true; clearTimeout(timer) }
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
