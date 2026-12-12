/**
 * The read-only report of domain-only merges under the planned rule
 * (`src/cli/identity-domain-rejudge.ts`, `.claude/rules/identity.md`), on a
 * database file of made-up data.
 *
 * Guards:
 * - the database file is byte for byte the same afterwards (opened read-only);
 * - only opaque ids and counts are printed, never an address or a domain;
 * - one company's report holds only its own identities; an unknown company is null.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { join } from 'path'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { rejudgeReport } from '../../src/cli/identity-domain-rejudge'
import type { IdentityHow } from '../../../shared/core/identity'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const TS = '2026-12-01T00:00:00.000Z'
let file: string
const digest = () => createHash('sha256').update(readFileSync(file)).digest('hex')

beforeAll(() => {
  file = join(makeTempDir('acb-rejudge-'), 'app.sqlite')
  const conn = new Database(file)
  initDatabase(conn)
  for (const co of ['co-a', 'co-b']) conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'u', TS, TS)
  let t = 0
  const put = (co: string, identityId: string, recordId: string, how: IdentityHow, email: string | null) => {
    const repo = sqliteCompanyData(conn).forCompany(co).identities
    if (how === 'new') repo.createIdentity(identityId, 'company', TS)
    repo.putMember({ recordId, identityId, kind: 'company', email, domain: 'made-up.example', held: false, how, joinedAt: `2026-12-01T00:00:0${t++}.000Z`, joinedBy: null })
  }
  put('co-a', 'idn-1', 'customer-a1', 'new', 'info@made-up.example')
  put('co-a', 'idn-1', 'customer-a2', 'domain', null)
  put('co-a', 'idn-1', 'customer-a3', 'email', 'info@made-up.example')
  put('co-b', 'idn-2', 'customer-b1', 'new', null)
  put('co-b', 'idn-2', 'customer-b2', 'email', null)
  conn.close()
})

describe('the domain-only re-judging report', () => {
  it('reads without writing and prints ids and counts only', async () => {
    const before = digest()
    const lines = await rejudgeReport(file)
    expect(lines).toEqual([
      'company co-a: 1 identities would change',
      '  identity idn-1: before 3 records → stays 2, candidates 1 (1 records)',
      '    stays      customer-a1 customer-a3',
      '    candidate  customer-a2',
      'company co-b: 0 identities would change',
    ])
    expect(lines?.join('\n')).not.toMatch(/made-up|@/)
    expect(digest()).toBe(before)
  })

  it('one company only; an unknown one is null', async () => {
    expect(await rejudgeReport(file, 'co-b')).toEqual(['company co-b: 0 identities would change'])
    expect(await rejudgeReport(file, 'co-x')).toBeNull()
  })
})
