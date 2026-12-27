/**
 * The one file a press of the AI brings (electron/features/browser/receive-file.ts): which one is received and which is
 * not, that one on its way ends with whatever ends the run, and that nothing of any of them stays on the disk.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { createFileReceiver, createReceiveStore, fileKind, shownName, type EnclosedOnly, type ReceivedFile } from '../electron/features/browser/receive-file'
import { RECEIVE_LIMITS as L, type ArrivingFile } from '../shared/browser-receive'

const SITE = 'https://op.test'
const CSV = '品番,残り\r\n0012,48\r\n'
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const until = async (ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i++) await wait(5); assert.ok(ok(), 'it came') }

/** What Electron's DownloadItem does with a file, by the test's hand. */
class Item extends EventEmitter implements ArrivingFile {
  file = ''
  cancelled = false
  answersCancel = true
  got = 0
  constructor(readonly url = `${SITE}/export`, readonly more: { chain?: string[]; by?: string; total?: number; name?: string } = {}) { super() }
  getURLChain() { return this.more.chain ?? [this.url] }
  getInitiatorOrigin() { return this.more.by ?? SITE }
  getFilename() { return this.more.name ?? '在庫.csv' }
  getReceivedBytes() { return this.got }
  getTotalBytes() { return this.more.total ?? 0 }
  setSavePath(file: string) { this.file = file }
  cancel() { this.cancelled = true; if (this.answersCancel) this.emit('done', {}, 'cancelled') }
  whole(body: string | Buffer = CSV) { fs.writeFileSync(this.file, body); this.got = fs.statSync(this.file).size; this.emit('done', {}, 'completed') }
}

/** A computer whose AI is enclosed, until a test says otherwise; `before` is what the store asks to be told. */
function enclosedPc(holds: (companyId: string) => boolean = () => true): EnclosedOnly & { before: Array<() => Promise<boolean>> } {
  const before: Array<() => Promise<boolean>> = []
  return { before, mayHold: companyId => holds(companyId), beforeUnenclosed: (_place, empty) => { before.push(empty) } }
}

/** A run left in the middle of a test goes with it. */
const running: Array<{ door: { end(): void } }> = []
test.afterEach(() => { for (const run of running.splice(0)) run.door.end() })

function world(more: { free?: number; accepts?: Array<'text' | 'pdf'>; use?: (file: ReceivedFile, signal: AbortSignal) => Promise<boolean>; timeLeft?: number; store?: ReturnType<typeof createReceiveStore> } = {}) {
  const root = path.join(makeTempDir('acb-receive-'), 'received')
  const store = more.store ?? createReceiveStore({ enclosed: enclosedPc(), root, mine: true, free: () => more.free ?? 10 * L.bytes })
  const cut = new AbortController()
  const got: Array<[string, string]> = []
  const state = { at: 100_000, current: true, reads: 0 }
  const receiver = createFileReceiver({
    companyId: 'c1', store, accepts: more.accepts ?? ['text'], signal: cut.signal, now: () => state.at, current: () => state.current, timeLeft: () => more.timeLeft ?? 300_000, log: { info: () => {} },
    use: more.use ?? (async file => { let all = ''; for await (const piece of file.read()) all += piece.toString('utf8'); got.push([file.name, all]); return true }),
  })
  const w = Object.assign(state, receiver, {
    root, store, cut, got,
    press(by: 'mouse' | 'key' = 'mouse') { receiver.door.over(); receiver.door.press(1, by); receiver.door.input(1, by === 'mouse' ? 'mouseDown' : 'rawKeyDown') },
    /** The window reads that address for the page, and a file is the answer. */
    reads_(url = `${SITE}/export`, type = 'mainFrame', window = 1) { const id = ++state.reads; receiver.door.read({ id, window, url, type }); return id },
    take: (item: Item, window = 1) => receiver.door.take(item, { window, origin: SITE, onSite: url => url.startsWith(`${SITE}/`) }),
    /** What lies in the folder, beside the one the engine starts its downloads in. */
    left: () => fs.readdirSync(root, { recursive: true }).map(String).filter(f => f !== 'first'),
  })
  running.push(w)
  return w
}
/** A press whose file is on its way. */
function arriving(more: Parameters<typeof world>[0] = {}) {
  const w = world(more)
  w.press()
  w.reads_()
  const item = new Item()
  assert.equal(w.take(item), true)
  return { ...w, w, item }
}

