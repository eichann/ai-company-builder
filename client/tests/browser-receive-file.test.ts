/**
 * A file a site hands out while the AI reads it (electron/features/browser/receive-file.ts): one per press, from the
 * operated site only, of a kind its content shows, nothing left on disk. The window's part of it (only a read run, only
 * the press) is seen in the real window by browser-receive-electron.test.ts.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { createFileReceiver, emptyReceiveRoot, fileKind, type ReceivedFile } from '../electron/features/browser/receive-file'
import { RECEIVE_LIMITS, type ArrivingFile } from '../shared/browser-receive'
import { browseHistoryEntry } from '../shared/browser-browse'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const PAGE = 'https://op.test/list'
const allowed = (url: string) => { try { return new URL(url).host === 'op.test' && url.startsWith('https:') } catch { return false } }
const shiftJis = (hex: string) => Buffer.from(hex, 'hex')
/** 「日,1」 in Shift_JIS. */
const SJIS = shiftJis('93fa2c31')

class Item extends EventEmitter implements ArrivingFile {
  file = ''
  cancelled = false
  received = 0
  total = 0
  constructor(readonly urls = [`${PAGE}/export`], readonly name = 'stock.csv') { super() }
  getURLChain() { return this.urls }
  getFilename() { return this.name }
  getReceivedBytes() { return this.received }
  getTotalBytes() { return this.total }
  setSavePath(file: string) { this.file = file }
  // As Electron does: what had arrived is still on disk after a cancel.
  cancel() { this.cancelled = true; this.emit('done', {}, 'cancelled') }
  arrives(bytes: Buffer) { fs.writeFileSync(this.file, bytes); this.received = bytes.length }
  done(bytes: Buffer) { this.arrives(bytes); this.emit('done', {}, 'completed') }
}

function world(over: { now?: () => number } = {}) {
  const root = path.join(makeTempDir('acb-receive-'), 'files')
  const files: ReceivedFile[] = []
  const logged: unknown[] = []
  const receiver = createFileReceiver({ root, accepts: ['csv'], onFile: f => files.push(f), ...over, log: { info: ((...a: unknown[]) => logged.push(a)) as never } })
  const left = () => (fs.existsSync(root) ? fs.readdirSync(root) : [])
  const gone = async () => { for (let i = 0; i < 100 && left().length > 0; i++) await new Promise(r => setTimeout(r, 10)); return left() }
  return { root, files, logged, receiver, gone, signal: new AbortController().signal }
}

test('a press brings one file: its bytes are handed over, its name is used neither on disk nor in the log, and nothing of it stays on disk', async () => {
  for (const [bytes, name] of [[Buffer.from('品番,残り\r\n0012,48\r\n'), '../../在庫 佐倉.csv'], [SJIS, 'meisai']] as const) {
    const w = world()
    w.receiver.open()
    const item = new Item([`${PAGE}/export`, 'https://op.test/files/1'], name)
    assert.equal(w.receiver.take(item, PAGE, allowed), true)
    assert.ok(item.file.startsWith(w.root + path.sep) && path.basename(item.file) === 'file', item.file)
    item.done(bytes)
    assert.equal(await w.receiver.settled(w.signal, () => true), 'file-received')
    assert.deepEqual(w.files, [{ kind: 'csv', name, bytes }])
    assert.deepEqual(await w.gone(), [])
    assert.ok(!JSON.stringify(w.logged).includes(name))
    assert.equal(await w.receiver.settled(w.signal, () => true), null)
  }
})

test('nothing is taken without a press of its own: before one, after its file came, once it is over', async () => {
  const w = world()
  assert.equal(w.receiver.take(new Item(), PAGE, allowed), false)
  w.receiver.open()
  const item = new Item()
  assert.equal(w.receiver.take(item, PAGE, allowed), true)
  item.done(SJIS)
  await w.receiver.settled(w.signal, () => true)
  assert.equal(w.receiver.take(new Item(), PAGE, allowed), false)
  w.receiver.open()
  w.receiver.close()
  assert.equal(w.receiver.take(new Item(), PAGE, allowed), false)
})

test('a press that is not followed up is over by itself after a time', () => {
  let t = 0
  const w = world({ now: () => t })
  w.receiver.open()
  t = RECEIVE_LIMITS.openMs - 1
  assert.equal(w.receiver.take(new Item(), PAGE, allowed), true)
  w.receiver.close()
  w.receiver.open()
  t += RECEIVE_LIMITS.openMs
  assert.equal(w.receiver.take(new Item(), PAGE, allowed), false)
})

