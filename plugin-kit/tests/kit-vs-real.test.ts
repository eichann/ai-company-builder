/**
 * The kit's practice company against a real test company (src/real/: the core's own server, engine and database): the
 * same plugin, the same people and records, the same calls of a screen in the same order. Each call must answer the
 * same, and leave the record it names the same. What the practice company does not reproduce it says plainly
 * (`KIT_NOT_REPRODUCED`), and only for the calls listed so here: never an answer the real one would not give.
 *
 * (tests/server-contract.test.ts compares the door's gate only: both of its sides read the practice company.)
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { createFakeBridge, type FakeBridge } from '../src/fake-bridge'
import { loadPlugin } from '../src/load'
import { parseCase } from '../src/real/cases'
import { runCase } from '../src/real/run-cases'
import { startRealWorld, type RealWorld } from '../src/real/world'
import type { PluginBridgeOp } from '../src/contract'

const SAMPLE = join(import.meta.dirname, '..', 'sample-acb-only')
const NAME = 'sample-time-sheet@0.1.0'
const DATA = 'sample-time-sheet.sample.json'

let home: string
let real: RealWorld
let kit: FakeBridge
let kitWorld: ReturnType<typeof loadPlugin>['world']
/** A record's version on each side when the comparison starts: 1 on both, but for a real one moved on to its state in the sample. */
const start = { kit: new Map<string, number>(), real: new Map<string, number>() }

/** The time-sheet sample with one more value of each kind and an action that links, so every rule has a call. */
function plugin(): { dir: string; data: string } {
  const dir = join(home, NAME)
  cpSync(join(SAMPLE, NAME), dir, { recursive: true })
  const edit = (file: string, changes: Array<[string, string]>) => {
    let text = readFileSync(join(dir, file), 'utf8')
    for (const [from, to] of changes) { assert.ok(text.includes(from), `${file}: ${from}`); text = text.replace(from, to) }
    writeFileSync(join(dir, file), text)
  }
  edit('plugin.yaml', [['  bridge: 1\n', '  bridge: 4\n'], ['\nui:\n', `
hands:
  bridge:
    job: {}
    work_entry: { create: { fields: [member, hours, work_date, memo, kind_of], links: [job], place: company } }

ui:
`]])
  edit('types/work_entry.md', [
    ['  work_date: {', '  memo:      { label: メモ, kind: text, source: server }\n  detail:    { label: くわしく, kind: long_text, source: server }\n  checked_by: { label: 確かめた人, kind: person, source: server, on_create: refuse }\n  kind_of:   { label: 種類, kind: choice, options: [making, meeting], source: server }\n  started:   { label: 始めた時刻, kind: datetime, source: server }\n  work_date: {'],
    ['actions:\n', `rules:
  meeting_said: { when: { kind_of: meeting }, need: { memo: { filled: true }, started: { filled: true } }, say: 打ち合わせは、メモと始めた時刻を入れてください }
actions:
  set_kind:  { label: 種類, from: [recorded], who: [member], args: { kind_of: choice, memo: text }, optional: [memo], via: [screen, plugin] }
  fix_all:   { label: 直す, from: [recorded], who: [member], args: { memo: text, detail: long_text, kind_of: choice, started: datetime, work_date: date }, via: [screen, plugin] }
  fix_some:  { label: 一部だけ直す, from: [recorded], who: [member], args: { memo: text, work_date: date }, optional: [memo, work_date], via: [screen, plugin] }
  hand_over: { label: 渡す, from: [recorded], who: [member], args: { member: person }, via: [screen, plugin] }
  rename:    { label: 件名を直す, from: [recorded], who: [member], args: { title: text }, via: [screen, plugin] }
  move_job:  { label: 案件を移す, from: [recorded], who: [member], links: [job], via: [screen, plugin] }
`],
  ])
  const data = join(home, DATA)
  cpSync(join(SAMPLE, DATA), data)
  return { dir, data }
}

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'acb-kit-vs-real-'))
  const p = plugin()
  const loaded = loadPlugin(p.dir, p.data)
  kitWorld = loaded.world
  kit = createFakeBridge(kitWorld)
  real = await startRealWorld({ pluginDir: p.dir, fixturePath: p.data })
  for (const r of loaded.data.records) {
    start.kit.set(r.id, versionIn(await kitCall('u-aoyama', 'records.get', { recordId: r.id })))
    start.real.set(r.id, versionIn(await realCall('u-aoyama', 'records.get', { recordId: r.id })))
  }
}, { timeout: 180_000 })
after(async () => { await real?.close(); rmSync(home, { recursive: true, force: true }) })

