// A date field takes no typing (client/shared/browser-browse.ts `dateFieldValue`, the window's `type`): the date the
// person's words name goes in, in the field's own form, and only that — a year left out is never guessed, a day that does
// not exist is not one, and what could not be read is said (`date-not-understood`), never typed as it is (which leaves
// the field empty, unseen). The real window's part: tests/browser-window-electron.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dateFieldValue, readBrowserDateKind, typedResult } from '../shared/browser-browse'

test('the words become the field\'s own form, keeping the very day, month, year and time', () => {
  const cases: Array<[Parameters<typeof dateFieldValue>[0], string, string]> = [
    ['date', '2027-01-20', '2027-01-20'], ['date', '2027/1/20', '2027-01-20'], ['date', '２０２７年１月２０日', '2027-01-20'],
    ['date', '2027年 1月 20日', '2027-01-20'], ['date', '2028/2/29', '2028-02-29'],
    ['month', '2027年1月', '2027-01'], ['month', '2027/12', '2027-12'],
    ['time', '13:05', '13:05'], ['time', '9時', '09:00'], ['time', '9時5分', '09:05'],
    ['datetime-local', '2027/1/20 13:05', '2027-01-20T13:05'], ['datetime-local', '2027-01-20T9:5', '2027-01-20T09:05'],
  ]
  for (const [kind, words, want] of cases) assert.equal(dateFieldValue(kind, words), want, `${kind} ${words}`)
})

test('words that name no whole date put nothing in: no year guessed, no day that does not exist, nothing extra read past', () => {
  const cases: Array<[Parameters<typeof dateFieldValue>[0], string]> = [
    ['date', '1月20日'], ['date', '来週の月曜'], ['date', '2027/2/30'], ['date', '2027/13/1'], ['date', '2027-01-20 だいたい'],
    ['month', '2027/13'], ['time', '24:00'], ['time', '12:60'], ['datetime-local', '2027/1/20'], ['date', ''],
  ]
  for (const [kind, words] of cases) assert.equal(dateFieldValue(kind, words), null, `${kind} ${words}`)
})

test('the window\'s answer about the field is read strictly, and a date is judged against the form it went in as', () => {
  assert.equal(readBrowserDateKind('"date"'), 'date')
  for (const bad of [null, '', '"text"', '"week"', '{', '1']) assert.equal(readBrowserDateKind(bad), null, String(bad))
  assert.deepEqual(typedResult('2027-01-20', '2027-01-20'), { result: 'value-same' })
  assert.deepEqual(typedResult('2027-01-20', ''), { result: 'value-empty' })
})
