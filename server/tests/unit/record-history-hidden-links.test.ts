/**
 * 経緯, a version and the entry a change answers name only the link targets the record's detail
 * would show the reader now (records.md "Links in 経緯 and versions"): a linked record they do not
 * read, or a company file they do not read, is left out — as `.personal/` links already were.
 *
 * Guards (each fails when its check in services/record-engine/personal-links.ts `linksShown`, or its
 * use in history.ts, undo.ts, record-links.ts, file-links.ts, act.ts, is removed):
 * - 経緯 leaves out an unreadable linked record's id and an unreadable file's path; an entry left
 *   saying nothing is left out; the reader of both keeps the whole trail;
 * - a version replays without them, and a version whose change is left out is not there (its
 *   origin would name who and which consultation);
 * - undo of such a change answers like a change that does not exist;
 * - linking or unlinking another record, linking a file and an action changing a link answer the
 *   entry without the targets the caller does not read now.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import { applyRecordChanges, ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine, type ActorInput, type RecordEngine } from '../../src/services/record-engine'
import type { Member } from '../../src/services/access'
import { companyUnlessSaid } from '../helpers/company-place'

const TS = '2026-12-13T00:00:00.000Z'
const PEOPLE = ['u-owner', 'u-alice', 'u-mallory']
const HIDDEN_FILE = '営業/A社/見積.md'
let conn: Database.Database
let source: CompanyDataSource
let engine: RecordEngine
let tick = 0
const at = () => `2026-12-13T00:00:${String(tick++ % 60).padStart(2, '0')}.000Z`
const m = (userId: string): Member => ({ companyId: 'a', userId, role: userId === 'u-owner' ? 'owner' : 'member' })
const HUMAN: ActorInput = { kind: 'human' }

function ok<T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

const EFFORT = `---
label: プロジェクト
version: 1
storage: server
implements: [bundle]
fields:
  owner:   { label: 責任者, kind: person, source: server }
  purpose: { label: 目的, kind: text, source: server }
states: [active, done]
final: [done]
---
`

/** From now on u-mallory reads nothing in 営業 (a folder everyone read when the links were made). */
const hideSales = () => conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-sales-m', 'a-sales', 'user', 'u-mallory', 0, 0, ?)").run(TS)
const version = (id: string) => source.forCompany('a').records.ledger(id).at(-1)!.version
const historyText = (who: string, id: string) => JSON.stringify(ok(engine.history(m(who), id)).entries)

beforeEach(() => {
  tick = 0
  conn = new Database(':memory:')
  initDatabase(conn)
  source = sqliteCompanyData(conn)
  engine = createRecordEngine({
    companyData: source, transactions: sqliteTransactions(conn), clock: { now: at, nowMs: () => 0 },
    ids: { newId: () => crypto.randomUUID(), newToken: () => Math.random().toString(16).slice(2).padEnd(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [],
    isMember: (_c, userId) => PEOPLE.includes(userId),
    roleOf: (_c, userId) => (userId === 'u-owner' ? 'owner' : PEOPLE.includes(userId) ? 'member' : null),
    notify: () => {},
  })
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-root', 'a', '', 'company', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-root-r', 'a-root', 'everyone', NULL, 1, 1, ?)").run(TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('a-sales', 'a', '営業', 'folder', ?)").run(TS)
  conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('a-sales-e', 'a-sales', 'everyone', NULL, 1, 1, ?)").run(TS)
  const records = source.forCompany('a').records
  records.setEnabled(true, 'u-owner', TS)
  ensureCoreTypes(records, TS)
  sqliteTransactions(conn).run(() => applyRecordChanges(records, {
    repoKey: 'company', scopeId: null, prefix: '', full: false, tip: 'a'.repeat(40), at: at(), scopes: source.forCompany('a').scopes.listWithRules(),
    changes: [{ path: '.acb/types/effort.md', text: EFFORT }],
  }))
})

const task = (title: string, assignee: string, folder?: string) =>
  ok(engine.create(m('u-alice'), HUMAN, companyUnlessSaid({ type: 'task', title, ...(folder ? { folder } : {}), fields: { assignee } }, HUMAN))).record
const effort = (title: string, folder?: string) =>
  ok(engine.create(m('u-alice'), HUMAN, companyUnlessSaid({ type: 'effort', title, ...(folder ? { folder } : {}), fields: { owner: 'u-alice' } }, HUMAN))).record

