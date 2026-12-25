// Which rows of a table, and which file, are the member's own (shared/own-rows.ts): one press may stand only for those.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fileGivenBy, rowWrittenBy } from '../shared/own-rows'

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

describe('a file is one the member gave', () => {
  const began = Date.parse('2027-02-01T09:00:00Z')
  const asked = { texts: ['一覧.csv を入れて'], files: [] as string[], began }
  const file = { path: '表/一覧.csv', modified: '2027-01-31T00:00:00Z' }
  it('named or put into the request, and untouched since before the consultation', () => {
    assert.equal(fileGivenBy(asked, file, false, '/c'), true)
    assert.equal(fileGivenBy({ ...asked, texts: ['これを'], files: ['/c/表/一覧.csv'] }, file, false, '/c'), true)
  })
  it('not when nobody named it, the AI made it, it changed since, or it is not known when', () => {
    assert.equal(fileGivenBy({ ...asked, texts: ['いつものを入れて'] }, file, false, '/c'), false)
    assert.equal(fileGivenBy(asked, file, true, '/c'), false)
    assert.equal(fileGivenBy(asked, { ...file, modified: '2027-02-01T09:00:01Z' }, false, '/c'), false)
    assert.equal(fileGivenBy(asked, { ...file, modified: '' }, false, '/c'), false)
    assert.equal(fileGivenBy({ ...asked, began: null }, file, false, '/c'), false)
    assert.equal(fileGivenBy(null, file, false, '/c'), false)
  })
})