interface Answer { status: number; value: unknown; code: string | null; error: string | null; unmet?: unknown }
const versionIn = (a: Answer): number => {
  assert.equal(a.status, 200, JSON.stringify(a))
  return (a.value as { record: { version: number } }).record.version
}
const STATUS: Record<string, number> = { 'bad-request': 400, forbidden: 403, 'not-found': 404, conflict: 409 }

async function kitCall(as: string, op: PluginBridgeOp, args: Record<string, unknown>): Promise<Answer> {
  kit.viewAs(as)
  const r = await kit.call(op, args)
  return r.ok ? { status: r.value.status, value: r.value.value, code: null, error: null }
    : { status: STATUS[r.kind], value: null, code: r.body.code ?? null, error: r.body.error, unmet: (r.body as { unmet?: unknown }).unmet }
}
async function realCall(as: string, op: PluginBridgeOp, args: Record<string, unknown>): Promise<Answer> {
  const r = await real.as(as)('POST', `/api/companies/${real.companyId}/plugin-bridge`, { pluginId: real.pluginId, version: '0.1.0', op, args: toReal(args) })
  return r.status < 300 ? { status: r.status, value: fromReal(r.data), code: null, error: null } : { status: r.status, value: null, code: r.body?.code ?? null, error: r.body?.error ?? null, unmet: r.body?.unmet }
}

const swap = (v: unknown, table: Record<string, string>): unknown => typeof v === 'string' ? table[v] ?? v
  : Array.isArray(v) ? v.map(x => swap(x, table))
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x, table)])) : v
const flip = (t: Record<string, string>) => Object.fromEntries(Object.entries(t).map(([a, b]) => [b, a]))
const toReal = (v: unknown) => swap(v, { ...real.recordIds, ...real.userIds })
const fromReal = (v: unknown) => swap(v, { ...flip(real.recordIds), ...flip(real.userIds) })

/** An answer without what differs by nature: when it happened, how far from its start a record is instead of its version, the order of links. */
function comparable(v: unknown, side: 'kit' | 'real'): unknown {
  if (Array.isArray(v)) return v.map(x => comparable(x, side))
  if (!v || typeof v !== 'object') return v
  const o = v as Record<string, unknown>
  const from = start[side].get(String(o.recordId ?? o.id)) ?? 0
  return Object.fromEntries(Object.entries(o).filter(([k]) => k !== 'updatedAt' && k !== 'at').map(([k, x]) => [k,
    k === 'version' && typeof x === 'number' ? x - from
      : k === 'links' && Array.isArray(x) ? (comparable(x, side) as Array<{ name: string; record: { id: string } }>).sort((a, b) => (`${a.name} ${a.record.id}` < `${b.name} ${b.record.id}` ? -1 : 1))
        : comparable(x, side)]))
}

/** One call on both: `seen` = how many versions past the start the screen saw the record at. */
/**
 * A list asked in no order: the latest changed first on both, but the sample does not say in which order its records
 * were made — compared as a set (the order after a change is checked apart).
 */
const inNoOrder = (v: unknown) => (v && typeof v === 'object' && 'records' in v
  ? { ...v, records: [...(v as { records: Array<{ id: string }> }).records].sort((a, b) => (a.id < b.id ? -1 : 1)) } : v)

async function both(as: string, op: PluginBridgeOp, args: Record<string, unknown>, seen?: number) {
  const id = args.recordId as string | undefined
  const with_ = (side: 'kit' | 'real') => (seen === undefined ? args : { ...args, expectedVersion: start[side].get(id!)! + seen })
  const a = { kit: await kitCall(as, op, with_('kit')), real: await realCall(as, op, with_('real')) }
  return { kit: { ...a.kit, value: comparable(a.kit.value, 'kit') }, real: { ...a.real, value: comparable(a.real.value, 'real') } }
}
const recordOf = async (id: string) => both('u-aoyama', 'records.get', { recordId: id })

const W1 = 'work_entry-000001'
const act = (action: string, rest: Record<string, unknown> = {}) => ({ recordId: W1, action, ...rest })
const all = { memo: 'ひとこと', detail: '長い説明', kind_of: 'making', started: '2026-12-01T09:00:00+09:00', work_date: '2026-12-01' }

