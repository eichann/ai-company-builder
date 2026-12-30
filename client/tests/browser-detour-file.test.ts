/**
 * The file asked for on another host (electron/features/browser/detour-file.ts, taken in by receive-file.ts): once per
 * press, nobody's once that press or its run is over, the site's own download first, and held to what every file is held to.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { answeredFile, detourAllowed } from '../electron/features/browser/detour-file'
import { createFileReceiver, createReceiveStore } from '../electron/features/browser/receive-file'
import { RECEIVE_LIMITS as L, type ArrivingFile, type ElsewhereAnswer } from '../shared/browser-receive'

const SITE = 'https://op.test'
const CSV = 'item,left\r\n0012,48\r\n'
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

const answer = (body: string | Uint8Array = CSV, total = 0): ElsewhereAnswer => ({
  host: 'files.example.com', name: 'r.csv', total, pipe(piece, end) { setImmediate(() => { piece(Buffer.from(body)); end(true) }) },
})

/** The shell's request, answered by the test's hand; aborted, it gives nothing, as the real one does. */
function asking() {
  const asked: AbortSignal[] = []
  let give: (a: ElsewhereAnswer | null) => void = () => {}
  const fetch = (signal: AbortSignal) => new Promise<ElsewhereAnswer | null>(resolve => {
    asked.push(signal)
    give = resolve
    signal.addEventListener('abort', () => resolve(null), { once: true })
  })
  return { asked, fetch, give: (a: ElsewhereAnswer | null) => give(a) }
}

class Item extends EventEmitter implements ArrivingFile {
  file = ''
  getURLChain() { return [`${SITE}/export`] }
  getInitiatorOrigin() { return SITE }
  getFilename() { return 'own.csv' }
  getReceivedBytes() { return CSV.length }
  getTotalBytes() { return 0 }
  setSavePath(file: string) { this.file = file }
  cancel() { this.emit('done', {}, 'cancelled') }
  whole() { fs.writeFileSync(this.file, CSV); this.emit('done', {}, 'completed') }
}

const running: Array<{ door: { end(): void } }> = []
test.afterEach(() => { for (const run of running.splice(0)) run.door.end() })

function world(more: { free?: number; enclosed?: boolean; use?: () => Promise<void> } = {}) {
  const root = path.join(makeTempDir('acb-detour-'), 'received')
  const store = createReceiveStore({ enclosed: { mayHold: () => more.enclosed !== false, beforeUnenclosed: () => {} }, root, mine: true, free: () => more.free ?? 10 ** 12 })
  const cut = new AbortController()
  const got: string[] = []
  const state = { at: 100_000, current: true }
  const receiver = createFileReceiver({
    companyId: 'c1', store, accepts: ['text'], signal: cut.signal, now: () => state.at, current: () => state.current, timeLeft: () => 300_000, log: { info: () => {} },
    async use(file) { await more.use?.(); let all = ''; for await (const piece of file.read()) all += piece.toString('utf8'); got.push(all); return true },
  })
  const w = Object.assign(state, receiver, {
    got, cut,
    press() { receiver.door.over(); receiver.door.press(1, 'mouse'); receiver.door.input(1, 'mouseDown') },
    left: () => fs.readdirSync(root, { recursive: true }).map(String).filter(f => f !== 'first'),
    take: (item: Item) => { receiver.door.read({ id: 1, window: 1, url: `${SITE}/export`, type: 'mainFrame' }); return receiver.door.take(item, { window: 1, origin: SITE, onSite: u => u.startsWith(`${SITE}/`) }) },
  })
  running.push(w)
  return w
}

void test('asked once per press, and only for a press that could still bring a file', async () => {
  const a = asking()
  const w = world()
  assert.equal(w.door.elsewhere(1, a.fetch), false, 'no press')
  w.press()
  assert.equal(w.door.elsewhere(2, a.fetch), false, 'another window')
  w.at += L.answerMs + 1
  assert.equal(w.door.elsewhere(1, a.fetch), false, 'long past')
  w.press(); w.door.input(1, 'keyDown')
  assert.equal(w.door.elsewhere(1, a.fetch), false, 'the person is at the window')
  w.at += L.personMs + 1
  w.press()
  assert.equal(w.take(new Item()), true)
  assert.equal(w.door.elsewhere(1, a.fetch), false, 'it brought its file already')
  w.door.over()
  w.door.end()
  assert.equal(w.door.elsewhere(1, a.fetch), false, 'the run is over')
  assert.equal(a.asked.length, 0)
  const once = world()
  once.press()
  assert.equal(once.door.elsewhere(1, a.fetch), true)
  assert.equal(once.door.elsewhere(1, a.fetch), false)
  assert.equal(a.asked.length, 1)
})

