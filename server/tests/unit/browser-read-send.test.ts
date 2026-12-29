/**
 * A send that reads (shared/core/browser-read-send.ts): what the two showings keep and what fits it. The rule lists what
 * passes, so each case here changes one thing of a send that fits and asks that it no longer does. Fictional addresses.
 */
import { describe, expect, it } from 'vitest'
import { createHash } from 'crypto'
import {
  browserReadSendFits, browserReadSendHeadersFit, browserReadSendNames, learnBrowserReadSend, parseBrowserReadSendRule,
  BROWSER_READ_SEND_LIMITS, type BrowserReadSendRule, type BrowserShownRead,
} from '../../../shared/core/browser-read-send'

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const DATA = 'https://data.example.test'
const json = (path: string, value: unknown, over: Partial<BrowserShownRead> = {}): BrowserShownRead =>
  ({ url: `${DATA}${path}`, body: JSON.stringify(value), contentType: 'application/json; charset=utf-8', headers: ['Content-Type'], ...over })
const form = (path: string, fields: string, over: Partial<BrowserShownRead> = {}): BrowserShownRead =>
  ({ url: `${DATA}${path}`, body: fields, contentType: 'application/x-www-form-urlencoded', headers: ['Content-Type'], ...over })
const learn = (a: BrowserShownRead, b: BrowserShownRead) => learnBrowserReadSend(a, b, digest)
const fits = (rule: BrowserReadSendRule, url: string, body: string | null) => browserReadSendFits(rule, { url, body }, digest)

const shown = (id: string, month: string, ref: number) => json(`/accounts/${id}/lines?month=${month}&view=all`, {
  action: 'list', query: 'query Lines { lines(first: 10) { id } }', ref, deleted: false, filter: { kinds: ['card'], note: null },
})
const rule = learn(shown('1001', '2026-11', 7), shown('1002', '2026-12', 8))!
const BODY = shown('1003', '2027-01', 9).body!
const URL_OK = `${DATA}/accounts/1003/lines?month=2027-01&view=all`
const bodyWith = (change: (v: Record<string, unknown>) => void) => {
  const v = JSON.parse(BODY) as Record<string, unknown>
  change(v)
  return JSON.stringify(v)
}