void test('the file a press brings is read once, by its content as it comes, and is gone when the run hears of it', async () => {
  const { w, item, got, outcome } = arriving()
  item.whole()
  assert.equal(await outcome(), 'file-received')
  assert.deepEqual(got, [['在庫.csv', CSV]])
  assert.deepEqual(w.left(), [])
  assert.equal(await outcome(), null, 'said once')
})

void test('nothing is received without a press, after the AI did something else, or once the run is over', () => {
  const w = world()
  w.reads_()
  assert.equal(w.take(new Item()), false)
  w.press(); w.reads_(); w.door.over()
  assert.equal(w.take(new Item()), false)
  w.press(); w.reads_(); w.door.end()
  assert.equal(w.take(new Item()), false)
  w.press(); w.reads_()
  assert.equal(w.take(new Item()), false, 'over is over')
  const cut = world()
  cut.press(); cut.reads_(); cut.cut.abort()
  assert.equal(cut.take(new Item()), false)
})

void test('an address: only one the press made the window ask for at once, and the file within the time', async () => {
  const ask = async (before: (w: ReturnType<typeof world>) => void, item = new Item()) => { const w = world(); w.press(); before(w); return w.take(item) ? 'taken' : w.outcome() }
  assert.equal(await ask(w => { w.reads_(); w.at += 14_000 }), 'taken', 'the site took its time')
  assert.equal(await ask(w => { w.reads_(); w.at += 15_100 }), 'started-too-late-after-the-press')
  assert.equal(await ask(() => {}), 'not-from-this-press', 'nobody asked for it')
  assert.equal(await ask(w => { w.reads_(`${SITE}/other`) }), 'not-from-this-press')
  assert.equal(await ask(w => { w.at += 2_100; w.reads_() }), 'not-from-this-press', 'the page\'s own clock')
  assert.equal(await ask(w => { w.reads_(`${SITE}/ready`, 'xhr'); w.at += 6_000; w.reads_() }), 'taken', 'asked the site first, then opened it')
  assert.equal(await ask(w => { w.reads_(`${SITE}/a.png`, 'image'); w.at += 6_000; w.reads_() }), 'not-from-this-press', 'a picture is no question')
  assert.equal(await ask(w => { w.reads_(`${SITE}/export#list`) }), 'taken')
})

void test('one the page makes itself: at once, or later when it asked the site something at once', async () => {
  for (const url of [`blob:${SITE}/6f1c`, 'data:text/csv,no%2Cname']) {
    const ask = async (before: (w: ReturnType<typeof world>) => void, by = SITE) => { const w = world(); w.press(); before(w); return w.take(new Item(url, { by })) ? 'taken' : w.outcome() }
    assert.equal(await ask(() => {}), 'taken', url)
    assert.equal(await ask(w => { w.at += 2_100 }), 'not-from-this-press')
    assert.equal(await ask(w => { w.reads_(`${SITE}/data`, 'xhr'); w.at += 14_000 }), 'taken')
    assert.equal(await ask(w => { w.reads_(`${SITE}/data`, 'xhr'); w.at += 15_100 }), 'started-too-late-after-the-press')
    for (const by of ['null', 'https://parts.test', '']) assert.equal(await ask(() => {}, by), 'from-another-place', `made by ${by}`)
  }
})

void test('only by way of the site itself', async () => {
  for (const more of [{ chain: [`${SITE}/export`, 'https://parts.test/f'] }, { chain: [] }, { by: 'https://parts.test' }, { by: 'null' }, { by: '' }]) {
    const w = world()
    w.press(); w.reads_()
    assert.equal(w.take(new Item(undefined, more)), false)
    assert.equal(await w.outcome(), 'from-another-place', JSON.stringify(more))
  }
})

