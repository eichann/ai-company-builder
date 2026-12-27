/**
 * 「確かめて送る」 in a demo (src/demo/prepared-script.ts, prepared.ts): only what the plugin's step declares can be shown,
 * who gives the OK is the mapping's, one press sends each thing once, and the page is told it is a demo before anything
 * of the press starts. Two unlike works by their declarations alone (fixtures/prepared-demos.ts).
 */
import { strict as assert } from 'node:assert'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createDemoApprovals } from '../src/demo/approvals'
import { createPreparedSets } from '../src/demo/prepared'
import { readDemoScript } from '../src/demo/script'
import { loadPlugin } from '../src/load'
import { slotsOf } from '../src/preview-server'
import { salesDemo, showDemo, showMovesDemo, type PreparedDemo } from './fixtures/prepared-demos'

const root = mkdtempSync(join(tmpdir(), 'acb-kit-prepared-'))
after(() => rmSync(root, { recursive: true, force: true }))
let n = 0
const place = () => join(root, String(++n))

function read(d: PreparedDemo, edit: (script: string) => string = s => s) {
  const before = readFileSync(d.script, 'utf8')
  writeFileSync(d.script, edit(before))
  const loaded = loadPlugin(d.dir, d.data)
  const r = readDemoScript(d.script, loaded, slotsOf(loaded))
  writeFileSync(d.script, before)
  return { loaded, r }
}
const problems = (d: PreparedDemo, from: string, to: string) => {
  const { r } = read(d, s => { assert.ok(s.includes(from), from); return s.replace(from, to) })
  return r.ok ? '' : r.problems.join('\n')
}
function played(d: PreparedDemo) {
  const { loaded, r } = read(d)
  assert.ok(r.ok, r.ok ? '' : r.problems.join('\n'))
  const step = r.script.steps[0]
  const said: string[] = []
  const at = { viewer: step.as }
  const { world } = loaded
  const sets = createPreparedSets({ world, now: () => '2026-12-27T01:00:00.000Z', viewer: () => at.viewer, from: 'demo@example.com', onPress: () => { said.push(`${world.outsideWritesOf(step.prepared!.record).length} 件書いた後`) } })
  const cards = createDemoApprovals({ world, viewer: () => at.viewer, service: '見本のサービス', keepers: [sets.asks], onPress: () => { said.push('承認') } })
  const open = () => sets.open(0, step.prepared!, step.as)
  const record = step.prepared!.record
  const seen = () => { const v = sets.of(record)!; return { runId: v.runId, input: { hash: v.hash, slots: v.slots.map(s => ({ slot: s.slot, hash: s.hash })) }, states: v.slots.map(s => s.state), ids: v.slots.map(s => s.id) } }
  return { sets, cards, world, record, at, said, open, seen }
}

test('one press sends the change and the mail once, each in its order; a second press sends nothing again', async () => {
  const p = played(salesDemo(place()))
  assert.equal(p.sets.of(p.record), null, 'まだその手順に入っていない')
  p.open()
  const { runId, input, states } = p.seen()
  assert.deepEqual(states, ['ready', 'ready'])
  // What the AI only prepared is not written before the press.
  assert.deepEqual(p.world.outsideWritesOf(p.record), [])
  const [first, second] = await Promise.all([p.sets.press(runId, input), p.sets.press(runId, input)])
  assert.ok(first.ok && first.press.outcome === 'done')
  assert.deepEqual(first.press.slots.map(s => s.state), ['sent', 'sent'])
  assert.deepEqual(second, { ok: false, code: 'PRESS_IN_PROGRESS', error: 'いま送っています' })
  const again = p.seen()
  await p.sets.press(again.runId, again.input)
  assert.deepEqual(p.world.outsideWritesOf(p.record).map(w => w.fields), [{ confidence: 'a', next_step: '見積もりを送る' }])
  assert.equal(p.world.record(p.record)!.fields!.next_step, '見積もりを送る')
  // Told before anything of the press was done.
  assert.equal(p.said[0], '0 件書いた後')
})

test('another work, one mail and no outside service: the same card and press by its declaration alone', async () => {
  const p = played(showDemo(place()))
  p.open()
  const { runId, input, ids } = p.seen()
  assert.equal(p.sets.mail(ids[0]!)!.to[0].email, 'guest@example.com')
  const r = await p.sets.press(runId, input)
  assert.ok(r.ok && r.press.outcome === 'done')
  assert.equal(p.sets.mail(ids[0]!)!.state, 'sent')
  assert.equal(p.said.length, 1)
})

test('a step with on_sent: the card says what the mail moves, and the sample\'s record moves with it, once', async () => {
  const p = played(showMovesDemo(place()))
  p.open()
  const { runId, input, ids } = p.seen()
  assert.deepEqual(p.sets.mail(ids[0]!)!.afterSent, { record: '第11回（12月第3週）', action: '台本を送った', state: '収録待ち' })
  assert.equal(p.world.record(p.record)!.state, 'script')
  assert.ok((await p.sets.press(runId, input)).ok)
  assert.equal(p.world.record(p.record)!.state, 'ready')
  assert.equal(p.sets.mail(ids[0]!)!.afterSent, undefined)
})