describe('two showings make the rule', () => {
  it('lets through another thing of the same shape: only what differed, a number or a date, is free', () => {
    expect(rule.path).toBe('/accounts/{digits}/lines')
    expect(fits(rule, URL_OK, BODY)).toBe(true)
  })

  it.each<[string, string, string | null]>([
    ['another host', 'https://data2.example.test/accounts/1003/lines?month=2027-01&view=all', BODY],
    ['http', 'http://data.example.test/accounts/1003/lines?month=2027-01&view=all', BODY],
    ['a port', 'https://data.example.test:8443/accounts/1003/lines?month=2027-01&view=all', BODY],
    ['a fixed segment', `${DATA}/accounts/1003/notes?month=2027-01&view=all`, BODY],
    ['a segment more', `${DATA}/accounts/1003/lines/x?month=2027-01&view=all`, BODY],
    ['a word where a number was', `${DATA}/accounts/all/lines?month=2027-01&view=all`, BODY],
    ['letters and digits where a number was', `${DATA}/accounts/delete3/lines?month=2027-01&view=all`, BODY],
    ['an encoded slash', `${DATA}/accounts/1003%2Fx/lines?month=2027-01&view=all`, BODY],
    ['a date of another format', `${DATA}/accounts/1003/lines?month=2027-01-01&view=all`, BODY],
    ['a month there is not', `${DATA}/accounts/1003/lines?month=2027-13&view=all`, BODY],
    ['a fixed query value', `${DATA}/accounts/1003/lines?month=2027-01&view=mine`, BODY],
    ['a query name more', `${URL_OK}&do=1`, BODY],
    ['a query name less', `${DATA}/accounts/1003/lines?month=2027-01`, BODY],
    ['a fixed word', URL_OK, bodyWith(v => { v.action = 'delete' })],
    ['another query document', URL_OK, bodyWith(v => { v.query = 'mutation Lines { drop(first: 10) { id } }' })],
    ['a flag turned', URL_OK, bodyWith(v => { v.deleted = true })],
    ['a number as text', URL_OK, bodyWith(v => { v.ref = '9' })],
    ['a number that is not whole', URL_OK, bodyWith(v => { v.ref = -9 })],
    ['a field more', URL_OK, bodyWith(v => { v.also = 1 })],
    ['a field less', URL_OK, bodyWith(v => { delete v.deleted })],
    ['_method', URL_OK, bodyWith(v => { v._method = 'DELETE' })],
    ['an item more in a list', URL_OK, bodyWith(v => { v.filter = { kinds: ['card', 'cash'], note: null } })],
    ['a value where none was', URL_OK, bodyWith(v => { v.filter = { kinds: ['card'], note: 'x' } })],
    ['a key written twice', URL_OK, BODY.replace('{', '{"action":"delete",')],
    ['another spelling of the same JSON', URL_OK, BODY.replace(':', ': ')],
    ['no body', URL_OK, ''],
    ['a body that cannot be read', URL_OK, null],
    ['a body past the size limit', URL_OK, bodyWith(v => { v.action = 'a'.repeat(BROWSER_READ_SEND_LIMITS.body) })],
  ])('refuses %s', (_name, url, body) => {
    expect(fits(rule, url, body)).toBe(false)
  })

  it('a text stays a text and a number a number', () => {
    const r = learn(json('/a', { id: '1' }), json('/a', { id: '2' }))!
    expect([fits(r, `${DATA}/a`, '{"id":"3"}'), fits(r, `${DATA}/a`, '{"id":3}')]).toEqual([true, false])
  })

  it('takes no body past the size limit, even where the value is free', () => {
    const r = learn(form('/s', 'authenticity_token=a'), form('/s', 'authenticity_token=b'))!
    expect(fits(r, `${DATA}/s`, `authenticity_token=${'a'.repeat(BROWSER_READ_SEND_LIMITS.body)}`)).toBe(false)
  })

  it('keeps no value as it was written', () => {
    const kept = JSON.stringify(rule)
    for (const value of ['list', 'query Lines', 'card', 'all"', '1001', '2026-11']) expect(kept).not.toContain(value)
    expect(browserReadSendNames(rule)).toEqual(['month', 'view', 'action', 'deleted', 'filter', 'kinds', 'note', 'query', 'ref'])
  })

  it.each<[string, BrowserShownRead, BrowserShownRead]>([
    ['a word that differed', json('/a', { q: 'rent' }), json('/a', { q: 'food' })],
    ['letters and digits that differed', json('/a', { op: 'read1' }), json('/a', { op: 'read2' })],
    ['dates of two formats', json('/a', { d: '2026-11' }), json('/a', { d: '2026/12' })],
    ['a flag that differed', json('/a', { f: true }), json('/a', { f: false })],
    ['lists of two lengths', json('/a', { ids: [1] }), json('/a', { ids: [1, 2] })],
    ['another path shape', json('/a', { n: 1 }), json('/a/b', { n: 1 })],
    ['another host', json('/a', { n: 1 }), { ...json('/a', { n: 1 }), url: 'https://other.example.test/a' }],
    ['a name that is data', json('/a', { 'someone@example.com': 1 }), json('/a', { 'someone@example.com': 1 })],
    ['a method override header', json('/a', { n: 1 }, { headers: ['X-HTTP-Method-Override'] }), json('/a', { n: 2 })],
    ['_method', form('/a', '_method=delete'), form('/a', '_method=delete')],
    ['a nested _method', form('/a', 'data%5B_method%5D=delete'), form('/a', 'data%5B_method%5D=delete')],
    ['plain text', form('/a', 'n=1', { contentType: 'text/plain' }), form('/a', 'n=2', { contentType: 'text/plain' })],
    ['an encoded slash', json('/a%2Fb', { n: 1 }), json('/a%2Fb', { n: 2 })],
    ['a JSON that is one word', json('/a', 'x'), json('/a', 'x')],
  ])('keeps nothing from %s', (_name, a, b) => {
    expect(learn(a, b)).toBeNull()
  })

  it('takes a form and an empty body too, names in order', () => {
    const f = learn(form('/s', 'kind=card&page=1'), form('/s', 'kind=card&page=2'))!
    expect(fits(f, `${DATA}/s`, 'kind=card&page=30')).toBe(true)
    for (const body of ['kind=cash&page=30', 'page=30&kind=card', 'kind=card&page=30&kind=card', 'kind=card']) expect(fits(f, `${DATA}/s`, body)).toBe(false)
    const none = learn(json('/n', 0, { body: '' }), json('/n', 0, { body: '' }))!
    expect([fits(none, `${DATA}/n`, ''), fits(none, `${DATA}/n`, 'a=1')]).toEqual([true, false])
  })

  it('holds a token to one text of the characters shown and a length', () => {
    const hex = learn(form('/s', 'csrf_token=ab12&page=1'), form('/s', 'csrf_token=cd34&page=1'))!
    const sent = (token: string) => fits(hex, `${DATA}/s`, `csrf_token=${token}&page=1`)
    expect([sent('ef56ef56'), sent('ef56ef567'), sent('zz99'), sent('ab%2012'), sent('ab%0A12'), sent('')]).toEqual([true, false, false, false, false, false])
    const long = learn(form('/s', `_token=${'a'.repeat(3000)}`), form('/s', `_token=${'b'.repeat(3000)}`))!
    expect([fits(long, `${DATA}/s`, `_token=${'c'.repeat(4096)}`), fits(long, `${DATA}/s`, `_token=${'c'.repeat(4097)}`)]).toEqual([true, false])
    const base64 = learn(form('/s', '_token=a%2Bb%3D'), form('/s', '_token=c%2Fd%3D'))!
    expect(fits(base64, `${DATA}/s`, '_token=e%2Ff%2B%3D')).toBe(true)
    const same = learn(json('/a', { csrfToken: 'ab12' }), json('/a', { csrfToken: 'ab12' }))!
    expect([fits(same, `${DATA}/a`, '{"csrfToken":"cd34"}'), fits(same, `${DATA}/a`, `{"csrfToken":"${'a'.repeat(9)}"}`)]).toEqual([true, false])
  })

  it.each<[string, BrowserShownRead, BrowserShownRead]>([
    ['a list under a token name', json('/a', { _token: ['a1'] }), json('/a', { _token: ['b2'] })],
    ['an object under a token name', json('/a', { csrf: { a: 'a1' } }), json('/a', { csrf: { a: 'a1' } })],
    ['a token name twice', form('/s', '_token=a1&_token=b2'), form('/s', '_token=c3&_token=d4')],
    ['a token with a space', form('/s', '_token=a+1'), form('/s', '_token=b+2')],
    ['a token past the limit', form('/s', `_token=${'a'.repeat(4097)}`), form('/s', '_token=b')],
    ['a % that starts no byte', form('/s', 'q=%zz'), form('/s', 'q=%zz')],
    ['a part with no =', form('/s', 'q'), form('/s', 'q')],
  ])('keeps nothing from %s', (_name, a, b) => {
    expect(learn(a, b)).toBeNull()
  })

  it('compares a fixed form or query value byte for byte', () => {
    // Bytes that are not UTF-8 (a site of another character set): kept, and told apart.
    const r = learn(form('/s?k=%82%A0', 'q=%82%A0&n=1'), form('/s?k=%82%A0', 'q=%82%A0&n=2'))!
    const sent = (query: string, q: string) => fits(r, `${DATA}/s?k=${query}`, `q=${q}&n=3`)
    expect(sent('%82%A0', '%82%A0')).toBe(true)
    expect([sent('%82%A0', '%82%A2'), sent('%82%A2', '%82%A0'), sent('%82%A0', '%FF%A0'), sent('%82%A0', '%82%a0'), sent('%82%A0', '%82%A0%')]).toEqual([false, false, false, false, false])
  })

  it('leaves free only the value of a known anti-forgery field, never _method', () => {
    const f = learn(form('/s', 'authenticity_token=aaa&page=1'), form('/s', 'authenticity_token=bbb&page=1'))!
    expect(fits(f, `${DATA}/s`, 'authenticity_token=ccc&page=1')).toBe(true)
    expect(learn(form('/s', 'session_ref=aaa'), form('/s', 'session_ref=bbb'))).toBeNull()
  })
})