void test('a window the site opened for the press brings its file too; one opened later or before does not', async () => {
  const w = world()
  w.press()
  w.door.opened(2)
  w.at += 4_000
  w.reads_(undefined, 'mainFrame', 2)
  assert.equal(w.take(new Item(undefined, { by: '' }), 2), true, 'the app opened its first page')
  const made = world()
  made.press()
  made.door.opened(2)
  assert.equal(made.take(new Item('data:text/csv,a', { by: '' }), 2), false, 'made by nobody known')
  const late = world()
  late.press()
  late.at += 2_100
  late.door.opened(2)
  late.reads_(undefined, 'mainFrame', 2)
  assert.equal(late.take(new Item(), 2), false)
  assert.equal(await late.outcome(), 'from-another-window')
})

void test('an earlier press\'s answer from the same address is not this press\'s, until that one is over', async () => {
  const w = world()
  w.press()
  const slow = w.reads_()
  w.press()
  w.reads_()
  assert.equal(w.take(new Item()), false)
  assert.equal(await w.outcome(), 'not-from-this-press')
  const over = world()
  over.press()
  over.door.answered(over.reads_())
  over.press(); over.reads_()
  assert.equal(over.take(new Item()), true)
  assert.ok(slow)
})

void test('two for one press: neither, also when the first was already whole', async () => {
  for (const whole of [false, true]) {
    const { w, item, got, outcome, take } = arriving()
    if (whole) item.whole()
    assert.equal(take(new Item(`${SITE}/second`)), false)
    assert.equal(await outcome(), 'several-files-none-received')
    assert.deepEqual([got, w.left()], [[], []])
  }
  const w = world()
  w.press(); w.reads_()
  assert.equal(w.take(new Item(`${SITE}/unasked`)), false)
  assert.equal(w.take(new Item()), false, 'one refused is one all the same')
  assert.equal(await w.outcome(), 'not-from-this-press')
})

void test('not while the person is at the window: after the AI\'s press, or a moment before; the AI\'s own input is not theirs', async () => {
  for (const type of ['mouseDown', 'rawKeyDown', 'keyDown', 'touchStart']) {
    const after = world()
    after.press()
    after.door.input(1, type)
    after.reads_()
    assert.equal(after.take(new Item()), false, type)
    assert.equal(await after.outcome(), 'person-used-the-window')
    const before = world()
    before.door.input(1, type)
    before.at += 4_000
    before.press(); before.reads_()
    assert.equal(before.take(new Item()), false, type)
    before.at += 5_100
    before.press(); before.reads_(`${SITE}/again`)
    assert.equal(before.take(new Item(`${SITE}/again`)), true, type)
  }
  const other = world()
  other.door.press(1, 'mouse')
  other.door.input(2, 'mouseDown')
  other.reads_()
  assert.equal(other.take(new Item()), false, 'their press in the other window')
  const moves = world()
  moves.press('key')
  for (const type of ['mouseMove', 'char', 'keyUp', 'mouseWheel']) moves.door.input(1, type)
  moves.reads_()
  assert.equal(moves.take(new Item()), true)
})

void test('at most 100 MB, by what lies on the disk whatever the site says', async () => {
  const said = world()
  said.press(); said.reads_()
  assert.equal(said.take(new Item(undefined, { total: L.bytes + 1 })), false)
  assert.equal(await said.outcome(), 'larger-than-100mb')
  const grown = arriving()
  fs.writeFileSync(grown.item.file, '')
  fs.truncateSync(grown.item.file, L.bytes + 1)
  assert.equal(await grown.outcome(), 'larger-than-100mb')
  assert.deepEqual([grown.item.cancelled, grown.w.left()], [true, []])
  const exact = arriving({ use: async () => true })
  fs.writeFileSync(exact.item.file, CSV)
  fs.truncateSync(exact.item.file, L.bytes)
  exact.item.got = L.bytes
  exact.item.emit('done', {}, 'completed')
  assert.equal(await exact.outcome(), 'kind-not-readable', 'received, and then looked at')
  const last = arriving()
  fs.writeFileSync(last.item.file, '')
  fs.truncateSync(last.item.file, L.bytes + 1)
  last.item.got = L.bytes + 1
  last.item.emit('done', {}, 'completed')
  assert.equal(await last.outcome(), 'larger-than-100mb', 'the last piece came between two looks')
})

