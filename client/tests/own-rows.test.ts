// Which rows of a table are the member's own (shared/own-rows.ts): one press may stand only for those.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { namesFile, rowsBesideCopy, rowWrittenBy } from '../shared/own-rows'

describe('a row is the member\'s own', () => {
  it('when all its values stand in one line of their words: a pasted table, a comma list, a sentence', () => {
    const row = ['見本商店', '12,000円', '2027-02-01']
    for (const text of ['見本商店\t12,000円\t2027-02-01', '前の行\n見本商店,12000円,2027/2/1', '見本商店に12,000円を2027年2月1日で']) assert.equal(rowWrittenBy(row, [text]), true, text)
    // A short value counts only as a cell of its own.
    assert.equal(rowWrittenBy(['机', '3'], ['机\t3']), true)
    assert.equal(rowWrittenBy(['机', '3'], ['机を13個']), false)
    assert.equal(rowWrittenBy(['机', '12'], ['机,12,000円']), false)
  })
  it('never when its values come from two lines, two messages, or not at all', () => {
    const row = ['見本商店', '12,000円']
    for (const texts of [['見本商店\t9,000円\n例示堂\t12,000円'], ['見本商店', '12,000円'], ['見本商店に払って'], []]) assert.equal(rowWrittenBy(row, texts), false, JSON.stringify(texts))
    assert.equal(rowWrittenBy(['', ''], ['']), false)
  })
})

describe('a table beside the copy of what the member gave', () => {
  const copy = { columns: ['相手', '金額', '期日'], rows: [['見本商店', '1,200円', '2027-02-01'], ['例示堂', '3,400円', '2027-02-02'], ['架空工業', '5,600円', '2027-02-03']] }
  const beside = (rows: string[][], columns = copy.columns) => { const r = rowsBesideCopy(copy, { columns, rows }); return { own: [...r.own], changed: Object.fromEntries(r.changed) } }
  it('a row is theirs as it stands there, in any order and in another spelling of the same values', () => {
    assert.deepEqual(beside([copy.rows[2], ['見本商店', '1200', '2027/2/1']]), { own: [0, 1], changed: {} })
  })
  it('one cell changed: the row is not, and says what it was; the others stay theirs', () => {
    assert.deepEqual(beside([copy.rows[0], ['例示堂', '34,000円', '2027-02-02'], copy.rows[2]]), { own: [0, 2], changed: { 1: { column: '金額', from: '3,400円', to: '34,000円' } } })
  })
  it('a value from another row, or under another heading, is not this row\'s; a row given once stands for one', () => {
    assert.deepEqual(beside([['見本商店', '3,400円', '2027-02-03']]).own, [])
    assert.deepEqual(beside([copy.rows[0]], ['相手', '期日', '金額']).own, [])
    assert.deepEqual(beside([copy.rows[0], copy.rows[0]]).own, [0])
    assert.deepEqual(beside([copy.rows[0]], ['相手', '手数料', '期日']).own, [])
    // A column left out of the table: what stood there is not shown any more.
    assert.deepEqual(beside([copy.rows[0].slice(0, 2)], ['相手', '金額']).own, [])
    assert.deepEqual(beside([[...copy.rows[0], '急ぎ']], [...copy.columns, 'メモ']).own, [])
  })
})

describe('a file named in the member\'s words', () => {
  it('its whole name, and the folder where one is written; never the end of another\'s name', () => {
    for (const said of ['支払.csv を入れて', '「支払.csv」です', '表/支払.csv で', '経理/表/支払.csv']) assert.equal(namesFile(said, '経理/表/支払.csv'), true, said)
    for (const said of ['11月支払.csv を', '前の-支払.csv', '別/支払.csv', '支払.csvx', '支払']) assert.equal(namesFile(said, '経理/表/支払.csv'), false, said)
  })
})