test('money waits for the one the mapping names, and the mail that rests on it waits too: nothing goes', async () => {
  const p = played(salesDemo(place(), { amount: true }))
  p.open()
  const { runId, input, states, ids } = p.seen()
  assert.deepEqual(states, ['waiting', 'waiting'])
  const card = p.cards.of(ids[0]!)!
  assert.equal(card.approverRuleLabel, '営業の責任者')
  assert.equal(card.viewerMayApprove, false)
  assert.deepEqual(card.changes.map(c => [c.label, c.beforeShown, c.afterShown, c.diffShown]).at(-1), ['金額', '300,000円', '350,000円', '+50,000円'])
  const r = await p.sets.press(runId, input)
  assert.ok(r.ok && r.press.outcome === 'waiting')
  assert.deepEqual(p.world.outsideWritesOf(p.record), [])
  assert.equal(p.sets.mail(ids[1]!)!.state, 'draft')
})

test('only the one it was prepared for sees it; a text changed after it was shown sends nothing; the mail alone never goes first', async () => {
  const p = played(salesDemo(place()))
  p.open()
  const { runId, input, ids } = p.seen()
  const mail = p.sets.mail(ids[1]!)!
  const alone = await p.sets.sendMail(mail.id, mail.hash)
  assert.equal(alone.ok ? '' : alone.code, 'SET_FIRST')
  // One moved from 宛先 to CC and back is still on the mail.
  const refs = () => { const m = p.sets.mail(mail.id)!; return [...m.to, ...m.cc].map(r => r.ref) }
  p.sets.editMail(mail.id, { toRefs: refs(), ccRefs: refs() })
  p.sets.editMail(mail.id, { toRefs: refs().slice(0, 1), ccRefs: [] })
  assert.equal(p.sets.mail(mail.id)!.to[0].email, 'hanako@sample-kogyo.example')
  p.sets.editMail(mail.id, { body: '書き直しました。' })
  const old = await p.sets.press(runId, input)
  assert.ok(old.ok && old.press.outcome === 'changed')
  assert.deepEqual([p.world.outsideWritesOf(p.record), p.said], [[], []])
  p.at.viewer = 'u-mori'
  assert.deepEqual([p.sets.of(p.record), p.sets.mail(mail.id), p.cards.of(ids[0]!)], [null, null, null])
  const other = await p.sets.press(runId, input)
  assert.equal(other.ok ? '' : other.code, 'PREPARED_NOTHING')
})

test('a value changed since the AI prepared it is not written over, and the mail is held', async () => {
  const p = played(salesDemo(place()))
  p.open()
  const member = p.world.memberOf('u-tamura')!
  const got = p.world.get(member, p.record)
  assert.ok(got.ok)
  const moved = await p.world.runUpdate(member, { kind: 'human', via: { plugin: p.world.manifest.id, version: '0.1.0' } }, p.world.manifest.id, p.record, 'update_deal', { expectedVersion: got.value.record.version, fields: { confidence: 'c' } })
  assert.ok(moved.ok, JSON.stringify(moved))
  const { runId, input } = p.seen()
  const r = await p.sets.press(runId, input)
  assert.ok(r.ok && r.press.outcome === 'stopped')
  assert.deepEqual(r.press.slots.map(s => s.state), ['not-sent', 'held'])
  assert.equal(p.world.record(p.record)!.fields!.confidence, 'c')
  // Nothing is left to go before it: the person may still send the mail by itself, as in the app (prepared-press.ts).
  const mail = p.sets.mail(p.seen().ids[1]!)!
  assert.ok((await p.sets.sendMail(mail.id, mail.hash)).ok)
  assert.equal(p.sets.mail(mail.id)!.state, 'sent')
})