void test('a part of a file is never taken for the whole', async () => {
  for (const end of [(i: Item) => i.emit('updated', {}, 'interrupted'), (i: Item) => i.emit('done', {}, 'interrupted'), (i: Item) => { fs.writeFileSync(i.file, CSV); i.got = 999; i.emit('done', {}, 'completed') }]) {
    const { w, item, got, outcome } = arriving()
    fs.writeFileSync(item.file, 'a,b')
    end(item)
    assert.equal(await outcome(), 'broken-off')
    assert.deepEqual([got, w.left()], [[], []])
  }
})

void test('one that stands still, or takes longer than the run has, is stopped', async () => {
  const still = arriving()
  still.w.at += L.stillMs + 1
  assert.equal(await still.outcome(), 'too-slow')
  const long = arriving({ timeLeft: L.spareMs + 1_000 })
  long.w.at += 1_100
  assert.equal(await long.outcome(), 'too-slow')
  assert.deepEqual([still.item.cancelled, long.item.cancelled, still.w.left(), long.w.left()], [true, true, [], []])
})

void test('whatever ends the run or its window stops one on its way and one that nobody asked for yet, and it goes at once', async () => {
  const ends: Array<(a: ReturnType<typeof arriving>) => void> = [a => a.door.end(), a => a.cut.abort(), a => { a.w.current = false }]
  for (const whole of [false, true]) {
    for (const [i, end] of ends.entries()) {
      const a = arriving()
      if (whole) a.item.whole()
      end(a)
      if (!whole || i < 2) await until(() => a.w.left().length === 0)
      assert.equal(await a.outcome(), 'stopped')
      assert.deepEqual([a.got, a.w.left()], [[], []])
    }
  }
})

void test('the reading of it is cut with the run', async () => {
  let reading = false
  const a: ReturnType<typeof arriving> = arriving({ use: async (_file, signal) => { reading = true; await new Promise(resolve => signal.addEventListener('abort', resolve)); return true } })
  a.item.whole()
  const said = a.outcome()
  await until(() => reading)
  a.door.end()
  assert.equal(await said, 'stopped')
  assert.deepEqual(a.w.left(), [])
})

void test('a run that is slow to let go of its file takes nobody else\'s with it, and asked twice at once reads it once', async () => {
  let reads = 0
  let letGo: () => void = () => {}
  const slow = arriving({ use: async () => { reads++; await new Promise<void>(resolve => { letGo = resolve }); return true } })
  slow.item.whole()
  const [a, b] = [slow.outcome(), slow.outcome()]
  await until(() => reads > 0)
  slow.door.end()
  const other = world({ store: slow.store })
  const item = new Item()
  await until(() => fs.readdirSync(slow.root).length === 1)
  other.press(); other.reads_()
  assert.equal(other.take(item), true)
  letGo()
  assert.deepEqual([await a, await b, reads], ['stopped', 'stopped', 1])
  assert.ok(fs.existsSync(path.dirname(item.file)))
  assert.deepEqual(slow.store.place('c1'), { why: 'cannot-receive-now' }, 'still one at a time')
  item.whole()
  assert.equal(await other.outcome(), 'file-received')
})

void test('one that came while the AI did something else is told, not read', async () => {
  const { w, item, got, outcome, door } = arriving()
  item.whole()
  door.over()
  assert.equal(await outcome(), 'something-else-done-before-it-was-received')
  await until(() => w.left().length === 0)
  assert.deepEqual(got, [])
})