test('見本の記録は、どちらも版 1 から始まる（状態を進めて作る記録を除く）', () => {
  for (const id of [W1, 'work_entry-000003']) assert.deepEqual([start.kit.get(id), start.real.get(id)], [1, 1])
})

/** Reads, as a screen asks them: right ones and each way the query's own rules refuse. */
const READS: Array<Record<string, unknown>> = [
  { type: 'work_entry' }, { type: 'work_entry', countOnly: true }, { type: 'work_entry', limit: 2, offset: 1, sort: { field: 'hours' } },
  { type: 'work_entry', limit: 0 }, { type: 'work_entry', limit: 201 }, { type: 'work_entry', offset: 10_001 }, { type: 'work_entry', offset: -1 },
  { type: 'work_entry', state: ['recorded'] }, { type: 'work_entry', state: [] }, { type: 'work_entry', state: ['nope'] }, { type: 'work_entry', state: 'recorded' },
  { type: 'work_entry', text: '画面' }, { type: 'work_entry', text: ' 画面 ' }, { type: 'work_entry', text: '' }, { type: 'work_entry', text: 'あ'.repeat(100) }, { type: 'work_entry', text: 'あ'.repeat(101) }, { type: 'work_entry', text: 5 },
  { type: 'work_entry', fields: { hours: { gte: 3 } } }, { type: 'work_entry', fields: { hours: { gte: 3, lt: 4, more: 1 } } }, { type: 'work_entry', fields: { member: { in: ['u-aoyama', 'u-kitano'] } } },
  { type: 'work_entry', fields: { member: { in: [] } } }, { type: 'work_entry', fields: { member: ['u-aoyama'] } }, { type: 'work_entry', fields: { memo: 'x'.repeat(201) } }, { type: 'work_entry', fields: { title: 'x' } },
  { type: 'work_entry', fields: { memo: null } }, { type: 'work_entry', fields: { hours: { gte: '3' } } }, { type: 'work_entry', fields: { work_date: { gte: '2026-12-01', lt: '2026-12-05' } } }, { type: 'work_entry', fields: { work_date: { lt: 5 } } },
  { type: 'work_entry', sort: { field: 'member' } }, { type: 'work_entry', sort: { field: 'hours', order: 'up' } }, { type: 'work_entry', sort: { field: 'hours', order: 'desc' } }, { type: 'work_entry', sort: { field: 'work_date' } },
  { type: 'work_entry', link: { name: 'job', id: 'job-000001' } }, { type: 'work_entry', link: { name: 'job' } }, { type: 'work_entry', link: { name: 'nope', id: 'job-000001' } },
  { type: 'work_entry', linkedTo: { id: 'job-000001' } }, { type: 'job', linkedTo: { id: W1 } }, { type: 'work_entry', link: { name: 'job', id: 'job-999999' } }, { type: 'job', linkedTo: { id: 'job-999999' } },
]

test('一覧の読み方：下見と本物で、答えも断りも同じ', async () => {
  const differ: string[] = []
  for (const args of READS) {
    const r = await both('u-aoyama', 'records.query', args)
    if (!('sort' in args)) for (const side of [r.kit, r.real]) side.value = inNoOrder(side.value)
    try { assert.deepEqual(r.kit, r.real) } catch (e) { differ.push(`${JSON.stringify(args).slice(0, 120)}\n${(e as Error).message.slice(0, 700)}`) }
  }
  assert.equal(differ.length, 0, `${differ.length} differ:\n${differ.join('\n\n')}`)
})