void test('the run waits for it, reads it once by its bytes, and it is gone', async () => {
  const a = asking()
  const w = world()
  w.press()
  w.door.elsewhere(1, a.fetch)
  const said = w.outcome()
  await wait(150)
  a.give(answer())
  assert.equal(await said, 'file-received')
  assert.deepEqual([w.got, w.left(), await w.outcome()], [[CSV], [], null])
})

void test('another action, the run\'s end and the run\'s signal stop it, and a late answer is nobody\'s', async () => {
  for (const [name, end] of [['another action', (w: ReturnType<typeof world>) => w.door.over()], ['the next press', w => w.press()], ['the window gone', w => w.door.end()], ['the run cut', w => w.cut.abort()]] as const) {
    let give: (a: ElsewhereAnswer) => void = () => {}
    let signal: AbortSignal | undefined
    const w = world()
    w.press()
    // A request that does not heed its signal at once: its answer still comes.
    w.door.elsewhere(1, s => { signal = s; return new Promise(resolve => { give = resolve }) })
    end(w)
    assert.equal(signal!.aborted, true, name)
    give(answer())
    await wait(20)
    assert.equal(await w.outcome(), null, name)
    assert.deepEqual([w.got, w.left()], [[], []], name)
  }
})

void test('given up after the time a press has, and when the run may not go on', async () => {
  for (const end of [(w: ReturnType<typeof world>) => { w.at += L.startMs + 1 }, (w: ReturnType<typeof world>) => { w.current = false }]) {
    const a = asking()
    const w = world()
    w.press()
    w.door.elsewhere(1, a.fetch)
    end(w)
    await wait(250)
    assert.equal(a.asked[0].aborted, true)
    w.current = true
    assert.equal(await w.outcome(), null)
  }
})

void test('the person at the window while it is asked: not received', async () => {
  const a = asking()
  const w = world()
  w.press()
  w.door.elsewhere(1, a.fetch)
  w.door.input(1, 'mouseDown')
  a.give(answer())
  await wait(20)
  assert.equal(await w.outcome(), 'person-used-the-window')
  assert.deepEqual([w.got, w.left()], [[], []])
})

void test('the site\'s own download for the same press comes first: what was asked elsewhere is dropped', async () => {
  const a = asking()
  const w = world()
  w.press()
  w.door.elsewhere(1, a.fetch)
  const item = new Item()
  assert.equal(w.take(item), true)
  assert.equal(a.asked[0].aborted, true)
  item.whole()
  assert.equal(await w.outcome(), 'file-received')
  assert.deepEqual(w.got, [CSV])
})

void test('the site\'s own download also wins when the other one answered first, until that is read', async () => {
  for (const whole of [false, true]) {
    const a = asking()
    const w = world()
    w.press()
    w.door.elsewhere(1, a.fetch)
    a.give(answer('other,file\r\n'))
    await wait(whole ? 20 : 0)
    const item = new Item()
    assert.equal(w.take(item), true)
    item.whole()
    assert.equal(await w.outcome(), 'file-received')
    assert.deepEqual([w.got, w.left()], [[CSV], []])
  }
  // Already waited for by the run: the same.
  const a = asking()
  const w = world()
  w.press()
  w.door.elsewhere(1, a.fetch)
  a.give({ host: 'files.example.com', name: 'slow.csv', total: 0, pipe() {} })
  await wait(20)
  const said = w.outcome()
  const item = new Item()
  assert.equal(w.take(item), true)
  item.whole()
  assert.deepEqual([await said, w.got], ['file-received', [CSV]])
})

void test('a download of the site\'s that is refused leaves the one asked elsewhere to go on', async () => {
  for (const answeredFirst of [false, true]) {
    const a = asking()
    const w = world()
    w.press()
    w.door.elsewhere(1, a.fetch)
    if (answeredFirst) { a.give(answer()); await wait(20) }
    const item = new Item()
    assert.equal(w.door.take(item, { window: 1, origin: SITE, onSite: () => false }), false)
    if (!answeredFirst) a.give(answer())
    await wait(20)
    assert.equal(await w.outcome(), 'file-received', String(answeredFirst))
    assert.deepEqual(w.got, [CSV])
  }
  const a = asking()
  const w = world()
  w.press()
  w.door.elsewhere(1, a.fetch)
  w.door.take(new Item(), { window: 1, origin: SITE, onSite: () => false })
  a.give(null)
  await wait(20)
  assert.equal(await w.outcome(), 'from-another-place', 'with nothing elsewhere, the refusal is what is said')
})