void test('the run waits for the answer of what its press asked for, and for nothing else', async () => {
  const w = world()
  w.press()
  w.reads_()
  const said = w.outcome()
  await wait(150)
  const item = new Item()
  assert.equal(w.take(item), true)
  item.whole()
  assert.equal(await said, 'file-received')
  const page = world()
  page.press()
  const id = page.reads_(`${SITE}/next`)
  const none = page.outcome()
  page.door.answered(id)
  assert.equal(await none, null)
  const asks = world()
  asks.press()
  asks.reads_(`${SITE}/news`, 'xhr')
  assert.equal(await asks.outcome(), null, 'a page that asks the site all the time does not hold it')
})

void test('what it is, is told by its content; what the run cannot read is not handed to it', async () => {
  const xlsx = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('....xl/workbook.xml')])
  for (const [body, word] of [[xlsx, 'excel-not-readable'], ['%PDF-1.7 ...', 'pdf-not-readable'], ['<!doctype html><p>ログインしてください', 'kind-not-readable'], [Buffer.from([0x4d, 0x5a, 0, 1, 2]), 'kind-not-readable'], ['', 'kind-not-readable']] as const) {
    const { w, item, got, outcome } = arriving()
    item.whole(Buffer.from(body))
    assert.equal(await outcome(), word)
    assert.deepEqual([got, w.left()], [[], []])
  }
  const refused = arriving({ use: async () => false })
  refused.item.whole()
  assert.equal(await refused.outcome(), 'kind-not-readable')
  assert.equal(fileKind(Buffer.from([0x95, 0x69, 0x94, 0xd4, 0x2c, 0x31])), 'text', 'Shift_JIS')
  assert.equal(fileKind(Buffer.from('品番').subarray(0, 5)), 'text', 'cut within a letter')
})

void test('its name is for the person\'s eyes only: no folder, nothing invisible, not too long', () => {
  assert.equal(shownName('../../経理\\売上\u202egnp.csv'), '売上gnp.csv')
  assert.equal(shownName('\u0000'), '名前のないファイル')
  assert.deepEqual([[...shownName(`${'あ'.repeat(300)}.csv`)].length, shownName(`${'あ'.repeat(300)}.csv`).endsWith('….csv')], [120, true])
  const { item } = arriving()
  assert.equal(path.basename(item.file), 'file', 'the disk does not have it')
})

void test('three in one run', async () => {
  const w = world()
  for (const expected of ['file-received', 'file-received', 'file-received', 'too-many-in-this-run']) {
    w.press(); w.door.answered(w.reads_())
    const item = new Item()
    if (w.take(item)) item.whole()
    assert.equal(await w.outcome(), expected)
  }
})

void test('the disk: room for it and more, or it is not begun, nor gone on with', async () => {
  const none = world({ free: L.bytes })
  none.press(); none.reads_()
  assert.equal(none.take(new Item()), false)
  assert.equal(await none.outcome(), 'no-space-on-this-computer')
  let free = 10 * L.bytes
  const root = path.join(makeTempDir('acb-receive-'), 'r')
  const shrinking = arriving({ store: createReceiveStore({ enclosed: enclosedPc(), root, mine: true, free: () => free }) })
  free = L.freeToGoOn - 1
  assert.equal(await shrinking.outcome(), 'no-space-on-this-computer')
})

void test('one at a time in the whole app, and no other until the engine has let go of the one before', async () => {
  const first = arriving()
  const second = world({ store: first.store })
  second.press(); second.reads_()
  assert.equal(second.take(new Item()), false)
  assert.equal(await second.outcome(), 'cannot-receive-now')
  assert.ok(fs.existsSync(path.dirname(first.item.file)), 'the one on its way is left alone')
  first.item.answersCancel = false
  first.door.end()
  assert.equal(await first.outcome(), 'stopped')
  second.press(); second.reads_(`${SITE}/b`)
  assert.equal(second.take(new Item(`${SITE}/b`)), false)
  first.item.emit('done', {}, 'cancelled')
  await until(() => !fs.existsSync(path.dirname(first.item.file)))
  second.press(); second.reads_(`${SITE}/c`)
  assert.equal(second.take(new Item(`${SITE}/c`)), true)
})