/** Actions in order (they change the record): who, the call, how many versions past the start the screen saw. */
const ACTS: Array<[string, Record<string, unknown>, number]> = [
  // A rule of the type: what is missing is said the same, all at once.
  ['u-aoyama', act('set_kind', { args: { kind_of: 'meeting' } }), 0],
  ['u-aoyama', act('set_kind', { args: { kind_of: 'meeting', memo: 'ひとこと' } }), 0],
  ['u-aoyama', act('fix_hours', { args: { hours: 'x' } }), 0],
  ['u-aoyama', act('fix_hours', { args: {} }), 0],
  ['u-aoyama', act('fix_hours', { args: { hours: 5, more: 1 } }), 0],
  ['u-aoyama', act('fix_hours', { args: [] }), 0],
  ['u-kitano', act('fix_hours', { args: { hours: 5 } }), 0],
  ['u-aoyama', act('fix_hours', { args: { hours: 5 }, note: 'あ'.repeat(2001) }), 0],
  ['u-aoyama', act('fix_hours', { args: { hours: 5 }, note: '聞き直した' }), 0],
  ['u-aoyama', act('fix_hours', { args: { hours: 6 } }), 0],
  ['u-aoyama', act('fix_hours', { args: { hours: 5 } }), 1],
  ['u-aoyama', act('fix_all', { args: { ...all, memo: 'x'.repeat(501) } }), 1],
  ['u-aoyama', act('fix_all', { args: { ...all, detail: 'x'.repeat(5001) } }), 1],
  ['u-aoyama', act('fix_all', { args: { ...all, kind_of: 'other' } }), 1],
  ['u-aoyama', act('fix_all', { args: { ...all, started: 'いつか' } }), 1],
  ['u-aoyama', act('fix_all', { args: { ...all, work_date: '2026-02-31' } }), 1],
  ['u-aoyama', act('fix_all', { args: all }), 1],
  ['u-aoyama', act('hand_over', { args: { member: 'u-nobody' } }), 2],
  ['u-aoyama', act('rename', { args: { title: ' ' } }), 2],
  ['u-aoyama', act('rename', { args: { title: '配車係への聞き直し' } }), 2],
  ['u-aoyama', act('fix_hours', { args: { hours: 7 }, links: { job: 'job-000002' } }), 3],
  // Arguments that may be left out: what is not given stays; none at all, or `null`, is refused.
  ['u-aoyama', act('fix_some', { args: {} }), 3],
  ['u-aoyama', act('fix_some', { args: { memo: null } }), 3],
  ['u-aoyama', act('fix_some', { args: { memo: '一部だけ' } }), 3],
  ['u-aoyama', act('fix_some', { args: { memo: '一部だけ' } }), 4],
]

test('記録の操作：下見と本物で、答えも、操作の後の記録も同じ', async () => {
  const differ: string[] = []
  const refusedByRule: string[] = []
  for (const [as, args, seen] of ACTS) {
    const r = await both(as, 'records.act', args, seen)
    if (r.real.unmet) refusedByRule.push(...(r.real.unmet as Array<{ missing: Array<{ field: string; here: boolean }> }>).flatMap(u => u.missing.map(m => `${m.field}:${m.here}`)))
    const now = await recordOf(W1)
    try { assert.deepEqual(r.kit, r.real); assert.deepEqual(now.kit, now.real) } catch (e) { differ.push(`${JSON.stringify(args).slice(0, 120)}\n${(e as Error).message.slice(0, 900)}`) }
  }
  assert.equal(differ.length, 0, `${differ.length} differ:\n${differ.join('\n\n')}`)
  assert.deepEqual(refusedByRule, ['memo:true', 'started:false', 'started:false'])
  // The record just changed comes first in a list asked in no order (this one is third by its id).
  const third = 'work_entry-000003'
  await both('u-kitano', 'records.act', { recordId: third, action: 'fix_hours', args: { hours: 8 } }, 0)
  const list = await both('u-aoyama', 'records.query', { type: 'work_entry', limit: 1 })
  assert.deepEqual(list.kit, list.real)
  assert.equal((list.kit.value as { records: Array<{ id: string }> }).records[0].id, third)
})

test('記録の経緯（records.trail）：下見と本物で、画面の操作のあとの前 → 後・だれ・理由が同じ', async () => {
  // The practice company keeps no past of the sample (the real one made its records through the engine): the changes
  // made by the calls above only, newest first, each side counted from its start.
  const since = (v: unknown, side: 'kit' | 'real') => {
    const o = v as { entries: Array<{ version: number }>; more: boolean }
    const from = start[side].get(W1)!
    return { ...o, entries: o.entries.filter(e => e.version > from).map(e => ({ ...e, version: e.version - from })) }
  }
  const r = await both('u-aoyama', 'records.trail', { recordId: W1 })
  assert.equal(r.real.status, 200, JSON.stringify(r.real))
  const kitSide = since(r.kit.value, 'kit')
  const realSide = since(r.real.value, 'real')
  assert.ok(kitSide.entries.length >= 2, JSON.stringify(kitSide))
  assert.deepEqual(kitSide.entries, realSide.entries)
  // An id that is none, and an argument the op does not take: the same refusal on both.
  for (const args of [{ recordId: 'work_entry-999999' }, { recordId: W1, more: 1 }]) {
    const x = await both('u-aoyama', 'records.trail', args)
    assert.deepEqual(x.kit, x.real, JSON.stringify(args))
  }
})

