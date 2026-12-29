/**
 * 「予定の案」 (client/shared/calendar-entry.ts, shared/core/calendar-entry.ts). Guards (each test fails when its guard is removed):
 * - the AI's tool exists only where the member is present and a card can be shown — never an unattended run, a step or a
 *   turn that only reads — for both agents (an `act` and a `read` token), and writes nothing: it never calls the server;
 * - the card holds exactly what would be written, and a stored card is read strictly;
 * - the press is the member's own with their session: the card's values and nothing else; anything odd is never sent.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RecordTurnAccess } from '../electron/records/api'
import { calendarEntryProvider, CALENDAR_ENTRY_TOOL_NAME } from '../electron/records/calendar-entry-tool'
import { createChatServerConfig, type ChatServerConfigDeps } from '../electron/features/chat/server-config'
import { registerCalendarIpc } from '../electron/features/calendar/ipc'
import { calendarEntryWhen, readCalendarEntryCard, CALENDAR_ENTRY_PART_TYPE, type CalendarEntryCardRef } from '../shared/calendar-entry'
import { coreTypeDefinitions } from '../../shared/core/core-types'
import type { AppCardPart } from '../shared/app-card'

function fakeAccess(opts: { scope?: 'read' | 'act'; boundToRun?: boolean; canWrite?: boolean } = {}) {
  const calls: string[] = []
  const access: RecordTurnAccess = {
    scope: opts.scope ?? 'act', memberTurn: opts.scope !== 'read', ...(opts.boundToRun ? { boundToRun: true } : {}),
    async call(method, p) {
      calls.push(`${method} ${p}`)
      if (p === '/types') return { types: coreTypeDefinitions().map(definition => ({ definition })), ...(opts.canWrite === false ? {} : { calendarEntries: true }) }
      if (p === '/plugins') return { plugins: [] }
      return {}
    },
    async close() {},
  }
  return { access, calls }
}

const ENTRY = { title: '見積もりの打ち合わせ', date: '2026-12-23', start: '14:00', end: '15:00', location: '会議室A', memo: '持ち物\n資料2部' }
const CARD: CalendarEntryCardRef = { id: '11111111-2222-4333-8444-555555555555', companyId: 'co', ...ENTRY }

test('the tool puts the card with exactly the given values and calls nothing; a bad input makes no card', async () => {
  const cards: CalendarEntryCardRef[] = []
  const { access, calls } = fakeAccess()
  const made = await calendarEntryProvider('co', { newId: () => CARD.id, onAppCard: (p: AppCardPart) => { if (p.type === CALENDAR_ENTRY_PART_TYPE) cards.push(p.data as CalendarEntryCardRef) } })(access, undefined, { features: {} as never, calendarEntries: true })
  const run = async (input: unknown) => JSON.parse(await made!.execute(CALENDAR_ENTRY_TOOL_NAME, input)) as { proposed?: boolean; code?: string }
  assert.equal((await run(ENTRY)).proposed, true)
  assert.deepEqual(cards, [CARD])
  assert.deepEqual(readCalendarEntryCard(cards[0]), CARD)
  assert.deepEqual(calls, [])
  for (const bad of [{ end: '14:00' }, { date: '2026-02-30' }, { title: '  ' }, { title: '二\n行' }, { location: 'a\u200bb' }, { attendees: ['x@example.com'] }]) {
    assert.equal((await run({ ...ENTRY, ...bad })).code, 'BAD_INPUT', JSON.stringify(bad))
  }
  assert.equal(cards.length, 1)
})

test('both agents get it where the member is present; never an unattended run, a step, or a turn without a card', async () => {
  const toolNames = async (opts: { actions?: boolean; boundToRun?: boolean; present?: boolean; card?: boolean; canWrite?: boolean }) => {
    const { access } = fakeAccess({ scope: opts.actions === false ? 'read' : 'act', boundToRun: opts.boundToRun, canWrite: opts.canWrite })
    const deps = { records: { openTurnFor: async () => ({ access }) }, history: { get: () => undefined, patch: () => null }, privateFolders: { readable: () => [] }, claudeCli: {}, shellEnv: {} } as unknown as ChatServerConfigDeps
    const tools = await createChatServerConfig(deps).createRecordTools!({
      companyId: 'co', conversationId: 'conv-1', agent: 'claude-code', actions: opts.actions !== false,
      jobProposals: opts.present !== false, ...(opts.card === false ? {} : { onAppCard: () => {} }),
    })
    assert.ok(tools && !('unavailable' in tools))
    return tools.specs.map(s => s.name)
  }
  const has = async (opts: Parameters<typeof toolNames>[0]) => (await toolNames(opts)).includes(CALENDAR_ENTRY_TOOL_NAME)
  assert.equal(await has({}), true)
  assert.equal(await has({ actions: false }), true, 'a read token (Codex) proposes too: the tool writes nothing')
  assert.equal(await has({ present: false }), false, 'an unattended step or run')
  assert.equal(await has({ boundToRun: true }), false, 'a run-bound token')
  assert.equal(await has({ card: false }), false)
  assert.equal(await has({ canWrite: false }), false, 'a company that cannot write calendars, or an older server')
})

test('characters that draw nothing are refused; emoji made with joiners and selectors are kept', () => {
  for (const hidden of ['\u00ad', '\u034f', '\u061c', '\u115f', '\u180e', '\u2062', '\u3164', '\ufff9', '\ufffb', '\u{e0041}', '\u{1d173}']) {
    assert.equal(readCalendarEntryCard({ ...CARD, title: `打ち合わせ${hidden}の件` }), undefined, hidden.codePointAt(0)!.toString(16))
  }
  for (const emoji of ['\u{1f468}\u200d\u{1f4bb}', '\u2764\ufe0f', '\u845b\u{e0100}']) assert.ok(readCalendarEntryCard({ ...CARD, title: `打ち合わせ${emoji}` }), emoji)
})

test('a stored card is read strictly and says the date and times it will write', () => {
  assert.equal(readCalendarEntryCard({ ...CARD, id: 'x' }), undefined)
  assert.equal(readCalendarEntryCard({ ...CARD, end: '13:00' }), undefined)
  assert.equal(readCalendarEntryCard({ ...CARD, companyId: '' }), undefined)
  assert.equal(calendarEntryWhen(CARD), '2026年12月23日（水）14:00〜15:00')
})

test('the press sends the card\'s values with the member\'s session; anything odd is never sent', async () => {
  const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()
  const sent: Array<{ method: string; url: string; cookie: string; body: unknown }> = []
  registerCalendarIpc({ handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) => { handlers.set(channel, fn) } } as never, {
    baseUrl: () => 'https://acb.example', cookies: () => ['session=abc'], log: { warn: () => {} },
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ method: init.method!, url, cookie: (init.headers as Record<string, string>).Cookie, body: init.body ? JSON.parse(init.body as string) : null })
      return new Response(JSON.stringify({ success: true, data: { outcome: 'added' } }))
    }) as typeof fetch,
  })
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args)
  assert.deepEqual(await call('calendar:putEntry', 'co', CARD.id, { ...ENTRY, attendees: ['x@example.com'] }), { success: true, data: { outcome: 'added' } })
  await call('calendar:removeEntry', 'co', CARD.id)
  const url = `https://acb.example/api/companies/co/me/calendar/entries/${CARD.id}`
  assert.deepEqual(sent, [
    { method: 'PUT', url, cookie: 'session=abc', body: ENTRY },
    { method: 'DELETE', url, cookie: 'session=abc', body: null },
  ])
  for (const args of [['co', '../../me', ENTRY], ['co', CARD.id, { ...ENTRY, end: '09:00' }], ['', CARD.id, ENTRY]]) {
    assert.deepEqual(await call('calendar:putEntry', ...args), { success: false, offline: false, status: null })
  }
  await call('calendar:removeEntry', 'co', 'a/b')
  assert.equal(sent.length, 2)
})
