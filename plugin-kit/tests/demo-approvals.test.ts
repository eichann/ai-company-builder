/**
 * 「承認のお願い」 in a demo (src/demo/approvals.ts): who gives the OK is the mapping's, never the script's; one OK writes
 * the change once, as the one who asked; nothing is written before it or over a value that moved. The two places a
 * request comes from — a slot of 「確かめて送る」 and the plugin's own screen — in two unlike works (fixtures/prepared-demos.ts).
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { askedFromScreen, createDemoApprovals, writeRules } from '../src/demo/approvals'
import { createPreparedSets } from '../src/demo/prepared'
import { withMapping } from '../src/demo/prepared-script'
import { readDemoScript } from '../src/demo/script'
import { loadPlugin } from '../src/load'
import { slotsOf } from '../src/slots'
import { createWorld } from '../src/world'
import { classDemo, salesApprovalDemo, type PreparedDemo } from './fixtures/prepared-demos'

const root = mkdtempSync(join(tmpdir(), 'acb-kit-approvals-'))
after(() => rmSync(root, { recursive: true, force: true }))
let n = 0
const place = () => join(root, String(++n))

/** The demo's page without its screen: the practice company with the mapping's rules, the sets and the cards. */
function played(d: PreparedDemo) {
  const loaded = loadPlugin(d.dir, d.data)
  const r = readDemoScript(d.script, loaded, slotsOf(loaded))
  assert.ok(r.ok, r.ok ? '' : r.problems.join('\n'))
  const plugin = withMapping(loaded)
  assert.ok(typeof plugin !== 'string')
  // The page's mapping carries no table of people (export.ts).
  const world = createWorld({ manifest: loaded.world.manifest, types: loaded.world.types, data: loaded.data, writeRules: writeRules({ ...plugin, mapping: { ...plugin.mapping, people: {} } }) })
  const at = { viewer: 'u-tamura' }
  const said: number[] = []
  const written = (record: string) => world.outsideWritesOf(record).map(w => w.fields)
  const say = () => { said.push(loaded.data.records.reduce((sum, x) => sum + written(x.id).length, 0)) }
  const sets = createPreparedSets({ world, now: () => '2026-12-27T01:00:00.000Z', viewer: () => at.viewer, from: 'demo@example.com', onPress: say })
  const cards = createDemoApprovals({ world, viewer: () => at.viewer, service: '見本のサービス', keepers: [askedFromScreen(world), sets.asks], onPress: say })
  const as = <T>(viewer: string, f: () => T): T => { const was = at.viewer; at.viewer = viewer; try { return f() } finally { at.viewer = was } }
  const ask = async (record: string, fields: Record<string, unknown>, by = 'u-tamura') => {
    const member = world.memberOf(by)!
    const got = world.get(member, record)
    assert.ok(got.ok)
    const asked = await world.requestApproval(member, { kind: 'human' }, world.manifest.id, record, 'update_deal', { expectedVersion: got.value.record.version, fields })
    return asked.ok ? 'asked' : String(asked.body.code)
  }
  const approve = async (viewer: string, id: string, hash: string, reason = '見積もりどおりです') => { at.viewer = viewer; const a = await cards.approve(id, hash, reason); at.viewer = 'u-tamura'; return a.ok ? a.approval.state : a.code }
  return { world, sets, cards, at, said, as, ask, approve, written, steps: r.script.steps }
}

