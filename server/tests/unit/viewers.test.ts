/**
 * 見られる人 (services/viewers.ts, shared/core/viewers.ts) on the real schema.
 *
 * What it protects:
 * - a private folder's name reaches only someone who can read it (owner decision B): a record in
 *   it is left out for anyone else, and a file path inside it is answered exactly like a path that
 *   does not exist (asking cannot tell it is private, nor name it);
 * - an owner-only record is 「あなただけ」 for its owner and absent for everyone else, owners and
 *   admins included;
 * - the phrase follows who really reads it (readers counted with owners and admins);
 * - a whole list is answered at once, within the limits;
 * - `cannotOpen` counts who reads a record but not a linked path, a number only, never for a
 *   record or a path the caller cannot read.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { createViewersService, type ViewersService } from '../../src/services/viewers'
import type { Member } from '../../src/services/access'
import { viewersLabel } from '../../../shared/core/viewers'
import { concernedOver } from '../helpers/concerned'

const CO = 'co'
const TS = '2026-11-02T00:00:00.000Z'
const NAMES: Record<string, string> = { owner: '阿部', abe: '安部', sato: '佐藤', tanaka: '田中', suzuki: '鈴木' }
const ROLES: Record<string, string> = { owner: 'owner', abe: 'member', sato: 'member', tanaka: 'member', suzuki: 'member' }
const m = (userId: string): Member => ({ companyId: CO, userId, role: ROLES[userId] })

let conn: Database.Database
let viewers: ViewersService

function privateFolder(id: string, path: string, readers: string[]) {
  conn.prepare('INSERT INTO scope_repos (id, company_id, scope_id, created_at) VALUES (?, ?, ?, ?)').run(`r-${id}`, CO, id, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES (?, ?, ?, 'folder', ?, ?)").run(id, CO, path, `r-${id}`, TS)
  conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, 'everyone', NULL, 0, 0, ?)").run(CO, `${id}-all`, id, TS)
  for (const u of readers) {
    conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, 'user', ?, 1, 1, ?)").run(CO, `${id}-${u}`, id, u, TS)
  }
}

function record(id: string, place: { scopeId?: string; path?: string; folder?: string; personalOwner?: string }, type = 'task') {
  conn.prepare('INSERT INTO records (company_id, id, type, scope_id, path, folder, personal_owner, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(CO, id, type, place.scopeId ?? null, place.path ?? null, place.folder ?? null, place.personalOwner ?? null, id, TS, TS)
}

function ask(userId: string, body: unknown) {
  const r = viewers.labels(m(userId), body)
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'owner', TS, TS)
  for (const [u, role] of Object.entries(ROLES)) {
    conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, role, TS, TS)
  }
  for (const [id, folder, order] of [['d-sales', '営業部', 0], ['d-hr', '人事', 1]] as const) {
    conn.prepare('INSERT INTO departments (id, company_id, name, folder, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, CO, folder, folder, order, TS, TS)
  }
  initDatabase(conn) // company + department scopes, everyone read + write
  privateFolder('s-customer', '営業部/顧客A', ['abe', 'sato'])
  privateFolder('s-interview', '人事/面談', ['abe'])
  const companyData = sqliteCompanyData(conn)
  viewers = createViewersService({
    companyData, concerned: concernedOver(companyData),
    memberships: sqliteMembershipRepository(conn),
    accounts: { byIds: ids => new Map(ids.map(id => [id, { name: NAMES[id] ?? null, email: `${id}@example.com` }])) } as never,
  })
})

describe('見られる人', () => {
  it('a private folder is named only to its readers; for anyone else its record is absent and its paths look like nothing', () => {
    record('task-customer', { scopeId: 's-customer', path: '営業部/顧客A/見積.md' })
    record('task-shared', { path: '営業部/提案.md' })
    const asked = { records: ['task-customer', 'task-shared'], files: ['営業部/顧客A/見積.md', '営業部/まだない/x.md'] }

    const reader = ask('abe', asked)
    // Readers: abe, sato, and the owner (owners and admins read every private folder).
    expect(reader.records['task-customer']).toEqual({ kind: 'private-folder', text: '『営業部/顧客A』を見られる人（3人）', count: 3 })
    expect(reader.files['営業部/顧客A/見積.md']).toEqual(reader.records['task-customer'])

    const outsider = ask('tanaka', asked)
    expect(Object.keys(outsider.records)).toEqual(['task-shared'])
    // The path inside the folder answers exactly what a path that does not exist answers.
    expect(outsider.files['営業部/顧客A/見積.md']).toEqual(outsider.files['営業部/まだない/x.md'])
    expect(outsider.files['営業部/まだない/x.md']).toEqual({ kind: 'company', text: '会社のみんな', count: 5 })
    for (const label of [...Object.values(outsider.records), ...Object.values(outsider.files)]) expect(label.text).not.toContain('顧客A')
  })

  it('an owner-only record is 「あなただけ」 for its owner and absent for everyone else, the owner of the company included', () => {
    record('task-mine', { personalOwner: 'abe' })
    expect(ask('abe', { records: ['task-mine'] }).records['task-mine']).toEqual({ kind: 'only-you', text: 'あなただけ', count: 1 })
    expect(ask('owner', { records: ['task-mine'] }).records).toEqual({})
    expect(ask('sato', { records: ['task-mine'] }).records).toEqual({})
  })

  it('two readers: 「あなたと〇〇さん」 (the other one by name); everyone: 「会社のみんな」', () => {
    record('task-interview', { scopeId: 's-interview', path: '人事/面談/メモ.md' })
    record('task-server', { folder: '' })
    expect(ask('abe', { records: ['task-interview'] }).records['task-interview']).toMatchObject({ kind: 'you-and-one', text: 'あなたと阿部さん' })
    expect(ask('owner', { records: ['task-interview'] }).records['task-interview']).toMatchObject({ text: 'あなたと安部さん' })
    expect(ask('suzuki', { records: ['task-server'], files: ['人事/規程.md'] })).toEqual({
      records: { 'task-server': { kind: 'company', text: '会社のみんな', count: 5 } },
      files: { '人事/規程.md': { kind: 'company', text: '会社のみんな', count: 5 } },
    })
  })

  it('a place opened to some people only never says 「会社のみんな」, though all the company has now are among them', () => {
    // Every member of now is let in by name: the next to join is not.
    privateFolder('s-all', '営業部/全員', ['abe', 'sato', 'tanaka', 'suzuki'])
    record('task-all', { scopeId: 's-all', path: '営業部/全員/メモ.md' })
    conn.prepare('DELETE FROM scope_rules WHERE company_id = ? AND scope_id = (SELECT id FROM scopes WHERE company_id = ? AND path = ?)').run(CO, CO, '人事')
    for (const u of ['abe', 'sato', 'tanaka', 'suzuki']) {
      conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) SELECT ?, ?, id, 'user', ?, 1, 1, ? FROM scopes WHERE company_id = ? AND path = '人事'").run(CO, `hr-${u}`, u, TS, CO)
    }
    record('task-hr', { folder: '人事' })
    const seen = ask('abe', { records: ['task-all', 'task-hr'], files: ['人事/規程.md', '営業部/提案.md'] })
    expect(seen.records['task-all']).toEqual({ kind: 'private-folder', text: '『営業部/全員』を見られる人（5人）', count: 5 })
    expect(seen.records['task-hr']).toEqual({ kind: 'people', text: '5人が見られます', count: 5 })
    expect(seen.files['人事/規程.md']).toEqual(seen.records['task-hr'])
    // Open to everyone: as before.
    expect(seen.files['営業部/提案.md']).toEqual({ kind: 'company', text: '会社のみんな', count: 5 })
  })

  it('answers a whole list at once, within the limits; bad bodies are refused', () => {
    const ids = Array.from({ length: 200 }, (_, i) => `task-${String(i).padStart(3, '0')}`)
    for (const id of ids) record(id, { path: `営業部/${id}.md` })
    expect(Object.keys(ask('sato', { records: ids, files: ids.map(id => `営業部/${id}.md`) }).records)).toHaveLength(200)
    expect(viewers.labels(m('sato'), { records: [...ids, 'task-x'] })).toMatchObject({ ok: false, kind: 'bad-request' })
    expect(viewers.labels(m('sato'), { records: 'task-1' })).toMatchObject({ ok: false, kind: 'bad-request' })
    expect(viewers.labels(m('sato'), null)).toMatchObject({ ok: false, kind: 'bad-request' })
  })
})

describe('a record read by its people (approvals.md, outbound-mail.md; Codex round 1 on #1203)', () => {
  it('an outbound draft is labelled by its own readers, also in one batch with a task at the same place', () => {
    record('task-sales', { folder: '営業部' })
    record('outbound_message-1', { folder: '営業部' }, 'outbound_message')
    conn.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(CO, 'outbound_message-1', 'draft', JSON.stringify({ requested_by: 'sato' }), 1, TS)
    const draftAlone = ask('sato', { records: ['outbound_message-1'] }).records['outbound_message-1']
    const taskAlone = ask('sato', { records: ['task-sales'] }).records['task-sales']
    expect(draftAlone).not.toEqual(taskAlone)
    for (const order of [['task-sales', 'outbound_message-1'], ['outbound_message-1', 'task-sales']]) {
      const both = ask('sato', { records: order }).records
      expect(both['outbound_message-1']).toEqual(draftAlone)
      expect(both['task-sales']).toEqual(taskAlone)
    }
    // Anyone else: the draft is not there at all.
    expect(ask('tanaka', { records: ['outbound_message-1', 'task-sales'] }).records['outbound_message-1']).toBeUndefined()
  })
})

describe('a sent mail’s receipt', () => {
  it('its 「やりとり」 and the 返事のお願い made from it are labelled by the mail’s readers, not by a task’s at the same place', () => {
    record('task-sales', { folder: '営業部' })
    record('outbound_message-1', { folder: '営業部' }, 'outbound_message')
    record('interaction-1', { folder: '営業部' }, 'interaction')
    record('reply_request-1', { folder: '営業部' }, 'reply_request')
    const state = conn.prepare('INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, ?, ?, 1, ?)')
    state.run(CO, 'outbound_message-1', 'sent', JSON.stringify({ requested_by: 'sato' }), TS)
    state.run(CO, 'reply_request-1', 'waiting', JSON.stringify({ assignee: 'sato' }), TS)
    conn.prepare("INSERT INTO outbound_mails (company_id, message_id, author_id, from_email, deal_id, created_at, receipt_id) VALUES (?, 'outbound_message-1', 'sato', 'sato@example.com', NULL, ?, 'interaction-1')").run(CO, TS)
    conn.prepare("INSERT INTO record_links (company_id, source_id, name, position, target_id) VALUES (?, 'reply_request-1', 'interaction', 0, 'interaction-1')").run(CO)
    const asked = ['task-sales', 'interaction-1', 'reply_request-1']
    const { records } = ask('sato', { records: asked })
    expect(records['task-sales'].text).not.toBe('あなただけ')
    expect(records['interaction-1']).toEqual(ask('sato', { records: ['interaction-1'] }).records['interaction-1'])
    expect(records['reply_request-1']).toEqual(ask('sato', { records: ['reply_request-1'] }).records['reply_request-1'])
    expect(records['interaction-1']).not.toEqual(records['task-sales'])
  })
})

describe('「〇人はこのファイルを開けません」 (linked → cannotOpen)', () => {
  /** 人事 readable only by abe (and owners / admins): a department rule, not a private folder. */
  function restrictHr() {
    const scope = conn.prepare("SELECT id FROM scopes WHERE company_id = ? AND path = '人事'").get(CO) as { id: string } | undefined
    let id = scope?.id
    if (!id) {
      id = 's-hr'
      conn.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES (?, ?, '人事', 'folder', NULL, ?)").run(id, CO, TS)
    }
    conn.prepare('DELETE FROM scope_rules WHERE scope_id = ?').run(id)
    conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'hr-all', ?, 'everyone', NULL, 0, 0, ?)").run(CO, id, TS)
    conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'hr-abe', ?, 'user', 'abe', 1, 1, ?)").run(CO, id, TS)
  }

  it('counts who reads the record but cannot open the path, as a number only', () => {
    restrictHr()
    record('task-company', { folder: '' })
    const answer = ask('abe', { linked: { record: 'task-company', paths: ['人事/規程.md', '営業部/提案.md'] } })
    // sato, tanaka and suzuki read the company's record but not 人事; abe and the owner do.
    expect(answer.cannotOpen).toEqual({ '人事/規程.md': 3 })
    expect(JSON.stringify(answer)).not.toMatch(/佐藤|田中|鈴木|sato|tanaka|suzuki/)
  })

  it('leaves out a path the caller cannot open, and a record the caller cannot read', () => {
    restrictHr()
    record('task-company', { folder: '' })
    record('task-mine', { personalOwner: 'abe' })
    // tanaka reads neither 人事 nor 顧客A: nothing about them comes back (顧客A answers like any 営業部 path).
    expect(ask('tanaka', { linked: { record: 'task-company', paths: ['人事/規程.md', '営業部/顧客A/見積.md'] } }).cannotOpen).toEqual({})
    expect(ask('sato', { linked: { record: 'task-mine', paths: ['営業部/提案.md'] } }).cannotOpen).toBeUndefined()
  })

  it('an owner-only record counts nobody (only its owner sees it)', () => {
    restrictHr()
    record('task-mine2', { personalOwner: 'abe' })
    expect(ask('abe', { linked: { record: 'task-mine2', paths: ['人事/規程.md'] } }).cannotOpen).toEqual({})
  })

  it('refuses a malformed linked', () => {
    expect(viewers.labels(m('sato'), { linked: { record: 'task-1', paths: 'x' } })).toMatchObject({ ok: false, kind: 'bad-request' })
    expect(viewers.labels(m('sato'), { linked: { paths: [] } })).toMatchObject({ ok: false, kind: 'bad-request' })
  })
})

