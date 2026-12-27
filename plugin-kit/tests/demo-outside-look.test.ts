/**
 * The demo's 「外のサービスでの見え方」 window (src/demo/outside-look.ts): only fields the mapping reads from the outside,
 * named by the connector's own label (the kit names no service), marked only where the demo really wrote outside (a
 * change written there or written back, never a type's action nor an approval only asked), values as people read them.
 */
import { strict as assert } from 'node:assert'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { demoScriptFor } from '../src/demo/export'
import { askedFromScreen, createDemoApprovals } from '../src/demo/approvals'
import { OUTSIDE_HEADING_MAX, outsideRows, outsideTitle } from '../src/demo/outside-look'
import { readDemoScript } from '../src/demo/script'
import { loadPlugin } from '../src/load'
import { slotsOf } from '../src/preview-server'

const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })
const SCRIPT_DIR = join(demoScriptFor(SAMPLE_DIR, existsSync)!, '..')
const LOOK = 'outside:\n  deal:\n    layout: side\n    fields: [confidence, next_step, amount, assignee]\n    headings: { confidence: 取引の確度 }\n'

/** The sample's script with `top` added at its top and `onStep` on its last step. */
function read(top: string, onStep = '    outside: deal-000001\n') {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-outside-'))
  roots.push(root)
  cpSync(SCRIPT_DIR, join(root, 'demo'), { recursive: true })
  const script = join(root, 'demo', 'script.yaml')
  writeFileSync(script, readFileSync(script, 'utf8').replace('steps:\n', `${top}steps:\n`) + onStep)
  const loaded = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  return { loaded, read: readDemoScript(script, loaded, slotsOf(loaded)) }
}

test('the window is the connector\'s own name, the mapping\'s fields in the script\'s order, a heading of the service\'s words', () => {
  const { read: r } = read(LOOK)
  assert.ok(r.ok, r.ok ? '' : r.problems.join('\n'))
  assert.equal(r.script.steps.at(-1)!.outside, 'deal-000001')
  assert.deepEqual(r.script.outside, [{
    object: 'deal', type: 'deal', service: '見本の HubSpot', layout: 'side',
    fields: [{ field: 'confidence', heading: '取引の確度' }, { field: 'next_step', heading: '次のアクション' }, { field: 'amount', heading: '金額' }, { field: 'assignee', heading: '担当' }],
  }])
  assert.equal(outsideTitle('見本の HubSpot'), '見本の HubSpotでの見え方（イメージ）')
})

test('a field the mapping does not read from the outside, an object it has not, a long heading, a record of no look: each refused in words', () => {
  const problems = (top: string, onStep?: string) => { const { read: r } = read(top, onStep); return r.ok ? [] : r.problems }
  assert.match(problems(LOOK.replace('amount, assignee', 'amount, purpose')).join('\n'), /「purpose」は、読み替え表が外から読んでいない欄です/)
  assert.match(problems('outside:\n  ticket:\n    fields: [title]\n').join('\n'), /読み替え表に、記録になる外の物「ticket」がありません/)
  assert.match(problems(LOOK.replace('取引の確度', 'あ'.repeat(OUTSIDE_HEADING_MAX + 1))).join('\n'), /headings の「confidence」は/)
  assert.match(problems(LOOK, '    outside: customer-000001\n').join('\n'), /記録「customer-000001」の種類には、台本の outside/)
  assert.match(problems('', '    outside: deal-000001\n').join('\n'), /台本の outside（外のサービスでの見え方）がありません/)
})

test('marked only where the demo wrote outside (and wrote back); a type\'s action stays unmarked, an asked approval says it waits', async () => {
  const { loaded, read: r } = read(LOOK)
  assert.ok(r.ok)
  const { world } = loaded
  const look = r.script.outside[0]
  const asks = createDemoApprovals({ world, viewer: () => 'u-tamura', service: '見本', keepers: [askedFromScreen(world)], onPress: () => {} })
  const tamura = world.memberOf('u-tamura')!
  const rows = () => {
    const imported = loaded.data.records.find(x => x.id === 'deal-000001')!
    return outsideRows(look, imported, world.outsideWritesOf('deal-000001'), asks.waitingFields('deal-000001'), world.types.get('deal'), id => loaded.data.people.find(p => p.id === id)?.name ?? null)
      .map(x => [x.heading, x.value, x.wroteAt !== null, x.waiting])
  }
  const version = () => { const got = world.get(tamura, 'deal-000001'); assert.ok(got.ok); return got.value.record.version }
  // As imported: a choice by its label, money in yen, a person by name (never an id); nothing marked.
  assert.deepEqual(rows(), [['取引の確度', 'B（中）', false, false], ['次のアクション', '見積もりを送る', false, false], ['金額', '1,200,000円', false, false], ['担当', '田村（営業）', false, false]])
  // A type's action changes ACB only: the outside still shows what was imported, unmarked.
  const acted = await world.act(tamura, { kind: 'human' }, 'deal-000001', 'set_next', { expectedVersion: version(), args: { next_step: 'ACB の中だけ' } })
  assert.ok(acted.ok, JSON.stringify(acted))
  assert.deepEqual(rows().find(x => x[0] === '次のアクション'), ['次のアクション', '見積もりを送る', false, false])
  // Written outside: marked, with what was written.
  const wrote = await world.runUpdate(tamura, { kind: 'human' }, world.manifest.id, 'deal-000001', 'update_deal', { expectedVersion: version(), fields: { next_step: '外にも書いた' } })
  assert.ok(wrote.ok, JSON.stringify(wrote))
  assert.deepEqual(rows().find(x => x[0] === '次のアクション'), ['次のアクション', '外にも書いた', true, false])
  // Written back by ［元に戻す］: still marked (ACB wrote it), with the value before.
  const opId = (wrote.value as { operation: { id: string } }).operation.id
  const back = await world.undoLast(tamura, world.manifest.id, opId, { recordId: 'deal-000001', call: { from: 'plugin', by: 'person' }, handed: () => true })
  assert.ok(back.ok, JSON.stringify(back))
  assert.deepEqual(rows().find(x => x[0] === '次のアクション'), ['次のアクション', 'ACB の中だけ', true, false])
  // An approval only asked: nothing written outside, the row says it waits.
  const asked = await world.requestApproval(tamura, { kind: 'human' }, world.manifest.id, 'deal-000001', 'update_deal', { expectedVersion: version(), fields: { amount: 7 } })
  assert.ok(asked.ok, JSON.stringify(asked))
  assert.deepEqual(rows().find(x => x[0] === '金額'), ['金額', '1,200,000円', false, true])
  // A field written outside, then a later change of it asked: what is outside now, marked, and that it waits.
  const later = await world.requestApproval(tamura, { kind: 'human' }, world.manifest.id, 'deal-000001', 'update_deal', { expectedVersion: version(), fields: { next_step: 'あとで承認' } })
  assert.ok(later.ok, JSON.stringify(later))
  assert.deepEqual(rows().find(x => x[0] === '次のアクション'), ['次のアクション', 'ACB の中だけ', true, true])
})
