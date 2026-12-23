/**
 * The meeting's slot for what an AI makes (出どころの枠, owner decision 2026-11-06 §10; minutes.md
 * "Outputs made once", records.md "Task version 13").
 *
 * Guards (each fails when its part is removed — services/source-slot-candidates.ts `decideSlot`, its
 * call in record-engine/create.ts and decisions.ts, the task definition's `link:meeting`, the engine's
 * `readsLink`, `slotTitlesClose`, the `TASK_VERSION` migration):
 * - a second reading that reuses the serial key `task:1` for a different item makes it (never lost);
 * - the same basis quote from two attendees' AIs is one candidate, and the second is told — only when
 *   it can read the first; a different quote with a close title is a second candidate marked similar;
 * - an owner-only task (「あなただけ」) is never compared or mentioned;
 * - every reader of the meeting may 足す・要らない・案に戻す・別のもの; a non-reader neither sees nor acts;
 *   the AI never;
 * - decisions take the same identity (meeting, quote);
 * - the task type moves to version 13 once at startup;
 * - a person's create, or their showing an owner-only item to others, is never refused or merged: it
 *   is only told 「似ているやることがあります」 (`similar`) about a live item of the meeting they read —
 *   never about someone's owner-only item, a members-only one they are not on, or the shared item itself
 *   (`similarInSlot`, its calls in record-engine/create.ts and share.ts).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase, migrateTaskVersion } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { sha256TokenDigest } from '../../src/adapters/system'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { currentTypes, ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, createServiceRecordWriter, type RecordEngine } from '../../src/services/record-engine'
import { createDecisionService, type DecisionService } from '../../src/services/decisions'
import { createRecordService } from '../../src/services/records'
import type { Member } from '../../src/services/access'
import { TASK_VERSION } from '../../shared/core/core-types'
import { slotMergedNote, slotTitlesClose } from '../../shared/core/source-slot-candidates'
import { canonicalTypeJson, parseTypeFile } from '../../shared/core/record-types'

const TS = '2026-11-06T00:00:00.000Z'
const PEOPLE = ['u-owner', 'u-alice', 'u-bob', 'u-carol']
let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let decisions: DecisionService
let meetingId = ''

const m = (userId: string): Member => ({ companyId: 'a', userId, role: userId === 'u-owner' ? 'owner' : 'member' })
const HUMAN = { kind: 'human' as const }
const ai = (conversationId: string) => ({ kind: 'ai' as const, source: 'claude-code', conversationId })
function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const Q1 = '佐藤さんが来週までに修正見積を鈴木様へ送る'
const Q2 = '製造業の事例集を高杉さんが探しておく'
const homework = (who: string, conv: string, title: string, extra: Record<string, unknown> = {}) =>
  engine.createByAi(m(who), ai(conv), { type: 'task', title, fields: { assignee: who }, links: { meeting: meetingId }, ...extra })
const linkedTasks = () => (conn.prepare("SELECT source_id AS id FROM record_links WHERE company_id = 'a' AND name = 'meeting' AND target_id = ?").all(meetingId) as Array<{ id: string }>).map(r => r.id)
const stateOf = (id: string) => source.forCompany('a').records.states([id])[0]

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  conn.prepare("INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES ('a', 'a', 'a', 'u-owner', ?, ?)").run(TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-root-r', 'a-root', 'everyone', NULL, 1, 1, ?)").run(TS)
  source.forCompany('a').records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(source.forCompany('a').records, TS)
  let n = 0
  const shared = {
    companyData: source, transactions: sqliteTransactions(conn),
    clock: { now: () => `2026-11-06T01:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n++ % 60).padStart(2, '0')}.000Z`, nowMs: () => 0 },
    ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '') },
  }
  const isMember = (_c: string, u: string) => PEOPLE.includes(u)
  const roleOf = (_c: string, u: string) => (u === 'u-owner' ? 'owner' : PEOPLE.includes(u) ? 'member' : null)
  const writer = createServiceRecordWriter({ ...shared, isMember, roleOf, notify: () => {} })
  engine = createRecordEngine({
    ...shared, files: { appendHistoryLine: async () => true, fileAtCommit: async () => true }, managedFolders: () => [], isMember, roleOf,
    notify: () => {}, tokenDigest: sha256TokenDigest, proposesFromMeeting: () => true,
  })
  decisions = createDecisionService({ companyData: source, writer, tokenDigest: sha256TokenDigest, ids: shared.ids } as Parameters<typeof createDecisionService>[0])
  // A members-only meeting (minutes.md "Meetings for their attendees"): Alice pressed ［AI に読ませる］, Bob attended, Carol did not.
  const r = writer.create('a', {
    type: 'meeting', title: 'ABC社との商談', state: 'received', members: ['u-alice', 'u-bob'],
    fields: { assignee: 'u-alice', attendees: JSON.stringify(['u-alice', 'u-bob']) }, links: {}, actor: { id: 'u-alice', kind: 'human' },
  })
  if (!r.ok) throw new Error(r.reason)
  meetingId = r.record.id
})

describe('the identity of a candidate is (meeting, kind, quote)', () => {
  it('a second reading that reuses `task:1` for a different item makes it; the same consultation retrying finds its own', () => {
    const first = ok(homework('u-alice', 'conv-a', '見積を送る', { key: 'task:1' })).record
    // The same consultation retrying: its own task:1, nothing new.
    const retry = ok(homework('u-alice', 'conv-a', '見積を送る（再）', { key: 'task:1' }))
    expect([retry.record.id, retry.reused]).toEqual([first.id, true])
    // Bob's consultation reuses task:1 for another item: made, never lost.
    const other = ok(homework('u-bob', 'conv-b', '日程を決める', { key: 'task:1' }))
    expect(other.reused).toBeUndefined()
    expect(other.record.id).not.toBe(first.id)
    expect(linkedTasks().sort()).toEqual([first.id, other.record.id].sort())
  })

  it('the same quote from two attendees’ AIs is one candidate; the second is told', () => {
    const a = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1 })).record
    expect(a.fields.basis).toBe(Q1)
    // Other spacing and punctuation is the same basis.
    const b = ok(homework('u-bob', 'conv-b', '修正見積を送付する', { quote: `「${Q1.replace('までに', ' までに ')}。」` }))
    expect([b.record.id, b.reused]).toEqual([a.id, true])
    expect(b.note).toContain('同じ根拠の案がもうあります（見積を送る）')
    expect(linkedTasks()).toEqual([a.id])
  })

  it('the second is told only when it can read the first: otherwise a candidate of its own, nothing said', () => {
    // Alice's AI narrowed its candidate to Alice alone (members-only, within the meeting's list).
    const hidden = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1, members: ['u-alice'] })).record
    const b = ok(homework('u-bob', 'conv-b', '見積を送る', { quote: Q1 }))
    expect(b.reused).toBeUndefined()
    expect(b.record.id).not.toBe(hidden.id)
    expect(JSON.stringify(b)).not.toContain(hidden.id)
    expect(b.note).toBeUndefined()
    expect(b.record.fields.similar_to ?? null).toBeNull()
  })

  it('a wording variant with a different quote is a second candidate, marked similar to the older', () => {
    const a = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1 })).record
    const b = ok(homework('u-bob', 'conv-b', '見積を送る（修正版）', { quote: '修正した見積は金曜までにお送りします' }))
    expect(b.record.id).not.toBe(a.id)
    expect(b.reused).toBeUndefined()
    expect(b.record.fields.similar_to).toBe(a.id)
    expect(b.similar).toEqual({ id: a.id, title: '見積を送る' })
    expect(b.note).toContain('似ている案')
    expect(stateOf(a.id)?.state).toBe('proposed')
    // A different item stays unmarked.
    expect(ok(homework('u-bob', 'conv-b', '事例集を探す', { quote: Q2 })).record.fields.similar_to ?? null).toBeNull()
  })

  it('an owner-only task is never compared or mentioned', () => {
    const own = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1, personal: true })).record
    expect(own.personal).toBe(true)
    // Alice's own AI in another consultation, then Bob's AI, with the same quote and title: neither meets it.
    const mine = ok(homework('u-alice', 'conv-a2', '見積を送る', { quote: Q1 }))
    expect(mine.reused).toBeUndefined()
    expect(mine.record.id).not.toBe(own.id)
    expect(mine.record.fields.similar_to ?? null).toBeNull()
    expect(JSON.stringify(mine)).not.toContain(own.id)
    const bobs = ok(homework('u-bob', 'conv-b', '見積を送る', { quote: Q1 }))
    expect(bobs.record.id).toBe(mine.record.id)
    expect(JSON.stringify(bobs)).not.toContain(own.id)
  })

  it('a quote is checked; the server sets similar_to and apart_by, never a body', () => {
    expect(homework('u-alice', 'conv-a', 'x', { quote: '短い' })).toMatchObject({ ok: false, body: { code: 'BAD_QUOTE' } })
    expect(engine.createByAi(m('u-alice'), ai('c'), { type: 'task', title: 'x', quote: Q1 })).toMatchObject({ ok: false, body: { code: 'QUOTE_NEEDS_MEETING' } })
    const a = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1 })).record
    for (const f of ['similar_to', 'apart_by']) {
      expect(homework('u-bob', 'conv-b', '別の件', { fields: { assignee: 'u-bob', [f]: f === 'similar_to' ? a.id : 'u-bob' } }))
        .toMatchObject({ ok: false, body: { code: 'BAD_VALUE' } })
    }
  })

  it('a person’s create is free: never a candidate, never answered with another', () => {
    const a = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1 })).record
    const byHand = ok(engine.create(m('u-bob'), HUMAN, { type: 'task', title: '見積を送る', fields: { assignee: 'u-bob' }, links: { meeting: meetingId } }))
    expect(byHand.reused).toBeUndefined()
    expect(byHand.record.id).not.toBe(a.id)
  })

  it('decisions take the same identity: the same quote once, a different one its own', async () => {
    const decide = (who: string, conv: string, title: string, quote: string) => decisions.record(m(who), ai(conv), {
      title, why: '先方と合意した', source: '議事録', links: { meeting: meetingId }, quote,
    })
    const a = ok(await decide('u-alice', 'conv-a', '見積は150万円にする', Q1))
    expect(a.created).toBe(true)
    const same = ok(await decide('u-bob', 'conv-b', '見積を150万円に改める', Q1))
    expect([same.record.id, same.reused]).toEqual([a.record.id, true])
    expect(same.note).toContain('同じ根拠')
    const other = ok(await decide('u-bob', 'conv-b', '見積は150万円にする', Q2))
    expect([other.created, other.record.id === a.record.id]).toEqual([true, false])
  })
})

describe('a person: 「似ているやることがあります」, a hint only (§10 step 4)', () => {
  const byHand = (who: string, title: string, extra: Record<string, unknown> = {}) =>
    engine.create(m(who), HUMAN, { type: 'task', title, fields: { assignee: who }, links: { meeting: meetingId }, ...extra })

  it('a person’s create is made — never refused or merged — and told of a close item of the meeting they read', () => {
    const a = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1 })).record
    const made = byHand('u-bob', '見積を送る')
    expect(made.ok).toBe(true)
    const b = ok(made)
    expect(b.reused).toBeUndefined()
    expect(b.entry).not.toBeNull()
    expect(b.record.id).not.toBe(a.id)
    expect(b.similar).toEqual({ id: a.id, title: '見積を送る' })
    // A hint only: nothing is marked or written on either, and the earlier one is untouched.
    expect(b.record.fields.similar_to ?? null).toBeNull()
    expect(stateOf(a.id)?.state).toBe('proposed')
    expect(linkedTasks().sort()).toEqual([a.id, b.record.id].sort())
    // A different item, or one put away, is not mentioned.
    expect(ok(byHand('u-bob', '会場を押さえる')).similar).toBeUndefined()
  })

  it('a put-away item is not mentioned', async () => {
    const a = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1 })).record
    ok(await engine.act(m('u-alice'), HUMAN, a.id, 'dismiss', { expectedVersion: 1 }))
    expect(ok(byHand('u-bob', '見積を送る')).similar).toBeUndefined()
  })

  it('someone’s owner-only item, and a members-only one the person is not on, are never compared or named', () => {
    const own = ok(byHand('u-alice', '見積を送る', { personal: true })).record
    const narrow = ok(byHand('u-alice', '見積を送る（下書き）', { members: ['u-alice'] })).record
    // Its owner is not told of their own 「あなただけ」 item either (not in the meeting's slot); her list is.
    expect(ok(byHand('u-alice', '見積を送る')).similar).toEqual({ id: narrow.id, title: '見積を送る（下書き）' })
    const b = ok(byHand('u-bob', '見積を送る'))
    expect(b.similar?.id).not.toBe(own.id)
    expect(b.similar?.id).not.toBe(narrow.id)
    expect(JSON.stringify(b)).not.toContain(own.id)
    expect(JSON.stringify(b)).not.toContain(narrow.id)
  })

  it('showing an owner-only task to a department is never refused, and is told of a close item — never of itself', () => {
    const own = ok(byHand('u-alice', '見積を送る', { personal: true })).record
    const alone = ok(engine.share(m('u-alice'), HUMAN, own.id, { folder: '営業部', expectedVersion: 1 }))
    expect(alone.similar).toBeUndefined()
    const a = ok(homework('u-bob', 'conv-b', '見積を送る（修正版）', { quote: Q1 })).record
    const mine = ok(byHand('u-alice', '修正見積を送る', { personal: true })).record
    const shared = ok(engine.share(m('u-alice'), HUMAN, mine.id, { folder: '営業部', expectedVersion: 1 }))
    expect(shared.record.id).toBe(mine.id)
    // The oldest close one first: the item shared before (readable now), not the one shared here.
    expect(shared.similar).toEqual({ id: own.id, title: '見積を送る' })
    expect(JSON.stringify(shared)).not.toContain(a.id)
  })

  it('［まとめる］ puts the new one away with its note, and it can be taken back', async () => {
    const a = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1 })).record
    const b = ok(byHand('u-bob', '見積を送る'))
    const note = slotMergedNote(b.similar?.title ?? '')
    expect(note).toBe('「見積を送る」とまとめたため')
    const away = ok(await engine.act(m('u-bob'), HUMAN, b.record.id, 'dismiss', { expectedVersion: 1, note }))
    expect(away.record.state).toBe('dismissed')
    expect(stateOf(a.id)?.state).toBe('proposed')
    ok(await engine.undo(m('u-bob'), HUMAN, b.record.id, { version: 2, expectedVersion: 2 }))
    expect(stateOf(b.record.id)?.state).toBe('todo')
  })
})

describe('who may 足す・要らない・案に戻す・別のもの: everyone who reads the meeting', () => {
  it('an attendee who did not press read adopts, dismisses, brings back and keeps apart; the AI never', async () => {
    const a = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1 })).record
    const b = ok(homework('u-alice', 'conv-a', '見積を送る（修正版）', { quote: '修正した見積は金曜までにお送りします' })).record
    expect(await engine.act(m('u-bob'), ai('conv-b'), a.id, 'adopt', { expectedVersion: 1 })).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(ok(await engine.act(m('u-bob'), HUMAN, a.id, 'adopt', { expectedVersion: 1 })).record.state).toBe('todo')
    // 「別のもの」: the similar mark is answered, with who said so.
    const apart = ok(await engine.act(m('u-bob'), HUMAN, b.id, 'keep_apart', { expectedVersion: 1 }))
    expect(apart.record.fields.apart_by).toBe('u-bob')
    expect(ok(await engine.act(m('u-bob'), HUMAN, b.id, 'dismiss', { expectedVersion: 2, note: '「見積を送る」と同じ案のため' })).record.state).toBe('dismissed')
    expect(ok(await engine.act(m('u-bob'), HUMAN, b.id, 'propose_again', { expectedVersion: 3 })).record.state).toBe('proposed')
  })

  it('someone who does not read the meeting neither sees nor acts on its proposals (owner included)', async () => {
    const a = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1 })).record
    for (const who of ['u-carol', 'u-owner']) {
      for (const action of ['adopt', 'dismiss', 'keep_apart']) {
        expect(await engine.act(m(who), HUMAN, a.id, action, { expectedVersion: 1 })).toMatchObject({ ok: false, kind: 'not-found' })
      }
    }
  })

  it('a reader of the task who does not read its meeting is not a reader of the meeting', async () => {
    // Carol is the assignee Alice's AI named: she reads the task (members-only + the people it names), not the meeting.
    const t = ok(engine.createByAi(m('u-alice'), ai('conv-a'), { type: 'task', title: '資料を作る', quote: Q2, fields: { assignee: 'u-carol' }, links: { meeting: meetingId } })).record
    expect(await engine.act(m('u-carol'), HUMAN, t.id, 'adopt', { expectedVersion: 1 })).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(ok(await engine.act(m('u-bob'), HUMAN, t.id, 'adopt', { expectedVersion: 1 })).record.state).toBe('todo')
  })

  it('a task with no meeting is not widened: only its requester (and the roles) dismiss it', async () => {
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '部署の仕事', fields: { assignee: 'u-alice' } })).record
    expect(await engine.act(m('u-bob'), HUMAN, t.id, 'dismiss', { expectedVersion: 1 })).toMatchObject({ ok: false, kind: 'forbidden' })
  })
})

describe('the who-entry link:<name>', () => {
  const typeWith = (who: string) => parseTypeFile('memo', `---
label: メモ
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
links:
  meeting: { label: 会議, target: meeting, cardinality: one }
  files:   { label: ファイル, target: file, cardinality: many }
states: [open, closed]
initial: open
actions:
  close: { label: 閉じる, from: [open], to: closed, who: [${who}] }
---
`)
  it('names a record link of the type: not a file link, not a link it lacks', () => {
    expect(typeWith('link:meeting').ok).toBe(true)
    expect(typeWith('link:files').ok).toBe(false)
    expect(typeWith('link:nothing').ok).toBe(false)
  })
})

describe('the titles a person is asked about', () => {
  it('the same after the title rule, or one inside the other; never empty or one character', () => {
    expect(slotTitlesClose('見積を送る', '見積を 送る。')).toBe(true)
    expect(slotTitlesClose('見積を送る', '見積を送る（修正版）')).toBe(true)
    expect(slotTitlesClose('見積を送る', '日程を決める')).toBe(false)
    expect(slotTitlesClose('送', '見積を送る')).toBe(false)
    expect(slotTitlesClose('', '見積を送る')).toBe(false)
  })
})

describe('startup moves every task to the core task version (13 and later)', () => {
  it('stores the core definition once and moves the tasks once', () => {
    const t = ok(engine.create(m('u-alice'), HUMAN, { type: 'task', title: '前からある', fields: { assignee: 'u-alice' } })).record
    const json = (conn.prepare("SELECT definition FROM record_types WHERE company_id = 'a' AND name = 'task' AND version = ?").get(TASK_VERSION) as { definition: string }).definition
    conn.prepare("DELETE FROM record_types WHERE company_id = 'a' AND name = 'task' AND version >= 13").run()
    conn.prepare("INSERT INTO record_types (company_id, name, version, definition, source, commit_sha, created_at) VALUES ('a', 'task', 12, ?, 'core', NULL, ?)")
      .run(JSON.stringify({ ...JSON.parse(json), version: 12 }), TS)
    conn.prepare("UPDATE records SET type_version = 12 WHERE company_id = 'a' AND type = 'task'").run()
    expect(TASK_VERSION).toBeGreaterThanOrEqual(13)
    migrateTaskVersion(conn)
    const stored = () => (conn.prepare("SELECT COUNT(*) AS n FROM record_types WHERE company_id = 'a' AND name = 'task' AND version = ?").get(TASK_VERSION) as { n: number }).n
    expect(stored()).toBe(1)
    expect(currentTypes(source.forCompany('a').records).get('task')?.definition.actions.adopt.who).toContain('link:meeting')
    expect((conn.prepare("SELECT type_version AS v FROM records WHERE company_id = 'a' AND id = ?").get(t.id) as { v: number }).v).toBe(TASK_VERSION)
    expect(source.forCompany('a').records.ledger(t.id)).toHaveLength(1)
    migrateTaskVersion(conn)
    expect(stored()).toBe(1)
  })
})

describe('a source\'s values follow the source\'s readers now (records.md "Values from a source", second authorization review #2)', () => {
  // services/source-fields.ts: `basis` by the task's meeting, `similar_to` by the record it names, `source_key` never.
  const service = () => createRecordService({
    companyData: source, clock: { now: () => TS, nowMs: () => 0 }, indexer: { schedule: async () => {} },
  } as unknown as Parameters<typeof createRecordService>[0])

  it('a reader of the task who does not read the meeting never gets its quote — summary, detail, 経緯, a version, a predicate', async () => {
    // Homework for Carol, who was not there: she reads the task (it names her) but not the members-only meeting.
    const t = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1, fields: { assignee: 'u-carol' } })).record
    const records = service()
    const forCarol = ok(records.query(m('u-carol'), { type: 'task' })).records.find(r => r.id === t.id)
    expect(forCarol).toBeDefined()
    expect(forCarol!.fields.basis).toBeUndefined()
    expect(JSON.stringify(ok(await records.get(m('u-carol'), t.id)))).not.toContain(Q1)
    expect(JSON.stringify(ok(engine.history(m('u-carol'), t.id)))).not.toContain(Q1)
    expect(JSON.stringify(ok(engine.atVersion(m('u-carol'), t.id, '1')))).not.toContain(Q1)
    // Who reads the meeting still has it.
    expect(ok(records.query(m('u-bob'), { type: 'task' })).records.find(r => r.id === t.id)!.fields.basis).toBe(Q1)
    expect(JSON.stringify(ok(engine.history(m('u-bob'), t.id)))).toContain(Q1)
    // Never a predicate, for anyone (a count would tell it).
    for (const who of ['u-carol', 'u-bob']) {
      expect(records.query(m(who), { type: 'task', fields: { basis: Q1 } })).toMatchObject({ ok: false })
      expect(records.query(m(who), { fields: { similar_to: t.id } })).toMatchObject({ ok: false })
    }
  })

  it('the topics batch: a quote whose meeting is taken away between two records is not answered (Codex round 2)', async () => {
    const t = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1, fields: { assignee: 'u-bob' } })).record
    const other = ok(homework('u-alice', 'conv-a3', '日程を決める', { quote: Q2, fields: { assignee: 'u-bob' } })).record
    const pending = service().topics(m('u-bob'), { ids: [t.id, other.id] })
    await new Promise<void>(resolve => setImmediate(resolve))
    conn.prepare("DELETE FROM record_viewers WHERE company_id = 'a' AND record_id = ? AND user_id = 'u-bob'").run(meetingId)
    const r = ok(await pending)
    expect(r.topics[t.id]).not.toBeNull()
    expect(JSON.stringify(r)).not.toContain(Q1)
    expect(JSON.stringify(r)).not.toContain(Q2)
  })

  it('a similar candidate the reader cannot read is never named; a decision\'s slot key is never answered', async () => {
    const a = ok(homework('u-alice', 'conv-a', '見積を送る', { quote: Q1, members: ['u-alice'] })).record
    // Alice's AI's second candidate is marked similar to her narrowed one, which Bob cannot read.
    const b = ok(homework('u-alice', 'conv-a2', '見積を送る（修正版）', { quote: '修正した見積は金曜までにお送りします' }))
    expect(b.record.fields.similar_to).toBe(a.id)
    const records = service()
    const forBob = ok(records.query(m('u-bob'), { type: 'task' })).records.find(r => r.id === b.record.id)
    expect(forBob).toBeDefined()
    expect(JSON.stringify(forBob)).not.toContain(a.id)
    expect(JSON.stringify(ok(await records.get(m('u-bob'), b.record.id)))).not.toContain(a.id)
    expect(JSON.stringify(ok(engine.history(m('u-bob'), b.record.id)))).not.toContain(a.id)
    expect(ok(records.query(m('u-alice'), { type: 'task' })).records.find(r => r.id === b.record.id)!.fields.similar_to).toBe(a.id)

    const d = ok(await decisions.record(m('u-alice'), ai('conv-a'), {
      title: '見積は150万円にする', why: '先方と合意した', source: '議事録', links: { meeting: meetingId }, quote: Q1,
    })).record
    const stored = JSON.parse(source.forCompany('a').records.states([d.id])[0].fields) as Record<string, unknown>
    expect(typeof stored.source_key).toBe('string')
    expect(d.fields.source_key).toBeUndefined()
    const shown = ok(records.query(m('u-alice'), { type: 'decision' })).records.find(r => r.id === d.id)
    expect(shown!.fields.source_key).toBeUndefined()
    expect(JSON.stringify(ok(engine.history(m('u-alice'), d.id)))).not.toContain(String(stored.source_key))
  })
})

/** A company's own request type whose 担当 and 根拠 are never given at creation (`on_create: refuse`). */
describe('a type whose fields are not given at creation: what the server would add from the call', () => {
  const VISIT = `---
label: 訪問
version: 1
implements: [work]
storage: server
fields:
  title:        { label: 件名, kind: text, source: file }
  assignee:     { label: 担当, kind: person, source: server, on_create: refuse }
  requested_by: { label: 頼んだ人, kind: person, source: server }
  next_actor:   { label: 次の人, kind: person, source: server }
  due:          { label: 期限, kind: date, source: server }
  waiting_on:   { label: 待ち, kind: text, source: server }
  basis:        { label: 根拠, kind: text, source: server, on_create: refuse }
links:
  meeting: { label: 会議, target: meeting, cardinality: one }
states: [open]
initial: open
---
`
  beforeEach(() => {
    const def = parseTypeFile('visit', VISIT)
    if (!def.ok) throw new Error(def.errors.join('\n'))
    source.forCompany('a').records.insertTypeVersion({ name: 'visit', version: 1, definition: canonicalTypeJson(def.definition), source: 'file', commitSha: null, createdAt: TS })
  })

  it('the AI that says no 担当 makes the record, with none filled in for it', () => {
    const made = ok(engine.createByAi(m('u-alice'), ai('conv-a'), { type: 'visit', title: '訪問する' }))
    expect(made.record.fields.assignee ?? null).toBeNull()
    expect(engine.createByAi(m('u-alice'), ai('conv-a'), { type: 'visit', title: '訪問する', fields: { assignee: 'u-alice' } })).toMatchObject({ ok: false, body: { code: 'FIELD_NOT_ON_CREATE' } })
  })

  it('a quote does not fill the 根拠: the create is refused, naming it', () => {
    const make = (extra: Record<string, unknown>) => engine.create(m('u-alice'), HUMAN, { type: 'visit', title: '訪問する', personal: true, links: { meeting: meetingId }, ...extra })
    const r = make({ quote: Q1 })
    expect(r).toMatchObject({ ok: false, body: { code: 'FIELD_NOT_ON_CREATE', error: expect.stringContaining('根拠') } })
    expect(make({}).ok).toBe(true)
  })
})