void test('a refused download of the site\'s does not end the waiting for the one asked elsewhere', async () => {
  const a = asking()
  const w = world()
  w.press()
  w.door.elsewhere(1, a.fetch)
  w.door.take(new Item(), { window: 1, origin: SITE, onSite: () => false })
  const said = w.outcome()
  await wait(150)
  a.give(answer())
  assert.equal(await said, 'file-received')
  assert.deepEqual(w.got, [CSV])
})

void test('held to what every file is held to: size, three in a run, room on the disk, an enclosed computer', async () => {
  const run = async (w: ReturnType<typeof world>, what: ElsewhereAnswer) => {
    const a = asking()
    w.press()
    w.door.elsewhere(1, a.fetch)
    a.give(what)
    await wait(20)
    return { said: await w.outcome(), stopped: a.asked[0].aborted }
  }
  assert.deepEqual(await run(world(), answer(CSV, L.bytes + 1)), { said: 'larger-than-100mb', stopped: true })
  assert.deepEqual(await run(world(), answer(Buffer.alloc(L.bytes + 1, 'a'))), { said: 'larger-than-100mb', stopped: true })
  assert.deepEqual(await run(world({ free: L.bytes }), answer()), { said: 'no-space-on-this-computer', stopped: true })
  assert.deepEqual(await run(world({ enclosed: false }), answer()), { said: 'not-safe-on-this-computer', stopped: true })
  const w = world()
  for (let i = 0; i < L.perRun; i++) assert.equal((await run(w, answer())).said, 'file-received')
  assert.deepEqual(await run(w, answer()), { said: 'too-many-in-this-run', stopped: true })
})

void test('which address may be asked', () => {
  const state = { site: { host: 'op.test' } as never, signIns: [{ host: 'idp.example.com', pathPrefixes: ['/login'] }], helpers: [{ host: 'check.example.com', pathPrefix: '/c/' }] as never }
  const ok = (url: string) => detourAllowed(state, url)
  assert.equal(ok('https://files.example.com/a?token=1'), true)
  for (const url of ['http://files.example.com/a', 'wss://files.example.com/a', 'https://files.example.com:8443/a', 'https://u@files.example.com/a', 'https://10.0.0.1/a', 'https://localhost/a', 'https://nas.lan/a',
    'https://op.test/a', 'https://idp.example.com/anything', 'https://check.example.com/c/x', 'https://check.example.com/other', 'data:text/csv,a', 'blob:https://files.example.com/1']) {
    assert.equal(ok(url), false, url)
  }
  assert.equal(detourAllowed({ ...state, site: null }, 'https://files.example.com/a'), false)
})

void test('which answer is a file', () => {
  const is = (status: number, headers: Record<string, string | string[]>) => answeredFile(status, headers)
  assert.deepEqual(is(200, { 'Content-Disposition': ['attachment; filename="a.csv"'], 'Content-Length': '12' }), { name: 'a.csv', total: 12 })
  assert.deepEqual(is(200, { 'content-disposition': "attachment; filename=x.csv; filename*=UTF-8''%E5%A3%B2.csv" }), { name: '売.csv', total: 0 })
  assert.deepEqual(is(200, { 'content-type': 'application/pdf; charset=binary' }), { name: '', total: 0 })
  for (const [status, headers] of [[200, {}], [200, { 'content-type': 'text/csv' }], [200, { 'content-type': 'text/html' }], [200, { 'content-disposition': 'inline; filename="attachment.csv"' }], [206, { 'content-disposition': 'attachment' }], [404, { 'content-type': 'application/pdf' }]] as const) {
    assert.equal(is(status, headers), null, JSON.stringify([status, headers]))
  }
})

void test('an answer that comes although the site\'s own download took its place is nobody\'s, also once that one is done', async () => {
  let give: (a: ElsewhereAnswer) => void = () => {}
  const w = world()
  w.press()
  w.door.elsewhere(1, () => new Promise(resolve => { give = resolve }))
  const item = new Item()
  assert.equal(w.take(item), true)
  item.whole()
  assert.equal(await w.outcome(), 'file-received')
  give(answer('other,file\r\n'))
  await wait(30)
  assert.deepEqual([await w.outcome(), w.got, w.left()], [null, [CSV], []])
})

void test('once the other one\'s file is being read, it stays: the site\'s later download is refused and spoils nothing', async () => {
  let reading = false
  let finish: () => void = () => {}
  const w = world({ use: async () => { reading = true; await new Promise<void>(resolve => { finish = resolve }) } })
  w.press()
  w.door.elsewhere(1, async () => answer())
  await wait(20)
  const said = w.outcome()
  for (let i = 0; i < 100 && !reading; i++) await wait(5)
  assert.equal(w.take(new Item()), false)
  finish()
  assert.equal(await said, 'file-received')
})
