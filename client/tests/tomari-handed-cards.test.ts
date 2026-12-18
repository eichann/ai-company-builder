/**
 * A handed consultation's cards in とまり's 「頼んだこと」 (orchestrator design 2026-12-04 stage 2c, D-N4, I19–I21).
 * client/shared/app-card.ts (`mirrorable`), app-card-kinds.ts (`storedMirroredCards`), electron/features/tomari/handed-cards.ts.
 * Guards:
 * - only kinds declared `mirrorable` are handed to the screen (the approval, job proposal, browser plan and mail draft cards, whose press
 *   the server decides once — each kind's declaration names its server tests; the mail card drawn there reads the draft
 *   now: tests/ui/mail-draft-card.spec.ts 「drawn outside its consultation…」); the others waiting are only counted;
 * - only cards of this company, from a consultation とまり handed on and still on this PC, read from its history each time;
 * - nothing where とまり is not shown.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { APP_CARD_KINDS, storedMirroredCards } from '../shared/app-card-kinds'
import { APPROVAL_CARD } from '../shared/approvals'
import { BROWSER_PLAN_CARD } from '../shared/browser-plans'
import { JOB_PROPOSAL_CARD } from '../shared/job-proposals'
import { MAIL_DRAFT_CARD } from '../shared/outbound-mail'
import { createTomariHandedCards } from '../electron/features/tomari/handed-cards'
import { registerTomariAskedIpc } from '../electron/features/tomari/asked-ipc'
import type { ChatSession } from '../shared/chat-history'

const approval = (id: string, companyId = 'co1') => ({ id, companyId, conversationId: 'conv-1', approvalId: `approval-${id}abcdef`, origin: 'requested', at: '2026-12-04T00:00:00.000Z' })
const settle = (id: string) => ({ id, companyId: 'co1', conversationId: 'conv-1', items: [{ recordId: 'task-0000aa', action: 'complete', label: '完了にする', version: 1 }], at: '2026-12-04T00:00:00.000Z' })

test('the declaration: approval, job proposal, browser plan and mail draft are mirrorable — each with its once-only press and its tests first', () => {
  assert.deepEqual(APP_CARD_KINDS.filter(k => (k as { mirrorable?: true }).mirrorable).map(k => k.partType), [APPROVAL_CARD.partType, JOB_PROPOSAL_CARD.partType, BROWSER_PLAN_CARD.partType, MAIL_DRAFT_CARD.partType])
})

test('a mail draft and a browser plan of this company are handed as parts; another company\'s are dropped', () => {
  const mail = (id: string, companyId = 'co1') => ({ id, companyId, conversationId: 'conv-1', byAi: true, at: '2026-12-04T00:00:00.000Z', draft: {
    id: 'outbound_message-0123456789abcdef', state: 'draft', version: 1, hash: `sha256:${'a'.repeat(64)}`, channel: 'email', interactionId: null, from: 'a@x.example',
    to: [], cc: [], subject: '件名', body: '本文', bodyDeleted: false, linkCount: 0, meetingId: null, bundleId: null, sentAt: null, providerMessageId: null, lastChangedBy: 'ai', updatedAt: '2026-12-04T00:00:00Z',
  } })
  const plan = (id: string, companyId = 'co1') => ({ id, companyId, planId: `bp_${'0'.repeat(32)}`, at: '2026-12-04T00:00:00.000Z' })
  const found = storedMirroredCards({ mailDrafts: [mail('m1'), mail('m2', 'co2')], browserPlans: [plan('p1'), plan('p2', 'co2')] } as never, 'co1')
  assert.deepEqual(found.parts.map(p => p.id).sort(), ['browser-plan-p1', 'mail-draft-m1'])
  assert.equal(found.others, 0)
})

test('a stored reply: mirrorable cards of this company as parts; the others waiting only counted; another company\'s dropped', () => {
  const found = storedMirroredCards({ approvals: [approval('a1'), approval('a2', 'co2')], settleProposals: [settle('s1')] } as never, 'co1')
  assert.deepEqual(found.parts.map(p => p.id), ['approval-a1'])
  assert.equal(found.others, 1)
})

function world(shown = true) {
  const sessions = new Map<string, ChatSession>()
  const requests = [
    { id: 'req-1', state: 'yourTurn', handoff: { sessionId: 'conv-1', status: 'needsYou' } },
    { id: 'req-done', state: 'done', handoff: { sessionId: 'conv-done', status: 'finished' } },
    { id: 'req-gone', handoff: { sessionId: 'conv-gone', status: 'gone' } },
    { id: 'req-waiting', handoff: { sessionId: 'placeholder', status: 'queued' } },
  ]
  const cards = createTomariHandedCards({
    store: { read: () => ({ state: { requests } }) as never },
    shown: async () => shown,
    consultation: (_c, id) => sessions.get(id) ?? null,
  })
  return { sessions, cards }
}

const msg = (id: string, role: 'user' | 'assistant', extra: Record<string, unknown> = {}) => ({ id, role, content: '', timestamp: '2026-12-04T00:00:00.000Z', ...extra })

test('read from the handed consultation\'s history: its cards, the other cards of its latest reply with cards for ［開く］', async () => {
  const w = world()
  w.sessions.set('conv-1', { id: 'conv-1', messages: [
    msg('m1', 'assistant', { approvals: [approval('a1')] }),
    msg('m2', 'user'),
    msg('m3', 'assistant', { approvals: [approval('a2'), approval('a1')], settleProposals: [settle('s1')] }),
  ] } as never)
  // A consultation とまり did not hand on is never read (only the file's requests).
  w.sessions.set('conv-other', { id: 'conv-other', messages: [msg('x', 'assistant', { approvals: [approval('zz')] })] } as never)
  // A hand-off the file knows is gone, and one still waiting (its id a placeholder): nothing read even if such ids exist.
  w.sessions.set('conv-gone', { id: 'conv-gone', messages: [msg('g', 'assistant', { approvals: [approval('gg')] })] } as never)
  // A request the member is done with is not read (a long list never means hundreds of reads).
  w.sessions.set('conv-done', { id: 'conv-done', messages: [msg('d', 'assistant', { approvals: [approval('dd')] })] } as never)
  w.sessions.set('placeholder', { id: 'placeholder', messages: [msg('p', 'assistant', { approvals: [approval('pp')] })] } as never)
  const view = await w.cards.view('co1')
  assert.deepEqual(Object.keys(view), ['req-1'])
  assert.deepEqual(view['req-1'].parts.map(p => p.id), ['approval-a1', 'approval-a2'])
  assert.deepEqual([view['req-1'].messageId, view['req-1'].others, view['req-1'].sessionId], ['m3', 1, 'conv-1'])
})

test('nothing where とまり is not shown', async () => {
  const w = world(false)
  w.sessions.set('conv-1', { id: 'conv-1', messages: [msg('m1', 'assistant', { approvals: [approval('a1')] })] } as never)
  assert.deepEqual(await w.cards.view('co1'), {})
})

test('the IPC answers the main window only', async () => {
  const w = world()
  w.sessions.set('conv-1', { id: 'conv-1', messages: [msg('m1', 'assistant', { approvals: [approval('a1')] })] } as never)
  const handlers = new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>()
  registerTomariAskedIpc({ handle: (ch: string, fn: (event: { sender: { id: number } }, ...args: unknown[]) => unknown) => { handlers.set(ch, fn) }, on: () => {} } as never, {
    asked: {} as never, relay: {} as never, redeem: () => null, isMainWindow: id => id === 1, handedCards: w.cards,
  })
  assert.deepEqual(await handlers.get('tomari:handedCards')!({ sender: { id: 9 } }, 'co1'), {})
  assert.deepEqual(Object.keys(await handlers.get('tomari:handedCards')!({ sender: { id: 1 } }, 'co1') as object), ['req-1'])
})
