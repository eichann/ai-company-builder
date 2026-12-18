// The interfaces' new names in the app (design 2026-12-13 §9: request → work, counterpart → actor,
// prepared → artifact). The server sends definitions as stored and plugins may write either name, so a
// definition written either way is read the same (a link drop, a kind word, a record's view).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import type { TypeDefinition } from '../../shared/core/record-types'
import { dropLinkPlan } from '../shared/link-drop'
import { thingKindOf } from '../shared/thing-words'
import { actionToolSpecs } from '../electron/records/tools'
import { decideAnswerOf, decideLine } from '../shared/decide-inbox'

const defs = new Map(coreTypeDefinitions().map(d => [d.name, d]))
const customerOld: TypeDefinition = { ...defs.get('project')!, name: 'customer', label: '顧客', implements: ['counterpart'], links: {} }
const customerNew: TypeDefinition = { ...customerOld, implements: ['actor'] }
/** The core task as an app after the rename would get it from a server that wrote its links new. */
const taskNew: TypeDefinition = (() => {
  const task = defs.get('task')!
  const links = Object.fromEntries(Object.entries(task.links).map(([n, l]) => [n, l.targetIsInterface && l.target === 'counterpart' ? { ...l, target: 'actor' } : l]))
  return { ...task, implements: task.implements.map(i => (i === 'request' ? 'work' : i)), links }
})()

test('a link drop reads old and new names alike, both ways', () => {
  const plans = [
    dropLinkPlan({ type: 'task', def: defs.get('task') }, { type: 'customer', def: customerOld }),
    dropLinkPlan({ type: 'task', def: defs.get('task') }, { type: 'customer', def: customerNew }),
    dropLinkPlan({ type: 'task', def: taskNew }, { type: 'customer', def: customerOld }),
    dropLinkPlan({ type: 'task', def: taskNew }, { type: 'customer', def: customerNew }),
  ]
  assert.ok('choices' in plans[0] && plans[0].choices.some(c => c.link === 'counterpart'), JSON.stringify(plans[0]))
  for (const p of plans) assert.deepEqual(p, plans[0])
})

test('the kind word of a record whose type claims actor or counterpart is the same', () => {
  const kind = (impl: string[]) => thingKindOf({ type: 'customer', implements: impl, typeLabel: '顧客' } as Parameters<typeof thingKindOf>[0])
  assert.equal(kind(['actor']), kind(['counterpart']))
})

test('the AI is told 「始めた人」 where the card says it, never 「依頼した人」 of a work', () => {
  const specs = actionToolSpecs(coreTypeDefinitions(), { askedTurn: true })
  const cancel = specs.find(s => s.name === 'task__cancel')!
  assert.match(cancel.description, /始めた人/)
  for (const s of specs) assert.doesNotMatch(s.description, /依頼した人/, s.name)
})

test('another type\'s work asked of the member reads 頼まれています, never 「引き受けるか」 (the server lists it to every app: decide-list.md)', () => {
  const answer = decideAnswerOf({
    available: true, total: 1, coverage: [], checkedAt: '2026-12-14T01:00:00.000Z',
    items: [{ key: 'record:deal_task-abc123', kind: 'asked', detail: 'handed', recordId: 'deal_task-abc123', recordType: 'deal_task', title: '見積の確認', at: '2026-12-14T01:00:00.000Z', due: null }],
  })
  assert.equal(answer?.items.length, 1)
  assert.equal(decideLine(answer!.items[0]), '頼まれています')
})
