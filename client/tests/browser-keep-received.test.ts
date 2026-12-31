/** Where a file a site handed out is kept (features/browser/keep-received.ts): the app's data, behind a reference, on a PC that can keep it from the AI, for a week. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { ATTACH_LIMITS } from '../../shared/core/attach-limits'
import { createKeptFiles, KEPT_DAYS } from '../electron/features/browser/keep-received'
import { KEPT_REF_PREFIX } from '../shared/browser-kept'

const DAY = 86_400_000
const from = (host: string) => ({ hosts: [host], elsewhere: [] })
const one = (bytes: Buffer) => ({ origin: from('op.test'), ending: 'pdf', read: () => [bytes] })
const MAX = ATTACH_LIMITS.fileBytes

function store(root = path.join(makeTempDir('acb-keep-'), 'kept')) {
  const state = { may: true, user: 'u1' as string | null, ahead: 0, empty: null as null | (() => Promise<boolean>), places: [] as string[] }
  const files = createKeptFiles({
    root, mine: true, userId: () => state.user, now: () => Date.now() + state.ahead,
    enclosed: { mayHold: () => state.may, beforeUnenclosed: (place, empty) => { state.places.push(place); state.empty = empty } },
  })
  const all = () => (fs.existsSync(root) ? (fs.readdirSync(root, { recursive: true }) as string[]).filter(n => fs.statSync(path.join(root, n)).isFile()) : [])
  return { files, state, root, all }
}

test('told as a reference with no path in it, and read back by the app', async () => {
  const s = store()
  const kept = await s.files.keep('c1', one(Buffer.from('%PDF-1')))
  assert.ok(kept!.ref.startsWith(KEPT_REF_PREFIX))
  assert.doesNotMatch(kept!.ref, /[/\\]/)
  const got = await s.files.read('c1', kept!.ref, MAX)
  assert.ok(typeof got === 'object')
  assert.equal(Buffer.from(got.bytes).toString(), '%PDF-1')
  assert.deepEqual(got.origin, from('op.test'))
  assert.equal((await s.files.keep('c1', one(Buffer.alloc(MAX + 1))))?.tooLargeToAttach, true)
  assert.equal(await s.files.read('c1', kept!.ref, 3), 'too-large')
})

test('its place is one an enclosed turn cannot open, and everything goes before a turn that is not enclosed', async () => {
  const s = store()
  const kept = await s.files.keep('c1', one(Buffer.from('a')))
  assert.deepEqual(s.state.places, [s.root])
  assert.equal(await s.state.empty!(), true)
  assert.deepEqual(s.all(), [])
  assert.equal(await s.files.read('c1', kept!.ref, MAX), 'not-file')
})

test('a PC that cannot keep it from the AI keeps nothing, also when that becomes so half way', async () => {
  const s = store()
  s.state.may = false
  assert.equal(await s.files.keep('c1', one(Buffer.from('a'))), null)
  s.state.may = true
  const half = { origin: from('op.test'), ending: 'pdf', async *read() { yield Buffer.from('a'); s.state.may = false; yield Buffer.from('b') } }
  assert.equal(await s.files.keep('c1', half), null)
  assert.deepEqual(s.all(), [])
})

test('emptying waits for a write under way, which leaves nothing', async () => {
  const s = store()
  let go = () => {}
  const held = new Promise<void>(resolve => { go = resolve })
  let under = false
  const slow = { origin: from('op.test'), ending: 'pdf', async *read() { yield Buffer.from('a'); under = true; await held; yield Buffer.from('b') } }
  const writing = s.files.keep('c1', slow)
  while (!under) await new Promise(resolve => setTimeout(resolve, 5))
  s.state.may = false
  let emptied = false
  const emptying = s.state.empty!().then(ok => { emptied = ok })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(emptied, false)
  go()
  await emptying
  assert.equal(await writing, null)
  assert.deepEqual(s.all(), [])
})

test('another member\'s or company\'s reference names nothing, nor does a made-up one', async () => {
  const s = store()
  const kept = await s.files.keep('c1', one(Buffer.from('a')))
  assert.equal(await s.files.read('c2', kept!.ref, MAX), 'not-file')
  s.state.user = 'u2'
  assert.equal(await s.files.read('c1', kept!.ref, MAX), 'not-file')
  s.state.user = 'u1'
  for (const ref of [`${KEPT_REF_PREFIX}../x`, kept!.ref.slice(KEPT_REF_PREFIX.length), `${KEPT_REF_PREFIX}a.pdf`]) assert.equal(await s.files.read('c1', ref, MAX), 'not-file', ref)
})

test('after a week it goes, also one that had its week while the app was closed', async () => {
  const s = store()
  const kept = await s.files.keep('c1', one(Buffer.from('a')))
  const old = new Date(Date.now() - (KEPT_DAYS + 1) * DAY)
  s.state.ahead = (KEPT_DAYS - 1) * DAY
  assert.ok(typeof await s.files.read('c1', kept!.ref, MAX) === 'object')
  s.state.ahead = (KEPT_DAYS + 1) * DAY
  assert.equal(await s.files.read('c1', kept!.ref, MAX), 'not-file')
  fs.utimesSync(path.join(s.root, s.all()[0]), old, old)
  const again = store(s.root)
  for (let i = 0; i < 50 && again.all().length > 0; i++) await new Promise(resolve => setTimeout(resolve, 10))
  assert.deepEqual(again.all(), [])
})

test('a host cannot name a way out of the folder; a broken off file leaves nothing', async () => {
  const s = store()
  const kept = await s.files.keep('c1', { ...one(Buffer.from('a')), origin: from('../../x') })
  assert.doesNotMatch(kept!.ref, /[/\\]/)
  const broken = { origin: from('op.test'), ending: 'pdf', async *read() { yield Buffer.from('a'); throw new Error('gone') } }
  assert.equal(await s.files.keep('c1', broken), null)
  assert.equal(s.all().length, 2, 'the one that was kept, and where it came from')
})

test('where it came from is written by the app beside the file; without it, or with it out of shape, the file is not used', async () => {
  const s = store()
  const origin = { hosts: ['a.test', 'b.test'], elsewhere: ['b.test'], madeBy: { plugin: 'p', label: '経費', version: '1.0.0' }, name: 'まとめ.pdf' }
  const kept = await s.files.keep('c1', { ...one(Buffer.from('a')), origin })
  const got = await s.files.read('c1', kept!.ref, MAX)
  assert.ok(typeof got === 'object')
  assert.deepEqual(got.origin, origin)
  const beside = path.join(s.root, s.all().find(n => n.endsWith('.from'))!)
  for (const bad of ['{', JSON.stringify({ ...origin, name: '../x.pdf' }), JSON.stringify({ hosts: [], elsewhere: [] }), JSON.stringify({ ...origin, elsewhere: ['c.test'] })]) {
    fs.writeFileSync(beside, bad)
    assert.equal(await s.files.read('c1', kept!.ref, MAX), 'not-file', bad)
  }
  fs.rmSync(beside)
  assert.equal(await s.files.read('c1', kept!.ref, MAX), 'no-origin')
  assert.equal(await s.files.keep('c1', { ...one(Buffer.from('a')), origin: { hosts: [], elsewhere: [] } }), null)
})

test('a file with no record of where it came from (kept before the app wrote one) is not read, and is not called missing', async () => {
  const s = store()
  const kept = await s.files.keep('c1', one(Buffer.from('a')))
  const record = s.all().find(n => n.endsWith('.from'))!
  fs.rmSync(path.join(s.root, record))
  assert.equal(await s.files.read('c1', kept!.ref, MAX), 'no-origin')
  // A record that is there and does not read is not this case.
  fs.writeFileSync(path.join(s.root, record), 'not json')
  assert.equal(await s.files.read('c1', kept!.ref, MAX), 'not-file')
  fs.rmSync(path.join(s.root, record))
  s.state.ahead = KEPT_DAYS * DAY
  assert.equal(await s.files.read('c1', kept!.ref, MAX), 'not-file')
})