/** Creates in order: `requestId` again is the same record. */
const entry = (rest: Record<string, unknown> = {}) => ({ type: 'work_entry', title: '打ち合わせ', requestId: 'req-kvr-00001', links: { job: 'job-000001' }, ...rest })
const CREATES: Array<Record<string, unknown>> = [
  entry({ fields: { kind_of: 'meeting', memo: 'ひとこと' } }),
  entry({ title: '  ' }), entry({ fields: { hours: '3' } }), entry({ fields: { member: 'u-nobody' } }), entry({ fields: { work_date: '2026-02-31' } }), entry({ fields: { memo: 'x'.repeat(501) } }),
  entry({ fields: { detail: 'x' } }), entry({ fields: { checked_by: 'u-aoyama' } }), entry({ links: { job: 'job-999999' } }), entry({ folder: '営業部' }),
  entry({ fields: { member: 'u-aoyama', hours: 1, memo: null } }), entry({ fields: { member: 'u-aoyama', hours: 2 } }),
]

test('記録を作る：下見と本物で、答えも断りも同じ', async () => {
  const differ: string[] = []
  // The made record's id is each side's own: the first it made, and the same one when asked again.
  const first: Partial<Record<'kit' | 'real', string>> = {}
  const madeAs = (v: unknown, side: 'kit' | 'real') => {
    const o = v as { record: { id: string } } | null
    return o ? { ...o, record: { ...o.record, id: (first[side] ??= o.record.id) === o.record.id ? 'the first made' : 'another' } } : v
  }
  for (const args of CREATES) {
    const r = await both('u-aoyama', 'records.create', args)
    if (r.real.unmet) assert.deepEqual((r.real.unmet as Array<{ missing: Array<{ field: string; here: boolean }> }>)[0].missing.map(m => [m.field, m.here]), [['started', false]], 'the screen may not give it')
    try { assert.deepEqual({ ...r.kit, value: madeAs(r.kit.value, 'kit') }, { ...r.real, value: madeAs(r.real.value, 'real') }) } catch (e) { differ.push(`${JSON.stringify(args).slice(0, 140)}\n${(e as Error).message.slice(0, 900)}`) }
  }
  assert.equal(differ.length, 0, `${differ.length} differ:\n${differ.join('\n\n')}`)
})

test('下見が再現できない操作は、違う答えを返さずにそう断る（本物では動く）', async () => {
  const before = await recordOf(W1)
  const r = await both('u-aoyama', 'records.act', act('move_job', { links: { job: 'job-000002' } }), (before.kit.value as { record: { version: number } }).record.version)
  assert.equal(r.real.status, 200, JSON.stringify(r.real))
  assert.equal(r.kit.code, 'KIT_NOT_REPRODUCED')
  assert.match(r.kit.error ?? '', /下見では.*テスト会社/)
  // Nothing changed in the practice company.
  assert.deepEqual((await recordOf(W1)).kit, before.kit)
})

test('受け入れのケースの中で作った記録は、save の名前で、動かす・読む・画面の引数に使える', async () => {
  const kase = (steps: string) => {
    const c = parseCase('made.yaml', `name: 作った記録を使う\nkind: example\nsteps:\n${steps}`)
    if (!c.ok) throw new Error(c.problems.join('\n'))
    return runCase(real, c.value, '0.1.0')
  }
  const create = '  - { as: u-aoyama, screen: { op: records.create, args: { type: work_entry, title: ケースの行, requestId: kit-case-made-0001, fields: { member: "{user:u-aoyama}", hours: 2 }, links: { job: "{record:job-000001}" } } }, save: 作った行 }\n'
  const good = await kase(`${create}  - { as: u-aoyama, act: fix_hours, record: 作った行, args: { hours: 4 }, expect: { status: 200, state: recorded } }
  - { as: u-aoyama, read: 作った行, expect: { status: 200 } }
  - { as: u-aoyama, screen: { op: records.get, args: { recordId: "{record:作った行}" } }, expect: { status: 200, state: recorded } }
`)
  assert.deepEqual([good.pass, good.failure ?? null], [true, null])
  // The row was made without a date: null, since its type has that field; a misspelt one is no empty field.
  const blank = (field: string) => kase(`${create.replace('made-0001', `made-${field}`)}  - { as: u-aoyama, read: 作った行, expect: { fields: { hours: 2, member: u-aoyama, ${field}: null } } }\n`)
  assert.deepEqual((await blank('work_date')).failure ?? null, null)
  assert.equal((await blank('work_dat')).failure?.step, 2)
  // A name that holds an approval or nothing is not a record.
  const wrong = await kase('  - { as: u-aoyama, list: job, save: 一覧 }\n')
  assert.match(JSON.stringify(wrong.failure), /記録も返ってきませんでした/)
})