test('a file that comes after the time is refused, and the AI is told so once: by its wait, or by its next action', async () => {
  for (const ask of ['settled', 'close'] as const) {
    let t = 0
    const w = world({ now: () => t })
    w.receiver.open()
    t = RECEIVE_LIMITS.openMs
    assert.equal(w.receiver.take(new Item(), PAGE, allowed), false)
    // The AI's wait opens again: what comes then is a second one of the same press.
    w.receiver.open()
    assert.equal(w.receiver.take(new Item(), PAGE, allowed), false)
    const told = () => (ask === 'close' ? w.receiver.close() : w.receiver.settled(w.signal, () => true))
    assert.equal(await told(), 'came-but-not-received-in-time')
    assert.equal(await told(), null)
    assert.equal(w.receiver.take(new Item(), PAGE, allowed), false)
    w.receiver.open()
    assert.equal(w.receiver.take(new Item(), PAGE, allowed), true)
    assert.equal(w.receiver.close(), 'came-but-not-received-in-time')
  }
})

test('once its file is handed over the press is over, also when the AI had waited on', async () => {
  const w = world()
  w.receiver.open()
  const item = new Item()
  w.receiver.take(item, PAGE, allowed)
  item.done(SJIS)
  w.receiver.open()
  assert.equal(await w.receiver.settled(w.signal, () => true), 'file-received')
  assert.equal(w.receiver.take(new Item(), PAGE, allowed), false)
})

test('a file already whole goes to nobody once the window is no longer the run\'s', async () => {
  const w = world()
  w.receiver.open()
  const item = new Item()
  w.receiver.take(item, PAGE, allowed)
  item.done(SJIS)
  assert.equal(await w.receiver.settled(w.signal, () => false), 'broken-off')
  assert.deepEqual(w.files, [])
  assert.deepEqual(await w.gone(), [])
})

test('a run can only say it reads a kind there is a reader for', () => {
  // @ts-expect-error -- Excel is told by its name, never handed over
  createFileReceiver({ root: '', accepts: ['excel'], onFile: () => {} })
  // @ts-expect-error -- nor what nobody recognised
  createFileReceiver({ root: '', accepts: ['other'], onFile: () => {} })
})

test('every address on the way and the page itself are the site\'s; a page\'s own file counts as the page that made it', () => {
  const take = (urls: string[], page = PAGE) => { const w = world(); w.receiver.open(); const ok = w.receiver.take(new Item(urls), page, allowed); w.receiver.close(); return ok }
  assert.equal(take(['blob:https://op.test/3f1c']), true)
  for (const urls of [[], ['https://evil.test/x', `${PAGE}/x`], [`${PAGE}/x`, 'https://evil.test/x'], ['blob:https://evil.test/3f1c'], ['blob:null/3f1c'], ['data:text/csv,a,b'], ['http://op.test/x']]) assert.equal(take(urls), false, JSON.stringify(urls))
  assert.equal(take([`${PAGE}/x`], 'https://evil.test/'), false)
})

test('two files for one press: nobody can say which was meant, so neither is taken', async () => {
  const w = world()
  w.receiver.open()
  const first = new Item()
  assert.equal(w.receiver.take(first, PAGE, allowed), true)
  first.arrives(SJIS)
  assert.equal(w.receiver.take(new Item(), PAGE, allowed), false)
  assert.equal(await w.receiver.settled(w.signal, () => true), 'several-files')
  assert.deepEqual(w.files, [])
  assert.deepEqual(await w.gone(), [])
  assert.equal(first.cancelled, true)
  // Also when the first was whole before the second came.
  const late = world()
  late.receiver.open()
  const whole = new Item()
  late.receiver.take(whole, PAGE, allowed)
  whole.done(SJIS)
  await late.gone()
  assert.equal(late.receiver.take(new Item(), PAGE, allowed), false)
  assert.equal(await late.receiver.settled(late.signal, () => true), 'several-files')
  assert.deepEqual(late.files, [])
})

test('a file cut off, too large, given up or stopped hands over nothing and leaves nothing on disk', async () => {
  const cases: Array<[string, (item: Item, stop: AbortController) => void, string]> = [
    ['cut off', item => { item.arrives(SJIS); item.emit('done', {}, 'interrupted') }, 'broken-off'],
    ['shorter than told', item => { item.arrives(SJIS); item.received = 9; item.emit('done', {}, 'completed') }, 'broken-off'],
    ['too large by its own word', item => { item.arrives(SJIS); item.total = RECEIVE_LIMITS.bytes + 1 }, 'too-large'],
    ['growing too large', item => { item.arrives(SJIS); item.received = RECEIVE_LIMITS.bytes + 1 }, 'too-large'],
    ['whole but too large', item => { item.arrives(SJIS); item.received = RECEIVE_LIMITS.bytes + 1; item.emit('done', {}, 'completed') }, 'too-large'],
    ['the run stopped', (item, stop) => { item.arrives(SJIS); stop.abort() }, 'broken-off'],
  ]
  for (const [what, happens, word] of cases) {
    const w = world()
    const stop = new AbortController()
    w.receiver.open()
    const item = new Item()
    w.receiver.take(item, PAGE, allowed)
    const told = w.receiver.settled(stop.signal, () => true)
    happens(item, stop)
    assert.equal(await told, word, what)
    assert.deepEqual(w.files, [], what)
    assert.deepEqual(await w.gone(), [], what)
  }
  // Stopped when the file was already whole: still not handed over.
  const late = world()
  const stop = new AbortController()
  late.receiver.open()
  const whole = new Item()
  late.receiver.take(whole, PAGE, allowed)
  whole.done(SJIS)
  await late.gone()
  stop.abort()
  assert.equal(await late.receiver.settled(stop.signal, () => true), 'broken-off')
  assert.deepEqual(late.files, [])
  // The run's end while one is on its way, asked by nobody.
  const w = world()
  w.receiver.open()
  const item = new Item()
  w.receiver.take(item, PAGE, allowed)
  item.arrives(SJIS)
  w.receiver.close()
  assert.deepEqual(await w.gone(), [])
  assert.equal(item.cancelled, true)
})

