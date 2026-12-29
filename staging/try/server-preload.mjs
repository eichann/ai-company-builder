// Loaded into the trial server before its own code (`node --import <this>`): it connects to this computer
// only (the plugin kit's guard, so a branch cannot reach a real service), and answers this computer only.
import net from 'node:net'
import '../../plugin-kit/src/real/outside-guard.mjs'

const listen = net.Server.prototype.listen
net.Server.prototype.listen = function localOnly(...args) {
  const [first, ...rest] = args
  if (first && typeof first === 'object' && typeof first.port !== 'undefined') return listen.apply(this, [{ ...first, host: '127.0.0.1' }, ...rest])
  if (typeof first === 'number' || /^\d+$/.test(String(first))) {
    return listen.apply(this, [first, '127.0.0.1', ...(typeof rest[0] === 'string' || rest[0] === undefined ? rest.slice(1) : rest)])
  }
  return listen.apply(this, args)
}