describe('the headers', () => {
  it('refuses a method override and a body called something else', () => {
    const ok = { 'content-type': 'application/json' }
    expect(browserReadSendHeadersFit(rule, ok)).toBe(true)
    for (const headers of [{ ...ok, 'X-Method-Override': 'PUT' }, { 'content-type': 'text/plain' }, {}, { ...ok, 'Content-Type': 'application/json' }]) {
      expect(browserReadSendHeadersFit(rule, headers as Record<string, string>)).toBe(false)
    }
  })
})

describe('what may be kept', () => {
  const kept = (change: (r: Record<string, any>) => void) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const r = JSON.parse(JSON.stringify(rule))
    change(r)
    return parseBrowserReadSendRule(r)
  }
  const FREE = { t: 's', is: 'secret', chars: 'token', max: 64 }
  const token = learn(form('/s', '_token=a1'), form('/s', '_token=b2'))!

  it('takes the rule as learnt', () => {
    expect(kept(() => {})).toEqual(rule)
  })

  it.each<[string, (r: Record<string, any>) => void]>([ // eslint-disable-line @typescript-eslint/no-explicit-any
    ['an unknown key', r => { r.anyBody = true }],
    ['a host written otherwise', r => { r.host = 'DATA.example.test' }],
    ['a path with a query', r => { r.path = '/a?x=1' }],
    ['a path that climbs', r => { r.path = '/a/../b' }],
    ['a free value that is no token', r => { r.body.value.object[0][1] = FREE }],
    ['a kind of value there is not', r => { r.body.value.object[0][1] = { t: 's', is: 'any' } }],
    ['a free query value that is no token', r => { r.query[0][1] = FREE }],
    ['_method', r => { r.body.value.object[0][0] = '_method' }],
    ['a fixed value without a digest', r => { r.query[1][1] = { t: 's', is: 'fixed', d: 'all' } }],
    ['no body', r => { delete r.body }],
  ])('refuses %s', (_name, change) => {
    expect(kept(change)).toBeNull()
  })

  it('refuses a token rule without its limits, twice over, or in a list', () => {
    const field = token.body.kind === 'form' ? token.body.fields[0]! : null
    const of = (body: unknown) => parseBrowserReadSendRule({ ...token, body })
    expect(of({ kind: 'form', fields: [field] })).toEqual(token)
    for (const change of [{ max: 4097 }, { max: 0 }, { max: 1.5 }, { chars: 'any' }, { max: undefined }]) {
      expect(of({ kind: 'form', fields: [['_token', { ...field![1], ...change }]] })).toBeNull()
    }
    expect(of({ kind: 'form', fields: [field, field] })).toBeNull()
    expect(of({ kind: 'json', value: { object: [['_token', { array: [field![1]] }]] } })).toBeNull()
  })
})
