// Audit F17 (2026-12-17): reading another consultation's words carries what that consultation read from private folders.
// One rule (`moveWords`, private-mark.ts) and every tool that hands another consultation's words to the AI
// reports to it — listed below by tool name, so a new reading tool without a scenario fails (types and the run-time list).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ChatHistoryStore } from '../electron/chat-history-store'
import { HandoffStore, fingerprint } from '../electron/handoff/store'
import { HANDOFF_HEADINGS } from '../electron/handoff/contract'
import { ConsultationReferences } from '../electron/consultations/service'
import { referenceSchemas, type ReferenceToolName } from '../electron/consultations/tools'
import { createTomariHandedResultsTool, TOMARI_HANDED_RESULTS_TOOL } from '../electron/features/tomari/handed-results-tool'
import { createPrivateReadState, forgetPrivateReads, hasReadPrivate, privateReadStateFor } from '../electron/private-read-guard'
import { createPrivateMarkBook } from '../electron/private-mark'
import { emptyTomariState, type TomariRequestEntry } from '../shared/tomari-file'
import { makeTempDir } from '../../shared/testing/temp-dirs'

test('非公開を読んだ相談の言葉を運ぶと、印も一緒に運ぶ。印の無い相談を「読んでいない」とは扱わない（#1271）— the rule: a consultation that read a private folder carries; any other carries only for a member who may read one (an unmarked one is never known clean)', () => {
  const reading = privateReadStateFor('f17-reading')
  reading.seeded = true
  reading.folders.add('経理/給与')
  const clean = privateReadStateFor('f17-clean')
  clean.seeded = true
  try {
    const ask = (id: string, mayReadPrivate: boolean, carried?: () => boolean) => {
      const state = createPrivateReadState()
      createPrivateMarkBook(carried ? { finishing: carried } : {}).moveWords('co', id, state, () => mayReadPrivate)
      return hasReadPrivate(state)
    }
    assert.equal(ask('f17-reading', false), true)
    assert.equal(ask('f17-clean', true), true, 'seeded and unmarked is not proof (a reopened consultation\'s seeding is lossy)')
    assert.equal(ask('f17-clean', false), false)
    assert.equal(ask('f17-unknown', true), true, 'not known this run: fails closed for a member with private folders')
    assert.equal(ask('f17-unknown', false), false, 'a member who reads no private folder is never asked')
    assert.equal(ask('f17-clean', false, () => true), true, 'とまり\'s finishing carries it')
    assert.equal(ask('f17-clean', false, () => { throw new Error('x') }), true, 'a throw counts as read')
    const state = createPrivateReadState()
    createPrivateMarkBook().moveWords('co', 'f17-unknown', state, () => { throw new Error('x') })
    assert.equal(hasReadPrivate(state), true)
  } finally {
    forgetPrivateReads('f17-reading'); forgetPrivateReads('f17-clean')
  }
})

function references(t: { after(fn: () => void): void }) {
  const dir = makeTempDir('acb-f17-'); t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const history = new ChatHistoryStore(path.join(dir, 'history')); const store = new HandoffStore(path.join(dir, 'memos'), history)
  const add = (id: string) => history.save('co', { id, companyId: 'co', title: '桜 ' + id, createdAt: '2026-01-01', updatedAt: '2026-01-01', messages: [{ id: 'u', role: 'user', content: '予算は12万円', timestamp: '2026-01-01' }] })
  add('source'); add('current'); add('nomemo')
  const session = history.get('co', 'source')!; const cursor = { index: 1, offset: 0 }
  const markdown = HANDOFF_HEADINGS.map(h => `## ${h}\n- 桜の予算12万円`).join('\n\n')
  fs.mkdirSync(path.dirname(store.file('co', 'source')), { recursive: true })
  fs.writeFileSync(store.file('co', 'source'), JSON.stringify({ version: 1, turns: 1, memo: { cursor, hash: fingerprint(session.messages, cursor), markdown, updatedAt: '2026-01-01', provider: 'codex' } }))
  const read: string[] = []
  return { read, turn: new ConsultationReferences(history, store).forTurn('co', 'current', undefined, id => read.push(id)) }
}

function tomari() {
  const sessions: Record<string, { id: string; companyId: string; title: string; createdAt: string; updatedAt: string; messages: unknown[] }> = {
    s1: { id: 's1', companyId: 'co', title: 's1', createdAt: '', updatedAt: '', messages: [{ id: '2', role: 'assistant', content: '結果です。', timestamp: '2026-12-04T00:01:00.000Z' }] },
  }
  const request = (id: string, sessionId: string): TomariRequestEntry => ({
    id, askedAt: 1, messageId: null, recordIds: [], recordStates: [], unpressedCards: 0, state: 'result', since: 1,
    handoff: { sessionId, status: 'finished', resultSeen: false, startedAt: 1, lastMoveAt: null },
  })
  const read: string[] = []
  const tool = createTomariHandedResultsTool({
    store: { read: () => ({ state: { ...emptyTomariState(), requests: [request('r1', 's1'), request('r-gone', 'gone')] }, messages: [], health: 'ok', readOnly: false, revision: 0 }) },
    consultation: (_co, id) => (sessions[id] ?? null) as never,
    memo: async () => undefined,
  }, 'co', undefined, id => read.push(id))
  return { read, tool }
}

// Every tool that hands another consultation's words to the AI, and what it must report. `tomari_consultations_about`
// answers titles and links only (no words), and so is not one.
const SCENARIOS: Record<ReferenceToolName | typeof TOMARI_HANDED_RESULTS_TOOL, (t: { after(fn: () => void): void }) => Promise<void>> = {
  search_consultations: async t => {
    const { read, turn } = references(t)
    await turn.execute('search_consultations', { query: '桜' })
    assert.deepEqual(read, ['source'], 'a memo excerpt reports its consultation; a title-only hit does not')
  },
  read_consultation: async t => {
    const { read, turn } = references(t)
    await turn.execute('search_consultations', { query: '桜' })
    read.length = 0
    await turn.execute('read_consultation', { id: 'source', view: 'messages' })
    await turn.execute('read_consultation', { id: 'source', view: 'memo' })
    assert.deepEqual(read, ['source', 'source'])
    await turn.execute('read_consultation', { id: 'current', view: 'messages' })
    assert.deepEqual(read, ['source', 'source'], 'a refused read reports nothing')
  },
  [TOMARI_HANDED_RESULTS_TOOL]: async () => {
    const { read, tool } = tomari()
    await tool.execute(TOMARI_HANDED_RESULTS_TOOL, { ids: ['r1', 'r-gone', 'r-none'] })
    assert.deepEqual(read, ['s1'], 'only a consultation whose words were handed on')
  },
}

test('every tool that reads another consultation\'s words reports which one', async t => {
  assert.deepEqual(Object.keys(referenceSchemas).filter(n => !(n in SCENARIOS)), [], 'a reference tool without a scenario')
  for (const [name, run] of Object.entries(SCENARIOS)) await t.test(name, run)
})
