// The screen's end of the bridge (plugin-frame.md "The bridge"): wait for the one port the core
// hands over, then `acb.call(op, args)` → Promise<{ ok, data | error }>. No network, no storage.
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
        if (done) { pending.delete(m.id); done(m) }
      }
      resolve()
    })
  })
  return {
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
// Optional parts register here (see slot-*.js); the screen draws a slot only when its part is loaded.
window.acbSlots = window.acbSlots || {}