describe('the phrase (shared/core/viewers.ts)', () => {
  const base = { viewerId: 'sato', ownerOnly: false, companyMembers: 6, privateFolder: null, fullAccess: new Set(['owner']), nameOf: (id: string) => NAMES[id] ?? id }

  it('「〇〇部のみんな」 only when the readers are exactly the people who belong there (owners and admins aside)', () => {
    const department = { name: '営業部', memberIds: ['sato', 'tanaka', 'owner'] }
    expect(viewersLabel({ ...base, readers: ['owner', 'sato', 'tanaka'], department })).toEqual({ kind: 'department', text: '営業部のみんな', count: 3 })
    expect(viewersLabel({ ...base, readers: ['owner', 'sato', 'tanaka', 'suzuki'], department })).toEqual({ kind: 'people', text: '4人が見られます', count: 4 })
  })
})

/**
 * 「人に見てもらう」 (とまり design N19, piece U5): `canOpen` tells the caller alone which of the asked members could open a
 * file the caller reads. Guards (each mutation-checked): a path the caller does not read answers exactly what a path that
 * is not there answers (no private folder's name or existence); `.personal/` and a company without the shared folder
 * answer the same; a reader is decided over every folder; a non-member is never in it; a private folder's file is not
 * linkable; the limits.
 */
