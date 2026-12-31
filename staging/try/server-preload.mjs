// Loaded into the trial server before its own code (`node --import <this>`).
// - It answers this computer only.
// - It reads no `.env` file: the working folder it runs from may hold real keys, and the trial gets none.
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'

const read = fs.readFileSync
fs.readFileSync = function withoutEnvFiles(file, ...rest) {
  if (typeof file === 'string' && path.basename(file) === '.env') throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' })
  return read.call(this, file, ...rest)
}

const listen = net.Server.prototype.listen
net.Server.prototype.listen = function localOnly(...args) {
  const [first, ...rest] = args
  if (first && typeof first === 'object' && typeof first.port !== 'undefined') return listen.apply(this, [{ ...first, host: '127.0.0.1' }, ...rest])
  if (typeof first === 'number' || /^\d+$/.test(String(first))) {
    return listen.apply(this, [first, '127.0.0.1', ...(typeof rest[0] === 'string' || rest[0] === undefined ? rest.slice(1) : rest)])
  }
  return listen.apply(this, args)
}
