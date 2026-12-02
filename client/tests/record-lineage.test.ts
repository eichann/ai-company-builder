// 「同じ件」 (owner decision 2026-12-02, memo 62): `client/shared/record-lineage.ts` and the lookup that uses it
// (`consultationAbout`'s `sameMatter`). Guards: a やること made from a 連絡 reuses the 連絡's consultation (and the other
// way round); a まとまり / 相手 link never merges; two やること made from the same meeting are not each other's lineage, and
// a sibling's consultation that also links the shared origin is not taken; a record the member cannot read is not part
// of it (nor what lies behind it); the walk is bounded and says so; an older server (no `origin` marks) gives the record
// alone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LINEAGE_LIMITS, originLineage } from '../shared/record-lineage'
import { consultationAbout } from '../shared/task-consult'
import type { ChatSessionSummary } from '../shared/chat-history'
import type { RecordDetail, RecordLinkView } from '../../shared/types/records'

type Edge = { from: string; to: string; name: string; origin: boolean }

/** A company map: `from` holds a link `name` to `to` (out from `from`, in to `to`); `unreadable` answer null. */
function world(edges: Edge[], unreadable: string[] = []) {
  const reads: string[] = []
  const summary = (id: string) => ({ id, type: id.split('-')[0], title: id }) as unknown as NonNullable<RecordLinkView['record']>
  const read = async (id: string): Promise<RecordDetail | null> => {
    reads.push(id)
    if (unreadable.includes(id)) return null
    const links: RecordLinkView[] = []
    for (const e of edges) {
      // The server leaves an unreadable record out of the links (records.md "No leaks").
      if (e.from === id && !unreadable.includes(e.to)) links.push({ name: e.name, direction: 'out', record: summary(e.to), ...(e.origin ? { origin: true as const } : {}) })
      if (e.to === id && !unreadable.includes(e.from)) links.push({ name: e.name, direction: 'in', record: summary(e.from), ...(e.origin ? { origin: true as const } : {}) })
    }
    return { record: summary(id), links } as unknown as RecordDetail
  }
  return { read, reads }
}

const origin = (from: string, to: string, name = 'interaction'): Edge => ({ from, to, name, origin: true })
const filing = (from: string, to: string, name: string): Edge => ({ from, to, name, origin: false })
const ids = async (start: string, w: ReturnType<typeof world>) => (await originLineage(start, w.read)).ids.sort()

const summary = (id: string, updatedAt: string, topicRecordId?: string, linkIds: string[] = []): ChatSessionSummary => ({
  id, companyId: 'co1', title: id, createdAt: updatedAt, updatedAt, messageCount: 2, preview: '',
  ...(topicRecordId ? { topicRecordId } : {}),
  ...(linkIds.length ? { links: linkIds.map(l => ({ kind: 'record' as const, id: l })) } : {}),
})

test('a やること made from a 連絡 reuses the 連絡\'s consultation, and the 連絡 its やること\'s', async () => {
  const w = world([origin('task-0000t1', 'interaction-0000c1'), origin('reply_request-0000r1', 'interaction-0000c1')])
  const lineage = await ids('task-0000t1', w)
  assert.deepEqual(lineage, ['interaction-0000c1', 'task-0000t1'])
  const list = [summary('contact-talk', '2026-12-01T01:00:00.000Z', 'interaction-0000c1')]
  assert.equal(consultationAbout(list, 'task-0000t1', lineage), 'contact-talk')
  // From a 連絡 that one やること came from: that やること's consultation.
  const single = world([origin('task-0000t1', 'interaction-0000c1')])
  assert.deepEqual(await ids('interaction-0000c1', single), ['interaction-0000c1', 'task-0000t1'])
  assert.equal(consultationAbout([summary('task-talk', '2026-12-01T01:00:00.000Z', 'task-0000t1')], 'interaction-0000c1', await ids('interaction-0000c1', single)), 'task-talk')
  // The record's own consultation still comes first.
  const both = [...list, summary('own', '2026-11-01T01:00:00.000Z', 'task-0000t1')]
  assert.equal(consultationAbout(both, 'task-0000t1', lineage), 'own')
})

test('a まとまり or 相手 link never makes the same 件', async () => {
  const w = world([filing('task-0000t1', 'project-0000p1', 'bundle'), filing('task-0000t2', 'project-0000p1', 'bundle'), filing('task-0000t1', 'customer-0000k1', 'counterpart')])
  const lineage = await ids('task-0000t1', w)
  assert.deepEqual(lineage, ['task-0000t1'])
  const list = [summary('project-talk', '2026-12-01T01:00:00.000Z', 'project-0000p1'), summary('sibling', '2026-12-01T02:00:00.000Z', 'task-0000t2'), summary('customer', '2026-12-01T03:00:00.000Z', 'customer-0000k1')]
  assert.equal(consultationAbout(list, 'task-0000t1', lineage), null)
})

test('two やること made from one meeting are not each other\'s 件; a sibling\'s consultation that links the meeting is not taken', async () => {
  const w = world([origin('task-0000a1', 'meeting-0000m1', 'meeting'), origin('task-0000b1', 'meeting-0000m1', 'meeting')])
  const lineage = await ids('task-0000a1', w)
  assert.deepEqual(lineage, ['meeting-0000m1', 'task-0000a1'])
  // B's consultation (main topic B, also linking the meeting) is B's, never A's.
  assert.equal(consultationAbout([summary('b-talk', '2026-12-01T01:00:00.000Z', 'task-0000b1', ['meeting-0000m1'])], 'task-0000a1', lineage), null)
  // The meeting's own consultation is the 件's (owner: 議事録の案 → the やること made from it).
  assert.equal(consultationAbout([summary('meeting-talk', '2026-12-01T01:00:00.000Z', 'meeting-0000m1')], 'task-0000a1', lineage), 'meeting-talk')
})