describe('which members could open a file (canOpen, U5)', () => {
  const PEOPLE = ['owner', 'abe', 'sato', 'tanaka', 'suzuki', 'stranger']
  const can = (userId: string, path: string, userIds = PEOPLE) => {
    const r = viewers.canOpen(m(userId), { path, userIds })
    if (!r.ok) throw new Error(JSON.stringify(r.body))
    return r.value
  }

  it('a department file: everyone in the company, never someone who is not a member; a やること may link it', () => {
    expect(can('sato', '営業部/提案.md')).toEqual({ canOpen: ['owner', 'abe', 'sato', 'tanaka', 'suzuki'], linkable: true })
  })

  it('a private folder the caller reads: only its readers (owners included), and not linkable', () => {
    expect(can('abe', '営業部/顧客A/見積.md')).toEqual({ canOpen: ['owner', 'abe', 'sato'], linkable: false })
    expect(can('abe', '人事/面談/メモ.md')).toEqual({ canOpen: ['owner', 'abe'], linkable: false })
  })

  it('a private folder the caller does not read answers exactly what a missing path beside it answers — and names nothing', () => {
    for (const ids of [PEOPLE, [], ['abe'], ['tanaka']]) {
      const inside = viewers.canOpen(m('tanaka'), { path: '営業部/顧客A/見積.md', userIds: ids })
      const missing = viewers.canOpen(m('tanaka'), { path: '営業部/まだない/見積.md', userIds: ids })
      expect(inside).toEqual(missing)
      expect(JSON.stringify(inside)).not.toContain('顧客A')
    }
    // The same path asked by a reader of the folder is answered as it is.
    expect(can('sato', '営業部/顧客A/見積.md')).toEqual({ canOpen: ['owner', 'abe', 'sato'], linkable: false })
    expect(viewers.canOpen(m('tanaka'), { path: '../etc/passwd', userIds: PEOPLE })).toEqual({ ok: true, value: { canOpen: [], linkable: false } })
  })

  it('a `.personal/` file (on the caller’s Mac only) and a company without the shared folder: nobody', () => {
    expect(can('sato', '営業部/.personal/下書き.md')).toEqual({ canOpen: [], linkable: false })
    expect(can('sato', '営業部/.Personal/下書き.md')).toEqual({ canOpen: [], linkable: false })
    const noFolder = createViewersService({
      companyData: sqliteCompanyData(conn), memberships: sqliteMembershipRepository(conn),
      accounts: { byIds: () => new Map() } as never, hasCompanyFolder: () => false,
    })
    expect(noFolder.canOpen(m('sato'), { path: '営業部/提案.md', userIds: PEOPLE })).toEqual({ ok: true, value: { canOpen: [], linkable: false } })
  })

  it('a member denied a place inside a department is left out; the limits and bad bodies are refused', () => {
    conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('s-closed', ?, '人事/規程', 'folder', ?)").run(CO, TS)
    conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'c-e', 's-closed', 'everyone', NULL, 1, 1, ?)").run(CO, TS)
    conn.prepare("INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'c-t', 's-closed', 'user', 'tanaka', 0, 0, ?)").run(CO, TS)
    expect(can('sato', '人事/規程/就業.md').canOpen).toEqual(['owner', 'abe', 'sato', 'suzuki'])
    // The member denied it learns nothing about who reads it (as 見られる人 leaves such a file out).
    expect(can('tanaka', '人事/規程/就業.md')).toEqual({ canOpen: [], linkable: false })
    expect(viewers.canOpen(m('sato'), { path: '営業部/a.md', userIds: Array.from({ length: 201 }, (_, i) => `u${i}`) })).toMatchObject({ ok: false, kind: 'bad-request' })
    expect(viewers.canOpen(m('sato'), { path: '営業部/a.md' })).toEqual({ ok: true, value: { canOpen: [], linkable: true } })
    expect(viewers.canOpen(m('sato'), { userIds: [] })).toMatchObject({ ok: false, kind: 'bad-request' })
    expect(viewers.canOpen(m('sato'), { path: '営業部/a.md', userIds: 'abe' })).toMatchObject({ ok: false, kind: 'bad-request' })
  })
})
