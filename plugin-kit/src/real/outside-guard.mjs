/**
 * Loaded first into the test company's server (`node --import <this> …`): every connection the process opens
 * goes to this machine only. A connection to any other host is refused before it is made, and one line
 * `[outside-guard] refused <host>:<port>` goes to stderr (host and port only, never a path or a body), which the
 * kit counts and reports. The practice copy of the outside service (the sink) listens on 127.0.0.1, so a send
 * reaches the sink or nothing.
 *
 * Every TCP and TLS connection of Node (http, https, fetch/undici, tls) ends in `net.Socket.prototype.connect`;
 * that is the one place checked. A local socket path (no host) is allowed: it never leaves the machine.
 */
import net from 'node:net'

const LOCAL = new Set(['127.0.0.1', '::1', 'localhost', '::ffff:127.0.0.1'])

/** The host a `connect` call names, from its (options) or (port, host) form; null for a local socket path. */
function hostOf(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (first && typeof first === 'object') {
    if (typeof first.path === 'string' && first.host === undefined) return { host: null, port: null }
    return { host: first.host ?? 'localhost', port: first.port ?? null }
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return { host: null, port: null } // a socket path
  return { host: typeof args[1] === 'string' ? args[1] : 'localhost', port: first ?? null }
}

const original = net.Socket.prototype.connect
net.Socket.prototype.connect = function guardedConnect(...args) {
  const { host, port } = hostOf(args)
  if (host !== null && !LOCAL.has(String(host).toLowerCase().replace(/^\[|\]$/g, ''))) {
    process.stderr.write(`[outside-guard] refused ${host}:${port ?? '?'}\n`)
    const err = Object.assign(new Error(`outside-guard: ${host} is outside this machine`), { code: 'ECONNREFUSED' })
    process.nextTick(() => this.destroy(err))
    return this
  }
  return original.apply(this, args)
}
