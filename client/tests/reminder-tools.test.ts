// 任せた催促 for the AI (features/reminders/tools.ts). Guards: only in the member's own turn, only that member's, never said to be none
// when it is not known, and a card is the most the AI can do about one.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reminderToolsProvider, type ReminderToolDeps } from '../electron/features/reminders/tools'
import { REMINDER_CARD } from '../shared/reminder-card'
import type { AppCardPart } from '../shared/app-card'
import type { RecordTurnAccess } from '../electron/records/api'
import type { ReminderItem } from '../shared/reminder-views'

const STEPS = [{ name: '1次承認', people: [{ name: '柏木', seenAs: '柏木 透' }] }]
const ITEMS: ReminderItem[] = [
  { recordId: 'request-000001', title: '研修の契約', row: { is: 'going', steps: STEPS, turn: { step: 0, people: ['柏木'] }, next: { from: '2026-12-16T10:00', until: '2026-12-16T17:00' }, enough: false } },
  { recordId: 'request-000002', title: '備品', row: { is: 'ended', why: '「承認」になっていたので、催促を止めました。' } },
]
async function turn(o: { access?: Partial<RecordTurnAccess>; items?: ReminderToolDeps['items']; noCard?: boolean } = {}) {
  const w = { me: 'me' as string | null, cards: [] as AppCardPart[], calls: 0 }
  const access = { scope: 'act', memberTurn: true, boundToRun: false, call: async () => { w.calls++; return {} }, close: async () => {}, ...o.access } as RecordTurnAccess
  const provider = reminderToolsProvider('co', { items: o.items ?? (async () => ({ member: 'me', items: ITEMS })), userId: () => w.me }, o.noCard ? undefined : c => { w.cards.push(c) })
  const tools = await provider(access)
  return { w, access, tools, ask: async (name: string, input: unknown = {}) => JSON.parse(await tools!.execute(name, input) as string) }
}

test('what the member entrusted is answered in one line each, its words as text from outside', async () => {
  const { ask } = await turn()
  const a = await ask('reminders_list')
  assert.equal(a.checked, true)
  assert.deepEqual(a.items, [
    { recordId: 'request-000001', title: { outside: '研修の契約' }, going: true, now: { outside: '柏木さんの承認を待っています・次の催促は 12/16（水） 10:00〜17:00' } },
    { recordId: 'request-000002', title: { outside: '備品' }, going: false, now: { outside: '「承認」になっていたので、催促を止めました' } },
  ])
})

test('a turn nobody started, or a run’s, has neither tool; without a card to show, only the list', async () => {
  assert.equal((await turn({ access: { memberTurn: false } })).tools, null)
  assert.equal((await turn({ access: { boundToRun: true } })).tools, null)
  assert.deepEqual((await turn({ noCard: true })).tools!.specs.map(s => s.name), ['reminders_list'])
})

test('not known, or another member’s: said so, never 「ありません」', async () => {
  for (const items of [async () => null, async () => { throw new Error('x') }, async () => ({ member: 'other', items: ITEMS })]) {
    const { ask, w } = await turn({ items })
    assert.equal((await ask('reminders_list')).checked, false)
    assert.equal((await ask('reminders_show', { recordId: 'request-000001' })).checked, false)
    assert.deepEqual(w.cards, [])
  }
  // Signed in as somebody else since the turn began, whose own list it would be.
  const { ask, w } = await turn({ items: async () => ({ member: 'other', items: ITEMS }) })
  w.me = 'other'
  assert.equal((await ask('reminders_list')).checked, false)
  // …or while their list was being read: it was the one before's.
  const left = await turn({ items: async () => { left.w.me = 'other'; return { member: 'me', items: ITEMS } } })
  assert.equal((await left.ask('reminders_show', { recordId: 'request-000001' })).checked, false)
  assert.deepEqual(left.w.cards, [])
})

test('asked to stop one, the AI shows the card and nothing else: it holds the record alone', async () => {
  const { ask, w } = await turn()
  const said = await ask('reminders_show', { recordId: 'request-000001' })
  assert.match(said.shown, /まだ何も止めていません/)
  assert.equal(w.cards.length, 1)
  const card = REMINDER_CARD.read(w.cards[0].data)!
  assert.deepEqual({ ...card, id: '' }, { id: '', companyId: 'co', recordId: 'request-000001' })
  assert.deepEqual(Object.keys(w.cards[0].data).sort(), ['companyId', 'id', 'recordId'])
  assert.equal(w.calls, 0, 'the server is asked for nothing')
  assert.ok((await ask('reminders_show', { recordId: 'request-000009' })).error)
  assert.equal(w.cards.length, 1)
})

test('the chase tool is there only where a chase can be read, and shows the reminder’s own card only when one was entrusted', async () => {
  const asked: unknown[] = []
  let answer: { say: string; recordId?: string } = { say: '読めませんでした。' }
  const names = async (ready: () => boolean) => {
    const cards: AppCardPart[] = []
    const provider = reminderToolsProvider('co', { items: async () => null, userId: () => 'me', chase: { ready, entrust: async (_c, ask) => { asked.push(ask); return answer as { recordId: string; say: string } } } }, c => { cards.push(c) })
    const tools = (await provider({ scope: 'act', memberTurn: true, boundToRun: false, call: async () => ({}), close: async () => {} } as unknown as RecordTurnAccess))!
    return { tools, cards, names: tools.specs.map(s => s.name) }
  }
  const input = { title: 't', number: 'R-7', site: 'site.example' }
  const none = await names(() => false)
  assert.equal(none.names.includes('chase_entrust'), false)
  assert.ok(JSON.parse(await none.tools.execute('chase_entrust', input) as string).error)
  assert.deepEqual(asked, [])
  const w = await names(() => true)
  await w.tools.execute('chase_entrust', input)
  assert.deepEqual([asked, w.cards], [[input], []])
  answer = { say: '任されました。', recordId: 'request-000001' }
  await w.tools.execute('chase_entrust', input)
  assert.deepEqual(REMINDER_CARD.read(w.cards[0].data)!.recordId, 'request-000001')
})

test('a card of 見守り alone is not spoken of as a reminder', async () => {
  const provider = reminderToolsProvider('co', {
    items: async () => ({ member: 'me', items: [] }), userId: () => 'me',
    watch: { ready: () => true, start: async () => ({ say: '' }), items: async () => ({ member: 'me', items: [{ watch: true, id: 'w1', about: 'a', until: 'u', site: 's.example', due: null, ended: null, unsure: false, looked: null }], records: new Map([['w1', 'request-000003']]) }) },
  }, () => {})
  const tools = (await provider({ scope: 'act', memberTurn: true, boundToRun: false, call: async () => ({}), close: async () => {} } as unknown as RecordTurnAccess))!
  const said = JSON.parse(await tools.execute('reminders_show', { recordId: 'request-000003' }) as string).shown
  assert.match(said, /［見守りをやめる］/)
  assert.doesNotMatch(said, /催促/)
})
