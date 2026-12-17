// Records the AI names in a reply (`[件名](acb-record:<id>)`, owner decision 2026-12-17; chat-ui-and-history.md
// "Records named in a reply"). Protects: the notation is read in one place and ordinary links keep react-markdown's
// URL check; the title shown is the server's, never the AI's; every record the member cannot read — another company's,
// someone's 「持ち主だけ」, a list they are not on, a made-up id — is one answer, 「見られない記録」; mentions drawn together
// are asked in one request and answers are kept (no request per re-render).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import { keepRecordMentions, recordMentionHref, recordMentionOf, RECORD_MENTION_INSTRUCTIONS } from '../shared/record-mentions'
import { createRecordMentionResolver, FRESH_MS, recordMentionLookOf } from '../src/features/chat/recordMentions'
import { createRecordViewsApi } from '../electron/features/record-views/ipc'
import { recordsInstructions } from '../electron/records/tools'
import type { ConsultationTopicsResult } from '../shared/consultation-topics'

test('the notation: a record id after acb-record: is a mention; anything else after it is a mention of nothing', () => {
  assert.deepEqual(recordMentionOf('acb-record:task-0123ab'), { recordId: 'task-0123ab' })
  assert.deepEqual(recordMentionOf(recordMentionHref('deal-0000bb')), { recordId: 'deal-0000bb' })
  // The scheme in any case is a mention (else a stripped link would show the AI's words like one).
  assert.deepEqual(recordMentionOf('ACB-Record:task-0123ab'), { recordId: 'task-0123ab' })
  for (const bad of ['acb-record:', 'acb-record:../x', 'acb-record:task-0123ab?x=1', 'acb-record:TASK-0123AB', 'acb-record:task-01 23ab']) {
    assert.deepEqual(recordMentionOf(bad), { recordId: null }, bad)
  }
  for (const other of ['https://example.com', 'task-0123ab', 'acb-recordtask-0123ab', 'javascript:alert(1)', undefined, null, 3]) {
    assert.equal(recordMentionOf(other), null, String(other))
  }
})

test('the Markdown keeps a record\'s address for the link only; every other address is checked as before', () => {
  const transform = keepRecordMentions(defaultUrlTransform)
  assert.equal(transform('acb-record:task-0123ab', 'href'), 'acb-record:task-0123ab')
  assert.equal(transform('acb-record:task-0123ab', 'src'), '')
  assert.equal(transform('javascript:alert(1)', 'href'), '')
  assert.equal(transform('https://example.com/a', 'href'), 'https://example.com/a')
  // Through react-markdown itself: without the transform the address never reaches the link component.
  const seen: Array<string | undefined> = []
  const a = ({ href }: { href?: string }) => { seen.push(href); return null }
  renderToStaticMarkup(createElement(Markdown, { urlTransform: transform, components: { a } }, '[x](acb-record:task-0123ab) [y](javascript:alert(1))'))
  assert.deepEqual(seen, ['acb-record:task-0123ab', ''])
})

test('the AI is told the notation once, with the record tools', () => {
  const said = recordsInstructions()
  assert.ok(said.includes(RECORD_MENTION_INSTRUCTIONS))
  assert.equal(said.split('acb-record:<id>').length - 1, 1)
})

test('the title is the server\'s (a 案件\'s too); null — not readable — is 「見られない記録」', () => {
  assert.deepEqual(recordMentionLookOf(undefined), { kind: 'pending' })
  assert.deepEqual(recordMentionLookOf(null), { kind: 'unseen' })
  const own = { id: 'task-0123ab', title: '見積書を直す', thing: 'task' as const, typeLabel: null, kindName: 'やること' }
  assert.deepEqual(recordMentionLookOf({ own, bundle: null }), { kind: 'record', title: '見積書を直す' })
  // A 案件 answers as its bundle look: its own title.
  assert.deepEqual(recordMentionLookOf({ own: null, bundle: { ...own, id: 'deal-0000bb', title: '株式会社サンプル', thing: 'bundle' } }), { kind: 'record', title: '株式会社サンプル' })
})

