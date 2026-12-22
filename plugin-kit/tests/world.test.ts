/**
 * The sample company against the record engine's own rules (server/src/services/record-engine/act.ts,
 * services/records.ts, services/approvals.ts): the cases the bridge contract test cannot see, because both of its
 * sides read this world. Each expectation is the engine's answer, written down here.
 */
import { strict as assert } from 'node:assert'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { loadPlugin } from '../src/load'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { sampleDataProblems, typesWithCore } from '../src/sample-data'
import { createWorld, type Actor } from '../src/world'

const fresh = () => loadPlugin(SAMPLE_DIR, SAMPLE_DATA).world
const screen: Actor = { kind: 'human', via: { plugin: 'sample-corporate-sales', version: '0.1.0' } }
const code = (r: { ok: true } | { ok: false; body: { code?: string } }) => (r.ok ? 'ok' : r.body.code ?? 'no-code')

test('a choice argument outside its options is BAD_VALUE', async () => {
  const w = fresh()
  const r = await w.act(w.memberOf('u-tamura')!, screen, 'deal-000001', 'set_confidence', { expectedVersion: 1, args: { confidence: 'd' } })
  assert.equal(code(r), 'BAD_VALUE')
})

test('a correction that changes nothing writes no entry and keeps the version', async () => {
  const w = fresh()
  const r = await w.act(w.memberOf('u-tamura')!, screen, 'deal-000001', 'set_next', { expectedVersion: 1, args: { next_step: '見積もりを送る' } })
  assert.ok(r.ok)
  assert.equal((r.value as { entry: unknown }).entry, null)
  const again = await w.act(w.memberOf('u-tamura')!, screen, 'deal-000001', 'set_next', { expectedVersion: 1, args: { next_step: '電話する' } })
  assert.ok(again.ok)
})

test('a query of an unknown state, or ordered by a choice field, is refused', () => {
  const w = fresh()
  const m = w.memberOf('u-tamura')!
  assert.equal(w.query(m, { type: 'deal', state: ['archived'] }).ok, false)
  assert.equal(w.query(m, { type: 'deal', sort: { field: 'confidence' } }).ok, false)
  assert.equal(w.query(m, { type: 'deal', sort: { field: 'amount', order: 'desc' } }).ok, true)
})

test('linkedTo follows links both ways, two hops when asked, without the start', () => {
  const w = fresh()
  const m = w.memberOf('u-tamura')!
  const ids = (hops: number) => {
    const r = w.query(m, { type: 'deal', linkedTo: { id: 'deal-000001', hops } })
    return r.ok ? r.value.records.map(x => x.id).sort() : 'refused'
  }
  assert.deepEqual(ids(1), [])
  assert.deepEqual(ids(2), ['deal-000003'])
})

test('asking the same approval twice answers the first request, pending', async () => {
  const w = fresh()
  const m = w.memberOf('u-tamura')!
  const input = { expectedVersion: 1, fields: { amount: 1 } }
  const a = await w.requestApproval(m, screen, 'sample-corporate-sales', 'deal-000001', 'update_deal', input)
  const b = await w.requestApproval(m, screen, 'sample-corporate-sales', 'deal-000001', 'update_deal', input)
  assert.ok(a.ok && b.ok)
  const first = a.value as { approval: { id: string; state: string } }
  const second = b.value as { approval: { id: string }; existing: boolean }
  assert.equal(first.approval.state, 'pending')
  assert.equal(second.approval.id, first.approval.id)
  assert.equal(second.existing, true)
})

