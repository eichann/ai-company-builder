/**
 * The read-only report of domain-only merges under the planned rule
 * (`src/cli/identity-domain-rejudge.ts`, `.claude/rules/identity.md`), run as
 * the operator runs it — its own process, DATA_DIR pointing at a database of
 * made-up data — so nothing this test file imported can stand in for it.
 *
 * Guards:
 * - the database file is byte for byte the same afterwards, and no database
 *   is created where there is none (the command opens no writable connection);
 * - only opaque ids and counts are printed, never an address or a domain;
 * - one company's report holds only its own identities; an unknown company fails.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { existsSync, readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { promisify } from 'util'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import type { IdentityHow } from '../../../shared/core/identity'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const TS = '2026-12-01T00:00:00.000Z'
const SERVER = join(__dirname, '../..')
let dir: string
let file: string
const digest = () => createHash('sha256').update(readFileSync(file)).digest('hex')

async function run(dataDir: string, ...args: string[]): Promise<{ code: number; out: string }> {
  try {
    const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/cli/identity-domain-rejudge.ts', ...args], { cwd: SERVER, env: { ...process.env, DATA_DIR: dataDir } })
    return { code: 0, out: stdout }
  } catch (err) {
    const e = err as { code?: number; stdout?: string }
    return { code: e.code ?? -1, out: e.stdout ?? '' }
  }
}

beforeAll(() => {
  dir = makeTempDir('acb-rejudge-')
  file = join(dir, 'app.sqlite')
  const conn = new Database(file)
  initDatabase(conn)
  for (const co of ['co-a', 'co-b']) conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'u', TS, TS)
  let t = 0
  const put = (co: string, identityId: string, recordId: string, how: IdentityHow, email: string | null) => {
    const repo = sqliteCompanyData(conn).forCompany(co).identities
    if (how === 'new') repo.createIdentity(identityId, 'company', TS)
    repo.putMember({ recordId, identityId, kind: 'company', email, domain: 'made-up.example', held: false, how, joinedAt: `2026-12-01T00:00:0${t++}.000Z`, joinedBy: null, marked: true })
  }
  put('co-a', 'idn-1', 'customer-a1', 'new', 'info@made-up.example')
  put('co-a', 'idn-1', 'customer-a2', 'domain', null)
  put('co-a', 'idn-1', 'customer-a3', 'email', 'info@made-up.example')
  put('co-b', 'idn-2', 'customer-b1', 'new', null)
  put('co-b', 'idn-2', 'customer-b2', 'email', null)
  // A database from before `identity_members.marked` (the report runs no migration: Codex review 2026-12-14).
  conn.exec('ALTER TABLE identity_members DROP COLUMN marked')
  conn.pragma('journal_mode = DELETE')
  conn.close()
})

describe('the domain-only re-judging report', () => {
  it('reads without writing and prints ids and counts only', async () => {
    const before = digest()
    const { code, out } = await run(dir)
    expect(code).toBe(0)
    expect(out.trimEnd().split('\n')).toEqual([
      'company co-a: 1 identities would change',
      '  identity idn-1: before 3 records → stays 2, candidates 1 (1 records)',
      '    stays      customer-a1 customer-a3',
      '    candidate  customer-a2',
      'company co-b: 0 identities would change',
    ])
    expect(out).not.toMatch(/made-up|@/)
    expect(digest()).toBe(before)
    // Not switched to WAL, nothing written beside it.
    expect(readFileSync(file).subarray(18, 20)).toEqual(Buffer.from([1, 1]))
    expect(readdirSync(dir).sort()).toEqual(['app.sqlite'])
  }, 60_000)

  it('one company only; an unknown one fails; where there is no database none is made', async () => {
    expect((await run(dir, 'co-b')).out).toBe('company co-b: 0 identities would change\n')
    expect((await run(dir, 'co-x')).code).toBe(1)
    const empty = makeTempDir('acb-rejudge-empty-')
    expect((await run(empty)).code).toBe(1)
    expect(existsSync(join(empty, 'app.sqlite'))).toBe(false)
    expect(readdirSync(empty)).toEqual([])
  }, 60_000)
})