void test('signed out while one arrives: nothing of it stays, also when it can only be removed once the engine lets go', async t => {
  for (const [windowFirst, heldOpen] of [[false, false], [true, false], [false, true], [true, true]]) {
    const { w, item, store, door, outcome, left } = arriving()
    fs.writeFileSync(item.file, 'a,b')
    item.answersCancel = false
    // As on Windows: a file the engine still writes cannot be removed.
    const refusing = heldOpen ? t.mock.method(fs, 'rmSync', () => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }) }) : null
    // The store's own turn and the window's closing, in either order.
    if (windowFirst) { door.end(); store.clear() } else { store.clear(); door.end() }
    refusing?.mock.restore()
    await until(() => item.cancelled)
    item.emit('done', {}, 'cancelled')
    assert.equal(await outcome(), 'stopped')
    await until(() => left().length === 0)
    assert.deepEqual(w.got, [])
    const next = world({ store })
    next.press(); next.reads_()
    const its = new Item()
    assert.equal(next.take(its), true, 'the next person receives again')
    its.whole()
    assert.equal(await next.outcome(), 'file-received')
  }
})

void test('what is still cleared away of the one who signed out leaves the next person\'s file alone', async () => {
  const before = arriving()
  before.item.answersCancel = false
  before.store.clear()
  before.door.end()
  const next = world({ store: before.store })
  next.press(); next.reads_()
  const item = new Item()
  assert.equal(next.take(item), true)
  fs.writeFileSync(item.file, CSV)
  before.item.emit('done', {}, 'cancelled')
  assert.equal(await before.outcome(), 'stopped')
  await wait(50)
  assert.ok(fs.existsSync(item.file))
  const third = world({ store: before.store })
  third.press(); third.reads_()
  assert.equal(third.take(new Item()), false, 'its place is still taken')
  item.whole()
  assert.deepEqual([await next.outcome(), next.got], ['file-received', [['在庫.csv', CSV]]])
})

void test('the folder is emptied as the app starts; when it cannot be, or another copy of the app has it, nothing is received', async () => {
  const root = path.join(makeTempDir('acb-receive-'), 'received')
  fs.mkdirSync(path.join(root, 'left'), { recursive: true })
  fs.writeFileSync(path.join(root, 'left', 'file'), CSV)
  const other = createReceiveStore({ enclosed: enclosedPc(), root, mine: false })
  assert.equal(other.first, null)
  assert.ok(fs.existsSync(path.join(root, 'left', 'file')))
  const store = createReceiveStore({ enclosed: enclosedPc(), root, mine: true })
  assert.deepEqual([store.first, fs.readdirSync(root)], [path.join(root, 'first'), ['first']])
  const inTheWay = path.join(makeTempDir('acb-receive-'), 'file')
  fs.writeFileSync(inTheWay, '')
  const warned: string[] = []
  const no = createReceiveStore({ enclosed: enclosedPc(), root: path.join(inTheWay, 'received'), mine: true, log: { warn: (what: string) => { warned.push(what) } } })
  assert.deepEqual([no.first, 'why' in no.place('c1'), warned.length], [null, true, 1])
})

void test('only where the company\'s AI is enclosed: nothing is begun elsewhere, and one on its way goes when that ends', async () => {
  const root = path.join(makeTempDir('acb-receive-'), 'received')
  const asked: string[] = []
  let safe = false
  const store = createReceiveStore({ root, mine: true, enclosed: enclosedPc(c => { asked.push(c); return safe }) })
  const w = world({ store })
  w.press(); w.door.answered(w.reads_())
  assert.equal(w.take(new Item()), false)
  assert.deepEqual([await w.outcome(), asked, fs.readdirSync(root)], ['not-safe-on-this-computer', ['c1'], ['first']])
  safe = true
  w.press(); w.door.answered(w.reads_())
  const item = new Item()
  assert.equal(w.take(item), true)
  fs.writeFileSync(item.file, CSV)
  safe = false
  await until(() => item.cancelled)
  assert.equal(await w.outcome(), 'not-safe-on-this-computer')
  assert.deepEqual([item.cancelled, w.got, fs.readdirSync(root)], [true, [], ['first']])
})

