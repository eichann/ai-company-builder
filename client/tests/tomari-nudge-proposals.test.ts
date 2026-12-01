/**
 * 「知らせる案」 (とまり design 場面1 段2, N9, piece U2; client/shared/nudge-proposals.ts). Guards (each test fails when its
 * guard is removed):
 * - the AI's tool sends nothing: it only reads the やること with the turn's token and draws the card; a やること not
 *   readable, one that does not wait for that person now (next actor first, else assignee; none while it has no state),
 *   or a turn that cannot show a card give no card;
 * - only とまり's turn gets the tool (a consultation とまり handed work to does not);
 * - the press is the member's own `POST /nudges { recordId, to }` with their session — exactly those two fields, nothing
 *   else of the card (no words) —, and input not of a record / member shape sends nothing;
 * - the server's answer is read strictly: only `{ success: true, data: { sent: true } }` is "sent"; each refusal code its
 *   own outcome; anything else an error (never sent);
 * - the card survives the history like every card.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RecordTurnAccess } from '../electron/records/api'
import { nudgeProposalProvider } from '../electron/features/tomari/nudge-proposal-tool'
import { tomariTurnNarrowing } from '../electron/features/tomari/turn'
import { createNotificationsWatcher } from '../electron/features/notifications/watcher'
import { NUDGE_PROPOSAL_PART_TYPE, type NudgeProposalCardRef } from '../shared/nudge-proposals'
import { nudgeOutcomeOf } from '../shared/nudge-proposal-press'
import { appCardPartsOf, storedAppCardsOf } from '../shared/app-card-kinds'
import type { AppCardPart } from '../shared/app-card'
import { NUDGE_REFUSALS } from '../../shared/types/notifications'
import { FEATURE_OFF } from '../../shared/core/features'

const TASK = 'task-0123456789abcdef'
const TOMARI = 'tomari-conv'

type Rec = { title: string; state: string | null; fields: Record<string, unknown> }

function fakeAccess(records: Record<string, Rec>) {
  const calls: Array<{ method: string; path: string }> = []
  const access: RecordTurnAccess = {
    scope: 'act', memberTurn: true,
    async call(method, p) {
      calls.push({ method, path: p })
      const m = /^\/item\/(.+)$/.exec(p)
      const r = m && method === 'GET' ? records[decodeURIComponent(m[1])] : undefined
      if (!r) throw new Error('not found')
      return { record: { id: decodeURIComponent(m![1]), type: 'task', version: 3, ...r } }
    },
    async close() {},
  }
  return { access, calls }
}

async function tool(records: Record<string, Rec>, withCard = true) {
  const { access, calls } = fakeAccess(records)
  const cards: NudgeProposalCardRef[] = []
  const tools = (await nudgeProposalProvider('co', {
    conversationId: TOMARI, newId: () => 'card-1', now: () => new Date('2026-12-01T01:00:00.000Z'),
    ...(withCard ? { onAppCard: (p: AppCardPart) => { if (p.type === NUDGE_PROPOSAL_PART_TYPE) cards.push(p.data as NudgeProposalCardRef) } } : {}),
  })(access))!
  const run = async (input: unknown) => JSON.parse(await tools.execute('nudge_propose', input)) as { proposed?: boolean; code?: string }
  return { run, cards, calls }
}

const waiting = (fields: Record<string, unknown>, state: string | null = 'open'): Rec => ({ title: '研修資料の確認', state, fields })

test('the AI only proposes: a card naming the やること and the person it waits for, and nothing sent', async () => {
  const t = await tool({ [TASK]: waiting({ assignee: 'user_nakamura' }) })
  assert.equal((await t.run({ recordId: TASK, person: 'user_nakamura' })).proposed, true)
  assert.deepEqual(t.cards, [{
    id: 'card-1', companyId: 'co', conversationId: TOMARI, person: 'user_nakamura', recordId: TASK, recordTitle: '研修資料の確認',
    at: '2026-12-01T01:00:00.000Z',
  }])
  assert.deepEqual(t.calls.filter(c => c.method !== 'GET'), [], 'only reads reached the server')
  // The card comes back from the history as it was.
  const { fields } = storedAppCardsOf([{ type: NUDGE_PROPOSAL_PART_TYPE, data: t.cards[0] }])
  assert.deepEqual(appCardPartsOf(fields).map(p => p.data), t.cards)
})

test('no card for a やること that does not wait for that person now, one not readable, or a turn without cards', async () => {
  const t = await tool({
    [TASK]: waiting({ assignee: 'user_nakamura', next_actor: 'user_ito' }),
    'task-aaaaaaaaaaaa': waiting({ assignee: 'user_nakamura' }, null),
  })
  // The next actor comes first: the assignee is not whom it waits for.
  assert.equal((await t.run({ recordId: TASK, person: 'user_nakamura' })).code, 'NOT_WAITING')
  assert.equal((await t.run({ recordId: TASK, person: 'user_ito' })).proposed, true)
  // No state (nothing waits) → no card.
  assert.equal((await t.run({ recordId: 'task-aaaaaaaaaaaa', person: 'user_nakamura' })).code, 'NOT_WAITING')
  assert.equal((await t.run({ recordId: 'task-ffffffffffff', person: 'user_ito' })).code, 'NOT_FOUND')
  assert.equal((await t.run({ recordId: '../x', person: 'user_ito' })).code, 'BAD_INPUT')
  assert.equal(t.cards.length, 1)
  const none = await tool({ [TASK]: waiting({ assignee: 'user_nakamura' }) }, false)
  assert.equal((await none.run({ recordId: TASK, person: 'user_nakamura' })).code, 'NO_CARD')
})

test('only とまり\'s turn gets the tool, not a consultation とまり handed work to', async () => {
  const narrowing = tomariTurnNarrowing({ isTomari: id => id === TOMARI, isHanded: id => id === 'handed', reads: () => [] })
  const { access } = fakeAccess({})
  const names = async (id: string) => {
    const turn = narrowing.turnOf(id)!
    const all = await Promise.all(turn.reads!('co', { conversationId: id, onAppCard: () => {} }).map(p => p(access)))
    return all.flatMap(t => t?.specs.map(s => s.name) ?? [])
  }
  assert.ok((await names(TOMARI)).includes('nudge_propose'))
  assert.ok(!(await names('handed')).includes('nudge_propose'))
})

function watcherWith(answer: { status: number; body: unknown } | 'offline') {
  const sent: Array<{ url: string; method?: string; cookie?: string; body?: unknown }> = []
  const watcher = createNotificationsWatcher({
    baseUrl: () => 'https://acb.example.jp', cookies: () => ['s=1'], onChanged: () => {},
    setInterval: () => 0, clearInterval: () => {}, log: { warn: () => {} },
    fetch: (async (url: string, init?: RequestInit) => {
      sent.push({ url, method: init?.method, cookie: (init?.headers as Record<string, string>)?.Cookie, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (answer === 'offline') throw new Error('offline')
      return new Response(JSON.stringify(answer.body), { status: answer.status })
    }) as typeof fetch,
  })
  return { watcher, sent }
}

test('the press is the member\'s POST /nudges with exactly the やること and the person, with their session', async () => {
  const { watcher, sent } = watcherWith({ status: 200, body: { success: true, data: { sent: true } } })
  assert.deepEqual(await watcher.nudge('co', TASK, 'user_nakamura'), { kind: 'sent' })
  assert.deepEqual(sent, [{ url: 'https://acb.example.jp/api/companies/co/nudges', method: 'POST', cookie: 's=1', body: { recordId: TASK, to: 'user_nakamura' } }])
  // Not a record or member shape: nothing goes out.
  for (const [r, to] of [['../x', 'user_n'], [TASK, 'a b'], [TASK, '']]) {
    assert.equal((await watcher.nudge('co', r, to)).kind, 'error')
  }
  assert.equal(sent.length, 1)
  const off = watcherWith('offline')
  assert.equal((await off.watcher.nudge('co', TASK, 'user_n')).kind, 'error')
})

test('the server\'s answer is read strictly: only a real "sent" is sent, each refusal its own outcome', () => {
  assert.deepEqual(nudgeOutcomeOf(200, { success: true, data: { sent: true } }), { kind: 'sent' })
  assert.equal(nudgeOutcomeOf(200, { success: true, data: {} }).kind, 'error')
  assert.equal(nudgeOutcomeOf(200, null).kind, 'error')
  assert.equal(nudgeOutcomeOf(409, { code: NUDGE_REFUSALS.alreadyToday }).kind, 'alreadyToday')
  assert.equal(nudgeOutcomeOf(409, { code: NUDGE_REFUSALS.notWaiting }).kind, 'notWaiting')
  assert.equal(nudgeOutcomeOf(409, { code: NUDGE_REFUSALS.cannotRead }).kind, 'cannotRead')
  assert.equal(nudgeOutcomeOf(404, { code: NUDGE_REFUSALS.notFound }).kind, 'gone')
  assert.equal(nudgeOutcomeOf(409, { code: FEATURE_OFF.code }).kind, 'off')
  // An older server without the route: plain words, never "sent".
  const old = nudgeOutcomeOf(404, { error: 'Not Found' })
  assert.equal(old.kind, 'error')
  assert.match((old as { text: string }).text, /対応していません/)
  assert.equal(nudgeOutcomeOf(500, {}).kind, 'error')
})