test('a stopped one leaves nothing, whether the browser tells its end late, after writing once more, or never', async () => {
  for (const tellsEnd of [true, false]) {
    const w = world()
    w.receiver.open()
    const item = new Item()
    w.receiver.take(item, PAGE, allowed)
    item.arrives(SJIS)
    let over = Promise.resolve()
    item.cancel = () => { if (tellsEnd) over = new Promise(r => setTimeout(() => { fs.mkdirSync(path.dirname(item.file), { recursive: true }); item.arrives(SJIS); item.emit('done', {}, 'cancelled'); r() }, 50)) }
    w.receiver.close()
    await new Promise(r => setTimeout(r, 10))
    await over
    assert.deepEqual(await w.gone(), [], String(tellsEnd))
  }
})

test('one that never ends is given up after a time', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const w = world()
  w.receiver.open()
  const item = new Item()
  w.receiver.take(item, PAGE, allowed)
  const told = w.receiver.settled(w.signal, () => true)
  t.mock.timers.tick(RECEIVE_LIMITS.waitMs)
  assert.equal(await told, 'broken-off')
})

test('a run takes only so many', async () => {
  const w = world()
  const one = async () => {
    w.receiver.open()
    const item = new Item()
    if (!w.receiver.take(item, PAGE, allowed)) return false
    item.done(SJIS)
    return (await w.receiver.settled(w.signal, () => true)) === 'file-received'
  }
  for (let i = 0; i < RECEIVE_LIMITS.perRun; i++) assert.equal(await one(), true)
  assert.equal(await one(), false)
})

const zip = (inside: string) => Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from(inside)])
const ole = (inside: string) => Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.from(inside, 'utf16le')])
test('the kind is what the content is, whatever the site calls it; what the run cannot use is told by its kind, Excel by its name', async () => {
  const kinds: Array<[Buffer, ReturnType<typeof fileKind>, string]> = [
    [Buffer.from('\ufeff品番,残り\r\n0012,48'), 'csv', 'file-received'], [SJIS, 'csv', 'file-received'], [Buffer.from('a\tb\n1\t2'), 'csv', 'file-received'],
    [zip('....xl/workbook.xml'), 'excel', 'excel-not-readable'], [ole('....Workbook'), 'excel', 'excel-not-readable'],
    [Buffer.from('<html xmlns:x="urn:schemas-microsoft-com:office:excel"><table>'), 'excel', 'excel-not-readable'],
    [Buffer.from('%PDF-1.7\n'), 'pdf', 'pdf-not-readable'],
    [Buffer.from('<!doctype html><title>ログイン</title>a,b'), 'other', 'kind-not-readable'], [Buffer.from('{"a":1,"b":2}'), 'other', 'kind-not-readable'], [zip('word/document.xml'), 'other', 'kind-not-readable'],
    [Buffer.from('cffaedfe0c000001', 'hex'), 'other', 'kind-not-readable'], [Buffer.from('a,b\u0000c'), 'other', 'kind-not-readable'], [Buffer.from('お知らせ\n1,2'), 'other', 'kind-not-readable'], [Buffer.alloc(0), 'other', 'kind-not-readable'],
  ]
  for (const [bytes, kind, word] of kinds) {
    assert.equal(fileKind(bytes), kind, bytes.toString('latin1'))
    const w = world()
    w.receiver.open()
    const item = new Item()
    w.receiver.take(item, PAGE, allowed)
    item.done(bytes)
    assert.equal(await w.receiver.settled(w.signal, () => true), word)
    assert.equal(w.files.length, word === 'file-received' ? 1 : 0)
    assert.deepEqual(await w.gone(), [])
  }
})

test('what a stopped app left is deleted at the start', () => {
  const root = path.join(makeTempDir('acb-receive-'), 'files')
  fs.mkdirSync(path.join(root, 'x'), { recursive: true })
  fs.writeFileSync(path.join(root, 'x', 'file'), 'a,b')
  emptyReceiveRoot(root)
  emptyReceiveRoot(root)
  assert.equal(fs.existsSync(root), false)
})

test('the operator hears what became of the file with the press\'s result, in the app\'s word alone', () => {
  assert.deepEqual(browseHistoryEntry({ do: 'click', ref: 1 }, { outcome: 'ok', download: 'excel-not-readable' }), { do: 'click', ref: 1, outcome: 'ok', download: 'excel-not-readable' })
})
