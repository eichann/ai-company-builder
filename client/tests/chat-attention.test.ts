// The chat's Mac notification and badge (chat UI memo 2026-12-16 item 3, owner decision 2026-12-16): no content, at most
// 5 a day per company on this PC, one per consultation until it is opened, the badge counting what waits now; main
// writes before it shows and only the main window may report.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CHAT_ATTENTION_PER_DAY, chatAttentionReportOf, decideChatAttention, EMPTY_CHAT_ATTENTION, type ChatAttentionMemory, type ChatAttentionReport,
} from '../shared/chat-attention'
import { registerChatAttentionIpc } from '../electron/features/chat-attention/ipc'

const waits = (id: string) => ({ conversationId: id, kind: 'waits' as const })
const done = (id: string) => ({ conversationId: id, kind: 'done' as const })
const report = (items: ChatAttentionReport['items'], shown: string | null = null): ChatAttentionReport => ({ items, shown })

test('a notice says how many and where, never which consultation or what it holds', () => {
  const d = decideChatAttention(EMPTY_CHAT_ATTENTION, report([waits('conv-secret-title'), done('conv-b')]), '2026-12-16')
  assert.ok(d.notice)
  assert.match(d.notice.body, /1 件の相談があなたを待っています/)
  assert.match(d.notice.body, /1 件の作業が終わりました/)
  assert.doesNotMatch(`${d.notice.title}${d.notice.body}`, /conv-/)
  assert.equal(d.badge, 2)
})

test('one notice per consultation until it is opened; opened, it may be told again', () => {
  const day = '2026-12-16'
  let m: ChatAttentionMemory = decideChatAttention(EMPTY_CHAT_ATTENTION, report([waits('a')]), day).memory
  const again = decideChatAttention(m, report([waits('a')]), day)
  assert.equal(again.notice, null, 'still waiting, already told')
  assert.equal(again.badge, 1, 'the badge still counts it')
  m = decideChatAttention(again.memory, report([waits('a')], 'a'), day).memory // the member opened it
  m = decideChatAttention(m, report([]), day).memory
  assert.ok(decideChatAttention(m, report([done('a')]), day).notice, 'wants the member again after being opened')
})

test('the consultation on screen is never told, nor later when the member leaves it unanswered; the badge still counts it', () => {
  const d = decideChatAttention(EMPTY_CHAT_ATTENTION, report([waits('a')], 'a'), '2026-12-16')
  assert.equal(d.notice, null)
  assert.equal(d.badge, 1)
  assert.equal(decideChatAttention(d.memory, report([waits('a')], 'b'), '2026-12-16').notice, null)
})

test('at most 5 a day; past it nothing is shown later in a burst; the next day starts again', () => {
  const day = '2026-12-16'
  let m = EMPTY_CHAT_ATTENTION
  let shown = 0
  for (let i = 0; i < CHAT_ATTENTION_PER_DAY + 3; i++) {
    const d = decideChatAttention(m, report([waits(`c${i}`)]), day)
    if (d.notice) shown++
    m = d.memory
  }
  assert.equal(shown, CHAT_ATTENTION_PER_DAY)
  const sameDay = decideChatAttention(m, report([waits('late')]), day)
  assert.equal(sameDay.notice, null)
  assert.equal(decideChatAttention(sameDay.memory, report([waits('late')]), '2026-12-17').notice, null, 'counted as told: no burst the next morning')
  assert.ok(decideChatAttention(sameDay.memory, report([waits('new')]), '2026-12-17').notice)
  assert.equal(decideChatAttention({ ...m, day: '2026-12-18' }, report([waits('x')]), day).notice, null, 'a clock gone back counts as used up')
  const back = decideChatAttention(m, report([waits('y')]), '2026-12-15')
  assert.equal(back.notice, null)
  assert.equal(decideChatAttention(back.memory, report([waits('z')]), day).notice, null, 'forward again: the day keeps its count, no sixth')
})

test('a malformed report is read as nothing', () => {
  assert.deepEqual(chatAttentionReportOf({ items: [{ conversationId: '../x', kind: 'waits' }, { conversationId: 'a', kind: 'other' }], shown: 5 }), { items: [], shown: null })
})

test('chatAttention:report: the main window only; written before shown, not written → not shown', () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) }, on: () => {} }
  let stored: unknown = null
  let failing = false
  const shown: string[] = []
  const badges: number[] = []
  registerChatAttentionIpc(ipc as never, {
    isMainWindow: id => id === 1,
    store: { load: () => stored, save: r => { if (failing) throw new Error('disk full'); stored = r } },
    notify: n => { shown.push(n.body) },
    setBadge: n => { badges.push(n) },
    now: () => new Date(2026, 11, 16, 10),
  })
  const handle = handlers.get('chatAttention:report')!
  handle({ sender: { id: 2 } }, 'co', report([waits('a')]))
  assert.deepEqual([shown.length, badges.length], [0, 0])
  failing = true
  handle({ sender: { id: 1 } }, 'co', report([waits('a')]))
  assert.equal(shown.length, 0)
  failing = false
  handle({ sender: { id: 1 } }, 'co', report([waits('a')]))
  handle({ sender: { id: 1 } }, 'co', report([waits('a')]))
  assert.equal(shown.length, 1)
  assert.deepEqual(badges, [1, 1, 1])
})

test('chatAttention:report: what was told cannot be read → the badge only, no notice, the file left as it is', () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) }, on: () => {} }
  const shown: string[] = []
  const badges: number[] = []
  let saves = 0
  registerChatAttentionIpc(ipc as never, {
    isMainWindow: () => true,
    store: { load: () => { throw new SyntaxError('Unexpected end of JSON input') }, save: () => { saves++ } },
    notify: n => { shown.push(n.body) },
    setBadge: n => { badges.push(n) },
  })
  handlers.get('chatAttention:report')!({ sender: { id: 1 } }, 'co', report([waits('a'), done('b')]))
  assert.deepEqual([shown.length, saves, badges], [0, 0, [2]])
  for (const stored of [[], 'x', { co: null }, { co: { day: '2026-12-16', count: 'five', told: [] } }]) {
    const again = new Map<string, (...args: unknown[]) => unknown>()
    let notified = 0
    let written = 0
    registerChatAttentionIpc({ handle: (channel: string, fn: (...args: unknown[]) => unknown) => { again.set(channel, fn) }, on: () => {} } as never, {
      isMainWindow: () => true, store: { load: () => stored, save: () => { written++ } }, notify: () => { notified++ }, setBadge: () => {},
    })
    again.get('chatAttention:report')!({ sender: { id: 1 } }, 'co', report([waits('a')]))
    assert.deepEqual([notified, written], [0, 0], JSON.stringify(stored))
  }
})
