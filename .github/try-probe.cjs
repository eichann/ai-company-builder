// -r preload, as the trial's: which way reaches the BrowserWindow an ES module imports?
const electron = require('electron')
const Module = require('node:module')
const Real = electron.BrowserWindow
const d = Object.getOwnPropertyDescriptor(electron, 'BrowserWindow')
console.log('[probe] descriptor', d && Object.keys(d).join(), 'configurable=', d?.configurable)
class Quiet extends Real {
  constructor(options = {}) { super({ ...options, show: false }); if (options.show !== false) this.once('ready-to-show', () => this.showInactive()) }
}
if (process.env.MODE === 'load') {
  const patched = new Proxy(electron, { get: (t, k) => (k === 'BrowserWindow' ? Quiet : t[k]) })
  const load = Module._load
  Module._load = function (request, ...rest) { return request === 'electron' ? patched : load.call(this, request, ...rest) }
}
if (process.env.MODE === 'define') { try { Object.defineProperty(electron, 'BrowserWindow', { get: () => Quiet, enumerable: true }); console.log('[probe] defined') } catch (e) { console.log('[probe] define threw', e.message) } }
if (process.env.MODE === 'cache') {
  const key = Object.keys(require.cache).find(k => k === 'electron') 
  console.log('[probe] cache keys with electron', Object.keys(require.cache).filter(k => /electron/i.test(k)).join())
  require.cache.electron.exports = new Proxy(electron, { get: (t, k) => (k === 'BrowserWindow' ? Quiet : t[k]), getOwnPropertyDescriptor: (t, k) => Reflect.getOwnPropertyDescriptor(t, k) })
}
if (process.env.MODE === 'set') { try { electron.BrowserWindow = Quiet; console.log('[probe] set took', electron.BrowserWindow === Quiet) } catch (e) { console.log('[probe] set threw', e.message) } }
if (process.env.MODE === 'hooks') {
  globalThis.__e = new Proxy({}, { get: (_t, k) => (k === 'BrowserWindow' ? Quiet : electron[k]) })
  const source = `const e = globalThis.__e; export default e; ${Object.keys(electron).map(k => `export const ${k} = e.${k};`).join(' ')}`
  try {
    Module.registerHooks({
      resolve: (spec, ctx, next) => (spec === 'electron' ? { url: 'acb-try:electron', shortCircuit: true } : next(spec, ctx)),
      load: (url, ctx, next) => (url === 'acb-try:electron' ? { format: 'module', source, shortCircuit: true } : next(url, ctx)),
    })
    console.log('[probe] hooks registered; keys', Object.keys(electron).length)
  } catch (e) { console.log('[probe] hooks threw', e.message) }
}
globalThis.__real = Real
