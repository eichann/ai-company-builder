// Which rows of a table are the member's own (shared/own-rows.ts): one press may stand only for those.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { namesFile, rowsBesideCopy, rowsWrittenBy } from '../shared/own-rows'

const rowWrittenBy = (row: string[], texts: string[]) => rowsWrittenBy([row], texts).has(0)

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

describe('a line that says two records', () => {
  const SAID = '田中 12,000円、佐藤 8,000円'
  it('says none of the rows: not the right ones, not one with the values changed about, alone in the table or not', () => {
    for (const rows of [[['田中', '12,000円'], ['佐藤', '8,000円']], [['田中', '8,000円'], ['佐藤', '12,000円']], [['田中', '8,000円']]]) assert.equal(rowsWrittenBy(rows, [SAID]).size, 0, JSON.stringify(rows))
    // Said once and twice in the table: neither, or it would go twice.
    assert.equal(rowsWrittenBy([['田中', '12,000円'], ['田中', '12,000円']], ['田中 12,000円']).size, 0)
    // Nor with words only, dates, a tab between, or one amount for both.
    assert.equal(rowWrittenBy(['田中', '総務部', '5,000円'], ['田中 経理部、佐藤 総務部 5,000円ずつ']), false)
    assert.equal(rowWrittenBy(['会議室', '2027-02-02'], ['会議室\t2027/2/1\t応接室\t2027/2/2']), false)
    assert.equal(rowWrittenBy(['田中', '2000'], ['田中\t1000\t佐藤\t2000']), false)
  })
  it('a pasted table with a column more than goes in: its rows are theirs, one that took its value from the other column is not', () => {
    const text = '見本\t1,000円\t5,000円\t至急\n例示\t2,000円\t4,000円\t\n架空\t3,000円\t3,000円\t確かめ中\n仮置\t4,500円\t9,000円\t'
    assert.deepEqual([...rowsWrittenBy([['見本', '1000'], ['例示', '2000'], ['架空', '3000'], ['仮置', '9000']], [text])], [0, 1, 2])
    // Alone it cannot be told by the others.
    assert.equal(rowWrittenBy(['仮置', '9000'], ['仮置\t4,500円\t9,000円']), false)
  })
  it('one record with what to do about it, or its number in a list, is still the row\'s', () => {
    for (const said of ['仮置商会 文房具 7,800円 も追加して', '3. 仮置商会、文房具、7,800円', '12\t仮置商会\t文房具\t7,800円']) assert.equal(rowWrittenBy(['仮置商会', '文房具', '7,800円'], [said]), true, said)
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
  it('its whole name, and the folder where one is written; never the end of another\'s name, or a name that goes on before it', () => {
    for (const said of ['支払.csv を入れて', '「支払.csv」です', '表/支払.csv で', '経理/表/支払.csv', 'これです。支払.csv', '一覧：\n 支払.csv']) assert.equal(namesFile(said, '経理/表/支払.csv'), true, said)
    for (const said of ['11月支払.csv を', '11月の支払.csv を', '11月 支払.csv を', '(控え)支払.csv', '前の-支払.csv', '別/支払.csv', '11月 表/支払.csv', '支払.csvx', '支払']) assert.equal(namesFile(said, '経理/表/支払.csv'), false, said)
    // Another table that is there: its longer name is that table's.
    assert.equal(namesFile('控え、支払.csv を', '支払.csv', ['支払.csv', '控え、支払.csv']), false)
  })
})
