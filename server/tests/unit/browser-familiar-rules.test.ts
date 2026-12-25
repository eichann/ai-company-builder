// When a browser send may leave without the person's press (shared/core/browser-familiar.ts), on two unlike sends: lending a
// notebook PC and booking a meeting room. Each guard on its own.
import { describe, expect, it } from 'vitest'
import {
  browserFamiliarCount, browserFamiliarMarkRefusal, browserFamiliarPress, browserFamiliarTexts, BROWSER_FAMILIAR_ASK,
  type BrowserFamiliarInput, type BrowserFamiliarSample, type BrowserFamiliarWrite,
} from '../../../shared/core/browser-familiar'
import type { BrowserSkillWrite } from '../../../shared/core/browser-skill'

const LOAN: BrowserSkillWrite = { method: 'POST', path: '/loans', query: null, max: 1, fields: { kind: 'pc' }, body: ['model', 'from', 'until', 'reason'], bind: { from: '借りる日', until: '返す日' }, show: { model: '機種', reason: '理由' }, confirm: 'person' }
const ROOM: BrowserSkillWrite = { method: 'PUT', path: '/rooms/{n}/slots', query: 'view=day', max: 3, fields: {}, body: ['slot', 'people'], bind: { slot: '時間' }, show: { people: '人数' }, confirm: 'person' }

describe('which send the company may mark', () => {
  it.each([[LOAN, ['from', 'until']], [ROOM, ['slot', 'people']], [ROOM, []]] as const)('a send whose every field is declared', (w, changing) => {
    expect(browserFamiliarMarkRefusal(w, changing)).toBeNull()
  })
  it('a word that only holds the letters of money is not money', () => {
    expect(browserFamiliarMarkRefusal({ ...ROOM, body: ['slot', 'people', 'coffee', 'feedback', 'payload', 'welfare'], show: { people: '円滑・円卓の人数' } }, [])).toBeNull()
  })
  it.each([
    ['not-pressed', { confirm: undefined }, []],
    ['shows-all', { showAll: true, body: undefined }, []],
    ['money', { money: ['people'] }, []],
    ['files', { files: { paper: '書類' } }, []],
    ['money', { show: { people: '合計金額' } }, []],
    ['money', { bind: { slot: '利用料金（税込）' } }, []],
    ['money', { body: ['slot', 'people', 'unitPrice'] }, []],
    ['money', { body: ['slot', 'people', 'late_fee'] }, []],
    ['money', { show: { people: 'Ａｍｏｕｎｔ' } }, []],
    ['money', { fields: { yen: '0' } }, []],
    ['money', { body: ['slot', 'people', 'lateFee'] }, []],
    ['money', { body: ['slot', 'people', 'payDate'] }, []],
    ['money', { show: { people: '宿泊費' } }, []],
    ['money', { show: { people: '合計' } }, []],
    ['money', { show: { people: '人数（円）' } }, []],
    ['deletes', { method: 'DELETE' }, []],
    ['deletes', { method: 'POST', fields: { _method: 'delete' } }, []],
    ['fields-unknown', { body: undefined }, []],
    ['not-a-field', {}, ['other']],
    ['not-a-field', {}, ['slot', 'slot']],
    ['not-a-field', { fields: { slot: 'am' } }, ['slot']],
  ] as const)('%s', (why, change, changing) => {
    expect(browserFamiliarMarkRefusal({ ...ROOM, ...change } as BrowserSkillWrite, changing)?.why).toBe(why)
  })
})

