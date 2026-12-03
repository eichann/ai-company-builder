/**
 * 「『〇〇』の会議ですか？」 for the AI (minutes.md "The card in a consultation", owner decision 2026-12-03): the AI never
 * links a meeting to a まとまり. `minutes_propose_bundle` reads with the turn's token only (never a write), shows only
 * what the member reads — names from those reads, never from the AI's input — and is offered only where a person can
 * press the card.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import { offersBundleProposal, proposeBundleLink } from '../electron/records/bundle-proposal-tool'
import type { RecordTurnAccess } from '../electron/records/api'
import { MINUTES_BUNDLE_CHOICE_PART_TYPE, bundleChoiceKind, readMinutesBundleChoiceCard } from '../shared/minutes-app'

const MEETING = 'meeting-0a1b2c3d4e5f'
const PROJECT = 'project-aaaaaa01'
const TASK = 'task-bbbbbb02'
const types = coreTypeDefinitions()

function world(opts: { meetingLinked?: boolean; projectReadable?: boolean } = {}) {
  const calls: string[] = []
  const access: RecordTurnAccess = {
    scope: 'act',
    async call(method, path) {
      calls.push(`${method} ${path}`)
      if (method !== 'GET') throw new Error('no write expected')
      if (path === `/item/${MEETING}`) {
        return {
          record: { id: MEETING, type: 'meeting', title: 'A社 商談' },
          links: opts.meetingLinked ? [{ name: 'bundle', direction: 'out', record: { id: 'project-cccccc03' } }] : [],
        }
      }
      if (path === `/item/${PROJECT}`) {
        if (opts.projectReadable === false) throw new Error('404')
        return { record: { id: PROJECT, type: 'project', title: '研修導入プロジェクト' }, links: [] }
      }
      if (path === `/item/${TASK}`) return { record: { id: TASK, type: 'task', title: 'やること' }, links: [] }
      throw new Error('404')
    },
    async close() {},
  }
  const parts: Array<{ type: string; data: unknown }> = []
  const ctx = { access, types, companyId: 'co', onAppCard: (p: { type: string; data: unknown }) => { parts.push(p) }, newId: () => 'card-1' }
  return { calls, parts, ctx }
}

test('the proposal card shows the meeting and the まとまり as the member\'s token read them, and nothing is written', async () => {
  const w = world()
  const out = JSON.parse(await proposeBundleLink({ id: MEETING, bundleId: PROJECT }, w.ctx))
  assert.equal(out.proposed, true)
  assert.match(out.shown, /まだつないでいません/)
  assert.ok(w.calls.every(c => c.startsWith('GET ')), 'reads only')
  assert.equal(w.parts.length, 1)
  assert.equal(w.parts[0].type, MINUTES_BUNDLE_CHOICE_PART_TYPE)
  const card = readMinutesBundleChoiceCard(w.parts[0].data)!
  assert.equal(bundleChoiceKind(card), 'proposal')
  assert.equal(card.meetingTitle, 'A社 商談')
  assert.deepEqual(card.proposed, { id: PROJECT, title: '研修導入プロジェクト', typeLabel: types.find(t => t.name === 'project')!.label })
})

test('a まとまり the member cannot read, or a record that is no まとまり, gets one answer and no card', async () => {
  for (const [bundleId, readable] of [[PROJECT, false], [TASK, true], ['project-nosuch01', true]] as const) {
    const w = world({ projectReadable: readable })
    const out = JSON.parse(await proposeBundleLink({ id: MEETING, bundleId }, w.ctx))
    assert.equal(out.code, 'BAD_LINK', bundleId)
    assert.equal(w.parts.length, 0, bundleId)
  }
})

test('a meeting with a まとまり the member reads gets no proposal (changing it is the meeting card\'s, by a person)', async () => {
  const w = world({ meetingLinked: true })
  const out = JSON.parse(await proposeBundleLink({ id: MEETING, bundleId: PROJECT }, w.ctx))
  assert.equal(out.code, 'MINUTES_HAS_BUNDLE')
  assert.equal(w.parts.length, 0)
})

test('the proposal is offered only where a person can press the card: an act token not bound to a run, with a card sink', () => {
  const sink = () => {}
  assert.equal(offersBundleProposal({ scope: 'act' }, { onAppCard: sink, companyId: 'co' }), true)
  assert.equal(offersBundleProposal({ scope: 'act', boundToRun: true }, { onAppCard: sink, companyId: 'co' }), false)
  assert.equal(offersBundleProposal({ scope: 'read' }, { onAppCard: sink, companyId: 'co' }), false)
  assert.equal(offersBundleProposal({ scope: 'act' }, { companyId: 'co' }), false)
  assert.equal(offersBundleProposal({ scope: 'act' }, { onAppCard: sink }), false)
})
