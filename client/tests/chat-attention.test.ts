// The chat's Mac notification and badge (chat UI memo 2026-12-16 item 3, owner decision 2026-12-16): no content, at most
// 5 a day of finished work and 20 of 「あなたの番」 per company on this PC (coordinator's choice 2026-12-24, told to the owner), one per consultation until it is opened, the badge counting what waits now; main
// writes before it shows and only the main window may report.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CHAT_ATTENTION_DONE_PER_DAY, CHAT_ATTENTION_WAITS_PER_DAY, chatAttentionMemoryOf, chatAttentionReportOf, decideChatAttention, EMPTY_CHAT_ATTENTION, type ChatAttentionMemory, type ChatAttentionReport,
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

for (const [kind, item, cap] of [['finished work', done, CHAT_ATTENTION_DONE_PER_DAY], ['「あなたの番」', waits, CHAT_ATTENTION_WAITS_PER_DAY]] as const) {
  test(`${kind}: at most ${cap} a day; past it nothing is shown later in a burst; the next day starts again`, () => {
    const day = '2026-12-16'
    let m = EMPTY_CHAT_ATTENTION
    let shown = 0
    for (let i = 0; i < cap + 3; i++) {
      const d = decideChatAttention(m, report([item(`c${i}`)]), day)
      if (d.notice) shown++
      m = d.memory
    }
    assert.equal(shown, cap)
    const sameDay = decideChatAttention(m, report([item('late')]), day)
    assert.equal(sameDay.notice, null)
    assert.equal(decideChatAttention(sameDay.memory, report([item('late')]), '2026-12-17').notice, null, 'counted as told: no burst the next morning')
    assert.ok(decideChatAttention(sameDay.memory, report([item('new')]), '2026-12-17').notice)
    assert.equal(decideChatAttention({ ...m, day: '2026-12-18' }, report([item('x')]), day).notice, null, 'a clock gone back counts as used up')
    const back = decideChatAttention(m, report([item('y')]), '2026-12-15')
    assert.equal(back.notice, null)
    assert.equal(decideChatAttention(back.memory, report([item('z')]), day).notice, null, 'forward again: the day keeps its count, none past the cap')
  })
}

test('the two caps are apart: finished work used up leaves 「あなたの番」 told, and the words count only what is told', () => {
  const day = '2026-12-16'
  const doneUsed: ChatAttentionMemory = { day, count: CHAT_ATTENTION_DONE_PER_DAY, waits: 0, told: [] }
  const d = decideChatAttention(doneUsed, report([waits('a'), done('b')]), day)
  assert.match(d.notice?.body ?? '', /1 件の相談があなたを待っています/)
  assert.doesNotMatch(d.notice?.body ?? '', /終わりました/)
  assert.deepEqual([d.memory.count, d.memory.waits], [CHAT_ATTENTION_DONE_PER_DAY, 1])
  const waitsUsed: ChatAttentionMemory = { day, count: 0, waits: CHAT_ATTENTION_WAITS_PER_DAY, told: [] }
  assert.doesNotMatch(decideChatAttention(waitsUsed, report([waits('a'), done('b')]), day).notice?.body ?? '待っています', /待っています/)
})

test('one run\'s second wait is new once the AI went on between them; the same wait is told once', () => {
  const day = '2026-12-16'
  const first = decideChatAttention(EMPTY_CHAT_ATTENTION, report([waits('a')]), day)
  assert.ok(first.notice)
  const still = decideChatAttention(first.memory, report([waits('a')]), day)
  assert.equal(still.notice, null)
  const working = decideChatAttention(still.memory, report([]), day)
  assert.ok(decideChatAttention(working.memory, report([waits('a')]), day).notice)
})

test('what an app from before the second count wrote is read on: its count holds, the new one starts at none', () => {
  assert.deepEqual(chatAttentionMemoryOf({ day: '2026-12-24', count: 5, told: ['a'] }), { day: '2026-12-24', count: 5, waits: 0, told: ['a'] })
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
  for (const stored of [[], 'x', { co: null }, { co: { day: '2026-12-16', count: 'five', told: [] } }, { co: { day: '2026-12-16', count: 1, waits: 'x', told: [] } }]) {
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