test('a class asked for from its screen: the department manager alone sees and gives the OK, once, with a reason; nothing is written before', async () => {
  const p = played(classDemo(place()))
  const record = 'class_run-000001'
  await p.ask(record, { seats: 140 })
  assert.deepEqual([...p.cards.waitingFields(record)], ['seats'])
  // Who asked sees it waiting, cannot OK it, and has no row to decide; someone else sees nothing of it.
  const asked = p.cards.on(record)!
  assert.deepEqual([asked.viewerMayApprove, asked.viewerIsRequester, asked.approverRuleLabel, p.cards.rows()], [false, true, '部署の管理役', []])
  assert.equal(p.as('u-mori', () => p.cards.on(record)), null)
  assert.deepEqual(p.cards.whoMay(record), ['小川（営業の責任者）'])
  const card = p.as('u-ogawa', () => p.cards.on(record))!
  assert.deepEqual(card.changes.map(c => [c.label, c.beforeShown, c.afterShown]), [['定員', '120', '140']])
  assert.deepEqual(p.as('u-ogawa', () => p.cards.rows()).map(r => [r.kind, r.recordId]), [['approval', card.id]])
  assert.equal(await p.approve('u-tamura', card.id, card.hash), 'NOT_APPROVER')
  assert.deepEqual([p.as('u-mori', () => p.cards.of(card.id)), await p.approve('u-mori', card.id, card.hash)], [null, 'APPROVAL_NOT_FOUND'])
  // The practice company holds the same by itself, whoever calls it.
  const past = await p.world.approveRequest(card.id, 'u-tamura', 'はい')
  assert.equal(past.ok ? '' : past.body.code, 'NOT_APPROVER')
  assert.equal(await p.approve('u-ogawa', card.id, card.hash, ' '), 'REASON_REQUIRED')
  assert.equal(await p.approve('u-ogawa', card.id, `${card.hash}0`), 'CONTENT_CHANGED')
  assert.deepEqual([p.written(record), p.said], [[], []])
  // Pressed twice at once: written once, and told it is a demo before anything of it was done.
  p.at.viewer = 'u-ogawa'
  const both = await Promise.all([p.cards.approve(card.id, card.hash, 'はい'), p.cards.approve(card.id, card.hash, 'はい')])
  assert.deepEqual(both.map(a => (a.ok ? a.approval.state : a.code)), ['approved', 'NOT_PENDING'])
  assert.deepEqual([p.written(record), p.said], [[{ seats: 140 }], [0]])
  assert.deepEqual([p.cards.on(record)!.state, p.cards.on(record)!.outcome?.by, p.cards.rows(), [...p.cards.waitingFields(record)]], ['approved', 'u-ogawa', [], []])
  const again = await p.world.approveRequest(card.id, 'u-ogawa', 'はい')
  assert.equal(again.ok ? '' : again.body.code, 'NOT_PENDING')
  assert.equal(p.world.ledgerOf(record).at(-1)?.actorId, 'u-tamura')
  // The screen's own line of it says who decided, not who is still waited for.
  const [lineOnScreen] = p.world.approvalsOn(p.world.memberOf('u-tamura')!, p.world.manifest.id, ['update_deal'], record)
  assert.deepEqual([lineOnScreen.state, lineOnScreen.waitingFor, lineOnScreen.outcome?.by], ['approved', [], 'u-ogawa'])
})

test('a deal\'s amount prepared by the AI: the manager\'s OK writes it, and only then the mail that rests on it can go', async () => {
  const p = played(salesApprovalDemo(place()))
  const record = 'deal-000002'
  p.sets.open(0, p.steps[0].prepared!, 'u-tamura')
  assert.deepEqual(p.sets.of(record)!.slots.map(s => s.state), ['waiting', 'waiting'])
  assert.deepEqual([...p.cards.waitingFields(record)].sort(), ['amount', 'confidence', 'next_step'])
  const card = p.as('u-ogawa', () => p.cards.on(record))!
  assert.deepEqual([card.viewerMayApprove, card.requestedByAi, card.approverRuleLabel], [true, true, '営業の責任者'])
  assert.equal(await p.approve('u-ogawa', card.id, card.hash), 'approved')
  assert.deepEqual(p.written(record), [{ confidence: 'a', next_step: '見積もりを送る', amount: 350000 }])
  // The mail alone is left to press: one row of 決めること, on the record.
  assert.deepEqual(p.sets.rows().map(r => [r.kind, r.recordId, r.set?.count]), [['came_back', record, 1]])
  const now = p.sets.of(record)!
  assert.deepEqual(now.slots.map(s => s.state), ['sent', 'ready'])
  const sent = await p.sets.press(now.runId, { hash: now.hash, slots: now.slots.map(s => ({ slot: s.slot, hash: s.hash })) })
  assert.ok(sent.ok && sent.press.outcome === 'done')
  assert.equal(p.written(record).length, 1)
  assert.deepEqual(p.sets.rows(), [])
})

