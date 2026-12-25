// Which rows of a write the member did not write in the consultation (written-values.ts): compared by machine, and when
// unsure the row is marked. Fictional values.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { absentFrom, writtenByMember } from '../shared/written-values'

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

void test('a value in hiragana alone is always marked: no telling where the word begins or ends', () => {
  for (const [v, text] of [['あり', 'ありがとう'], ['なし', '問題なし'], ['はい', 'はい、お願いします'], ['しない', '送信しないで'], ['なし。', '問題なし。']]) assert.equal(writtenByMember(v, [text]), false, v)
})

void test('one letter, or a number of one or two digits, is always marked; a longer number only when no digit is beside it', () => {
  for (const [v, text] of [['有', '有給を申請'], ['A', 'A社へ'], ['5', '15部'], ['12', '12部'], ['500', '1500部'], ['500', '5001']]) assert.equal(writtenByMember(v, [text]), false, `${v} in ${text}`)
  assert.equal(writtenByMember('500', ['500部']), true)
})

void test('it is said that they did not write a value only when it stands nowhere in what they wrote', () => {
  for (const [v, text] of [['16', '16%引きで'], ['2027-01-09', '2027年1月9日に'], ['会員', '特別会員です']]) assert.equal(absentFrom(v, [text]), false, v)
  for (const v of ['17', '継続']) assert.equal(absentFrom(v, ['16%引きで', '特別会員です']), true, v)
})
