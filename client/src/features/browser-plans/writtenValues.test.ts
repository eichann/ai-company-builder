// Which rows of a write the member did not write in the consultation (writtenValues.ts): compared by machine, and when
// unsure the row is marked. Fictional values.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writtenByMember } from './writtenValues'

const asked = ['株式会社みほん食品に、社内報の印刷　５００部を 88,000円で頼みたい。2027年1月9日までに。承認は営業部長へ。3000番の見積です。']

void test('a value the member wrote, in whichever spelling the card shows it', () => {
  for (const v of ['株式会社みほん食品', '社内報の印刷 500部', '88,000 円', '88000', '2027-01-09', '3000']) assert.equal(writtenByMember(v, asked), true, v)
})

void test('unsure is no: part of another word or number, a small number, an empty row, another value', () => {
  for (const v of ['部長', '8,000 円', '000', '9', '27', '（空）', '株式会社みほん', '2027-01-19', '2027']) assert.equal(writtenByMember(v, asked), false, v)
  assert.equal(writtenByMember('100', ['100万円で']), false, 'a number the member wrote with a larger unit')
  assert.equal(writtenByMember('88000', ['88000.5']), false)
  assert.equal(writtenByMember('88000', []), false)
})
