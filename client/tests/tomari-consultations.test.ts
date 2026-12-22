// 「あの件どうなった？」 for とまり (memo 62, owner decision 2026-12-02): `tomari_consultations_about`
// (`electron/features/tomari/consultations-tool.ts`). Guards: it answers only from this company's consultations on this PC
// (the list it is handed for that company — never another company's); it finds the 件's consultation through the origin
// lineage read with the turn's token; a record the member cannot read now answers as nothing found; it only reads; the
// chat draws its first answer as the link that opens the consultation. Also the hand-off about a 件 (`tomari_hand_off`
// with `recordId`): its consultation is reused, else the new one is about that record, carried to the tab.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import { createTomariConsultationsTool } from '../electron/features/tomari/consultations-tool'
import { createTomariHandoffTool } from '../electron/features/tomari/handoff-tool'
import { createTomariHandoffs } from '../electron/features/tomari/handoff'
import { createTomariStore } from '../electron/features/tomari/store'
import { registerHiddenStarts, type HiddenStartOwner } from '../electron/features/chat/hidden-starts'
import { referenceFromTool } from '../shared/consultation-reference'
import { RecordsApiError } from '../electron/records/api'
import type { ChatSessionSummary } from '../shared/chat-history'

const s = (id: string, companyId: string, topicRecordId: string, updatedAt: string): ChatSessionSummary =>
  ({ id, companyId, title: `${id} の相談`, createdAt: updatedAt, updatedAt, messageCount: 2, preview: '', topicRecordId })

const HISTORY: Record<string, ChatSessionSummary[]> = {
  co1: [s('contact-talk', 'co1', 'interaction-0000c1', '2026-12-01T00:00:00.000Z'), s('other', 'co1', 'task-0000t9', '2026-12-02T00:00:00.000Z')],
  co2: [s('elsewhere', 'co2', 'task-0000t1', '2026-12-03T00:00:00.000Z')],
}
const detail = (id: string, links: unknown[] = []) => ({ record: { id, type: id.split('-')[0], title: id }, links })
/** What the member may read now (anything else answers like a missing record). */
const RECORDS: Record<string, unknown> = {
  'task-0000t1': detail('task-0000t1', [{ name: 'interaction', direction: 'out', origin: true, record: { id: 'interaction-0000c1' } }]),
  'interaction-0000c1': detail('interaction-0000c1', [{ name: 'interaction', direction: 'in', origin: true, record: { id: 'task-0000t1' } }]),
  'task-0000t8': detail('task-0000t8'),
  // A 連絡 with one やること made from it (parent and child: one 件).
  'interaction-0000p1': detail('interaction-0000p1', [{ name: 'task', direction: 'in', origin: true, record: { id: 'task-0000k1' } }]),
  'task-0000k1': detail('task-0000k1', [{ name: 'interaction', direction: 'out', origin: true, record: { id: 'interaction-0000p1' } }]),
  // A meeting with two やること (siblings: two 件).
  'meeting-0000m1': detail('meeting-0000m1', [
    { name: 'task', direction: 'in', origin: true, record: { id: 'task-0000s1' } },
    { name: 'task', direction: 'in', origin: true, record: { id: 'task-0000s2' } },
  ]),
  'task-0000s1': detail('task-0000s1', [{ name: 'meeting', direction: 'out', origin: true, record: { id: 'meeting-0000m1' } }]),
  'task-0000s2': detail('task-0000s2', [{ name: 'meeting', direction: 'out', origin: true, record: { id: 'meeting-0000m1' } }]),
}

/** The turn's record token: a record not there is the server's 404 (`RECORD_NOT_FOUND`); `offline` = the server cannot be reached. */
function turnAccess(offline = false) {
  const calls: string[] = []
  const access = {
    scope: 'read' as const, revoke: async () => {},
    call: async (method: string, p: string) => {
      calls.push(`${method} ${p}`)
      if (offline) throw new RecordsApiError('OFFLINE', 'オフライン')
      const id = decodeURIComponent(p.split('/')[2])
      if (!RECORDS[id]) throw new RecordsApiError('RECORD_NOT_FOUND', '記録が見つかりません')
      return RECORDS[id]
    },
  }
  return { calls, access: access as never }
}

