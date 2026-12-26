// How far a list went survives the app's end (electron/features/browser/list-store.ts). Fictional rows. Guards: encrypted or
// not at all; nobody else's; a row on its way when the app closed is in doubt, and the list never goes on by itself.
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBrowserListStore, type ListKept, type ListOwner } from '../electron/features/browser/list-store'
import { itemOf, nextRow, pressRest, rowEnded, sending, startList, type ListRun } from '../shared/browser-list-run'

let dir: string
let lists: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-list-store-')); lists = path.join(dir, 'browser-lists') })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

/** Not a real cipher: enough to see that the text does not lie there as it is, and that a changed file does not open. */
const box = { available: () => true, encrypt: (t: string) => Buffer.from(`sealed:${Buffer.from(t).toString('base64')}`), decrypt: (b: Buffer) => { const t = b.toString(); if (!t.startsWith('sealed:')) throw new Error('not sealed'); return Buffer.from(t.slice(7), 'base64').toString() } }
const store = (over: Partial<Parameters<typeof createBrowserListStore>[0]> = {}) => {
  const s = createBrowserListStore<ListKept>({ box, dir: () => lists, ...over })
  return { ...s, save: (o: ListOwner, run: ListRun) => s.save(o, { run }), load: (o: ListOwner) => s.all(o).find(l => l.cardId === o.cardId)?.kept.run ?? null }
}
const ME: ListOwner = { server: 'https://acb.example.test', userId: 'u-1', companyId: 'co-1', cardId: 'card-1' }

const sent = (run: ListRun, state: 'done' | 'refused') => { const row = nextRow(run) as number; return rowEnded(sending(run, row), row, { state }) }
const midway = () => sent(sent(pressRest(sent(sent(startList({ columns: ['品名', '数'], rows: Array.from({ length: 6 }, (_, i) => [`見本の棚 ${i + 1}`, String(i + 1)]) }, () => 'x1'), 'done'), 'done')), 'done'), 'refused')
const later = (days: number) => store({ now: () => Date.now() + days * 86_400_000 })
const only = () => path.join(lists, fs.readdirSync(lists)[0])

describe('a list kept on this PC', () => {
  it('comes back as far as it went, with its own name and the values put right; it waits for a new press', () => {
    const run = { ...midway(), edits: { cells: { 5: { 0: '見本の棚 6B' } }, go: {} } }
    assert.equal(store().save(ME, run), true)
    const back = store().load(ME) as ListRun
    assert.deepEqual([back.origin, itemOf(back, 4), back.edits.cells, back.states], [run.origin, itemOf(run, 4), run.edits.cells, run.states])
    assert.deepEqual([back.stop, back.pressed, nextRow(back)], [{ kind: 'could-not', why: 'アプリが閉じました' }, [], null])
  })
  it('a row on its way when the app closed is in doubt', () => {
    const run = midway()
    const row = nextRow(run) as number
    store().save(ME, sending(run, row))
    const back = store().load(ME) as ListRun
    assert.deepEqual([back.states[row], back.stop], [{ state: 'unknown' }, { kind: 'unknown', row }])
  })
  it('its values do not lie on the disk as they are, and without a keychain nothing is written', () => {
    store().save(ME, midway())
    assert.doesNotMatch(fs.readFileSync(only(), 'utf8'), /見本の棚/)
    // Windows has no such permissions; the app's folder there is the account's own (%APPDATA%).
    if (process.platform !== 'win32') assert.equal(fs.statSync(only()).mode & 0o077, 0)
    fs.rmSync(lists, { recursive: true })
    assert.equal(store({ box: { ...box, available: () => false } }).save(ME, midway()), false)
    assert.equal(fs.existsSync(lists), false)
  })
  it('another account, company, server or card finds none, also with the file under its own name', () => {
    store().save(ME, midway())
    const mine = only()
    for (const other of [{ userId: 'u-2' }, { companyId: 'co-2' }, { server: 'https://other.example.test' }, { cardId: 'card-2' }]) {
      assert.equal(store().load({ ...ME, ...other }), null)
      store().save({ ...ME, ...other }, midway())
      const theirs = fs.readdirSync(lists).map(n => path.join(lists, n)).find(f => f !== mine) as string
      fs.copyFileSync(mine, theirs)
      assert.equal(store().load({ ...ME, ...other }), null)
      fs.rmSync(theirs)
    }
  })
  it('a file that cannot be read is no list; a save that fails says so and leaves the last one', () => {
    store().save(ME, midway())
    const before = fs.readFileSync(only())
    assert.equal(store({ box: { ...box, encrypt: () => { throw new Error('locked') } } }).save(ME, midway()), false)
    assert.deepEqual(fs.readFileSync(only()), before)
    fs.writeFileSync(only(), 'broken')
    assert.equal(store().load(ME), null)
    fs.writeFileSync(only(), box.encrypt(JSON.stringify({ v: 1, id: JSON.stringify(Object.values(ME)), kept: { run: { origin: 'list:x', phase: 'rest' } } })))
    assert.equal(store().load(ME), null)
  })
  it('one nobody touched for two weeks goes, with what a stopped save left; a fresh one and other files stay', () => {
    store().save(ME, midway())
    const half = `${only()}.0123456789abcdef.tmp`
    fs.writeFileSync(half, 'half')
    fs.writeFileSync(path.join(lists, 'note.txt'), 'other')
    store().tidy()
    assert.equal(fs.existsSync(half), false)
    assert.notEqual(store().load(ME), null)
    later(15).tidy()
    assert.equal(store().load(ME), null)
    assert.deepEqual(fs.readdirSync(lists), ['note.txt'])
  })
  it('one with a row nobody can say about stays until its card was shown past its days, then goes two weeks later', () => {
    const run = midway()
    store().save(ME, sending(run, nextRow(run) as number))
    // Shown while it is fresh: that is not the look before it goes.
    store().shown(ME)
    later(15).tidy()
    later(40).tidy()
    assert.equal(later(40).all(ME)[0]?.leaving, true)
    later(40).shown(ME)
    // The file is written anew, so its days are counted from now.
    later(1).tidy()
    assert.equal(store().all(ME)[0]?.leaving, true)
    later(15).tidy()
    assert.equal(store().load(ME), null)
  })
  it('with the keychain gone, what lies there is not thrown away unread', () => {
    store().save(ME, midway())
    store({ box: { ...box, available: () => false }, now: () => Date.now() + 40 * 86_400_000 }).tidy()
    assert.notEqual(store().load(ME), null)
  })
})