describe('the same send as before', () => {
  const loan: BrowserFamiliarWrite = { method: 'post', address: '/loans', fields: { kind: ['pc'], model: ['A14'], from: ['1/12'], until: ['1/14'], _token: ['x1'] } }
  const changing = ['from', 'until']
  const texts = (change: Partial<BrowserFamiliarWrite>) => browserFamiliarTexts({ ...loan, ...change }, changing)
  const was = texts({})
  it('other dates are the same send, and not wholly the same', () => {
    const now = texts({ fields: { ...loan.fields, from: ['2/2'], until: ['2/4'], _token: ['x2'] } })
    expect(now.same).toBe(was.same)
    expect(now.whole).not.toBe(was.whole)
  })
  it('sent again with only the page\'s own token new, it is wholly the same', () => {
    expect(texts({ fields: { ...loan.fields, _token: ['x2'] } })).toEqual(was)
  })
  it.each([
    ['another value of a field that may not change', { fields: { ...loan.fields, model: ['B9'] } }],
    ['one field more', { fields: { ...loan.fields, reason: [''] } }],
    ['a field given twice', { fields: { ...loan.fields, from: ['1/12', '1/13'] } }],
    ['another address', { address: '/loans?draft=1' }],
    ['another method', { method: 'PUT' }],
    ['the method the form names', { fields: { ...loan.fields, _method: ['DELETE'] } }],
  ])('%s is another send', (_what, change) => {
    expect(texts(change).same).not.toBe(was.same)
  })
})

describe('may it leave without the press', () => {
  const MAY: BrowserFamiliarInput = {
    mark: { changing: ['from', 'until'] }, permitted: true, unused: false, today: 9, sent: ['kind', 'model', 'from', 'until'], sentBefore: false, requestUsed: false,
    told: { given: ['from', 'until'], askedAgoMs: 60_000, touchedAgoMs: 1000, byItself: false },
  }
  it('yes, when everything holds; a field it does not carry needs no value', () => {
    expect(browserFamiliarPress(MAY)).toBeNull()
    expect(browserFamiliarPress({ ...MAY, mark: { changing: ['from', 'until', 'reason'] } })).toBeNull()
  })
  const told = (change: Partial<BrowserFamiliarInput['told']>) => ({ told: { ...MAY.told, ...change } })
  it.each([
    ['no-mark', { mark: null }],
    ['no-permission', { permitted: false }],
    ['unused', { unused: true }],
    ['day-full', { today: 10 }],
    ['by-itself', told({ byItself: true })],
    ['request-used', { requestUsed: true }],
    ['request-old', told({ askedAgoMs: 10 * 60_000 + 1 })],
    ['request-old', told({ askedAgoMs: -1 })],
    ['request-old', told({ askedAgoMs: NaN })],
    ['away', told({ touchedAgoMs: 5 * 60_000 + 1 })],
    ['not-given', told({ given: ['from'] })],
    ['sent-before', { sentBefore: true }],
  ] as const)('else a press: %s', (why, change) => {
    expect(browserFamiliarPress({ ...MAY, ...change })).toBe(why)
  })
})

describe('when to ask', () => {
  const day = (n: number) => new Date(Date.UTC(2027, 0, 1 + n)).toISOString()
  const sends = (days: number[], went: BrowserFamiliarSample['went'] = 'taken') => days.map(d => ({ at: day(d), went }))
  const EIGHT = sends([0, 2, 4, 6, 8, 10, 12, 14])
  it('eight the site took, over fourteen days, the last a week ago', () => {
    expect(BROWSER_FAMILIAR_ASK).toEqual({ sends: 8, spanDays: 14, watchDays: 7 })
    expect(browserFamiliarCount(EIGHT, null, day(21))).toEqual({ count: 8, ready: true })
  })
  it.each([
    ['one still watched', EIGHT, null, 20, 7],
    ['one fewer', EIGHT.slice(1), null, 40, 7],
    ['over too few days', sends([0, 1, 2, 3, 4, 5, 6, 7]), null, 40, 8],
    ['one went badly in between', [...EIGHT, ...sends([5], 'bad')], null, 40, 5],
    ['one went badly just now', [...EIGHT, ...sends([39], 'bad')], null, 40, 0],
    ['a permission ended since', EIGHT, day(9), 40, 3],
  ] as const)('not yet: %s', (_what, samples, since, now, count) => {
    expect(browserFamiliarCount(samples, since, day(now))).toEqual({ count, ready: false })
  })
  it('one that never left counts for nothing and breaks nothing; other numbers may be tried', () => {
    expect(browserFamiliarCount([...EIGHT, ...sends([13], 'none')], null, day(21)).ready).toBe(true)
    expect(browserFamiliarCount(sends([0, 1, 3, 5, 7]), null, day(9), { sends: 5, spanDays: 7, watchDays: 2 })).toEqual({ count: 5, ready: true })
  })
})
