// A site that writes the same number or day another way (shared/browser-list-spelling.ts). Guard: a column is rewritten
// only when one meaning is sure for every cell of it; anything else is another value.
import { it } from 'node:test'
import assert from 'node:assert/strict'
import { listRespelled } from '../shared/browser-list-spelling'

it('thousands and days with their year first are rewritten for the whole column; an empty cell stays empty', () => {
  assert.deepEqual(listRespelled(['1,200', '', '300', '-12,000.50'], '1,200', '1200'), ['1200', '', '300', '-12000.50'])
  assert.deepEqual(listRespelled(['1200', '1234567'], '1200', '1,200'), ['1,200', '1,234,567'])
  assert.deepEqual(listRespelled(['2027/2/1', '2028年2月29日'], '2027/2/1', '2027-02-01'), ['2027-02-01', '2028-02-29'])
  assert.deepEqual(listRespelled(['2027-02-01', '2027-11-12'], '2027-02-01', '2027/2/1'), ['2027/2/1', '2027/11/12'])
})

it('another value, a cell with no sure meaning, or two ways that part for another row: not rewritten', () => {
  for (const [cells, held] of [
    [['1,200'], '12000'], [['1,200'], '1,200'], [['1,20'], '120'], [['01,200'], '01200'], [['1,200', '1,200円'], '1200'], [['1,200', '未定'], '1200'],
    [['007'], '7'], [['1.0'], '1'], [['1,200.50'], '1200.5'], [['１，２００'], '1200'],
    [['2/1/2027'], '2027-02-01'], [['2027/2/30'], '2027-03-02'], [['2027/2/30'], '2027-02-30'], [['01200'], '01,200'], [['2027/2/1', '27/2/2'], '2027-02-01'], [['2027/2/1'], '2027-01-02'],
    [['2027-11-12', '2027-02-01'], '2027/11/12'],
  ] as const) assert.equal(listRespelled(cells, cells[0], held), null, `${cells} -> ${held}`)
})