test('what the person themself checks by 「確かめて送る」 is not a second request of theirs; a value moved since is not written over', async () => {
  const d = salesApprovalDemo(place())
  d.change('demo/prepared.yaml', t => t.replace(', amount: 350000', '').replace(', ほかの人の OK を待っています', ''))
  const p = played(d)
  p.sets.open(0, p.steps[0].prepared!, 'u-tamura')
  assert.deepEqual([p.cards.on('deal-000002'), p.cards.whoMay('deal-000002'), p.cards.rows()], [null, [], []])
  const id = p.sets.of('deal-000002')!.slots[0].id!
  assert.equal(await p.approve('u-tamura', id, p.cards.of(id)!.hash), 'SET_FIRST')
  // The amount asked for, then changed by someone else before the OK.
  await p.ask('deal-000001', { amount: 900000 })
  const card = p.as('u-ogawa', () => p.cards.on('deal-000001'))!
  await p.ask('deal-000001', { amount: 800000 })
  const other = p.as('u-ogawa', () => p.cards.on('deal-000001'))!
  assert.notEqual(other.id, card.id)
  assert.equal(await p.approve('u-ogawa', other.id, other.hash), 'approved')
  assert.equal(await p.approve('u-ogawa', card.id, card.hash), 'APPROVAL_STALE')
  assert.deepEqual(p.written('deal-000001'), [{ amount: 800000 }])
})

test('the company\'s own rule decides: a mapping that lets the one who asked give the OK lets them', async () => {
  const d = salesApprovalDemo(place())
  d.change('sample-corporate-sales@0.1.0/mapping.yaml', t => t.replace('amount: role:sales_manager', 'amount: self'))
  const p = played(d)
  await p.ask('deal-000001', { amount: 900000 })
  const card = p.cards.on('deal-000001')!
  assert.deepEqual([card.viewerMayApprove, card.approverRuleLabel, card.approver, p.cards.rows().length], [true, '本人', 'u-tamura', 1])
  assert.equal(await p.approve('u-tamura', card.id, card.hash), 'approved')
})

test('what the mapping never writes, or writes without asking, has no request; two managers: the first is asked, as the server puts it', async () => {
  const d = classDemo(place())
  d.change('sample-corporate-sales@0.1.0/mapping.yaml', t => `${t}policy:\n  close_date: off\n`)
  d.change('sample-corporate-sales.sample.json', t => t.replace('"name": "森（営業）", "role": "member"', '"name": "森（営業）", "role": "member", "deptManager": true'))
  const p = played(d)
  assert.equal(await p.ask('class_run-000001', { close_date: '2027-01-15' }), 'FIELD_NOT_WRITABLE')
  assert.equal(await p.ask('class_run-000001', { next_step: '案内を送る' }), 'APPROVAL_NOT_NEEDED')
  assert.equal(await p.ask('class_run-000001', { seats: 140 }), 'asked')
  assert.deepEqual([p.cards.on('class_run-000001')!.approver, p.cards.whoMay('class_run-000001')], ['u-mori', ['森（営業）']])
  // The other manager may give it as well (the rule), though they are not the one asked.
  assert.equal(p.as('u-ogawa', () => p.cards.on('class_run-000001'))!.viewerMayApprove, true)
  assert.deepEqual(p.written('class_run-000001'), [])
})

test('an approver\'s step written wrongly, and `after` with nothing pressed, are refused in words', () => {
  const d = salesApprovalDemo(place())
  const said = (from: string, to: string) => {
    const before = readFileSync(d.script, 'utf8')
    assert.ok(before.includes(from), from)
    writeFileSync(d.script, before.replace(from, to))
    const loaded = loadPlugin(d.dir, d.data)
    const r = readDemoScript(d.script, loaded, slotsOf(loaded))
    writeFileSync(d.script, before)
    return r.ok ? '' : r.problems.join('\n')
  }
  assert.equal(said('責任者が', '責任者が'), '')
  assert.match(said('{ record: deal-000002, reason: 席の数と合っています }', '{ record: deal-999999, reason: a }'), /見本データにありません/)
  assert.match(said(', reason: 席の数と合っています', ''), /理由を書かないと承認できません/)
  assert.match(said('reason: 席の数と合っています', 'by: u-ogawa'), /approval は \{ record:/)
  assert.match(said('press: { app: 承認する }', 'press: { button: 承認を頼む, enter: true }'), /Enter で決める欄は enter: true/)
  assert.match(said('press: { app: 承認する }', 'press: { app: 差し戻す }'), /押せるのは、本体のカードの［承認する］です/)
  assert.match(said('    approval: {', '    app: inbox\n    approval: {'), /approval の手順には app を書けません/)
  assert.match(said('    say: 案件の一覧です。', '    say: 案件の一覧です。\n    after: 終わりました'), /after は、押したあとの文です/)
  const none = classDemo(place())
  rmSync(join(none.dir, 'mapping.yaml'))
  const loaded = loadPlugin(none.dir, none.data)
  const r = readDemoScript(none.script, loaded, slotsOf(loaded))
  assert.match(r.ok ? '' : r.problems.join('\n'), /だれが承認するかは読み替え表で決まります/)
})
