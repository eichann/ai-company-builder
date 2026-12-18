// The interfaces' names in the app (design 2026-12-13 §9: work, actor, artifact). The old names were retired on
// 2026-12-18 (owner decision): the server sends only the current names (stored definitions were rewritten), and the app
// reads an old one as no interface at all.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import type { TypeDefinition } from '../../shared/core/record-types'
import { dropLinkPlan } from '../shared/link-drop'
import { thingKindOf } from '../shared/thing-words'
import { actionToolSpecs } from '../electron/records/tools'
import { decideAnswerOf, decideLine } from '../shared/decide-inbox'

const defs = new Map(coreTypeDefinitions().map(d => [d.name, d]))
const customer: TypeDefinition = { ...defs.get('project')!, name: 'customer', label: '顧客', implements: ['actor'], links: {} }
const customerOld: TypeDefinition = { ...customer, implements: ['counterpart'] }

test('a record of an actor drops onto the task\'s 相手 link; a type still saying counterpart is no actor', () => {
  const plan = dropLinkPlan({ type: 'task', def: defs.get('task') }, { type: 'customer', def: customer })
  assert.ok('choices' in plan && plan.choices.some(c => c.link === 'counterpart'), JSON.stringify(plan))
  const old = dropLinkPlan({ type: 'task', def: defs.get('task') }, { type: 'customer', def: customerOld })
  assert.ok(!('choices' in old) || !old.choices.some(c => c.link === 'counterpart'), JSON.stringify(old))
})

test('the kind word of a record whose type claims actor is 相手; counterpart is no longer read', () => {
  const kind = (impl: string[]) => thingKindOf({ type: 'customer', implements: impl, typeLabel: '顧客' } as Parameters<typeof thingKindOf>[0])
  assert.equal(kind(['actor']), 'counterpart')
  assert.notEqual(kind(['counterpart']), 'counterpart')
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
