/**
 * The closed-type gate (services/closed-type-gate.ts, records.md "Retired types"): the record repository refuses
 * every content write on a record of a type a migration keeps 「見るだけ」, whichever path calls it; a location
 * follow and a narrowing pass. Every write method of the port is in one class (the inventory below fails on one
 * without a class). The composition's wiring is tested through createServices in type-retirement.test.ts.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import type { RecordRepository } from '../../src/ports/records'
import { closedTypeGatedRecords, RECORD_WRITE_CLASSES } from '../../src/services/closed-type-gate'
import { ClosedAtWrite } from '../../src/services/record-engine/refusals'
import type { TypeRetirementReason } from '../../../shared/core/type-retirement'

const TS = '2026-12-13T00:00:00.000Z'
const CO = 'a'
let conn: Database.Database
let raw: RecordRepository
let gated: RecordRepository
let closed: Record<string, TypeRetirementReason>

function row(id: string, type: string) {
  raw.upsert({ id, type, typeVersion: 1, scopeId: null, path: null, folder: '営業部', personalOwner: null, members: ['u-a', 'u-b'], audience: null, title: id, summary: '', createdAt: TS, updatedAt: TS, removedAt: null })
  raw.writeState({ recordId: id, state: 'open', fields: '{}', version: 1, updatedAt: TS }, 0)
  raw.replaceLinks(id, [{ sourceId: id, name: 'files', position: 0, targetId: null, targetPath: '営業部/a.md' }])
}

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-a', TS, TS)
  for (const u of ['u-a', 'u-b', 'u-c']) {
    conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, 'member', TS, TS)
  }
  conn.prepare("INSERT INTO member_groups (id, company_id, name, name_key, created_at) VALUES ('g1', ?, 'g', 'g', ?)").run(CO, TS)
  raw = sqliteCompanyData(conn).forCompany(CO).records
  closed = { old_type: 'retired' }
  gated = closedTypeGatedRecords(raw, CO, (_c, t) => closed[t] ?? null, () => Object.keys(closed))
  row('old_type-0000000000000001', 'old_type')
  row('open_type-000000000000001', 'open_type')
})

const OLD = 'old_type-0000000000000001'
const OPEN = 'open_type-000000000000001'
const entry = (recordId: string) => ({
  recordId, version: 2, action: 'x', fromState: 'open', toState: 'open', actorId: 'u-a', actorKind: 'human' as const, actorSource: null, at: TS,
  note: '', changes: [], attachments: [], decision: null, isDecision: false, typeVersion: 1, reversesVersion: null,
})
const refusedCode = (run: () => unknown): string | null => {
  try { run() } catch (error) {
    if (error instanceof ClosedAtWrite) return (error.refusal.body as { code?: string }).code ?? null
    throw error
  }
  return null
}

/** Each content write, on a given record. */
const CONTENT_WRITES: Record<string, (r: RecordRepository, id: string) => unknown> = {
  upsert: (r, id) => r.upsert({ ...(raw.byIds([id])[0]), title: '変えた' }),
  markRemoved: (r, id) => r.markRemoved(id, TS),
  setPlace: (r, id) => r.setPlace(id, { folder: '経理部', personalOwner: null }, TS),
  addMembers: (r, id) => r.addMembers(id, ['u-c'], 'u-a', TS),
  addMemberSets: (r, id) => r.addMemberSets(id, [{ type: 'group', id: 'g1' }], 'u-a', TS),
  replaceLinks: (r, id) => r.replaceLinks(id, []),
  writeState: (r, id) => r.writeState({ recordId: id, state: 'open', fields: '{"a":1}', version: 2, updatedAt: TS }, 1),
  appendLedger: (r, id) => r.appendLedger(entry(id)),
}

