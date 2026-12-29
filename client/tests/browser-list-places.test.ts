// Where each value of a row's write comes from (shared/browser-list-places.ts). Fictional fields. Guards: a place nothing
// explains is said so and never guessed; whatever differs from the row is found, by the card's name for it.
import { it } from 'node:test'
import assert from 'node:assert/strict'
import { listDiffers, listExpected, listPart, listSent, type ListSeen } from '../shared/browser-list-places'

const FRAME = { path: '/shelves/{n}/books', query: null, bind: { t: '題名' } }
const sent = (fields: Record<string, string[]>, path = '/shelves/7/books') => listSent(FRAME, { path, query: null, fields: new Map(Object.entries(fields)) })
const seen = (row: Record<string, string>, fields: Record<string, string[]>, path?: string): ListSeen => ({ sent: sent(fields, path), row })
const [A, B] = [{ 題名: '春', 棚: '7' }, { 題名: '夏', 棚: '8' }]

it('every body field and open part of the address is a place; the page\'s own tokens are not', () => {
  assert.deepEqual(listPart(sent({ t: ['春'], _token: ['x'], tag: ['a', 'b'] })), { 'path:1': ['7'], 'field:t': ['春'], 'field:tag': ['a', 'b'] })
  const open = (query: string) => listSent({ path: '/books', query: 'return={x}' }, { path: '/books', query, fields: new Map() })
  assert.equal(listDiffers(open('return=list'), open('return=other')), Object.values(open(''))[0].name)
})
it('a bound heading, a column equal in each first row, and what never changes; all for the row asked about', () => {
  const e = listExpected([seen(A, { t: ['春'], s: ['7'], k: ['本'] }, '/shelves/7/books'), seen(B, { t: ['夏'], s: ['8'], k: ['本'] }, '/shelves/8/books')], { 題名: '秋', 棚: '9' })
  assert.ok('sent' in e)
  assert.deepEqual(listPart(e.sent), { 'path:1': ['9'], 'field:t': ['秋'], 'field:s': ['9'], 'field:k': ['本'] })
})
it('open: it changed and is no column\'s; only one first row had it; two explanations that part for this row', () => {
  const open = (fields: [Record<string, string[]>, Record<string, string[]>], rows = [A, B], row: Record<string, string> = { 題名: '秋', 棚: '9' }) => {
    const e = listExpected([seen(rows[0], fields[0]), seen(rows[1], fields[1])], row)
    return 'open' in e ? e.open : null
  }
  const same = { t: ['春'] }
  assert.equal(open([{ ...same, no: ['1'] }, { t: ['夏'], no: ['2'] }]), 'no')
  assert.equal(open([{ ...same, memo: [''] }, { t: ['夏'] }]), 'memo')
  // Both first rows hold 7: always 7, or the shelf's column? Row 9 would tell them apart, a row of 7 does not.
  const both = [A, { 題名: '夏', 棚: '7' }]
  const shelf = (row: Record<string, string>) => listExpected([seen(both[0], { ...same, s: ['7'] }, '/shelves/7/books'), seen(both[1], { t: ['夏'], s: ['7'] }, '/shelves/7/books')], row)
  assert.ok('open' in shelf({ 題名: '秋', 棚: '9' }))
  assert.ok('sent' in shelf({ 題名: '秋', 棚: '7' }))
})
it('what the write holds against what it must: another value, one more field, one less', () => {
  const held = sent({ t: ['春'], k: ['本'] })
  assert.equal(listDiffers(held, sent({ t: ['春'], k: ['本'] })), null)
  assert.equal(listDiffers(held, sent({ t: ['冬'], k: ['本'] })), '題名')
  assert.equal(listDiffers(held, sent({ t: ['春'], k: ['本'], x: ['1'] })), 'x')
  assert.equal(listDiffers(held, sent({ t: ['春'] })), 'k')
})
it('a chosen option is what the site calls it, code point by code point: the same looking value in another form is another', () => {
  const chosen = (value: string) => listSent(FRAME, { path: '/shelves/7/books', query: null, fields: new Map([['t', [value]]]) }, undefined, new Map([['t', [['春', value]]]]) as never)
  const [composed, apart] = ['caf\u00e9', 'cafe\u0301']
  assert.equal(listDiffers(chosen(composed), chosen(composed)), null)
  assert.equal(listDiffers(chosen(composed), chosen(apart)), '題名')
})
