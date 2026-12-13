/**
 * `runRefReader`: a run's stored refs are handed back only while the member may have them now (second authorization
 * review #4, Codex round 1). Protects: a Drive receipt is the member's own only; a plugin operation not yet on a record is
 * its maker's (or an owner's / admin's), as the operations list shows it; an unknown kind is never shown.
 */
import { describe, expect, it } from 'vitest'
import type { CompanyData } from '../../src/ports/company-data'
import { runRefReader } from '../../src/services/run-refs'

function handle(): CompanyData {
  const ops: Record<string, { recordId: string | null; actorId: string }> = {
    'op-mine': { recordId: null, actorId: 'u-bob' },
    'op-other': { recordId: null, actorId: 'u-carol' },
  }
  const puts: Record<string, string> = { 'put-bob': 'u-bob', 'put-carol': 'u-carol' }
  return {
    scopes: { listWithRules: () => [] },
    records: { byIds: () => [] },
    plugins: { operation: (id: string) => ops[id] ?? null },
    googleDrive: { put: (userId: string, id: string) => (puts[id] === userId ? { id } : null) },
  } as unknown as CompanyData
}

describe('runRefReader', () => {
  const bob = { companyId: 'co', userId: 'u-bob', role: 'member' as const }
  const admin = { companyId: 'co', userId: 'u-admin', role: 'admin' as const }

  it('a Drive receipt: only the member\'s own', () => {
    const r = runRefReader(bob, handle())
    expect(r.shows({ kind: 'drive-put', id: 'put-bob' })).toBe(true)
    expect(r.shows({ kind: 'drive-put', id: 'put-carol' })).toBe(false)
    expect(r.shows({ kind: 'drive-put', id: 'put-missing' })).toBe(false)
  })

  it('a plugin operation on no record: its maker, or an owner or admin', () => {
    expect(runRefReader(bob, handle()).shows({ kind: 'plugin-operation', id: 'op-mine' })).toBe(true)
    expect(runRefReader(bob, handle()).shows({ kind: 'plugin-operation', id: 'op-other' })).toBe(false)
    expect(runRefReader(admin, handle()).shows({ kind: 'plugin-operation', id: 'op-other' })).toBe(true)
    expect(runRefReader(admin, handle()).shows({ kind: 'plugin-operation', id: 'op-missing' })).toBe(false)
  })

  it('an unknown kind is never shown', () => {
    expect(runRefReader(admin, handle()).shows({ kind: 'something-new', id: 'x' })).toBe(false)
  })
})
