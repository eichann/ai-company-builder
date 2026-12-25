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
const say = (texts: string[], over: Partial<Parameters<typeof given.said>[0]> = {}) => given.said({ companyId: 'co', conversationId: 'c-1', companyRoot: '/c', texts, files: [], began: BEGAN, ...over })
const of = (at = '表/支払.csv', conversation = 'c-1') => given.of('co', conversation, { path: at, modified: disk[at].modified, table: { columns: COLUMNS, rows: disk[at].rows } })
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
    tables: async () => Object.keys(disk),
  })
})

describe('the rows of a table the member gave', () => {
  it('put into the message, or named in it: theirs, also after the AI asked back and they said only 「はい」', async () => {
    say(['これを入れて'], { files: ['/c/表/支払.csv'] })
    say(['はい'])
    assert.deepEqual(await own(), [0, 1, 2])
    assert.deepEqual(await own('表/支払.csv', 'c-2'), [])
    say(['支払.csv を入れて'], { conversationId: 'c-2' })
    assert.deepEqual(await own('表/支払.csv', 'c-2'), [0, 1, 2])
  })
  it('one row added and asked again: the others stay theirs, and the new one is by their own words alone', async () => {
    say(['支払.csv を入れて'])
    await own()
    disk['表/支払.csv'] = { rows: [...ROWS, ['仮置商会', '7,800円']], modified: '2027-02-01T09:30:00Z' }
    say(['仮置商会 7,800円 も足して'])
    const got = await of()
    assert.deepEqual([[...got.own!], got.texts], [[0, 1, 2], ['支払.csv を入れて', '仮置商会 7,800円 も足して']])
  })
  it('one value changed by the AI: that row alone is not, and giving the file again does not make it so', async () => {
    say(['支払.csv を入れて'])
    await own()
    disk['表/支払.csv'] = { rows: [ROWS[0], ['例示堂', '34,000円'], ROWS[2]], modified: '2027-02-01T09:30:00Z' }
    say(['これを'], { files: ['/c/表/支払.csv'] })
    assert.deepEqual(await own(), [0, 2])
    // Nor when the file says it is an old one again.
    disk['表/支払.csv'].modified = BEFORE
    say(['支払.csv を'], { files: ['/c/表/支払.csv'] })
    assert.deepEqual(await own(), [0, 2])
  })
  it('never a file changed since the consultation began, made by an AI, of an unknown beginning, one of two of a name, or that nobody gave', async () => {
    say(['お願いします'])
    assert.deepEqual(await own(), [])
    disk['表/支払.csv'].modified = '2027-02-01T09:00:00Z'
    say(['支払.csv を'])
    assert.deepEqual(await own(), [])
    disk['表/支払.csv'].modified = BEFORE
    made.add('表/支払.csv')
    say(['支払.csv を'])
    assert.deepEqual(await own(), [])
    made.clear()
    say(['支払.csv を'], { began: null })
    assert.deepEqual(await own(), [])
    disk['控え/支払.csv'] = { rows: ROWS, modified: BEFORE }
    say(['支払.csv を'])
    assert.deepEqual(await own(), [])
    // Which of the two is said by its folder.
    say(['控え/支払.csv を'])
    assert.deepEqual([await own(), await own('控え/支払.csv')], [[], [0, 1, 2]])
  })
  it('a table an AI made: theirs once put by hand into another consultation, and then it is said who made it', async () => {
    made.add('表/支払.csv')
    // Named only, or in the consultation it was made in: not, and why is known.
    say(['支払.csv を'])
    say(['これを'], { conversationId: 'c-9', files: ['/c/表/支払.csv'] })
    for (const c of ['c-1', 'c-9']) assert.deepEqual([(await of('表/支払.csv', c)).own, (await of('表/支払.csv', c)).why], [undefined, 'by-ai'])
    say(['これを'], { files: ['/c/表/支払.csv'] })
    const got = await of()
    assert.deepEqual([[...got.own!], got.byAi, got.why], [[0, 1, 2], true, undefined])
    // After the app was opened again nobody knows who made it: put in by hand it is theirs, and nothing is said of an AI.
    made.clear()
    say(['これを'], { conversationId: 'c-2', files: ['/c/表/支払.csv'] })
    assert.deepEqual([await own('表/支払.csv', 'c-2'), (await of('表/支払.csv', 'c-2')).byAi], [[0, 1, 2], undefined])
  })
  it('a file whose own time was set back is not theirs, and one saved since is said to be', async () => {
    disk['表/支払.csv'].changed = '2027-02-01T09:30:00Z'
    say(['支払.csv を'])
    assert.deepEqual([await own(), (await of()).why], [[], undefined])
    disk['表/支払.csv'].modified = '2027-02-01T09:30:00Z'
    assert.equal((await of()).why, 'saved-since')
  })
  it('signed out: nothing of it stays', async () => {
    say(['支払.csv を'])
    assert.equal((await own()).length, 3)
    given.clear()
    assert.deepEqual((await of()).texts, [])
  })
  it('a calculation\'s answer (計算の答え) the AI put into the table: not a value the member gave, though it stands in the reply they answered 「はい」 to', async () => {
    say(['支払.csv を、値引きを計算して入れて'])
    await own()
    disk['表/支払.csv'] = { rows: [ROWS[0], ['例示堂', '3,060円'], ROWS[2]], modified: '2027-02-01T09:30:00Z' }
    say(['はい'])
    const got = await of()
    assert.deepEqual([...got.own!], [0, 2])
    assert.deepEqual(rowsWrittenBy(disk['表/支払.csv'].rows, got.texts).has(1), false)
  })
})
