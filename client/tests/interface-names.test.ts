// The interfaces' new names in the app (design 2026-12-13 §9: request → work, counterpart → actor,
// prepared → artifact). The app reads definitions as JSON — the server's as stored, or with the old names
// for an older app (`withLegacyInterfaceNames`) — and plugin declarations from disk, so:
// - a definition written either way is read the same (a link drop, a kind word, a record's view);
// - a package that says `min_app_build` shows no screens on an older build (an app before this one refuses
//   the key outright: unusable, so also none).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import { withLegacyInterfaceNames, type TypeDefinition } from '../../shared/core/record-types'
import { dropLinkPlan } from '../shared/link-drop'
import { thingKindOf } from '../shared/thing-words'
import { screensOfPackage } from '../electron/features/plugins/screens'
import { actionToolSpecs } from '../electron/records/tools'
import { clientIdentityHeaders } from '../electron/client-identity'
import { CLIENT_READS_HEADER, clientReads, READS_DECIDE_HANDED, READS_INTERFACE_ALIASES } from '../../shared/core/client-version'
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

test('a definition sent with the old names for an older app reads as the new one', () => {
  const back = withLegacyInterfaceNames(taskNew)
  assert.deepEqual(back.implements, defs.get('task')!.implements)
  assert.deepEqual(back.links, defs.get('task')!.links)
})

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'plugins', 'slots-sample')
const MANIFEST = fs.readFileSync(path.join(FIXTURE, 'plugin.yaml'), 'utf8')
const REF = { id: 'slots-sample', version: '0.1.0' }
const ALL: Set<string> = new Set()
;(function walk(dir: string, rel: string) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) walk(path.join(dir, e.name), r)
    else ALL.add(r)
  }
})(FIXTURE, '')

test('a package saying min_app_build shows its screens only on that build or later', () => {
  assert.ok(screensOfPackage(REF, MANIFEST, ALL, undefined), 'no min_app_build: shown on any app')
  const needs = MANIFEST.replace(/^(id: .*)$/m, '$1\nmin_app_build: "20261214000000"')
  assert.notEqual(needs, MANIFEST)
  assert.equal(screensOfPackage(REF, needs, ALL, '0.8.0+abc1234.20261213000000'), null)
  assert.equal(screensOfPackage(REF, needs, ALL, undefined), null)
  assert.equal(screensOfPackage(REF, needs, ALL, '0.8.0+nogit.00000000000000'), null)
  assert.ok(screensOfPackage(REF, needs, ALL, '0.8.0+abc1234.20261214000000'))
})

test('the AI is told 「始めた人」 where the card says it, never 「依頼した人」 of a work', () => {
  const specs = actionToolSpecs(coreTypeDefinitions(), { askedTurn: true })
  const cancel = specs.find(s => s.name === 'task__cancel')!
  assert.match(cancel.description, /始めた人/)
  for (const s of specs) assert.doesNotMatch(s.description, /依頼した人/, s.name)
})

test('every request to the server says this app reads the new names (the server gives them only then)', () => {
  assert.ok(clientReads(clientIdentityHeaders()[CLIENT_READS_HEADER], READS_INTERFACE_ALIASES))
})

test('this app says it reads 頼まれています, and does: another type\'s work asked of the member reads so, never 「引き受けるか」', () => {
  // The server lists another type's work that first came to the member only to an app that says so (decide-list.md).
  assert.ok(clientReads(clientIdentityHeaders()[CLIENT_READS_HEADER], READS_DECIDE_HANDED))
  const answer = decideAnswerOf({
    available: true, total: 1, coverage: [], checkedAt: '2026-12-14T01:00:00.000Z',
    items: [{ key: 'record:deal_task-abc123', kind: 'asked', detail: 'handed', recordId: 'deal_task-abc123', recordType: 'deal_task', title: '見積の確認', at: '2026-12-14T01:00:00.000Z', due: null }],
  })
  assert.equal(answer?.items.length, 1)
  assert.equal(decideLine(answer!.items[0]), '頼まれています')
})