/** The sales sample (an outside service) with a rule on its deal, and a screen that writes and asks. */
function salesPlugin(): { dir: string; data: string } {
  const dir = join(home, 'sales')
  cpSync(join(import.meta.dirname, '..', 'sample'), dir, { recursive: true, filter: from => !from.includes('.acb-kit') })
  const edit = (file: string, from: string, to: string) => {
    const text = readFileSync(join(dir, file), 'utf8')
    assert.equal(text.includes(from), true, `${file}: ${from}`)
    writeFileSync(join(dir, file), text.replace(from, to))
  }
  edit('sample-corporate-sales@0.1.0/plugin.yaml', '  bridge: 3\n', '  bridge: 4\n')
  edit('sample-corporate-sales@0.1.0/types/deal.md', 'actions:\n', 'rules:\n  sure_has_day: { when: { confidence: a }, need: { close_date: { filled: true } }, say: 確度が高い案件は、受注予定日を入れてください }\n  big_ok: { when: { amount: { gte: 2000000 } }, ok_by: role:sales_manager, say: 200万円以上は、営業の責任者の OK が要ります }\nactions:\n')
  return { dir: join(dir, 'sample-corporate-sales@0.1.0'), data: join(dir, 'sample-corporate-sales.sample.json') }
}

test('つなぎ先に書く画面：その場で直すと決まりで断られること、2人が同じ変更をお願いすると別のお願いになること、OK の要る変更もお願いは受け付けることが、下見と本物で同じ', { timeout: 180_000 }, async () => {
  const acbOnly = { kit, real }
  const p = salesPlugin()
  const D1 = 'deal-000001'
  kit = createFakeBridge(loadPlugin(p.dir, p.data).world)
  real = await startRealWorld({ pluginDir: p.dir, fixturePath: p.data })
  try {
    start.kit.set(D1, versionIn(await kitCall('u-tamura', 'records.get', { recordId: D1 })))
    start.real.set(D1, versionIn(await realCall('u-tamura', 'records.get', { recordId: D1 })))
    const fieldsNow = async () => {
      const r = await both('u-tamura', 'records.get', { recordId: D1 })
      const of = (a: { value: unknown }) => (a.value as { record: { fields: Record<string, unknown> } }).record.fields
      return [of(r.kit).confidence, of(r.real).confidence]
    }
    const refused = await both('u-tamura', 'records.correct', { recordId: D1, operation: 'update_deal', fields: { confidence: 'a' } }, 0)
    assert.equal(refused.real.status, 409, JSON.stringify(refused.real))
    assert.deepEqual(refused.kit, refused.real)
    assert.deepEqual((refused.real.unmet as Array<{ missing: Array<{ field: string }> }>)[0].missing.map(m => m.field), ['close_date'])
    assert.deepEqual(await fieldsNow(), ['b', 'b'], 'nothing written')
    const written = await both('u-tamura', 'records.correct', { recordId: D1, operation: 'update_deal', fields: { confidence: 'c' } }, 0)
    assert.deepEqual([written.kit.status, written.real.status, ...await fieldsNow()], [200, 200, 'c', 'c'])

    // Asked again by the same person: their request; the same change asked by another person: a request of their own.
    const asked: unknown[] = []
    // The last one needs an OK by a rule (`ok_by`): asked for all the same, the OK is looked at when it is approved.
    for (const [as, amount] of [['u-tamura', 1_300_000], ['u-tamura', 1_300_000], ['u-ogawa', 1_300_000], ['u-tamura', 2_500_000]] as const) {
      const input = { fields: { amount } }
      const answers = [await kitCall(as, 'approvals.request', { recordId: D1, operation: 'update_deal', input: { ...input, expectedVersion: start.kit.get(D1)! + 1 } }), await realCall(as, 'approvals.request', { recordId: D1, operation: 'update_deal', input: { ...input, expectedVersion: start.real.get(D1)! + 1 } })]
      asked.push(answers.map(a => [a.status, (a.value as { existing?: boolean } | null)?.existing ?? a.error]))
    }
    assert.deepEqual(asked, [[[202, false], [202, false]], [[202, true], [202, true]], [[202, false], [202, false]], [[202, false], [202, false]]])
  } finally {
    await real.close()
    ;({ kit, real } = acbOnly)
  }
})