test('a field marked `on_create: refuse` is never given when a record is made, empty included; without the mark it is', () => {
  const { check, data, world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  const manifest = check.manifest!
  const deal = world.types.get('deal')!
  const marked = createWorld({ manifest, data, types: new Map([...world.types, ['deal', { ...deal, fields: { ...deal.fields, confidence: { ...deal.fields.confidence, onCreate: 'refuse' as const } } }]]) })
  const make = (w: typeof world, fields: Record<string, unknown>) => code(w.create(w.memberOf('u-tamura')!, screen, { type: 'deal', title: '新しい案件', fields }, { id: `deal-new-${Object.keys(fields).length}` }))
  assert.equal(make(world, { confidence: 'a' }), 'ok')
  for (const confidence of ['a', null]) assert.equal(make(marked, { confidence }), 'FIELD_NOT_ON_CREATE')
  assert.equal(make(marked, {}), 'ok')
})

test('movedDaysAgo の記録は、見本を開いた時からその日数だけ前に動き、一覧では新しい順に並ぶ', () => {
  const { check, data } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  const records = data.records.map(r => (r.id === 'deal-000001' ? { ...r, movedDaysAgo: 30 } : r.id === 'deal-000002' ? { ...r, movedDaysAgo: 3 } : r))
  const w = createWorld({ manifest: check.manifest!, types: typesWithCore(check.types), data: { ...data, records }, now: () => '2027-01-31T00:00:00.000Z' })
  const r = w.query(w.memberOf('u-tamura')!, { type: 'deal' })
  assert.ok(r.ok)
  assert.deepEqual(r.value.records.map(x => [x.id, x.updatedAt.slice(0, 10)]), [['deal-000003', '2027-01-31'], ['deal-000002', '2027-01-28'], ['deal-000001', '2027-01-01']])
})

test('下見の会社の「いま」は開いた時の時刻（決まった日付ではない）', () => {
  const w = fresh()
  const r = w.query(w.memberOf('u-tamura')!, { type: 'deal' })
  assert.ok(r.ok)
  assert.ok(Math.abs(Date.now() - Date.parse(r.value.records[0].updatedAt)) < 60_000)
})

test('movedDaysAgo が日数でなければ、見本データの直すところになる', () => {
  const { check, data } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  const problems = (movedDaysAgo: unknown) => sampleDataProblems({ ...data, records: [{ ...data.records[0], movedDaysAgo: movedDaysAgo as number }] }, check.manifest!, typesWithCore(check.types)).filter(p => p.includes('movedDaysAgo'))
  assert.equal(problems(0).length, 0)
  for (const bad of [-1, 1.5, '30', 1e9]) assert.equal(problems(bad).length, 1, String(bad))
})

test('create_who と unique は、サーバーと同じに断る（作れる人・AI・同じ物は1つだけ）', async () => {
  const { check, data, world } = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  const deal = world.types.get('deal')!
  const w = createWorld({
    manifest: check.manifest!, data,
    types: new Map([...world.types, ['deal', { ...deal, createWho: ['role:sales_manager', 'ai'], unique: { one_purpose: { fields: ['purpose', 'next_step'], say: '同じ目的と次の一歩の案件は、もうあります' } } }]]),
  })
  const ai: Actor = { kind: 'ai' }
  let n = 0
  const make = (who: string, actor: Actor, fields: Record<string, unknown>) => w.create(w.memberOf(who)!, actor, { type: 'deal', title: '新しい案件', fields }, { id: `deal-new-${++n}` })
  assert.equal(code(make('u-tamura', screen, {})), 'CREATE_NOT_ALLOWED')
  assert.equal(code(make('u-tamura', ai, {})), 'CREATE_NOT_ALLOWED')
  assert.equal(code(make('u-ogawa', ai, {})), 'ok')
  assert.equal(code(make('u-ogawa', screen, { purpose: '受発注の手作業を減らす', next_step: '見積もりを送る' })), 'DUPLICATE_RECORD')
  assert.equal(code(make('u-ogawa', screen, { purpose: '受発注の手作業を減らす', next_step: '電話する' })), 'ok')
  // A change into another's values too; a change of the record's own other fields is not.
  const r = await w.act(w.memberOf('u-tamura')!, screen, 'deal-000001', 'set_next', { expectedVersion: 1, args: { next_step: '電話する' } })
  assert.equal(code(r), 'DUPLICATE_RECORD')
  assert.deepEqual((r as { body: Record<string, unknown> }).body.fields, ['purpose', 'next_step'])
  assert.equal(code(await w.act(w.memberOf('u-tamura')!, screen, 'deal-000001', 'set_confidence', { expectedVersion: 1, args: { confidence: 'a' } })), 'ok')
})

test('記録を作るつなぎ先の操作も、その型の create_who で断る（操作は、見本のつなぎ先の宣言と合わせて読む）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-world-'))
  try {
    cpSync(dirname(SAMPLE_DIR), root, { recursive: true })
    const dir = join(root, basename(SAMPLE_DIR))
    const edit = (file: string, from: string, to: string) => {
      const text = readFileSync(join(dir, file), 'utf8')
      assert.ok(text.includes(from), file)
      writeFileSync(join(dir, file), text.replace(from, to))
    }
    edit('plugin.yaml', 'operations:\n', 'operations:\n  create_deal:\n    who: [viewer, role:sales_manager]\n')
    edit('types/deal.md', 'storage: server\n', 'storage: server\ncreate_who: [role:sales_manager]\n')
    const w = loadPlugin(dir, join(root, basename(SAMPLE_DATA))).world
    assert.equal(w.manifest.operations.create_deal?.kind, 'create', 'つなぎ先の宣言の操作が世界に入っている')
    const ask = (who: string) => w.requestApproval(w.memberOf(who)!, screen, 'sample-corporate-sales', null, 'create_deal', { fields: {} })
    assert.equal(code(await ask('u-tamura')), 'CREATE_NOT_ALLOWED')
    assert.equal(code(await ask('u-ogawa')), 'ok')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('見本のつなぎ先と使い方が合わなければ、操作なしで動かさずに、合わないことを言う（本体はその包みを入れない）', () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-world-'))
  try {
    cpSync(dirname(SAMPLE_DIR), root, { recursive: true })
    const yaml = join(root, basename(SAMPLE_DIR), 'plugin.yaml')
    writeFileSync(yaml, readFileSync(yaml, 'utf8').replace('operations:\n', 'operations:\n  no_such_op:\n    who: [viewer]\n'))
    assert.throws(() => loadPlugin(join(root, basename(SAMPLE_DIR)), join(root, basename(SAMPLE_DATA))), /使い方が合いません[\s\S]*no_such_op/)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