void test('before an AI turn that is not enclosed: one on its way, one being read and one an earlier run left are gone', async () => {
  const root = path.join(makeTempDir('acb-receive-'), 'received')
  const pc = enclosedPc()
  const store = createReceiveStore({ root, mine: true, enclosed: pc })
  const onItsWay = arriving({ store })
  fs.writeFileSync(onItsWay.item.file, 'a,b')
  fs.mkdirSync(path.join(root, 'left'))
  fs.writeFileSync(path.join(root, 'left', 'file'), CSV)
  assert.equal(await pc.before[0](), true)
  await until(() => onItsWay.item.cancelled)
  assert.deepEqual([fs.readdirSync(root), await onItsWay.outcome()], [['first'], 'not-safe-on-this-computer'])

  let reading = false
  const read = arriving({ store, use: (_file, signal) => new Promise(resolve => { reading = true; signal.addEventListener('abort', () => { reading = false; resolve(true) }) }) })
  read.item.whole()
  const said = read.outcome()
  await until(() => reading)
  assert.equal(await pc.before[0](), true)
  await until(() => !reading)
  assert.deepEqual([fs.readdirSync(root), await said], [['first'], 'not-safe-on-this-computer'])
})

void test('it stops being safe between two looks: a file that is whole is not read', async () => {
  let safe = true
  const { w, item, store, outcome } = arriving({ store: createReceiveStore({ root: path.join(makeTempDir('acb-receive-'), 'received'), mine: true, enclosed: enclosedPc(() => safe) }) })
  safe = false
  item.whole()
  assert.deepEqual([await outcome(), w.got], ['not-safe-on-this-computer', []])
  assert.ok(store.first)
})

void test('a link put in the folder\'s place goes itself, never what it points to; a start that could not be emptied is all emptied', async t => {
  const other = makeTempDir('acb-receive-other-')
  fs.writeFileSync(path.join(other, 'theirs'), 'x')
  const root = path.join(makeTempDir('acb-receive-'), 'received')
  const pc = enclosedPc()
  const store = createReceiveStore({ root, mine: true, enclosed: pc })
  fs.rmSync(root, { recursive: true })
  fs.symlinkSync(other, root)
  assert.deepEqual(store.place('c1'), { why: 'cannot-receive-now' }, 'and nothing is received through it')
  assert.equal(await pc.before[0](), true)
  assert.deepEqual([fs.readdirSync(other), fs.existsSync(root)], [['theirs'], false])

  fs.mkdirSync(path.join(root, 'first'), { recursive: true })
  fs.writeFileSync(path.join(root, 'first', 'begun'), CSV)
  const refusing = t.mock.method(fs, 'rmSync', () => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }) })
  const late = enclosedPc()
  assert.equal(createReceiveStore({ root, mine: true, enclosed: late, log: { warn() {} } }).first, null)
  refusing.mock.restore()
  assert.equal(await late.before[0](), true)
  assert.deepEqual(fs.readdirSync(root), [])
})

void test('a file that cannot be removed is said to be left, so that turn does not start', async t => {
  const pc = enclosedPc()
  const store = createReceiveStore({ root: path.join(makeTempDir('acb-receive-'), 'received'), mine: true, enclosed: pc })
  const { item } = arriving({ store })
  fs.writeFileSync(item.file, 'a,b')
  const refusing = t.mock.method(fs, 'rmSync', () => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }) })
  assert.equal(await pc.before[0](), false)
  refusing.mock.restore()
  assert.equal(await pc.before[0](), true)
})
