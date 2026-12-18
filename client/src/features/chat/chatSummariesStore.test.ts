// The window's one reader of the conversation summaries (chatSummariesStore.ts). The owner's startup of 0.7.8
// (2026-12-04) asked main for the whole list 450 times: every open tab's save sent a change notice, and the list,
// a record's 「つながっているもの」 and each open tab asked again on their own. These pin that the list is read once on
// mount and once per change notice, that notices during a request share one follow-up, and that no answer is older
// than the last notice its asker saw.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ChatHistoryChange, ChatSessionSummary } from '../../../shared/chat-history'
import { createChatSummariesStore, type ChatSummariesPort } from './chatSummariesStore'

const COMPANY = 'company-a'
const settle = () => new Promise(resolve => setTimeout(resolve, 0))

/** A fake main: counts the requests and answers each when the test says so, with the version of the list at that moment. */
function fakeMain() {
  const pending: Array<{ resolve: (s: ChatSessionSummary[]) => void; reject: (e: unknown) => void; version: number }> = []
  const listeners = new Set<(change: ChatHistoryChange) => void>()
  let version = 0
  const summaries = (v: number) => [{ id: `s-${v}`, companyId: COMPANY, title: `v${v}`, createdAt: '', updatedAt: '', messageCount: 1, sent: true, preview: '' }] as ChatSessionSummary[]
  const port: ChatSummariesPort = {
    getChatSessionSummaries: () => new Promise((resolve, reject) => pending.push({ resolve, reject, version })),
    onChatHistoryChanged: callback => { listeners.add(callback); return () => listeners.delete(callback) },
  }
  return {
    port,
    requests: () => pending.length,
    /** A save in main: the list changes and the notice goes out. */
    change(companyId = COMPANY) { version += 1; for (const l of listeners) l({ companyId, sessionId: 'x', kind: 'save' }) },
    async answer(i: number) { const p = pending[i]; p.resolve(summaries(p.version)); await settle() },
    async fail(i: number) { pending[i].reject(new Error('read failed')); await settle() },
  }
}
const titles = (list: ChatSessionSummary[][]) => list.map(s => s[0]?.title)

test('the list is read once on mount, however many screens subscribe and tabs ask at the same time', async () => {
  const main = fakeMain()
  const store = createChatSummariesStore(() => main.port)
  const list: ChatSessionSummary[][] = []
  const record: ChatSessionSummary[][] = []
  store.subscribe(COMPANY, { next: s => list.push(s) })
  store.subscribe(COMPANY, { next: s => record.push(s) })
  const tabs = Array.from({ length: 40 }, () => store.read(COMPANY))
  await settle()
  assert.equal(main.requests(), 1)
  await main.answer(0)
  assert.deepEqual(titles(list), ['v0'])
  assert.deepEqual(titles(record), ['v0'])
  assert.deepEqual(titles(await Promise.all(tabs)).filter(t => t !== 'v0'), [])
  // Asked again with nothing changed: the last answer, no request.
  assert.equal((await store.read(COMPANY))[0].title, 'v0')
  assert.equal(main.requests(), 1)
})

test('one request per change notice; notices while a request runs share one follow-up that starts after the last of them', async () => {
  const main = fakeMain()
  const store = createChatSummariesStore(() => main.port)
  const list: ChatSessionSummary[][] = []
  store.subscribe(COMPANY, { next: s => list.push(s) })
  await settle()
  await main.answer(0)
  main.change()
  await settle()
  assert.equal(main.requests(), 2, 'a notice reads the list again')
  // 40 tabs saved while that request ran: one more request, after it, with all their changes.
  for (let i = 0; i < 40; i++) main.change()
  await settle()
  assert.equal(main.requests(), 2, 'nothing more while the request runs')
  await main.answer(1)
  assert.equal(main.requests(), 3, 'one follow-up for all forty')
  await main.answer(2)
  assert.deepEqual(titles(list), ['v0', 'v1', 'v41'])
  assert.equal(main.requests(), 3)
})

test('a tab whose conversation changed elsewhere gets an answer from a request started after the change, never the one already running', async () => {
  const main = fakeMain()
  const store = createChatSummariesStore(() => main.port)
  store.subscribe(COMPANY, { next: () => {} })
  await settle()
  const fresh = store.readFresh(COMPANY)
  await settle()
  await main.answer(0)
  assert.equal(main.requests(), 2)
  main.change()
  await main.answer(1)
  assert.equal((await fresh)[0].title, 'v0', 'the request started before the change was not used')
  // A plain read after a notice never gets the answer of a request that started before it.
  const later = store.read(COMPANY)
  await settle()
  await main.answer(main.requests() - 1)
  assert.equal((await later)[0].title, 'v1')
})

test('a failed read reaches the list (its 再読み込み), and the next ask reads again', async () => {
  const main = fakeMain()
  const store = createChatSummariesStore(() => main.port)
  const errors: unknown[] = []
  store.subscribe(COMPANY, { next: () => {}, error: e => errors.push(e) })
  await settle()
  await main.fail(0)
  assert.equal(errors.length, 1)
  const again = store.readFresh(COMPANY)
  await settle()
  await main.answer(1)
  assert.equal((await again)[0].title, 'v0')
})

test('another company\'s notice reads nothing for this one', async () => {
  const main = fakeMain()
  const store = createChatSummariesStore(() => main.port)
  store.subscribe(COMPANY, { next: () => {} })
  await settle()
  await main.answer(0)
  main.change('company-b')
  await settle()
  assert.equal(main.requests(), 1)
})
