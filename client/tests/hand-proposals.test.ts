/**
 * 「渡す案」 (client/shared/hand-proposals.ts; owner decision 2026-12-01, the U4 follow-up). Guards (each test fails when its
 * guard is removed):
 * - the AI's tool exists only in a turn the member started (their own words: `memberTurn`, an act token not bound to a run)
 *   that can show a card, and writes nothing: it only reads the record and the types, and draws the card with the version read;
 * - only an action that takes exactly one person is carried (担当を替える, 見てもらう, 確かめる人・責任者を決める); a note the
 *   type asks for is required; the action's words on the card are the type's, never the AI's;
 * - a stored card is read strictly;
 * - the press is the member's: the record read again (another version or gone → nothing), the member themself refused,
 *   then `tasks:act` at exactly the card's version with exactly the card's person and the note as shown.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import type { RecordTurnAccess } from '../electron/records/api'
import { handProposalProvider } from '../electron/records/hand-proposal-tool'
import { HAND_PROPOSAL_PART_TYPE, handArgOf, readHandProposalCard, type HandProposalCardRef } from '../shared/hand-proposals'
import type { AppCardPart } from '../shared/app-card'
import { pressHandProposal, type HandProposalPort } from '../src/features/chat/api/handProposal'

const TYPES = coreTypeDefinitions()
const TASK = 'task-0123456789abcdef'

function fakeAccess(opts: { memberTurn?: boolean; scope?: 'read' | 'act'; boundToRun?: boolean; missing?: boolean } = {}) {
  const calls: Array<{ method: string; path: string }> = []
  const access: RecordTurnAccess = {
    scope: opts.scope ?? 'act', memberTurn: opts.memberTurn ?? true, ...(opts.boundToRun ? { boundToRun: true } : {}),
    async call(method, p) {
      calls.push({ method, path: p })
      if (p === '/types') return { types: TYPES.map(definition => ({ definition })) }
      if (opts.missing) throw new Error('not found')
      return { record: { id: TASK, type: 'task', version: 4 } }
    },
    async close() {},
  }
  return { access, calls }
}

async function tool(opts: Parameters<typeof fakeAccess>[0] = {}, withCard = true) {
  const { access, calls } = fakeAccess(opts)
  const cards: HandProposalCardRef[] = []
  const provider = handProposalProvider('co', {
    conversationId: 'conv-1', newId: () => 'card-1', now: () => new Date('2026-12-01T10:00:00.000Z'),
    ...(withCard ? { onAppCard: (p: AppCardPart) => { if (p.type === HAND_PROPOSAL_PART_TYPE) cards.push(p.data as HandProposalCardRef) } } : {}),
  })
  const made = await provider(access)
  const run = async (input: unknown) => JSON.parse(await made!.execute('records_propose_hand', input)) as { proposed?: boolean; code?: string }
  return { made, run, cards, calls }
}

test('offered only in a turn the member started that can show a card: never a plain or read token, a run, or no card', async () => {
  assert.ok((await tool()).made)
  for (const opts of [{ memberTurn: false }, { scope: 'read' as const }, { boundToRun: true }]) assert.equal((await tool(opts)).made, null, JSON.stringify(opts))
  assert.equal((await tool({}, false)).made, null)
})

test('the AI only proposes: a card with the version read and the type\'s words, and nothing written', async () => {
  const { run, cards, calls } = await tool()
  assert.deepEqual(await run({ id: TASK, action: 'assign', person: 'u-carol', note: '来週から担当してください' }), { proposed: true, shown: (await run({ id: TASK, action: 'request_review', person: 'u-carol' })).shown })
  assert.deepEqual(cards[0], {
    id: 'card-1', companyId: 'co', conversationId: 'conv-1', recordId: TASK, action: 'assign', actionLabel: '担当を替える', arg: 'assignee',
    person: 'u-carol', note: '来週から担当してください', noteRequired: true, version: 4, at: '2026-12-01T10:00:00.000Z',
  })
  assert.equal(cards[1].arg, 'reviewer')
  assert.ok(calls.every(c => c.method === 'GET'))
})

test('only an action that takes exactly one person; a note the type asks for; a record not read gives no card', async () => {
  const { run, cards } = await tool()
  assert.equal((await run({ id: TASK, action: 'complete', person: 'u-carol' })).code, 'NOT_HANDABLE')
  assert.equal((await run({ id: TASK, action: 'set_due', person: 'u-carol' })).code, 'NOT_HANDABLE')
  assert.equal((await run({ id: TASK, action: 'nothing', person: 'u-carol' })).code, 'NOT_HANDABLE')
  assert.equal((await run({ id: TASK, action: 'assign', person: 'u-carol' })).code, 'NOTE_NEEDED')
  assert.equal((await (await tool({ missing: true })).run({ id: TASK, action: 'request_review', person: 'u-carol' })).code, 'NOT_FOUND')
  assert.equal(cards.length, 0)
  const task = TYPES.find(t => t.name === 'task')!
  assert.equal(handArgOf('task', 'set_reviewer', task.actions.set_reviewer), 'reviewer')
  assert.equal(handArgOf('task', 'wait', task.actions.wait), null)
  // A person with something else to fill (a company's own action) is not a card's: the card fills only the person.
  assert.equal(handArgOf('order', 'hand', { args: { assignee: 'person', due: 'date' } }), null)
})

const CARD: HandProposalCardRef = {
  id: 'card-1', companyId: 'co', conversationId: 'conv-1', recordId: TASK, action: 'assign', actionLabel: '担当を替える', arg: 'assignee',
  person: 'u-carol', note: '来週から', noteRequired: true, version: 4, at: '2026-12-01T10:00:00.000Z',
}

test('a stored card is read strictly', () => {
  assert.deepEqual(readHandProposalCard(CARD), CARD)
  for (const bad of [{ person: 'a b' }, { action: 'Assign' }, { arg: '../x' }, { version: -1 }, { recordId: 'x' }, { noteRequired: 'yes' }, { actionLabel: '' }, { note: '' }]) {
    assert.equal(readHandProposalCard({ ...CARD, ...bad }), undefined, JSON.stringify(bad))
  }
})

function fakePort(opts: { version?: number | null; me?: string; answer?: { success: boolean; code?: string; error?: string } } = {}) {
  const acts: unknown[] = []
  const port = {
    getConsultationTopics: async () => ({ success: true, topics: { [TASK]: opts.version === null ? null : { own: { id: TASK, title: 't', version: opts.version ?? 4 }, bundle: null } } }),
    getTaskList: async () => ({ success: true, data: { available: true, listDepartmentIds: null, me: opts.me ?? 'u-me', items: [] } }),
    actOnTask: async (_c: string, id: string, input: unknown) => { acts.push({ id, input }); return opts.answer ?? { success: true } },
  } as unknown as HandProposalPort
  return { port, acts }
}

test('the press runs exactly the card at its version, with the note as shown; anything not as expected does nothing', async () => {
  const ok = fakePort()
  assert.deepEqual(await pressHandProposal(CARD, '来週からお願いします', ok.port), { kind: 'done' })
  assert.deepEqual(ok.acts, [{ id: TASK, input: { action: 'assign', expectedVersion: 4, args: { assignee: 'u-carol' }, note: '来週からお願いします' } }])
  for (const [opts, kind] of [[{ version: 5 }, 'changed'], [{ version: null }, 'gone'], [{ me: 'u-carol' }, 'self']] as const) {
    const f = fakePort(opts)
    assert.equal((await pressHandProposal(CARD, CARD.note, f.port)).kind, kind)
    assert.deepEqual(f.acts, [], kind)
  }
  const empty = fakePort()
  assert.equal((await pressHandProposal(CARD, '  ', empty.port)).kind, 'note-needed')
  assert.deepEqual(empty.acts, [])
  assert.equal((await pressHandProposal(CARD, CARD.note, fakePort({ answer: { success: false, code: 'VERSION_CONFLICT', error: 'x' } }).port)).kind, 'changed')
})