function tool(companyId: string, offline = false) {
  const { calls, access } = turnAccess(offline)
  return { calls, t: createTomariConsultationsTool({ summaries: c => HISTORY[c] ?? [] }, companyId, access) }
}

test('finds the 件\'s consultation of this company only, through the origin lineage, with reads only', async () => {
  const { t, calls } = tool('co1')
  const out = JSON.parse(await t.execute('tomari_consultations_about', { recordId: 'task-0000t1' }))
  assert.deepEqual(out.consultations.map((c: { id: string }) => c.id), ['contact-talk'])
  assert.equal(out.consultations[0].about, 'same-matter')
  assert.deepEqual(out.consultations[0].title, { outside: 'contact-talk の相談' })
  assert.ok(calls.length > 0 && calls.every(c => c.startsWith('GET /item/')))
  // co2's consultation about the same id is never offered in co1, and co1's never in co2.
  assert.ok(!JSON.stringify(out).includes('elsewhere'))
  const co2 = JSON.parse(await tool('co2').t.execute('tomari_consultations_about', { recordId: 'task-0000t1' }))
  assert.deepEqual(co2.consultations.map((c: { id: string }) => c.id), ['elsewhere'])
})

test('a record the member cannot read now answers as nothing found; a bad id is refused', async () => {
  const { t } = tool('co1')
  // task-0000t9 has a consultation on this PC, but the member cannot read it now: nothing.
  assert.deepEqual(JSON.parse(await t.execute('tomari_consultations_about', { recordId: 'task-0000t9' })).consultations, [])
  assert.match(await t.execute('tomari_consultations_about', { recordId: '../x' }), /error/)
})

test('offline is not "nothing there": とまり says it cannot look now', async () => {
  const out = JSON.parse(await tool('co1', true).t.execute('tomari_consultations_about', { recordId: 'task-0000t1' }))
  assert.match(out.error, /いまは調べられません/)
  assert.equal(out.consultations, undefined)
})

test('the chat draws the answer as the link that opens the consultation', async () => {
  const out = await tool('co1').t.execute('tomari_consultations_about', { recordId: 'task-0000t1' })
  assert.deepEqual(referenceFromTool('mcp__acb_records__tomari_consultations_about', out), { id: 'contact-talk', title: 'contact-talk の相談' })
  assert.equal(referenceFromTool('mcp__acb_records__tomari_consultations_about', JSON.stringify({ consultations: [] })), undefined)
  assert.equal(referenceFromTool('mcp__acb_records__other_tool', out), undefined)
})

const roots: string[] = []
after(() => { for (const r of roots) removeTempDir(r) })

function handoffWorld() {
  const root = makeTempDir('acb-tomari-consultations-')
  roots.push(root)
  const session = ['cookie-user_a']
  const store = createTomariStore({ dir: () => path.join(root, 'tomari'), userId: () => 'user_a', session: () => session, now: () => 1_000_000, log: { warn: () => {} } })
  const offered: HiddenStartOwner[] = []
  const starts = { start(owner: HiddenStartOwner) { offered.push(owner); return `start${offered.length}` }, cancel() {}, forget() {}, windowStatus() {}, windowClosed() {}, mainWindowClosed() {} }
  let ids = 0
  const handoffs = createTomariHandoffs({ store, starts, now: () => 1_000_000, newId: () => `sess-${++ids}`, log: { warn: () => {} } })
  return { store, handoffs, offered }
}

