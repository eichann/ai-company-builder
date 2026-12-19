/**
 * 役割 (shared/core/roles.ts): owner / admin / member, a closed set. Text becomes a role only through parseRole, the
 * database refuses any other word, and a stored word that is not a role is no membership (nothing is allowed on it).
 * #1218: a handler acted on a role it had not checked. The decisions are the test names; each was broken once in the PR.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { createAccessPolicy } from '../../src/services/access'
import { createInvitationService } from '../../src/services/invitations'
import { sqliteInvitationTokens } from '../../src/adapters/sqlite/invitations'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteCompanyRepository } from '../../src/adapters/sqlite/companies'
import { parseRole, ROLES } from '../../shared/core/roles'

const TS = '2026-12-19T00:00:00.000Z'
let conn: Database.Database

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('a', 'a', 'a', 'u-owner', TS, TS)
})

const addMember = (userId: string, role: string) =>
  conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${userId}`, userId, 'a', role, TS, TS)
const addInvitation = (id: string, role: string) =>
  conn.prepare('INSERT INTO invitations (id, company_id, token, role, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, 'a', `t-${id}`, role, 'u-owner', TS, TS)

describe('役割は3つだけ', () => {
  it('役割は owner・admin・member の3つだけ（打ち間違い・大文字・空は役割にならない）', () => {
    expect(ROLES).toEqual(['owner', 'admin', 'member'])
    for (const r of ROLES) expect(parseRole(r)).toBe(r)
    for (const v of ['Admin', 'owener', 'manager', ' member', '', null, undefined, 1]) expect(parseRole(v), String(v)).toBeNull()
  })
})

describe('データベースは3つ以外の役割を断る', () => {
  it('メンバーに3つ以外の役割は入らない（足すときも、変えるときも）', () => {
    expect(() => addMember('u-x', 'Admin')).toThrow(/memberships\.role/)
    addMember('u-alice', 'member')
    expect(() => conn.prepare("UPDATE memberships SET role = 'superadmin' WHERE user_id = 'u-alice'").run()).toThrow(/memberships\.role/)
    expect(conn.prepare("SELECT role FROM memberships WHERE user_id = 'u-alice'").get()).toEqual({ role: 'member' })
    conn.prepare("UPDATE memberships SET role = 'admin' WHERE user_id = 'u-alice'").run()
  })

  it('招待にも3つ以外の役割は入らない', () => {
    expect(() => addInvitation('i-1', 'guest')).toThrow(/invitations\.role/)
    addInvitation('i-2', 'member')
    expect(() => conn.prepare("UPDATE invitations SET role = 'guest' WHERE id = 'i-2'").run()).toThrow(/invitations\.role/)
  })
})

describe('前から保存されていた知らない役割', () => {
  it('知らない役割の行は、メンバーとして扱わない（何もできない）', () => {
    // A row stored before the database's own check (the trigger lifted to write it, as an older database holds it).
    conn.exec('DROP TRIGGER memberships_role_known_insert')
    addMember('u-old', 'Admin')
    addMember('u-alice', 'member')
    const memberships = sqliteMembershipRepository(conn)
    expect(memberships.roleOf('a', 'u-old')).toBeNull()
    expect(memberships.listByCompany('a').map(m => m.user_id)).toEqual(['u-alice'])
    expect(createAccessPolicy(memberships).member('a', 'u-old')).toMatchObject({ ok: false, kind: 'not-found' })
  })

  it('知らない役割の招待では入れない（「メンバー」として読み替えない・招待は使わずに残す）', () => {
    conn.exec('DROP TRIGGER invitations_role_known_insert')
    addInvitation('i-old', 'guest')
    const memberships = sqliteMembershipRepository(conn)
    const service = createInvitationService({
      invitationTokens: sqliteInvitationTokens(conn), companyData: sqliteCompanyData(conn), companies: sqliteCompanyRepository(conn), memberships,
      accounts: {} as never, clock: { now: () => TS, nowMs: () => 0 }, ids: { newId: () => 'm-new', newToken: () => 't' },
      trackReaderChange: (_c, _change, mutate) => mutate(),
    })
    expect(service.accept('u-new', 't-i-old')).toMatchObject({ ok: false, kind: 'bad-request' })
    expect(memberships.roleOf('a', 'u-new')).toBeNull()
    expect(conn.prepare("SELECT used_by FROM invitations WHERE id = 'i-old'").get()).toEqual({ used_by: null })
  })

  it('知らない役割の招待のリンクでは、アカウントも作らない', async () => {
    conn.exec('DROP TRIGGER invitations_role_known_insert')
    addInvitation('i-old', 'guest')
    const service = createInvitationService({
      invitationTokens: sqliteInvitationTokens(conn), companyData: sqliteCompanyData(conn), companies: sqliteCompanyRepository(conn), memberships: sqliteMembershipRepository(conn),
      accounts: {} as never, clock: { now: () => TS, nowMs: () => 0 }, ids: { newId: () => 'm-new', newToken: () => 't' },
      trackReaderChange: (_c, _change, mutate) => mutate(),
    })
    let signedUp = false
    expect(await service.signUp('t-i-old', async () => { signedUp = true; return new Response('{}') })).toBeNull()
    expect(signedUp).toBe(false)
  })
})