/** Main's real `recordViews:topics` over a server that answers like `POST /records/topics` does for this member. */
function mainOverServer(readable: Record<string, string>) {
  const asked: string[][] = []
  const api = createRecordViewsApi({
    baseUrl: () => 'https://acb.test', cookies: () => ['session=abc'], log: { warn: () => {} },
    fetch: (async (url: string, init: RequestInit = {}) => {
      const path = new URL(url).pathname
      if (path.endsWith('/records/types')) return new Response(JSON.stringify({ data: { types: [] } }), { status: 200 })
      const ids = (JSON.parse(String(init.body)) as { ids: string[] }).ids
      asked.push(ids)
      const summary = (id: string) => ({ id, type: id.split('-')[0], typeVersion: 1, title: readable[id], summary: '', path: null, state: 'todo', fields: {}, version: 1, updatedAt: '2026-12-17' })
      return new Response(JSON.stringify({ data: { topics: Object.fromEntries(ids.map(id => [id, readable[id] ? { record: summary(id), bundle: null } : null])) } }), { status: 200 })
    }) as unknown as typeof fetch,
  })
  return { reads: (companyId: string, ids: string[]) => api.topics(companyId, ids), asked }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

test('through main: what the server cannot show this member is 「見られない記録」, whatever the AI wrote; one request for all', async () => {
  // The server answers null for another company's record, someone's 持ち主だけ and a list the member is not on
  // (server/tests/unit/record-topics.test.ts, the permission matrix's CROSS row): the app adds nothing to that.
  const { reads, asked } = mainOverServer({ 'task-0000aa': '見積書を直す（今の件名）' })
  const resolver = createRecordMentionResolver(reads)
  const ids = ['task-0000aa', 'task-otherco1', 'task-ownonly1', 'task-members1', 'task-madeup01']
  let heard = 0
  for (const id of ids) resolver.subscribe('u1', 'co1', id, () => { heard++ })
  await settle(); await settle()
  assert.deepEqual(asked, [ids], 'every mention drawn together goes in one request')
  assert.deepEqual(resolver.look('u1', 'co1', 'task-0000aa'), { kind: 'record', title: '見積書を直す（今の件名）' })
  for (const id of ids.slice(1)) assert.deepEqual(resolver.look('u1', 'co1', id), { kind: 'unseen' }, id)
  assert.ok(heard > 0)
})

test('answers are kept: drawing again asks nothing until FRESH_MS has passed; an offline answer is asked again', async () => {
  let clock = 1_000
  const calls: string[][] = []
  let offline = true
  const reads = async (_c: string, ids: string[]): Promise<ConsultationTopicsResult> => {
    calls.push(ids)
    if (offline) return { success: false, offline: true, error: 'x' }
    return { success: true, topics: Object.fromEntries(ids.map(id => [id, null])) }
  }
  const resolver = createRecordMentionResolver(reads, () => clock)
  const off = resolver.subscribe('u1', 'co1', 'task-0000aa', () => {})
  await settle(); await settle()
  assert.deepEqual(resolver.look('u1', 'co1', 'task-0000aa'), { kind: 'pending' })
  off()
  offline = false
  resolver.subscribe('u1', 'co1', 'task-0000aa', () => {})
  await settle(); await settle()
  assert.deepEqual(resolver.look('u1', 'co1', 'task-0000aa'), { kind: 'unseen' })
  assert.equal(calls.length, 2)
  for (let i = 0; i < 5; i++) resolver.subscribe('u1', 'co1', 'task-0000aa', () => {})
  await settle()
  assert.equal(calls.length, 2, 'a known answer is not asked again')
  clock += FRESH_MS
  resolver.subscribe('u1', 'co1', 'task-0000aa', () => {})
  await settle(); await settle()
  assert.equal(calls.length, 3, 'drawn anew after FRESH_MS: asked again (access may have been taken away)')
  // Another company's cache is its own.
  assert.deepEqual(resolver.look('u1', 'co2', 'task-0000aa'), { kind: 'pending' })
  // So is another member's (signed in after a sign-out on this PC): never the first member's titles.
  assert.deepEqual(resolver.look('u2', 'co1', 'task-0000aa'), { kind: 'pending' })
})

// ⌘F reads titles without asking (conversationSearch.ts): an answer past FRESH_MS may be of a record the member no
// longer reads, so the search sees it as not asked yet, never the old title; `listen` hears answers without asking.
test('the search\'s look gives a title only while fresh, and listening asks nothing', async () => {
  let clock = 1_000
  const calls: string[][] = []
  const reads = async (_c: string, ids: string[]): Promise<ConsultationTopicsResult> => {
    calls.push(ids)
    return { success: true, topics: Object.fromEntries(ids.map(id => [id, { own: { title: '社外秘の件' } } as never])) }
  }
  const resolver = createRecordMentionResolver(reads, () => clock)
  let heard = 0
  resolver.listen('u1', 'co1', () => { heard++ })
  await settle()
  assert.equal(calls.length, 0, 'listening asks nothing')
  resolver.subscribe('u1', 'co1', 'task-0000aa', () => {})
  await settle(); await settle()
  assert.equal(heard, 1)
  const fresh = resolver.lookFresh('u1', 'co1', 'task-0000aa')
  assert.equal(fresh.kind, resolver.look('u1', 'co1', 'task-0000aa').kind)
  clock += FRESH_MS
  assert.deepEqual(resolver.lookFresh('u1', 'co1', 'task-0000aa'), { kind: 'pending' })
})