/** A task u-mallory reads, linked by u-alice to a task and a file in 営業 (hidden from u-mallory afterwards). */
function linkedTask() {
  const t = task('見積を出す', 'u-mallory')
  const secret = task('A社の値引き', 'u-alice', '営業')
  ok(engine.recordLink(m('u-alice'), HUMAN, t.id, 'link', { link: 'related', target: secret.id, expectedVersion: version(t.id) }))
  const linkedAt = version(t.id)
  ok(engine.fileLink(m('u-alice'), HUMAN, t.id, 'link', { path: HIDDEN_FILE, expectedVersion: version(t.id) }))
  return { t, secret, linkedAt, fileAt: version(t.id) }
}

describe('経緯 and versions name only what the detail shows', () => {
  it('leaves an unreadable record and file out of 経緯; the reader of both keeps them', () => {
    const { t, secret } = linkedTask()
    hideSales()
    const mallory = historyText('u-mallory', t.id)
    expect(mallory).not.toContain(secret.id)
    expect(mallory).not.toContain('A社')
    // The entries that said only that are not there for u-mallory at all.
    expect(ok(engine.history(m('u-mallory'), t.id)).entries.map(e => e.action)).not.toContain('link_record')
    expect(ok(engine.history(m('u-mallory'), t.id)).entries.map(e => e.action)).not.toContain('link_file')
    const alice = historyText('u-alice', t.id)
    expect(alice).toContain(secret.id)
    expect(alice).toContain(HIDDEN_FILE)
  })

  it('a version replays without them, and a hidden change\'s version is not there', () => {
    const { t, secret, linkedAt, fileAt } = linkedTask()
    const other = task('見積の雛形', 'u-mallory')
    ok(engine.recordLink(m('u-mallory'), HUMAN, t.id, 'link', { link: 'related', target: other.id, expectedVersion: version(t.id) }))
    hideSales()
    const replay = ok(engine.atVersion(m('u-mallory'), t.id, String(version(t.id))))
    expect(replay.fields['links.related']).toBe(other.id)
    expect(JSON.stringify(replay)).not.toContain(secret.id)
    expect(JSON.stringify(replay)).not.toContain('A社')
    for (const v of [linkedAt, fileAt]) {
      expect(engine.atVersion(m('u-mallory'), t.id, String(v))).toMatchObject({ ok: false, body: { code: 'VERSION_NOT_FOUND' } })
    }
    expect(JSON.stringify(ok(engine.atVersion(m('u-alice'), t.id, String(linkedAt))))).toContain(secret.id)
  })

  it('undoing a hidden change answers like a change that does not exist', async () => {
    const { t, linkedAt } = linkedTask()
    hideSales()
    expect(await engine.undo(m('u-mallory'), HUMAN, t.id, { version: linkedAt, expectedVersion: version(t.id) }))
      .toMatchObject({ ok: false, body: { code: 'ENTRY_NOT_FOUND' } })
  })
})

describe('the entry a change answers', () => {
  it('linking and unlinking another record leaves the hidden target out', () => {
    const { t, secret } = linkedTask()
    hideSales()
    const other = task('見積の雛形', 'u-mallory')
    const linked = ok(engine.recordLink(m('u-mallory'), HUMAN, t.id, 'link', { link: 'related', target: other.id, expectedVersion: version(t.id) }))
    expect(JSON.stringify(linked.entry)).not.toContain(secret.id)
    expect(linked.entry?.changes).toContainEqual({ field: 'links.related', before: null, after: other.id })
    const unlinked = ok(engine.recordLink(m('u-mallory'), HUMAN, t.id, 'unlink', { link: 'related', target: other.id, expectedVersion: version(t.id) }))
    expect(JSON.stringify(unlinked.entry)).not.toContain(secret.id)
  })

  it('linking a file leaves the hidden file out', () => {
    const { t } = linkedTask()
    hideSales()
    const r = ok(engine.fileLink(m('u-mallory'), HUMAN, t.id, 'link', { path: '共有/雛形.md', expectedVersion: version(t.id) }))
    expect(JSON.stringify(r.entry)).not.toContain('A社')
    expect(r.entry?.changes).toContainEqual({ field: 'links.files', before: null, after: JSON.stringify(['共有/雛形.md']) })
  })

  it('an action changing a link leaves the hidden target out', async () => {
    const t = task('見積を出す', 'u-mallory')
    const secret = effort('A社 値引き交渉', '営業')
    const open = effort('見積の改善')
    ok(await engine.act(m('u-alice'), HUMAN, t.id, 'set_bundle', { links: { bundle: secret.id }, expectedVersion: version(t.id) }))
    hideSales()
    const r = ok(await engine.act(m('u-mallory'), HUMAN, t.id, 'set_bundle', { links: { bundle: open.id }, expectedVersion: version(t.id) }))
    expect(JSON.stringify(r.entry)).not.toContain(secret.id)
    expect(r.entry?.changes).toContainEqual({ field: 'links.bundle', before: null, after: open.id })
  })
})
