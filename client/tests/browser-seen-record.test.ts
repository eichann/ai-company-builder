/**
 * What a site shows of a record's thing, kept in the record (electron/features/browser/seen.ts): only what was read for certain,
 * only after a person confirmed the place the first time, only at the version the look began with, and by no other door.
 * Two unlike businesses go through by their declarations alone.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { confirmedBefore, createSeenOnSite, SEEN_LIMITS, type PageLook, type PageLooked } from '../electron/features/browser/seen'
import { actionToolSpecs } from '../electron/records/tools'
import { pointPage } from '../shared/browser-point'
import { fieldText, historyLines } from '../shared/record-views'
import type { LedgerEntry } from '../../shared/core/record-ledger'
import { parseTypeFile, type TypeDefinition } from '../../shared/core/record-types'

const SITE = 'work.example.jp'
const CASES = {
  request: { field: 'site_state', label: '申請の状態', key: 'R-2041', options: '[waiting, approved]', names: '{ waiting: 承認待ち, approved: 承認済み }', words: '{ waiting: [承認待ち], approved: [承認済み] }', state: '状態', shown: '承認済み', value: 'approved', other: '保留' },
  parcel: { field: 'whereabouts', label: '荷物の場所', key: '4417-0093', options: '[moving, arrived]', names: '{ moving: 配送中, arrived: お届け済み }', words: '{ moving: [In transit], arrived: [お届け済み] }', state: '配達状況', shown: 'お届け済み', value: 'arrived', other: '持ち出し中' },
} as const
type Name = keyof typeof CASES
const NAMES = Object.keys(CASES) as Name[]

function typeOf(name: Name): TypeDefinition {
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
    seen_on_site: { key: no, page: url, at: looked_at, action: looked, words: ${c.words}, state_heading: [${c.state}] }
states: [open, closed]
actions:
  looked: { label: サイトを見た, who: [ai], from: [open], args: { ${c.field}: choice, looked_at: datetime } }
  renumber: { label: 番号を直す, who: [anyone, ai], args: { no: text, url: text } }
---
`)
  assert.ok(r.ok, JSON.stringify(r))
  return r.definition
}

/** The record as the server keeps it (its version, its history), and a site that shows `page`. */
function world(name: Name) {
  const c = CASES[name], def = typeOf(name)
  const w = {
    def, c, clock: Date.parse('2026-12-25T02:40:00Z'), current: true, looks: [] as PageLook[], calls: [] as string[], open: 0,
    record: { id: 'r1', type: name, state: 'open', version: 3, fields: { no: c.key, url: `https://${SITE}/items/${c.key}?tab=1` } as Record<string, unknown> },
    entries: [] as LedgerEntry[],
    page: `番号 | ${c.key}\n${c.state} | ${c.shown}`, points: 2,
    duringLook: () => {}, afterRecord: () => {}, onOpen: null as ((scope: string) => void) | null, picture: 'data:image/png;base64,AA' as string | null, lookAnswer: null as PageLooked | null, failWrite: null as string | null,
  }
  const entry = (action: string, changes: LedgerEntry['changes'], more: Partial<LedgerEntry> = {}) => {
    w.record.version++
    for (const ch of changes) w.record.fields[ch.field] = ch.after
    w.entries.push({ recordId: 'r1', version: w.record.version, action, fromState: 'open', toState: null, actorId: 'u1', actorKind: 'human', actorSource: null, at: new Date(w.clock).toISOString(), note: '', changes, attachments: [], decision: null, isDecision: false, typeVersion: 1, reversesVersion: null, proposedBy: null, conversationId: null, ...more })
  }
  const seen = createSeenOnSite({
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
            if (path.endsWith('/history')) return { entries: structuredClone(w.entries) }
            if (method === 'GET') { const record = structuredClone(w.record); w.afterRecord(); return { record, links: [] } }
            const b = body as { expectedVersion: number; args: Record<string, string>; note: string }
            if (w.failWrite) throw Object.assign(new Error('x'), { code: w.failWrite })
            if (b.expectedVersion !== w.record.version) throw Object.assign(new Error('x'), { code: 'VERSION_CONFLICT' })
            entry('looked', Object.entries(b.args).map(([field, after]) => ({ field, before: (w.record.fields[field] ?? null) as string | null, after })), { actorKind: 'ai', note: b.note })
            return {}
          },
        }
      },
    },
    look: async ask => {
      w.looks.push(ask)
      w.duringLook()
      if (w.lookAnswer) return w.lookAnswer
      const page = pointPage({ lines: w.page.split('\n').map(l => ({ row: false, places: l.split(' | ') })), truncated: false })
      return { kind: 'read', value: ask.read(JSON.stringify({ answers: [{ item: 1, line: w.points, words: page.lines[w.points - 1].text }] }), page)!, picture: w.picture }
    },
  })
  const look = (person = true, signal?: AbortSignal) => seen.look({ companyId: 'co', recordId: 'r1', field: c.field, person, ...(signal ? { signal } : {}) })
  const confirmed = async () => { const r = await look(); assert.equal(r.kind, 'to-confirm'); assert.ok(r.kind === 'to-confirm'); return seen.keep('co', r.id) }
  return { w, seen, look, confirmed, entry }
}
const state = (w: ReturnType<typeof world>['w']) => w.record.fields[w.c.field]