describe('the closed-type gate', () => {
  it('every write method of the record repository has one class', () => {
    const methods = Object.keys(raw).sort()
    expect(Object.keys(RECORD_WRITE_CLASSES).sort()).toEqual(methods)
    // Every content method is refused by the gate (tested below); none is left to the class table alone.
    expect(Object.entries(RECORD_WRITE_CLASSES).filter(([, c]) => c === 'content').map(([m]) => m).sort()).toEqual(Object.keys(CONTENT_WRITES).sort())
  })

  it.each(Object.keys(CONTENT_WRITES))('%s on a closed type: refused in the migration\'s words, nothing written; on an open type: written', method => {
    const before = JSON.stringify([raw.byIds([OLD]), raw.states([OLD]), raw.linksFrom([OLD]), raw.ledger(OLD)])
    expect(refusedCode(() => CONTENT_WRITES[method](gated, OLD))).toBe('TYPE_RETIRED')
    expect(JSON.stringify([raw.byIds([OLD]), raw.states([OLD]), raw.linksFrom([OLD]), raw.ledger(OLD)])).toBe(before)
    expect(refusedCode(() => CONTENT_WRITES[method](gated, OPEN))).toBeNull()
  })

  it('a new record of a closed type is not made, whatever its id says', () => {
    const made = { id: 'x-0000000000000000001', type: 'old_type', typeVersion: 1, scopeId: null, path: null, folder: null, personalOwner: null, members: null, audience: null, title: 't', summary: '', createdAt: TS, updatedAt: TS, removedAt: null }
    expect(refusedCode(() => gated.upsert(made))).toBe('TYPE_RETIRED')
    expect(raw.byIds([made.id])).toEqual([])
    closed = { old_type: 'moving' }
    expect(refusedCode(() => gated.upsert(made))).toBe('TYPE_MIGRATING')
  })

  it('location follows and narrowing pass on a closed type', () => {
    gated.retargetFileLinks([{ sourceId: OLD, name: 'files', position: 0, targetPath: '営業部/b.md' }])
    gated.moveFolder('営業部', '営業本部')
    gated.removeMembers(OLD, ['u-b'], [])
    gated.forgetMember('u-a')
    gated.createAudience('aud-1', [{ type: 'user', id: 'u-a' }], TS, 'u-a')
    gated.giveAudience(OLD, 'aud-1', null)
    expect(raw.linksFrom([OLD]).map(l => l.targetPath)).toEqual(['営業本部/b.md'])
    expect(raw.byIds([OLD])[0]).toMatchObject({ folder: '営業本部', members: [], audience: { id: 'aud-1' } })
    expect(raw.states([OLD])[0].version).toBe(1)
  })

  it('an audience a closed record is in: narrowed passes, widened is refused', () => {
    raw.createAudience('aud-1', [{ type: 'user', id: 'u-a' }, { type: 'user', id: 'u-b' }], TS, 'u-a')
    raw.giveAudience(OLD, 'aud-1', null)
    raw.createAudience('aud-2', [{ type: 'user', id: 'u-a' }], TS, 'u-a')
    raw.giveAudience(OPEN, 'aud-2', null)
    gated.setAudienceSubjects('aud-1', [{ type: 'user', id: 'u-a' }], TS, 'u-a')
    expect(refusedCode(() => gated.setAudienceSubjects('aud-1', [{ type: 'user', id: 'u-a' }, { type: 'user', id: 'u-c' }], TS, 'u-a'))).toBe('TYPE_RETIRED')
    expect(raw.audience('aud-1')?.subjects.map(s => s.id)).toEqual(['u-a'])
    // An audience only open records are in widens as before.
    expect(refusedCode(() => gated.setAudienceSubjects('aud-2', [{ type: 'user', id: 'u-a' }, { type: 'user', id: 'u-c' }], TS, 'u-a'))).toBeNull()
  })

  it('every company handle a request reaches is the gated one: only composition.ts builds it, wrapped; cli/ opens its own', () => {
    // A new service, route or job that wrote records through a handle of its own would skip the gate; the inbox's,
    // outbound mail's and retention's writes all reach records through composition's handle (via the engine or the
    // service writer), and so do F20's automatic paths (record-switch-work.ts AUTOMATIC_WORK_PATHS: a job's やること,
    // a plugin step's turn and claim, a set watch's meeting) — `required_work` is no record table (company-scoped-sql). Outside composition.ts only the operator's commands (cli/, never imported by a request:
    // layering.test.ts) and the company archive's read of its rows build one.
    const src = join(__dirname, '../../src')
    const files = (dir: string): string[] => readdirSync(dir).flatMap(n => statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : n.endsWith('.ts') ? [join(dir, n)] : [])
    const builders = files(src).filter(f => /\bsqliteCompanyData\(/.test(readFileSync(f, 'utf8'))).map(f => relative(src, f))
    expect(builders.filter(f => !f.startsWith('cli/')).sort()).toEqual(['adapters/company-archive.ts', 'adapters/sqlite/company-data.ts', 'composition.ts'])
    expect(readFileSync(join(src, 'adapters/company-archive.ts'), 'utf8').match(/sqliteCompanyData\([^)]*\)[^\n]*/g)?.every(l => /\.archive\.exportRows\(\)/.test(l))).toBe(true)
    const built = readFileSync(join(src, 'composition.ts'), 'utf8').match(/[^\n]*\bsqliteCompanyData\([^\n]*/g) ?? []
    expect(built.length).toBe(1)
    expect(built[0]).toMatch(/closedTypeGatedCompanyData\(sqliteCompanyData\(/)
  })
})