test('a hand-off about a 件 reuses its consultation (nothing started), else the new one is about that record', async () => {
  const w = handoffWorld()
  const OWN = { ownWords: { kind: 'own-words' as const, texts: ['返事を作って'] } }
  const make = (n: string) => createTomariHandoffTool({ store: w.store, handoffs: w.handoffs, shown: async () => true, summaries: c => HISTORY[c] ?? [], newId: () => n }, 'co1', OWN, turnAccess().access)

  const reused = JSON.parse(await make('turn-1').execute('tomari_hand_off', { title: '返事', message: '返事を作って', folder: null, recordId: 'task-0000t1' }))
  assert.equal(reused.handed, false)
  assert.equal(reused.consultations[0].id, 'contact-talk')
  assert.equal(w.offered.length, 0)
  assert.equal(w.store.read('co1')?.state.requests.length ?? 0, 0)
  assert.deepEqual(referenceFromTool('mcp__acb_records__tomari_hand_off', JSON.stringify(reused)), { id: 'contact-talk', title: 'contact-talk の相談' })

  const handed = JSON.parse(await make('turn-2').execute('tomari_hand_off', { title: '資料', message: '資料を作って', folder: null, recordId: 'task-0000t8' }))
  assert.equal(handed.handed, true)
  assert.equal(w.offered.at(-1)?.topicRecordId, 'task-0000t8')
  // Asked again about the same 件 in a later turn, before its consultation is in the history: not handed on twice.
  const offeredNow = w.offered.length
  const again = JSON.parse(await make('turn-2b').execute('tomari_hand_off', { title: '資料', message: 'もう一度', folder: null, recordId: 'task-0000t8' }))
  assert.equal(again.handed, false)
  assert.equal(again.requestId, 'turn-2')
  assert.equal(w.offered.length, offeredNow)
  // Not readable now: handed on as before, about nothing.
  await make('turn-3').execute('tomari_hand_off', { title: '別', message: '別のを', folder: null, recordId: 'task-0000zz' })
  assert.equal(w.offered.at(-1)?.topicRecordId, undefined)
  // Offline: whether the 件 has a consultation is not known — nothing is started (never a second, untied one).
  const count = w.offered.length
  const offline = createTomariHandoffTool({ store: w.store, handoffs: w.handoffs, shown: async () => true, summaries: c => HISTORY[c] ?? [], newId: () => 'turn-4' }, 'co1', OWN, turnAccess(true).access)
  assert.match(JSON.parse(await offline.execute('tomari_hand_off', { title: '資料', message: '資料を作って', folder: null, recordId: 'task-0000t8' })).error, /いまは調べられません/)
  assert.equal(w.offered.length, count)
})

/** One turn's tool whose gate opens on `open()`, so its calls are in flight together; request ids in call order. */
function heldTurn(w: ReturnType<typeof handoffWorld>, prefix: string, offline = false) {
  let open!: () => void
  const gate = new Promise<boolean>(resolve => { open = () => resolve(true) })
  let n = 0
  const OWN = { ownWords: { kind: 'own-words' as const, texts: ['返事を作って'] } }
  const t = createTomariHandoffTool({ store: w.store, handoffs: w.handoffs, shown: () => gate, summaries: c => HISTORY[c] ?? [], newId: () => `${prefix}-${++n}` }, 'co1', OWN, turnAccess(offline).access)
  return { open, call: async (input: Record<string, unknown>) => JSON.parse(await t.execute('tomari_hand_off', input)) }
}

test('one consultation per 件 when calls come together: decided by the queue in the step it writes', async () => {
  // The same 件 twice at the same time (two different jobs): one is handed on, the other names it.
  const w = handoffWorld()
  const t = heldTurn(w, 'same')
  const both = [t.call({ title: '返事', message: '返事を作って', folder: null, recordId: 'task-0000t8' }), t.call({ title: '資料', message: '資料も作って', folder: null, recordId: 'task-0000t8' })]
  t.open()
  const [a, b] = await Promise.all(both)
  assert.equal(a.handed, true)
  assert.equal(b.outcome, 'alreadyHanded')
  assert.equal(b.requestId, a.requestId)
  assert.equal(w.offered.length, 1)
  assert.equal(w.store.read('co1')?.state.requests.length, 1)

  // Parent and child, the child first: the parent is the same 件 (its lineage reaches the child).
  const pc = handoffWorld()
  const p = heldTurn(pc, 'pc')
  const pair = [p.call({ title: '子', message: 'やることを進めて', folder: null, recordId: 'task-0000k1' }), p.call({ title: '親', message: '連絡に返事して', folder: null, recordId: 'interaction-0000p1' })]
  p.open()
  const [child, parent] = await Promise.all(pair)
  assert.equal(child.handed, true)
  assert.equal(parent.outcome, 'alreadyHanded')
  assert.equal(pc.offered.length, 1)

  // Siblings (two やること of one meeting) are two 件: both handed on.
  const sib = handoffWorld()
  const s2 = heldTurn(sib, 'sib')
  const sibs = [s2.call({ title: '一つ目', message: 'やること1', folder: null, recordId: 'task-0000s1' }), s2.call({ title: '二つ目', message: 'やること2', folder: null, recordId: 'task-0000s2' })]
  s2.open()
  assert.deepEqual((await Promise.all(sibs)).map(r => r.handed), [true, true])
  assert.deepEqual(sib.offered.map(o => o.topicRecordId), ['task-0000s1', 'task-0000s2'])

  // The lineage cannot be read (offline): nothing started, and the job gives its place back.
  const off = handoffWorld()
  const o = heldTurn(off, 'off', true)
  const pending = o.call({ title: '返事', message: '返事を作って', folder: null, recordId: 'task-0000t8' })
  o.open()
  assert.match((await pending).error, /いまは調べられません/)
  assert.equal(off.offered.length, 0)
  assert.equal(off.store.read('co1')?.state.requests.length ?? 0, 0)
})