for (const name of NAMES) {
  test(`${name}: the first time a person sees the place and presses; after that it is kept with no press, with where and when it was read`, async () => {
    const { w, seen, look } = world(name)
    const first = await look()
    assert.ok(first.kind === 'to-confirm')
    assert.deepEqual([first.number, first.value, first.valueLabel, first.site, first.picture], [w.c.key, w.c.value, w.c.shown, SITE, 'data:image/png;base64,AA'])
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
    assert.deepEqual(await look(), { kind: 'not-looked', why: 'need-login' })
    assert.equal(w.record.version, before)
  })
}

test('with nobody there, a thing no person has confirmed is not even looked at', async () => {
  const { w, look } = world('request')
  assert.deepEqual(await look(false), { kind: 'unsure', why: 'not-confirmed', line: null })
  assert.equal(w.looks.length, 0)
})

test('another number, another page or an entry taken back asks the person again; another change of the record does not', async () => {
  for (const [what, change, again] of [
    ['number', [{ field: 'no', before: 'R-2041', after: 'R-2042' }], true],
    ['page', [{ field: 'url', before: '', after: `https://${SITE}/other` }], true],
    ['title', [{ field: 'title', before: 'a', after: 'b' }], false],
  ] as const) {
    const { look, confirmed, entry } = world('request')
    await confirmed()
    entry('renumber', change.map(c => ({ ...c })))
    const r = await look(false)
    assert.equal(r.kind === 'unsure' && r.why === 'not-confirmed', again, what)
  }
  const { w, look, confirmed, entry } = world('request')
  await confirmed()
  entry('undo', [], { reversesVersion: w.record.version })
  assert.deepEqual(await look(false), { kind: 'unsure', why: 'not-confirmed', line: null })
})

test('only the app\'s own line in an AI\'s entry counts as confirmed: a person\'s words that look like it do not', async () => {
  const { w, confirmed } = world('request')
  await confirmed()
  const seen = w.def.fields.site_state.seenOnSite!
  const ok = (e: Partial<LedgerEntry>) => confirmedBefore([{ ...w.entries[0], ...e }], seen, '申請の状態', SITE)
  assert.deepEqual([ok({}), ok({ actorKind: 'human' }), ok({ note: '' }), ok({ action: 'renumber' })], [true, false, false, false])
  assert.equal(confirmedBefore(w.entries, seen, '申請の状態', 'other.example.jp'), false)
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

test('a number changed while the record is read is never taken for the one confirmed before', async () => {
  const { w, look, confirmed, entry } = world('request')
  await confirmed()
  const kept = w.entries.length
  w.afterRecord = () => { w.afterRecord = () => {}; entry('renumber', [{ field: 'no', before: 'R-2041', after: 'R-2042' }]) }
  assert.deepEqual(await look(false), { kind: 'unsure', why: 'not-confirmed', line: null })
  assert.equal(w.entries.length, kept + 1)
  // The other order of the same two reads would take the new number with the old history.
  const reads = w.calls.filter(c => c.startsWith('GET /item/'))
  assert.ok(reads.at(-2)!.endsWith('/r1') && reads.at(-1)!.endsWith('/history'), reads.join())
})

test('the first time is never confirmed without the picture of the place; later looks need none', async () => {
  const { w, look, confirmed } = world('request')
  w.picture = null
  const r = await look()
  assert.ok(r.kind === 'unsure' && r.why === 'no-picture')
  w.picture = 'data:image/png;base64,AA'
  await confirmed()
  w.picture = null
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

  const b = world('request')
  const cancel = new AbortController()
  const first = await b.look(true, cancel.signal)
  assert.ok(first.kind === 'to-confirm')
  cancel.abort()
  assert.deepEqual(await b.seen.keep('co', first.id), { kind: 'not-kept', why: 'gone' })
  assert.equal(state(b.w), undefined)
})
