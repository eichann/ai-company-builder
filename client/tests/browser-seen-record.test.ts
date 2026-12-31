/**
 * What a site shows of a record's thing, kept in the record (electron/features/browser/seen.ts): only what was read for certain,
 * only after a person confirmed the place the first time in that business, only at the version the look began with, and by no other door.
 * Two unlike businesses go through by their declarations alone.
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { addressForm, createSeenOnSite, SEEN_LIMITS, type PageLook, type PageLooked } from '../electron/features/browser/seen'
import { createConfirmedPlaces, KEPT_PER_PRESS } from '../electron/features/browser/seen-confirmed'
import { actionToolSpecs } from '../electron/records/tools'
import { pointPage } from '../shared/browser-point'
import { standingOf } from '../electron/features/browser/reminder-looks'
import { siteStateRows } from '../shared/seen-on-site'
import { fieldText, historyLines } from '../shared/record-views'
import type { LedgerEntry } from '../../shared/core/record-ledger'
import { parseTypeFile, type TypeDefinition } from '../../shared/core/record-types'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { readHtml } from './site-page'

const SITE = 'work.example.jp'
const CASES = {
  request: { field: 'site_state', label: '申請の状態', key: 'R-2041', options: '[waiting, approved]', names: '{ waiting: 承認待ち, approved: 承認済み }', words: '{ waiting: [承認待ち], approved: [承認済み] }', state: '状態', shown: '承認済み', value: 'approved', other: '保留' },
  parcel: { field: 'whereabouts', label: '荷物の場所', key: '4417-0093', options: '[moving, arrived]', names: '{ moving: 配送中, arrived: お届け済み }', words: '{ moving: [In transit], arrived: [お届け済み] }', state: '配達状況', shown: 'お届け済み', value: 'arrived', other: '持ち出し中' },
} as const
type Name = keyof typeof CASES
const NAMES = Object.keys(CASES) as Name[]

function typeOf(name: Name, numbered = true, lists: readonly string[] = []): TypeDefinition {
  const c = CASES[name]
  const r = parseTypeFile(name, `---
label: 見本
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  no: { label: 番号, kind: text, source: server }
  url: { label: ページ, kind: text, source: server }
  looked_at: { label: 見た日時, kind: datetime, source: server, on_create: refuse }
  ${c.field}:
    label: ${c.label}
    kind: choice
    source: server
    on_create: refuse
    options: ${c.options}
    option_labels: ${c.names}
    seen_on_site: { key: no, page: url, at: looked_at, action: looked, words: ${c.words}, state_heading: [${c.state}, 今の様子]${numbered ? ', key_heading: [番号]' : ''}${lists.length > 0 ? `, lists: [${lists.map(l => `"${l}"`).join(', ')}]` : ''} }
states: [open, closed]
actions:
  looked: { label: サイトを見た, who: [anyone, ai], from: [open], args: { ${c.field}: choice, looked_at: datetime } }
  renumber: { label: 番号を直す, who: [anyone, ai], args: { no: text, url: text } }
---
`)
  assert.ok(r.ok, JSON.stringify(r))
  return r.definition
}

/** A page as its own reader gives it (jsdom draws nothing: each cell stands in its row all the same). */
function drawn(html: string) {
  return pointPage(readHtml(html)!)
}
const tableOf = (...rows: string[]) => `<table>${rows.map(r => `<tr>${r.split(' | ').map(c => (c.startsWith('!') ? `<th>${c.slice(1)}</th>` : `<td>${c}</td>`)).join('')}</tr>`).join('')}</table>`

/** One person's PC and the company's records on the server: worlds that share it are records of one business. */
function office() {
  const dir = makeTempDir('acb-seen-office-')
  after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'u-1.json')
  return {
    confirmed: createConfirmedPlaces(() => dir, () => ({ folder: 'u-1', userId: 'u1' })), histories: new Map<string, LedgerEntry[] | null>(),
    count: () => (fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as unknown[]).length : 0),
  }
}