test('a value the person already put there themselves leaves nothing to do, as in the app: done, never said to be sent', async () => {
  const d = salesDemo(place())
  // The mail does not wait for the change here, so the outcome is the change's own.
  d.change('sample-corporate-sales@0.1.0/plugin.yaml', t => t.replace('kind: mail, optional: true', 'kind: mail, optional: true, rests_on: []'))
  const press = async (by: string, fields: Record<string, string>, approvedBy?: string) => {
    const p = played(d)
    p.open()
    const member = p.world.memberOf(by)!
    const wrote = await p.world.runUpdate(member, { kind: 'human', via: { plugin: p.world.manifest.id, version: '0.1.0' } }, p.world.manifest.id, p.record, 'update_deal', { expectedVersion: 1, fields }, approvedBy ? { approvedBy } : {})
    assert.equal(wrote.ok, true, JSON.stringify(wrote))
    const { runId, input } = p.seen()
    const r = await p.sets.press(runId, input)
    if (!r.ok) throw new Error(r.error)
    return [r.press.outcome, r.press.slots[0].state, r.press.slots[0].overtaken ?? null]
  }
  // The very values, by anyone; the presser's own other value; one field left over; someone else's other value.
  assert.deepEqual(await press('u-ogawa', { confidence: 'a', next_step: '見積もりを送る' }), ['done', 'not-sent', { mine: [], same: ['確度', '次のアクション'], left: [] }])
  assert.deepEqual(await press('u-tamura', { confidence: 'c', next_step: '電話する' }), ['done', 'not-sent', { mine: ['確度', '次のアクション'], same: [], left: [] }])
  assert.deepEqual((await press('u-ogawa', { confidence: 'c', next_step: '電話する' }, 'u-tamura'))[0], 'done', 'they gave the OK to it')
  assert.deepEqual(await press('u-tamura', { confidence: 'c' }), ['stopped', 'not-sent', { mine: ['確度'], same: [], left: ['次のアクション'] }])
  assert.deepEqual(await press('u-ogawa', { confidence: 'c' }), ['stopped', 'not-sent', null])
})

test('a rule of the type that needs an OK is given it only by who pressed, when the rule names them', async () => {
  const d = salesDemo(place())
  d.change('sample-corporate-sales@0.1.0/types/deal.md', t => t.replace('actions:\n', 'rules:\n  sure_is_seen: { when: { confidence: a }, ok_by: role:sales_manager, say: 確度が高い案件は、責任者が確かめます }\nactions:\n'))
  const code = async (approvedBy?: string) => {
    const { world } = played(d)
    const r = await world.runUpdate(world.memberOf('u-tamura')!, { kind: 'human' }, world.manifest.id, 'deal-000002', 'update_deal', { expectedVersion: 1, fields: { confidence: 'a' } }, approvedBy ? { approvedBy } : {})
    return r.ok ? 'written' : r.body.code
  }
  const refused = await code()
  assert.notEqual(refused, 'written')
  assert.deepEqual([await code('u-tamura'), await code('u-ogawa'), await code('u-ishii')], [refused, 'written', 'written'])
  // Refused at a press, what an AI prepared is told to who pressed, in the words a person's own change gets.
  const said = async (kind: 'human' | 'ai') => {
    const { world } = played(d)
    const r = await world.runUpdate(world.memberOf('u-tamura')!, { kind }, world.manifest.id, 'deal-000002', 'update_deal', { expectedVersion: 1, fields: { confidence: 'a' } }, { approvedBy: 'u-tamura' })
    return r.ok ? 'written' : r.body.error
  }
  assert.equal(await said('ai'), await said('human'))
})

test('what the plugin does not declare is refused in words, before the demo is written', () => {
  const d = salesDemo(place())
  assert.match(problems(d, 'step: after_meeting', 'step: reflect_meeting'), /まとめて送る物（sends）がありません（sends のある手順：after_meeting）/)
  assert.match(problems(d, 'record: deal-000002', 'record: customer-000001'), /「deal」の記録の手順です/)
  assert.match(problems(d, 'record: deal-000002', 'record: deal-999999'), /見本データにありません/)
  assert.match(problems(d, '        thanks: {', '        report: {'), /「report」は、手順「after_meeting」の sends にありません（deal・thanks）/)
  assert.match(problems(d, 'confidence: a,', 'confidence: z,'), /欄「confidence」の値が入りません/)
  assert.match(problems(d, 'confidence: a,', 'purpose: 別のため,'), /「purpose」は、読み替え表が外に書かない欄です/)
  // A value the mapping has no row for: the server refuses it before any OK is asked.
  const gone = salesDemo(place())
  gone.change('sample-corporate-sales@0.1.0/mapping.yaml', t => t.replace('high: a, ', ''))
  assert.match(problems(gone, 'title: 打ち合わせのあと', 'title: 打ち合わせの後'), /欄「confidence」: 読み替え表にない値です/)
  assert.match(problems(d, 'confidence: a,', 'colour: a,'), /欄「colour」は型「deal」にありません/)
  assert.match(problems(d, 'hanako@sample-kogyo.example', 'hanako'), /メールは \{ to:/)
  assert.match(problems(d, 'press: { app: 確かめて送る }', 'press: { button: 確かめて送る }'), /本体のカードのボタンです/)
  assert.match(problems(d, '    shows: [本日のお礼]', '    consult: だれに？\n    shows: [本日のお礼]'), /prepared の手順には consult を書けません/)
  // A slot the step does not call optional must be there.
  const { r } = read(d, s => s.replace(/ {8}deal: .*\n/, ''))
  assert.match(r.ok ? '' : r.problems.join('\n'), /「deal」: 必ず要る物です/)
  // …and an optional one may be left out.
  const { r: without } = read(d, s => s.replace(/ {8}thanks: .*\n/, ''))
  assert.ok(without.ok, without.ok ? '' : without.problems.join('\n'))
  assert.equal(without.script.steps[0].prepared!.slots[1].content, null)
})
