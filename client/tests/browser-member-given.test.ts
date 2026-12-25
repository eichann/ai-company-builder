// What the member gave by their own hand (electron/features/browser/member-given.ts). Guards: a table is theirs through a
// whole consultation of short answers, and never by way of what the AI wrote, changed or named.
import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { rowsWrittenBy } from '../shared/own-rows'
import { createMemberGiven } from '../electron/features/browser/member-given'

const BEGAN = Date.parse('2027-02-01T09:00:00Z')
const BEFORE = '2027-01-31T00:00:00Z'
const COLUMNS = ['相手', '金額']
const ROWS = [['見本商店', '1,200円'], ['例示堂', '3,400円'], ['架空工業', '5,600円']]
let disk: Record<string, { rows: string[][]; modified: string; changed?: string }>
let made: Set<string>
let given: ReturnType<typeof createMemberGiven>
/** They put the table into the message, with these words. */
const put = (texts: string[], over: Partial<Parameters<typeof given.said>[0]> = {}) => say(texts, { files: ['/c/表/支払.csv'], ...over })
const say = (texts: string[], over: Partial<Parameters<typeof given.said>[0]> = {}) => given.said({ companyId: 'co', conversationId: 'c-1', companyRoot: '/c', texts, files: [], began: BEGAN, ...over })
const of = (at = '表/支払.csv', conversation = 'c-1') => given.of('co', conversation, { path: at, modified: disk[at].modified, changed: disk[at].changed ?? disk[at].modified, table: { columns: COLUMNS, rows: disk[at].rows } })
const own = async (at = '表/支払.csv', conversation = 'c-1') => [...((await of(at, conversation)).own ?? [])]
beforeEach(() => {
  disk = { '表/支払.csv': { rows: ROWS, modified: BEFORE } }
  made = new Set()
  given = createMemberGiven({
    files: () => ({
      prepare: async p => (disk[p] ? { ok: true, prepared: { file: { bytes: new TextEncoder().encode(JSON.stringify(disk[p].rows)), modified: disk[p].modified, changed: disk[p].changed ?? disk[p].modified } } } as never : { ok: false, why: 'missing' } as never),
      dispose: async () => {},
    }),
    readTable: b => ({ ok: true, table: { columns: COLUMNS, rows: JSON.parse(new TextDecoder().decode(b)) } }),
    makerOf: (_c, p) => (made.has(p) ? 'c-9' : null),
  })
})

describe('the rows of a table the member gave', () => {
  it('put into the message: theirs, also after the AI asked back and they said only 「はい」', async () => {
    say(['これを入れて'], { files: ['/c/表/支払.csv'] })
    say(['はい'])
    assert.deepEqual(await own(), [0, 1, 2])
    assert.deepEqual(await own('表/支払.csv', 'c-2'), [])
  })
  it('one row added and asked again: the others stay theirs, and the new one is by their own words alone', async () => {
    put(['これを入れて'])
    await own()
    disk['表/支払.csv'] = { rows: [...ROWS, ['仮置商会', '7,800円']], modified: '2027-02-01T09:30:00Z' }
    say(['仮置商会 7,800円 も足して'])
    const got = await of()
    assert.deepEqual([[...got.own!], got.texts], [[0, 1, 2], ['これを入れて', '仮置商会 7,800円 も足して']])
  })
  it('one value changed by the AI: that row alone is not, and giving the file again does not make it so', async () => {
    put(['これを入れて'])
    await own()
    disk['表/支払.csv'] = { rows: [ROWS[0], ['例示堂', '34,000円'], ROWS[2]], modified: '2027-02-01T09:30:00Z' }
    say(['これを'], { files: ['/c/表/支払.csv'] })
    assert.deepEqual(await own(), [0, 2])
    // Nor when the file says it is an old one again.
    disk['表/支払.csv'].modified = BEFORE
    say(['支払.csv を'], { files: ['/c/表/支払.csv'] })
    assert.deepEqual(await own(), [0, 2])
  })
  it('named or never mentioned: none is theirs, whoever made it, and what to do is said: put it in here', async () => {
    say(['お願いします'])
    say(['表/支払.csv を入れて'])
    assert.deepEqual([(await of()).own, (await of()).why], [undefined, 'not-put-in'])
    // Put in as asked, in the same consultation.
    put(['これです'])
    assert.deepEqual([await own(), (await of()).why], [[0, 1, 2], undefined])
  })
  it('never a file changed since the consultation began, by either of its times: then a new consultation is what helps', async () => {
    for (const over of [{ modified: '2027-02-01T09:00:00Z' }, { changed: '2027-02-01T09:30:00Z' }]) {
      disk['表/支払.csv'] = { rows: ROWS, modified: BEFORE, ...over }
      put(['これを'])
      assert.deepEqual([(await of()).own, (await of()).why], [undefined, 'saved-since'])
    }
  })
  it('a consultation of an earlier app run: when it began is not known, so no copy, and nothing is promised of this one', async () => {
    put(['これを'], { began: null })
    assert.deepEqual([(await of()).own, (await of()).why], [undefined, undefined])
  })
  it('a table an AI made: theirs once put by hand into another consultation, and then it is said who made it', async () => {
    made.add('表/支払.csv')
    put(['これを'], { conversationId: 'c-9' })
    assert.deepEqual([(await of('表/支払.csv', 'c-9')).own, (await of('表/支払.csv', 'c-9')).why], [undefined, 'by-ai'])
    say(['支払.csv を'])
    assert.deepEqual([(await of()).own, (await of()).why], [undefined, 'not-put-in'])
    put(['これを'])
    const got = await of()
    assert.deepEqual([[...got.own!], got.byAi, got.why], [[0, 1, 2], true, undefined])
  })
  it('after the app was opened again nobody knows who made it: its name gives nothing, put in by hand it is theirs, and nothing is said of an AI', async () => {
    say(['支払.csv を'], { conversationId: 'c-2' })
    assert.deepEqual(await own('表/支払.csv', 'c-2'), [])
    put(['これを'], { conversationId: 'c-2' })
    assert.deepEqual([await own('表/支払.csv', 'c-2'), (await of('表/支払.csv', 'c-2')).byAi], [[0, 1, 2], undefined])
  })
  it('signed out: nothing of it stays', async () => {
    put(['これを'])
    assert.equal((await own()).length, 3)
    given.clear()
    assert.deepEqual((await of()).texts, [])
  })
  it('a calculation\'s answer (計算の答え) the AI put into the table: not a value the member gave, though it stands in the reply they answered 「はい」 to', async () => {
    put(['これを、値引きを計算して入れて'])
    await own()
    disk['表/支払.csv'] = { rows: [ROWS[0], ['例示堂', '3,060円'], ROWS[2]], modified: '2027-02-01T09:30:00Z' }
    say(['はい'])
    const got = await of()
    assert.deepEqual([...got.own!], [0, 2])
    assert.deepEqual(rowsWrittenBy(disk['表/支払.csv'].rows, got.texts).has(1), false)
  })
})