/** The record as the server keeps it (its version, its history), and a site that shows `page`. */
function world(name: Name, places = office(), numbered = true, lists: readonly string[] = []) {
  const id = `r${places.histories.size + 1}`
  const c = CASES[name], def = typeOf(name, numbered, lists)
  const w = {
    def, c, clock: Date.parse('2026-12-25T02:40:00Z'), current: true, looks: [] as PageLook[], calls: [] as string[], open: 0,
    record: { id, type: name, state: 'open', version: 3, fields: { no: c.key, url: `https://${SITE}/items/${c.key}?tab=1` } as Record<string, unknown> },
    entries: [] as LedgerEntry[],
    page: `番号 | ${c.key}\n${c.state} | ${c.shown}`, points: 2, pages: {} as Record<string, string | PageLooked>,
    duringLook: () => {}, afterRecord: () => {}, afterWrite: () => {}, onOpen: null as ((scope: string) => void) | null, pictures: ['data:image/png;base64,AA'] as string[] | null, lookAnswer: null as PageLooked | null, failWrite: null as string | null,
  }
  places.histories.set(id, w.entries)
  const entry = (action: string, changes: LedgerEntry['changes'], more: Partial<LedgerEntry> = {}) => {
    w.record.version++
    for (const ch of changes) w.record.fields[ch.field] = ch.after
    w.entries.push({ recordId: id, version: w.record.version, action, fromState: 'open', toState: null, actorId: 'u1', actorKind: 'human', actorSource: null, at: new Date(w.clock).toISOString(), note: '', changes, attachments: [], decision: null, isDecision: false, typeVersion: 1, reversesVersion: null, proposedBy: null, conversationId: null, ...more })
  }
  const seen = createSeenOnSite({
    confirmed: places.confirmed,
    agent: () => 'some-agent', now: () => w.clock, capture: () => () => w.current,
    records: {
      openTurn: async (_company, opts) => {
        w.open++
        w.onOpen?.(opts.scope)
        return {
          scope: opts.scope, close: async () => { w.open-- },
          call: async (method, path, body) => {
            w.calls.push(`${method} ${path}`)
            if (path === '/types') return { types: [{ definition: def }] }
            if (path.endsWith('/history')) {
              const entries = places.histories.get(path.split('/')[2])
              if (!entries) throw Object.assign(new Error('x'), { code: 'NOT_FOUND' })
              return { entries: structuredClone(entries) }
            }
            if (method === 'GET') { const record = structuredClone(w.record); w.afterRecord(); return { record, links: [] } }
            const b = body as { expectedVersion: number; args: Record<string, string>; note: string }
            if (w.failWrite) throw Object.assign(new Error('x'), { code: w.failWrite })
            if (b.expectedVersion !== w.record.version) throw Object.assign(new Error('x'), { code: 'VERSION_CONFLICT' })
            entry('looked', Object.entries(b.args).map(([field, after]) => ({ field, before: (w.record.fields[field] ?? null) as string | null, after })), { actorKind: 'ai', note: b.note })
            w.afterWrite()
            return {}
          },
        }
      },
    },
    look: async ask => {
      w.looks.push(ask)
      w.duringLook()
      if (w.lookAnswer) return w.lookAnswer
      const shown = w.pages[ask.path] ?? w.page
      if (typeof shown !== 'string') return shown
      const page = shown.startsWith('<') ? drawn(shown) : pointPage({ lines: shown.split('\n').map(l => ({ row: l.startsWith('#'), places: l.replace(/^#/, '').split(' | ') })), truncated: false })
      return { kind: 'read', ...ask.read(ask.item ? JSON.stringify({ answers: [{ item: 1, line: w.points, words: page.lines[w.points - 1].text }] }) : '', page)!, pictures: w.pictures }
    },
  })
  const look = (person = true, signal?: AbortSignal) => seen.look({ companyId: 'co', recordId: id, field: c.field, person, ...(signal ? { signal } : {}) })
  const confirmed = async () => { const r = await look(); assert.equal(r.kind, 'to-confirm'); assert.ok(r.kind === 'to-confirm'); return seen.keep('co', r.id) }
  return { w, seen, look, confirmed, entry, places }
}
const state = (w: ReturnType<typeof world>['w']) => w.record.fields[w.c.field]

for (const name of NAMES) {
  test(`${name}: the first time a person sees the place and presses; after that it is kept with no press, with where and when it was read`, async () => {
    const { w, seen, look } = world(name)
    const first = await look()
    assert.ok(first.kind === 'to-confirm')
    assert.deepEqual([first.number, first.value, first.valueLabel, first.site, first.pictures], [w.c.key, w.c.value, w.c.shown, SITE, ['data:image/png;base64,AA']])
    assert.equal(state(w), undefined, 'nothing is kept before the press')
    assert.deepEqual([w.looks[0].host, w.looks[0].path, w.looks[0].target], [SITE, `/items/${w.c.key}?tab=1`, w.c.key], 'the page and the number are the record\'s own')
    assert.equal((await seen.keep('co', first.id)).kind, 'kept')
    assert.equal(state(w), w.c.value)
    assert.deepEqual(await seen.keep('co', first.id), { kind: 'not-kept', why: 'gone' }, 'a second press keeps nothing twice')

    w.clock += 86_400_000
    assert.equal((await look(false)).kind, 'kept', 'the same number on the same page: no press, also with nobody there')
    assert.equal(w.entries.length, 2)
    const line = historyLines(w.entries, w.def, {})[0].text
    assert.ok(line.includes(`「${w.c.shown}」は、アプリが ${SITE} で`), line)
    assert.ok(!line.includes(w.c.value), `no machine name on a member's screen: ${line}`)
    assert.equal(w.open, 0, 'every credential is given back')
  })

  test(`${name}: what is not certain is never kept, whoever asks`, async () => {
    const { w, look, confirmed } = world(name)
    await confirmed()
    const before = w.record.version
    for (const [page, points] of [[`番号 | ${w.c.key}\n${w.c.state} | ${w.c.other}`, 2], [`番号 | ${w.c.key}\n1段目 | ${w.c.shown}`, 2], [`番号 | 別の番号\n${w.c.state} | ${w.c.shown}`, 2]] as const) {
      Object.assign(w, { page, points })
      for (const person of [true, false]) assert.equal((await look(person)).kind, 'unsure', page)
    }
    w.lookAnswer = { kind: 'not-read', why: 'need-login' }
    assert.deepEqual(await look(), { kind: 'not-looked', why: 'need-login', site: SITE })
    assert.equal(w.record.version, before)
  })
}

test('with nobody there, a place no person has confirmed is not kept', async () => {
  const { w, look } = world('request')
  const r = await look(false)
  assert.ok(r.kind === 'unsure' && r.why === 'not-confirmed')
  assert.equal(state(w), undefined)
})

/** Another record of the same business on a page made the same way. */
function next(name: Name, places: ReturnType<typeof office>, no: string, url: string, page?: string) {
  const other = world(name, places)
  Object.assign(other.w.record.fields, { no, url })
  other.w.page = page ?? `番号 | ${no}\n${other.w.c.state} | ${other.w.c.shown}`
  return other
}

test('only the first thing of a business asks for the press: the next one is kept by its own number, and never another thing\'s', async () => {
  const first = world('request')
  await first.confirmed()
  const second = next('request', first.places, 'R-2042', `https://${SITE}/items/R-2042?tab=1`)
  assert.equal((await second.look(false)).kind, 'kept')
  assert.equal(state(second.w), 'approved')
  // The page of another number at the second one's address: confirmed or not, nothing is kept.
  const wrong = next('request', first.places, 'R-2043', `https://${SITE}/items/R-2043?tab=1`, '番号 | R-2041\n状態 | 承認済み')
  assert.equal((await wrong.look()).kind, 'unsure')
  assert.equal(state(wrong.w), undefined)
  // Another person (another set of places) presses for themselves.
  assert.equal((await next('request', office(), 'R-2042', `https://${SITE}/items/R-2042?tab=1`).look()).kind, 'to-confirm')
})

test('a page made another way, another heading, another form of address, another site or another version of the type asks again', async () => {
  const first = world('request')
  await first.confirmed()
  const url = `https://${SITE}/items/R-2042?tab=1`
  const asks = async (what: string, change: { url?: string; page?: string; version?: number }) => {
    const other = next('request', first.places, 'R-2042', change.url ?? url, change.page)
    if (change.version) other.w.def.version = change.version
    const alone = await other.look(false)
    assert.ok(alone.kind === 'unsure' && alone.why === 'not-confirmed', what)
    assert.equal((await other.look()).kind, 'to-confirm', what)
  }
  await asks('address', { url: `https://${SITE}/archive/R-2042?tab=1` })
  await asks('query', { url: `https://${SITE}/items/R-2042?view=print` })
  await asks('site', { url: 'https://other.example.jp/items/R-2042?tab=1' })
  await asks('version', { version: 2 })
  await asks('heading', { page: '番号 | R-2042\n今の様子 | 承認済み' })
  await asks('a list', { page: '#番号 | 状態\n#R-2042 | 承認済み' })
  // A list confirmed as it was: one more column is another list.
  const list = next('request', first.places, 'R-2042', url, '#番号 | 状態\n#R-2042 | 承認済み')
  await list.confirmed()
  assert.equal((await list.look(false)).kind, 'kept')
  // The thing's own page: another table of headings around the state is another form; a row after the state is not.
  const form = next('request', first.places, 'R-2042', url, '#番号 | R-2042\n#状態 | 承認済み')
  await form.confirmed()
  assert.equal((await next('request', first.places, 'R-2044', url.replace('2042', '2044'), '#番号 | R-2044\n#状態 | 承認済み\n#承認日 | 2026/12/24').look(false)).kind, 'kept')
  const another = next('request', first.places, 'R-2042', url, '#番号 | R-2042\n#契約先 | 見本商事\n#状態 | 承認済み')
  another.w.points = 3
  assert.equal((await another.look()).kind, 'to-confirm', 'another form')
  await asks('a column more', { page: '#番号 | 件名 | 状態\n#R-2042 | 机 | 承認済み' })
})

test('where no heading names the number, a person looks every time', async () => {
  const { w, look, confirmed } = world('request', office(), false)
  assert.equal((await confirmed()).kind, 'kept')
  const alone = await look(false)
  assert.ok(alone.kind === 'unsure' && alone.why === 'not-confirmed')
  const again = await look()
  assert.ok(again.kind === 'to-confirm' && again.how.headings.number === null)
  assert.equal(w.entries.length, 1)
})

test('how it was read comes with what was kept: where, the headings and the address, with no number, name or value in it', async () => {
  for (const name of NAMES) {
    const { w, confirmed } = world(name)
    w.record.fields.url = `https://${SITE}/items/${w.c.key}/8841?of=${w.c.key}&by=${encodeURIComponent('山田')}&tab=now`
    const kept = await confirmed()
    assert.ok(kept.kind === 'kept')
    assert.deepEqual(kept.how, { where: 'page', headings: { state: w.c.state, number: '番号' }, address: '/items/#/#?by=#&of=#&tab=now' })
    const text = JSON.stringify(kept.how)
    for (const gone of [w.c.key, '8841', '山田', w.c.shown, w.c.value]) assert.ok(!text.includes(gone), gone)
    w.page = `#番号 | ${w.c.state}\n#${w.c.key} | ${w.c.shown}`
    const listed = world(name)
    listed.w.page = w.page
    const row = await listed.confirmed()
    assert.ok(row.kind === 'kept')
    assert.deepEqual([row.how.where, row.how.headings.number], ['list', '番号'])
  }
})

test('an address is alike when only the thing\'s own number and other numbers in it differ', () => {
  const form = (p: string, key = 'R-1') => addressForm(p, key)
  assert.equal(form('/a/R-1/8841?tab=now&id=7'), form('/a/R-9/12?id=99&tab=now', 'R-9'))
  assert.equal(form('/a/ABC/x-ABC?ABC=1', 'ABC'), '/a/#/#?#=#')
  // To compare places, a number that says which form it is stays; the thing's own does not.
  const apart = (p: string, key = 'R-1') => addressForm(p, key, true)
  assert.equal(apart('/app/12/items/8841'), apart('/app/12/items/9'))
  assert.notEqual(apart('/app/12/items/8841'), apart('/app/13/items/8841'))
  assert.equal(apart('/view?app=12&id=8841'), apart('/view?app=12&id=77'))
  assert.notEqual(apart('/app/12/R-1'), apart('/app/13/R-1'))
  assert.notEqual(form('/a/R-1'), form('/b/R-1'))
  assert.notEqual(form('/a/R-1'), form('/a/R-1/history'))
  assert.notEqual(form('/a/R-1?view=now'), form('/a/R-1?view=old'))
})

test('what was taken back asks the person again on that record; another change of the record does not', async () => {
  const { w, look, confirmed, entry } = world('request')
  await confirmed()
  entry('renumber', [{ field: 'title', before: 'a', after: 'b' }])
  assert.equal((await look(false)).kind, 'kept')
  entry('undo', [], { reversesVersion: w.record.version })
  const looks = w.looks.length
  assert.deepEqual(await look(false), { kind: 'unsure', why: 'not-confirmed', line: null })
  assert.equal(w.looks.length, looks, 'not even looked at')
  const again = await look()
  assert.ok(again.kind === 'to-confirm')
})

test('taken back on one record, the place is asked again on every other, whether it was kept by a press or without one', async () => {
  const record = (places: ReturnType<typeof office>, no: string) => next('request', places, no, `https://${SITE}/items/${no}?tab=1`)
  const asked = async (other: ReturnType<typeof next>, what: string) => {
    const alone = await other.look(false)
    assert.ok(alone.kind === 'unsure' && alone.why === 'not-confirmed', what)
    assert.equal(state(other.w), undefined, what)
  }
  const first = world('request')
  await first.confirmed()
  const second = record(first.places, 'R-2042')
  assert.equal((await second.look(false)).kind, 'kept')
  second.entry('undo', [], { reversesVersion: second.w.record.version })
  const third = record(first.places, 'R-2043')
  await asked(third, 'one kept without a press was taken back')
  // A new press speaks for the place again, whatever was taken back before it.
  assert.equal((await third.confirmed()).kind, 'kept')
  const pressed = third.w.record.version
  assert.equal((await record(first.places, 'R-2044').look(false)).kind, 'kept')
  third.entry('renumber', [{ field: 'title', before: 'a', after: 'b' }])
  third.entry('undo', [], { reversesVersion: pressed })
  await asked(record(first.places, 'R-2045'), 'the press was taken back')
})

test('many looked at together: any one of them taken back asks again for the next, however long ago it was kept', async () => {
  const first = world('request')
  await first.confirmed()
  const many = Array.from({ length: 2 * SEEN_LIMITS.together + 1 }, (_, i) => next('request', first.places, `R-3${100 + i}`, `https://${SITE}/items/R-3${100 + i}?tab=1`))
  for (const one of many) assert.equal((await one.look(false)).kind, 'kept')
  many[4].entry('undo', [], { reversesVersion: many[4].w.record.version })
  const after = await next('request', first.places, 'R-2042', `https://${SITE}/items/R-2042?tab=1`).look(false)
  assert.ok(after.kind === 'unsure' && after.why === 'not-confirmed')
})

test('a record kept from the place that can be read no more confirms nothing', async () => {
  const first = world('request')
  await first.confirmed()
  first.places.histories.set('r1', null)
  const other = next('request', first.places, 'R-2042', `https://${SITE}/items/R-2042?tab=1`)
  const alone = await other.look(false)
  assert.ok(alone.kind === 'unsure' && alone.why === 'not-confirmed')
  assert.equal((await other.look()).kind, 'to-confirm')
})

test('signed out while the place is checked: nothing read is said', async () => {
  const first = world('request')
  await first.confirmed()
  first.places.histories.set('r1', null)
  const { w, look } = next('request', first.places, 'R-2042', `https://${SITE}/items/R-2042?tab=1`)
  let opened = 0
  w.onOpen = () => { if (++opened === 2) w.current = false }
  assert.deepEqual(await look(), { kind: 'not-kept', why: 'gone' })
})

test('a place counts as confirmed only once what was read there was kept', async () => {
  const { w, seen, look, places } = world('request')
  const first = await look()
  assert.ok(first.kind === 'to-confirm')
  assert.equal(places.count(), 0)
  w.failWrite = 'OFFLINE'
  assert.deepEqual(await seen.keep('co', first.id), { kind: 'unknown' })
  assert.equal(places.count(), 0)
})

test('the confirmed places are each account\'s own on this PC, hold no word of a page, and a file that cannot be read confirms nothing', t => {
  const dir = makeTempDir('acb-seen-places-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let owner: string | null = 'u-a'
  const open = () => createConfirmedPlaces(() => path.join(dir, 'places'), () => (owner ? { folder: owner, userId: `id-${owner}` } : null), () => Date.parse('2026-12-25T02:40:00Z'))
  const at = (n: number) => ({ recordId: `r${n}`, version: n })
  open().add('co', '状態 R-2041', at(9), false)
  assert.equal(open().kept('co', '状態 R-2041'), null, 'only a press confirms')
  open().add('co', '状態 R-2041', at(1), true)
  assert.deepEqual([open().kept('co', '状態 R-2041'), open().kept('co2', '状態 R-2041'), open().kept('co', '別')], [[at(1)], null, null])
  const file = path.join(dir, 'places', 'u-a.json')
  assert.match(fs.readFileSync(file, 'utf8'), /^\[\{"place":"[0-9a-f]{64}","by":"id-u-a","at":"2026-12-25T02:40:00.000Z","kept":\[\{"recordId":"r1","version":1\}\]\}\]$/, 'who confirmed it, when, and what was kept')
  // Every one kept since the press stays (also a record's earlier look), so taking any back counts; full, a person looks once more.
  for (let n = 2; n < KEPT_PER_PRESS; n++) {
    open().add('co', '状態 R-2041', { recordId: `r${n % 7}`, version: n }, false)
    if (n < KEPT_PER_PRESS - 1) assert.deepEqual(open().kept('co', '状態 R-2041')?.map(k => k.version), Array.from({ length: n }, (_, i) => i + 1))
  }
  open().add('co', '状態 R-2041', at(KEPT_PER_PRESS), false)
  assert.equal(open().kept('co', '状態 R-2041'), null)
  open().add('co', '状態 R-2041', at(1), true)
  assert.deepEqual(open().kept('co', '状態 R-2041'), [at(1)])
  owner = 'u-b'
  assert.equal(open().kept('co', '状態 R-2041'), null)
  owner = null
  open().add('co', 'x', at(1), true)
  assert.equal(open().kept('co', 'x'), null)
  owner = 'u-a'
  for (const broken of [fs.readFileSync(file, 'utf8').replace(/"kept":\[.*\]\}\]$/, '"kept":[]}]'), '{broken']) {
    fs.writeFileSync(file, broken)
    assert.equal(open().kept('co', '状態 R-2041'), null)
  }
})

test('a record changed during the look, or before the press, is never written over', async () => {
  const a = world('request')
  await a.confirmed()
  a.w.duringLook = () => a.entry('renumber', [{ field: 'title', before: 'a', after: 'b' }])
  assert.deepEqual(await a.look(), { kind: 'changed' })

  const b = world('request')
  const first = await b.look()
  assert.ok(first.kind === 'to-confirm')
  b.entry('renumber', [{ field: 'no', before: 'R-2041', after: 'R-9' }])
  assert.deepEqual(await b.seen.keep('co', first.id), { kind: 'changed' })
  assert.equal(state(b.w), undefined)
})

test('a press comes too late, for another company, or after a sign-out: nothing is kept', async () => {
  for (const spoil of [(w: ReturnType<typeof world>['w']) => { w.clock += SEEN_LIMITS.confirmMs }, (w: ReturnType<typeof world>['w']) => { w.current = false }]) {
    const { w, seen, look } = world('request')
    const first = await look()
    assert.ok(first.kind === 'to-confirm')
    assert.deepEqual(await seen.keep('co2', first.id), { kind: 'not-kept', why: 'gone' })
    spoil(w)
    assert.deepEqual(await seen.keep('co', first.id), { kind: 'not-kept', why: 'gone' })
    assert.equal(state(w), undefined)
  }
  const { w, look, confirmed } = world('request')
  await confirmed()
  const before = w.record.version
  w.duringLook = () => { w.current = false }
  assert.deepEqual(await look(), { kind: 'not-kept', why: 'gone' })
  assert.equal(w.record.version, before)
})

test('no answer to the write is said as not known; a refusal as not kept', async () => {
  for (const [code, expected] of [['OFFLINE', { kind: 'unknown' }], ['SERVER_ERROR', { kind: 'unknown' }], ['FORBIDDEN', { kind: 'not-kept', why: 'refused' }]] as const) {
    const { w, look, confirmed } = world('request')
    await confirmed()
    w.failWrite = code
    assert.deepEqual(await look(), expected, code)
  }
})

test('nothing is looked at without the record\'s own number and an ordinary https address, or where the type does not look', async () => {
  for (const [fields, why] of [
    [{ no: '' }, 'no-page'], [{ url: null }, 'no-page'], [{ url: `http://${SITE}/a` }, 'no-page'], [{ url: `https://u:p@${SITE}/a` }, 'no-page'], [{ url: `https://${SITE}:8443/a` }, 'no-page'],
    // The page behind the `#` cannot be opened by the address alone: another one would be looked at.
    [{ url: `https://${SITE}/#/items/12` }, 'no-page'], [{ url: `https://${SITE}/#!/items/12` }, 'no-page'],
  ] as const) {
    const { w, look } = world('request')
    Object.assign(w.record.fields, fields)
    assert.deepEqual(await look(), { kind: 'not-looked', why }, JSON.stringify(fields))
    assert.equal(w.looks.length, 0)
  }
  const { w, seen, look } = world('request')
  w.record.state = 'closed'
  assert.deepEqual(await look(), { kind: 'not-looked', why: 'not-now' })
  Object.assign(w.record, { state: 'open', fromOldConnection: true })
  assert.deepEqual(await look(), { kind: 'not-looked', why: 'not-now' })
  for (const field of ['no', 'nothing', 'constructor']) assert.deepEqual(await seen.look({ companyId: 'co', recordId: 'r1', field, person: true }), { kind: 'not-looked', why: 'no-record' })
})

test('the consultation\'s AI is offered no tool that says what a site showed: only the app\'s own look keeps it', () => {
  for (const name of NAMES) {
    const names = actionToolSpecs([typeOf(name)]).map(s => s.name)
    assert.ok(names.includes(`${name}__renumber`), names.join())
    assert.ok(!names.includes(`${name}__looked`), names.join())
  }
})

test('when it was seen is shown on this PC\'s clock, as the line of where it was read says', () => {
  const at = '2026-12-25T02:40:00.000Z', d = new Date(at)
  const clock = [d.getHours(), d.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')
  assert.ok(fieldText(typeOf('request').fields.looked_at, at, {})!.endsWith(` ${clock}`))
})

test('a number changed while the record is read: nothing is written over it', async () => {
  const { w, look, confirmed, entry } = world('request')
  await confirmed()
  w.afterRecord = () => { w.afterRecord = () => {}; entry('renumber', [{ field: 'no', before: 'R-2041', after: 'R-2042' }]) }
  assert.deepEqual(await look(false), { kind: 'changed' })
})

test('the first time is never confirmed without the picture of the place; later looks need none', async () => {
  const { w, look, confirmed } = world('request')
  w.pictures = null
  const r = await look()
  assert.ok(r.kind === 'unsure' && r.why === 'no-picture')
  w.pictures = ['data:image/png;base64,AA']
  await confirmed()
  w.pictures = null
  assert.equal((await look()).kind, 'kept')
})

test('stopped while the credential for the write comes, or taken back while it waits for the press: nothing is sent', async () => {
  const a = world('request')
  await a.confirmed()
  const before = a.w.record.version
  a.w.onOpen = scope => { if (scope === 'act') a.w.current = false }
  assert.deepEqual(await a.look(), { kind: 'not-kept', why: 'gone' })
  assert.equal(a.w.record.version, before)
  assert.equal(a.w.open, 0)

  // Signed out during the look: the next person on this PC is shown neither the page nor its picture.
  const c = world('request')
  c.w.duringLook = () => { c.w.current = false }
  assert.deepEqual(await c.look(), { kind: 'not-kept', why: 'gone' })

  // The same where it could not be said: its line is the page's own text.
  const d = world('request')
  Object.assign(d.w, { page: '番号 | R-2041\n状態 | 保留', duringLook: () => { d.w.current = false } })
  assert.deepEqual(await d.look(), { kind: 'not-kept', why: 'gone' })

  // Signed out while the server answered: the place is not confirmed for whoever signs in next, and nothing read is said.
  const e = world('request')
  const seenFirst = await e.look()
  assert.ok(seenFirst.kind === 'to-confirm')
  e.w.afterWrite = () => { e.w.current = false }
  assert.deepEqual(await e.seen.keep('co', seenFirst.id), { kind: 'unknown' })
  assert.equal(e.places.count(), 0)

  const b = world('request')
  const cancel = new AbortController()
  const first = await b.look(true, cancel.signal)
  assert.ok(first.kind === 'to-confirm')
  cancel.abort()
  assert.deepEqual(await b.seen.keep('co', first.id), { kind: 'not-kept', why: 'gone' })
  assert.equal(state(b.w), undefined)
})

// ── Whose turn it is, with the state ──────────────────────────────────────────────────────────────

/** A thing that waits, on a page that says for whom; the second business writes it in its own words. */
const WAITS = {
  request: { word: '承認待ち', value: 'waiting', who: '今の承認者', people: '森口', other: '佐倉' },
  parcel: { word: 'In transit', value: 'moving', who: '配達員', people: '木村', other: '青山' },
} as const
function waits(name: Name, places = office(), no: string = CASES[name].key, url = `https://${SITE}/items/${no}?tab=1`) {
  const it = next(name, places, no, url)
  const { word, value, who, people } = WAITS[name]
  Object.assign(it.w.def.fields[it.w.c.field].seenOnSite!, { means: { [value]: 'waiting', [it.w.c.value]: 'done' }, turn: { who: [who] } })
  const page = (person: string | null, state: string = word, heading: string = who) => { it.w.page = tableOf(`!番号 | ${no}`, `!${it.w.c.state} | ${state}`, ...(person === null ? [] : [`!${heading} | ${person}`])) }
  page(people)
  return { ...it, page }
}
const reads = (name: string) => ({ is: 'read', now: [{ number: null, step: null, people: [name] }], route: null })

for (const name of NAMES) {
  test(`${name}: one press confirms the state and whose turn it is; the next one's turn is read with nobody there, and its end is still kept`, async () => {
    const first = waits(name)
    const { people, other } = WAITS[name]
    const shown = await first.look()
    assert.ok(shown.kind === 'to-confirm')
    assert.deepEqual([shown.means, shown.turn], ['waiting', reads(people)], 'the person sees both before pressing')
    const kept = await first.seen.keep('co', shown.id)
    assert.ok(kept.kind === 'kept')
    assert.deepEqual(kept.turn, reads(people))
    assert.ok(!JSON.stringify([first.w.record.fields, first.w.entries, first.w.calls]).includes(people), 'nobody\'s name is in the record')

    first.page(other)
    const later = await first.look(false)
    assert.ok(later.kind === 'kept')
    assert.deepEqual(later.turn, reads(other), 'the one it waits for now, never the one before')

    const { shown: done } = CASES[name]
    first.page(null, done)
    const end = await first.look(false)
    assert.ok(end.kind === 'kept', 'nobody\'s turn any more: the state goes in all the same')
    assert.deepEqual([end.value, end.means, end.turn], [CASES[name].value, 'done', null])
  })
}

test('with nobody there, a turn whose place nobody confirmed is not told, and nothing is written at each look', async () => {
  const first = waits('request')
  first.page(null)
  const none = await first.look()
  assert.ok(none.kind === 'to-confirm')
  assert.deepEqual(none.turn, { is: 'unread' })
  await first.seen.keep('co', none.id)
  first.page('森口')
  const kept = first.w.record.version
  for (let i = 0; i < 2; i++) {
    const alone = await first.look(false)
    assert.deepEqual([alone.kind, 'why' in alone && alone.why], ['unsure', 'not-confirmed'])
  }
  assert.equal(first.w.record.version, kept, 'the history does not grow with each look')
  // A person is there: shown to them, and good from then on.
  const asked = await first.look()
  assert.ok(asked.kind === 'to-confirm')
  assert.deepEqual(asked.turn, reads('森口'))
  await first.seen.keep('co', asked.id)
  const again = await first.look(false)
  assert.ok(again.kind === 'kept')
  assert.deepEqual(again.turn, reads('森口'))
})

test('taking a look back takes the word of its press for the turn, too', async () => {
  const first = waits('request')
  await first.confirmed()
  const other = waits('request', first.places, 'R-2042')
  const kept = await other.look(false)
  assert.ok(kept.kind === 'kept' && kept.turn?.is === 'read')
  other.entry('undo', [], { reversesVersion: other.w.record.version })
  const third = await waits('request', first.places, 'R-2043').look(false)
  assert.ok(third.kind === 'unsure' && third.why === 'not-confirmed')
})

test('the same page of another form of the site is another place', async () => {
  const at = (app: number, id: number) => `https://${SITE}/app/${app}/items/${id}`
  const first = world('request')
  first.w.record.fields.url = at(12, 1)
  await first.confirmed()
  assert.equal((await next('request', first.places, 'R-2042', at(12, 2)).look(false)).kind, 'kept')
  const other = await next('request', first.places, 'R-2043', at(13, 3)).look(false)
  assert.ok(other.kind === 'unsure' && other.why === 'not-confirmed')
})

const ABSENT: PageLooked = { kind: 'not-read', why: 'not-found', here: 'absent' }
const UNREAD: PageLooked = { kind: 'not-read', why: 'cannot-see', here: 'unread' }
for (const name of NAMES) {
  const c = CASES[name]
  const [open, over] = [`https://${SITE}/list/open`, `https://${SITE}/list/over?sort=new`]
  const row = (key: string) => `#番号 | 件名 | ${c.state}\n#${key} | 見本 | ${c.shown}`

  test(`${name}: looked for in the type's lists in their order, then on its own page, and no further than where it is read`, async () => {
    const { w, look, places } = world(name, office(), true, [open, over])
    w.pages = { '/list/open': row(c.key), '/list/over?sort=new': row(c.key) }
    const first = await look()
    assert.ok(first.kind === 'to-confirm' && first.value === c.value)
    assert.deepEqual(w.looks.map(l => l.path), ['/list/open'])
    w.looks.length = 0
    w.pages['/list/open'] = ABSENT
    w.pages['/list/over?sort=new'] = ABSENT
    assert.equal((await look()).kind, 'to-confirm', 'its own page comes last')
    assert.deepEqual(w.looks.map(l => l.path), ['/list/open', '/list/over?sort=new', `/items/${c.key}?tab=1`])

    // A record that has no page of its own is looked for in the lists alone.
    const bare = world(name, places, true, [open, over])
    bare.w.record.fields.url = null
    bare.w.pages = { '/list/open': UNREAD, '/list/over?sort=new': row(c.key) }
    assert.equal((await bare.look()).kind, 'to-confirm', 'one list that could not be read does not hide another')
  })

  test(`${name}: on none of the lists is never an end of it, and what is told is the page that could not be read`, async () => {
    const { w, look } = world(name, office(), true, [open, over])
    w.record.fields.url = null
    w.pages = { '/list/open': ABSENT, '/list/over?sort=new': ABSENT }
    assert.deepEqual(await look(), { kind: 'not-looked', why: 'not-found', site: SITE })
    for (const pages of [{ '/list/open': ABSENT, '/list/over?sort=new': UNREAD }, { '/list/open': UNREAD, '/list/over?sort=new': ABSENT }]) {
      w.pages = pages
      assert.deepEqual(await look(), { kind: 'not-looked', why: 'cannot-see', site: SITE })
    }
    w.pages = { '/list/open': row(c.key).replace(c.shown, c.other), '/list/over?sort=new': ABSENT }
    const unsure = await look()
    assert.equal(unsure.kind, 'unsure')
    assert.equal(state(w), undefined)
    // What stops every page alike (signed out, the site's window is open) is told at once.
    w.looks.length = 0
    w.pages = { '/list/open': { kind: 'not-read', why: 'need-login' }, '/list/over?sort=new': row(c.key) }
    assert.deepEqual([await look(), w.looks.length], [{ kind: 'not-looked', why: 'need-login', site: SITE }, 1])
  })

  test(`${name}: a word nobody declared on the thing's row of a list is never overruled by a later page`, async () => {
    const { w, look, confirmed } = world(name, office(), true, [open, over])
    w.pages = { '/list/open': row(c.key) }
    assert.equal((await confirmed()).kind, 'kept')
    w.pages = { '/list/over?sort=new': row(c.key) }
    assert.equal((await confirmed()).kind, 'kept', 'its own page is confirmed, and says it for certain')
    const unknown = row(c.key).replace(c.shown, c.other)
    const version = w.record.version
    // Another list after it, or its own page: neither is asked.
    for (const pages of [{ '/list/open': unknown, '/list/over?sort=new': row(c.key) }, { '/list/open': unknown, '/list/over?sort=new': ABSENT }]) {
      w.pages = pages
      w.looks.length = 0
      const r = await look(false)
      assert.ok(r.kind === 'unsure' && r.why === 'other-words')
      assert.deepEqual([standingOf(r), w.looks.length, w.record.version], [{ number: null, standing: { is: 'unsure' } }, 1, version])
    }
    // A list that does not show the thing, or shows no word for it, is passed over as before.
    for (const list of [row('Z-9'), row(c.key).replace(c.shown, '')]) {
      w.pages = { '/list/open': list, '/list/over?sort=new': row(c.key) }
      w.looks.length = 0
      assert.deepEqual([(await look(false)).kind, w.looks.length], ['kept', 2], list)
    }
  })

  test(`${name}: one press serves the type's lists made alike, and no list made another way`, async () => {
    const { w, look, confirmed } = world(name, office(), true, [open, over])
    w.pages = { '/list/open': row(c.key), '/list/over?sort=new': row(c.key) }
    assert.equal((await confirmed()).kind, 'kept')
    w.pages['/list/open'] = ABSENT
    assert.equal((await look(false)).kind, 'kept')
    w.pages['/list/over?sort=new'] = row(c.key).replace('件名', '名前')
    assert.equal((await look(false)).kind, 'unsure')
    w.pages['/list/over?sort=new'] = ABSENT
    w.page = row(c.key)
    assert.equal((await look(false)).kind, 'unsure', 'its own page is another place')
  })
}

test('a record whose page is of another site than its type\'s lists is not looked at anywhere', async () => {
  const { w, look } = world('request', office(), true, [`https://${SITE}/list`])
  for (const url of ['https://other.example.jp/items/1', `http://${SITE}/items/1`]) {
    w.record.fields.url = url
    assert.deepEqual([await look(), w.looks.length], [{ kind: 'not-looked', why: 'no-page' }, 0], url)
  }
})

test('the card offers a look only where one can be made now, and says when it was last seen', () => {
  const def = typeOf('request')
  const at = (fields: Record<string, unknown>, state: string | null = 'open', d = def) => siteStateRows({ fields, state } as never, d)
  const whole = { no: 'R-1', url: `https://${SITE}/1` }
  assert.deepEqual(at(whole), [{ field: 'site_state', label: '申請の状態', value: null, seenAt: null }])
  assert.deepEqual(at({ ...whole, site_state: 'approved', looked_at: '2026-12-25T02:40:00Z' })[0], { field: 'site_state', label: '申請の状態', value: '承認済み', seenAt: '2026-12-25T02:40:00Z' })
  for (const [fields, state] of [[{ url: whole.url }, 'open'], [{ no: 'R-1' }, 'open'], [whole, 'closed'], [whole, null]] as const) assert.deepEqual(at(fields, state), [], JSON.stringify([fields, state]))
  assert.equal(at({ no: 'R-1' }, 'open', typeOf('request', true, [`https://${SITE}/list`])).length, 1, 'a type\'s list needs no page of the record')
})

test('looked for by its number\'s field: the one state that says it waits, and none where two could answer', async () => {
  const { w, seen } = waits('request')
  const by = (waitsBy: string) => seen.look({ companyId: 'co', recordId: 'r1', waitsBy, person: true })
  assert.equal((await by('no')).kind, 'to-confirm')
  assert.deepEqual(await by('url'), { kind: 'not-looked', why: 'no-record' })
  w.def.fields.twin = { ...w.def.fields.site_state }
  assert.deepEqual(await by('no'), { kind: 'not-looked', why: 'no-record' })
})

test('a list that says the step alone: its name is told and that nobody is named; over, the step\'s cell is empty and the state is kept', async () => {
  for (const name of NAMES) {
    const c = CASES[name], { word, value } = WAITS[name]
    const { w, look, confirmed } = world(name, office(), true, [`https://${SITE}/list`])
    Object.assign(w.def.fields[c.field].seenOnSite!, { means: { [value]: 'waiting', [c.value]: 'done' }, turn: { step: ['進み'] } })
    const list = (state: string, step: string) => { w.pages['/list'] = tableOf(`!番号 | !件名 | !${c.state} | !進み`, `${c.key} | 見本 | ${state} | ${step}`, `Z-9 | 別 | ${word} | 社長確認`) }
    list(word, '課長確認')
    const kept = await confirmed()
    assert.ok(kept.kind === 'kept')
    assert.deepEqual(kept.turn, { is: 'read', now: [{ number: null, step: '課長確認', people: null }], route: null })
    list(word, '部長確認')
    const next = await look(false)
    assert.ok(next.kind === 'kept' && next.turn?.is === 'read')
    assert.equal(next.turn.now[0].step, '部長確認')
    list(c.shown, '')
    const over = await look(false)
    assert.ok(over.kind === 'kept')
    assert.deepEqual([over.means, over.turn], ['done', null])
  }
})

/** The list says the state and a step's name; who of the step still waits stands on the thing's own page, in the table of its steps. */
function stepped(name: Name, places = office(), no: string = CASES[name].key, lists: readonly string[] = [`https://${SITE}/list`]) {
  const c = CASES[name], { word, value, people, other } = WAITS[name]
  const it = world(name, places, true, lists)
  Object.assign(it.w.record.fields, { no, url: `https://${SITE}/items/${no}` })
  Object.assign(it.w.def.fields[c.field].seenOnSite!, { means: { [value]: 'waiting', [c.value]: 'done' }, turn: { step: ['進み'], who: ['担当'], state: ['印'], says: { waiting: ['まだ'], done: ['済'] }, empty: 'later' } })
  const own = `/items/${no}`
  const list = (state: string) => { it.w.pages['/list'] = tableOf(`!番号 | !件名 | !${c.state} | !進み`, `${no} | 見本 | ${state} | 二番目`) }
  const steps = (first: string, second = people as string) => { it.w.pages[own] = tableOf(`!番号 | ${no}`) + tableOf('!進み | !担当 | !印', `一番目 | ${other} | 済`, `二番目 | ${second} | ${first}`, '三番目 | 原 ひろ | ') }
  list(word)
  steps('まだ')
  return { ...it, own, list, steps }
}
const ROUTE = [{ number: 1, step: '一番目' }, { number: 2, step: '二番目' }, { number: 3, step: '三番目' }]
const waitsFor = (person: string) => ({ is: 'read', now: [{ number: 2, step: '二番目', people: [person] }], route: ROUTE })

for (const name of NAMES) {
  test(`${name}: the table of the steps is read on its own page after a list said that it waits; one press shows both and confirms both`, async () => {
    const { w, look, seen, list, steps, own, places } = stepped(name)
    w.pictures = ['data:image/png;base64,AA']
    const shown = await look()
    assert.ok(shown.kind === 'to-confirm')
    assert.deepEqual([shown.turn, shown.pictures.length, w.looks.map(l => l.path)], [waitsFor(WAITS[name].people), 2, ['/list', own]])
    assert.deepEqual(w.looks.map(l => l.item === null), [false, true], 'no AI is asked of the second page')
    assert.equal((await seen.keep('co', shown.id)).kind, 'kept')

    // Another person has the step now, and nobody is there to press.
    steps('まだ', '小田 実')
    const later = await look(false)
    assert.ok(later.kind === 'kept')
    assert.deepEqual(later.turn, waitsFor('小田 実'))
    // The next thing of the business, by its own number.
    const next = await stepped(name, places, 'R-9').look(false)
    assert.ok(next.kind === 'kept' && next.turn?.is === 'read')
    // The same table on another form of the thing's address: its place is not confirmed yet.
    const moved = stepped(name, places, 'R-10')
    moved.w.record.fields.url = `https://${SITE}/old/items/R-10`
    moved.w.pages['/old/items/R-10'] = moved.w.pages[moved.own]
    const elsewhere = await moved.look(false)
    assert.ok(elsewhere.kind === 'unsure' && elsewhere.why === 'not-confirmed')

    list(CASES[name].shown)
    w.looks.length = 0
    const over = await look(false)
    assert.ok(over.kind === 'kept')
    assert.deepEqual([over.means, over.turn, w.looks.length], ['done', null, 1], 'over: its own page is not opened')
  })
}

test('the table not read: the state is kept, and what the list says of the step is never told in its place', async () => {
  const { w, look, confirmed, steps, own } = stepped('request')
  await confirmed()
  const unread = { is: 'unread' }
  for (const [what, page] of [['no table', tableOf('!番号 | R-2041')], ['another\'s page', tableOf('!番号 | R-1') + tableOf('!進み | !担当 | !印', '二番目 | 森口 | まだ')], ['not there', ABSENT], ['not drawn', UNREAD], ['over since the list was read', `<p>承認済み</p>${tableOf('!番号 | R-2041') + tableOf('!進み | !担当 | !印', '二番目 | 森口 | まだ')}`]] as const) {
    w.pages[own] = page
    const r = await look(false)
    assert.ok(r.kind === 'kept', what)
    assert.deepEqual([r.means, r.turn], ['waiting', unread], what)
  }
  w.record.fields.url = null
  const alone = await look(false)
  assert.ok(alone.kind === 'kept')
  assert.deepEqual(alone.turn, unread, 'it has no page of its own')
  const listed = w.pages['/list']
  w.pages['/list'] = tableOf('!番号 | !件名 | !状態 | !進み | !担当 | !印', 'R-2041 | 見本 | 承認待ち | 二番目 | 森口 | まだ')
  const all = await look()
  assert.ok(all.kind === 'to-confirm')
  assert.deepEqual(all.turn, unread, 'a list with everything in it is no table of steps')
  // Its details drawn beside the list, and its own page not to be read.
  w.pages['/list'] = String(listed) + tableOf('!番号 | R-2041') + tableOf('!進み | !担当 | !印', '二番目 | 森口 | まだ')
  w.record.fields.url = `https://${SITE}${own}`
  w.pages[own] = UNREAD
  const beside = await look(false)
  assert.ok(beside.kind === 'kept')
  assert.deepEqual(beside.turn, unread)
  w.pages['/list'] = listed
  // Signed out in between: what stops every page is told, as from any page.
  w.record.fields.url = `https://${SITE}${own}`
  w.pages[own] = { kind: 'not-read', why: 'need-login' }
  assert.deepEqual(await look(false), { kind: 'not-looked', why: 'need-login', site: SITE })
  // Made another way since the press: nobody there, nothing told of whose turn it is.
  steps('まだ')
  w.pages[own] = String(w.pages[own]).replace('<th>印</th>', '<th>印</th><th>メモ</th>').replaceAll(/<\/td><\/tr>/g, '</td><td></td></tr>')
  const changed = await look(false)
  assert.ok(changed.kind === 'unsure' && changed.why === 'not-confirmed')
})

test('with no picture of the table there is nothing to press', async () => {
  const { w, look, own } = stepped('request')
  w.duringLook = () => { w.pictures = w.looks.at(-1)!.path === own ? null : ['data:image/png;base64,AA'] }
  const r = await look()
  assert.ok(r.kind === 'unsure' && r.why === 'no-picture')
})

test('with no list, the one look at its own page gives the state and the table', async () => {
  const { w, look, own } = stepped('request', office(), 'R-2041', [])
  w.pages[own] = tableOf('!番号 | R-2041', '!状態 | 承認待ち') + tableOf('!進み | !担当 | !印', '二番目 | 森口 | まだ')
  const r = await look()
  assert.ok(r.kind === 'to-confirm')
  assert.deepEqual([r.turn?.is, w.looks.length], ['read', 1])
})