test('子が2つの会議からは子の相談を開かない: a record two records came from is not followed down; one child still is', async () => {
  const w = world([origin('task-0000a1', 'meeting-0000m1', 'meeting'), origin('task-0000b1', 'meeting-0000m1', 'meeting')])
  const lineage = await originLineage('meeting-0000m1', w.read)
  assert.deepEqual(lineage.ids, ['meeting-0000m1'])
  assert.equal(lineage.complete, true)
  const list = [summary('a-talk', '2026-12-01T01:00:00.000Z', 'task-0000a1'), summary('b-talk', '2026-12-01T02:00:00.000Z', 'task-0000b1')]
  assert.equal(consultationAbout(list, 'meeting-0000m1', lineage.ids), null)
  // The same below the start: a descendant with two children is not followed further down.
  const deeper = world([origin('task-0000t1', 'interaction-0000c1'), origin('reply_request-0000r1', 'task-0000t1', 'task'), origin('reply_request-0000r2', 'task-0000t1', 'task')])
  assert.deepEqual(await ids('interaction-0000c1', deeper), ['interaction-0000c1', 'task-0000t1'])
  // One child: still the same 件.
  const one = world([origin('task-0000a1', 'meeting-0000m1', 'meeting')])
  assert.equal(consultationAbout([summary('a-talk', '2026-12-01T01:00:00.000Z', 'task-0000a1')], 'meeting-0000m1', await ids('meeting-0000m1', one)), 'a-talk')
})

test('a record the member cannot read is not part of the 件, nor what lies behind it', async () => {
  const w = world([origin('task-0000t1', 'interaction-0000c1'), origin('interaction-0000c1', 'interaction-0000c0', 'prepared')], ['interaction-0000c1'])
  assert.deepEqual(await ids('task-0000t1', w), ['task-0000t1'])
  assert.equal(consultationAbout([summary('hidden', '2026-12-01T01:00:00.000Z', 'interaction-0000c1')], 'task-0000t1', await ids('task-0000t1', w)), null)
  // The start itself unreadable: nothing at all.
  assert.deepEqual((await originLineage('interaction-0000c1', w.read)).ids, [])
  // A record still linked but no longer readable when read (a permission changed): not part of it.
  const changed = world([origin('task-0000t1', 'interaction-0000c1')])
  const gone = await originLineage('task-0000t1', async id => (id === 'interaction-0000c1' ? null : changed.read(id)))
  assert.deepEqual(gone.ids, ['task-0000t1'])
  // A read that fails is no part of it either, and the walk says it may be missing something.
  const failing = await originLineage('task-0000t1', async id => { if (id !== 'task-0000t1') throw new Error('offline'); return changed.read(id) })
  assert.deepEqual(failing.ids, ['task-0000t1'])
  assert.equal(failing.complete, false)
  assert.equal(failing.failed, true)
  assert.equal(gone.failed, undefined)
})

test('the walk is bounded and says so; a record id that is not one is never read', async () => {
  const chain = Array.from({ length: 10 }, (_, i) => origin(`task-00000${i}`, `task-00000${i + 1}`, 'meeting'))
  const w = world(chain)
  const r = await originLineage('task-000000', w.read)
  assert.equal(r.ids.length, LINEAGE_LIMITS.depth + 1)
  assert.equal(r.complete, false)
  assert.ok(w.reads.length <= LINEAGE_LIMITS.reads)
  // Many ancestors of one record (a company's own type may mark many links origin): cut at the limits.
  const wide = world(Array.from({ length: 30 }, (_, i) => origin('task-0000t1', `meeting-1000${String(i).padStart(2, '0')}`, 'meeting')))
  const many = await originLineage('task-0000t1', wide.read)
  assert.ok(many.ids.length <= LINEAGE_LIMITS.ids)
  assert.ok(wide.reads.length <= LINEAGE_LIMITS.reads)
  assert.equal(many.complete, false)
  const none = world([])
  assert.deepEqual((await originLineage('../task', none.read)).ids, [])
  assert.deepEqual(none.reads, [])
})

test('an older server without origin marks: the record alone, as before', async () => {
  const w = world([filing('task-0000t1', 'interaction-0000c1', 'interaction')])
  assert.deepEqual(await ids('task-0000t1', w), ['task-0000t1'])
})

test('a draft the AI prepared: from the やること both its 連絡 and its draft; from the draft its やること (accepted asymmetry)', async () => {
  const w = world([origin('task-0000t1', 'interaction-0000c1'), origin('task-0000t1', 'outbound_message-0000d1', 'prepared')])
  assert.deepEqual(await ids('task-0000t1', w), ['interaction-0000c1', 'outbound_message-0000d1', 'task-0000t1'])
  assert.deepEqual(await ids('outbound_message-0000d1', w), ['outbound_message-0000d1', 'task-0000t1'])
  assert.deepEqual(await ids('interaction-0000c1', w), ['interaction-0000c1', 'task-0000t1'])
})