test('the hidden start hands the tab the topic it was started about, only a record id', async () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => { handlers.set(channel, fn) }, on: () => {} }
  let n = 0
  const starts = registerHiddenStarts(ipc as never, { send: () => true, fromMainWindow: () => true, inOwnWindow: () => false, newId: () => `s${++n}` })
  const owner = (topicRecordId?: string): HiddenStartOwner => ({ companyId: 'co1', title: 't', ...(topicRecordId ? { topicRecordId } : {}), claim: () => 'go', status: () => {}, closed: () => {} })
  const claim = handlers.get('chat:hiddenClaim')!
  assert.deepEqual(await claim({}, starts.start(owner('task-0000t9')), 'conv-1'), { message: 'go', topicRecordId: 'task-0000t9' })
  assert.deepEqual(await claim({}, starts.start(owner('../x')), 'conv-2'), { message: 'go' })
  assert.deepEqual(await claim({}, starts.start(owner()), 'conv-3'), { message: 'go' })
})

test('consultations put away are read before the 件 is decided; when they cannot be read nothing is started (archive P2)', async () => {
  const w = handoffWorld()
  const OWN = { ownWords: { kind: 'own-words' as const, texts: ['返事を作って'] } }
  // Only the archive knows the 件's consultation: it is listed once its index is read (the list is asked after that).
  let ready = false
  const archived = s('put-away', 'co1', 'task-0000t8', '2026-12-04T00:00:00.000Z')
  const summaries = () => (ready ? [archived] : [])
  const reused = JSON.parse(await createTomariHandoffTool({ store: w.store, handoffs: w.handoffs, shown: async () => true, summaries, summariesReady: async () => { ready = true }, newId: () => 'a-1' }, 'co1', OWN, turnAccess().access)
    .execute('tomari_hand_off', { title: '資料', message: '資料を作って', folder: null, recordId: 'task-0000t8' }))
  assert.equal(reused.handed, false)
  assert.equal(reused.consultations[0].id, 'put-away')
  assert.equal(w.offered.length, 0)
  const refused = JSON.parse(await createTomariHandoffTool({ store: w.store, handoffs: w.handoffs, shown: async () => true, summaries, summariesReady: async () => { throw new Error('unreadable') }, newId: () => 'a-2' }, 'co1', OWN, turnAccess().access)
    .execute('tomari_hand_off', { title: '資料', message: '資料を作って', folder: null, recordId: 'task-0000t1' }))
  assert.match(refused.error, /いまは調べられません/)
  assert.equal(w.offered.length, 0)
  const about = JSON.parse(await createTomariConsultationsTool({ summaries: () => [archived], summariesReady: async () => { throw new Error('unreadable') } }, 'co1', turnAccess().access)
    .execute('tomari_consultations_about', { recordId: 'task-0000t8' }))
  assert.ok(about.error, 'cannot look now is said, never "nothing there"')
})
