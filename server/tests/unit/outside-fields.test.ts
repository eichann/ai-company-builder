/**
 * Design 「確かめて1回押す」 §0 (owner 2026-12-23): a field, title or link whose truth is a connected service is never
 * changed in ACB alone. The rule is one function (shared/core/outside-fields.ts); every road that changes an existing
 * record asks it before writing, and a road that does not is listed here with why it cannot change one.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'fs'
import { join, resolve } from 'path'
import { outsideChanges, outsideOwnedOf } from '../../../shared/core/outside-fields'
import { RECORD_TITLE_CHANGE } from '../../../shared/core/record-ledger'

const owned = outsideOwnedOf(
  { fields: { title: { write: false }, amount: { write: true }, next_step: { write: true }, owner: { write: false } }, links: { company: {} } },
  { pluginId: 'sales', service: 'つなぎ先', update: 'update_deal', policyOf: f => (f === 'next_step' ? 'off' : 'prior') },
)

describe('the outside fields rule (shared/core/outside-fields.ts)', () => {
  it('a mapped field written back through an update is writable; write: false, a policy off or no update is read-only', () => {
    expect(owned.fields).toEqual({ title: 'read-only', amount: 'writable', next_step: 'read-only', owner: 'read-only' })
    const noUpdate = outsideOwnedOf({ fields: { amount: { write: true } }, links: {} }, { pluginId: 'p', service: 's', update: null, policyOf: () => 'auto' })
    expect(noUpdate.fields.amount).toBe('read-only')
  })

  it('names the service-owned changes by how they can be made; the title and the filled links count', () => {
    expect(outsideChanges(owned, [
      { field: 'amount', before: 1, after: 2 },
      { field: RECORD_TITLE_CHANGE, before: 'a', after: 'b' },
      { field: 'links.company', before: 'x', after: null },
      { field: 'memo', before: null, after: 'own' },
    ])).toEqual({ writable: ['amount'], readOnly: ['title', 'links.company'] })
  })

  it('lets through what ACB owns, a link the service does not fill, and a write of the same value', () => {
    expect(outsideChanges(owned, [{ field: 'memo', before: null, after: 'x' }, { field: 'links.bundle', before: null, after: 'r1' }])).toBeNull()
    expect(outsideChanges(owned, [{ field: 'amount', before: 5, after: 5 }])).toBeNull()
    expect(outsideChanges(null, [{ field: 'amount', before: 1, after: 2 }])).toBeNull()
  })

  it('a field named title is not the record title change (only `record.title` is)', () => {
    expect(outsideChanges(owned, [{ field: 'title', before: 'a', after: 'b' }])).toBeNull()
  })
})

/** Files that write a record's values, state, title or links. */
const WRITES = /\.writeState\(|\.replaceLinks\(|records\.upsert\(/
const ASKS = /outsideOwnedRefusal\(|outsideChanges\(/
/** Roads that cannot change a service-owned part of an existing record, and why. Only shrinks with a reason. */
const EXEMPT: Record<string, string> = {
  'services/record-engine/create.ts': 'makes a new record: no outside link exists yet',
  'services/record-engine/migration-writer.ts': 'makes new records under new ids (a type migration), no outside link yet',
  'services/record-engine/external-writer.ts': 'the allowed road: the import and the confirmed outside write',
  'services/record-engine/file-links.ts': 'links files (company folder, Drive, PC), never a record link the service fills; fields written unchanged',
  'services/record-engine/make-private.ts': 'changes the place only; fields and state written unchanged',
  'services/record-engine/share.ts': 'changes who sees it only; fields and state written unchanged',
  'services/record-index.ts': 'indexes file records; a server-only type (every plugin type) never comes from a file',
  'services/closed-type-gate.ts': 'a wrapper of the repository, not a road',
}

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(d => {
    const p = join(dir, d.name)
    return d.isDirectory() ? tsFiles(p) : p.endsWith('.ts') ? [p] : []
  })
}

describe('every record write road asks the outside fields rule', () => {
  const SRC = resolve(__dirname, '../../src')
  const roads = tsFiles(join(SRC, 'services')).filter(f => WRITES.test(readFileSync(f, 'utf8')))

  it('a road that writes a record asks the rule, or is listed with why it cannot change a service-owned part', () => {
    const silent = roads.map(f => f.slice(SRC.length + 1)).filter(rel => !EXEMPT[rel] && !ASKS.test(readFileSync(join(SRC, rel), 'utf8')))
    expect(silent).toEqual([])
  })

  it('the roads that change existing records ask it: act, undo, record links and the service writer', () => {
    for (const rel of ['act.ts', 'undo.ts', 'record-links.ts', 'service-writer.ts']) {
      expect(ASKS.test(readFileSync(join(SRC, 'services/record-engine', rel), 'utf8')), rel).toBe(true)
    }
  })

  it('every exemption still names a file that writes (a gone road leaves the list)', () => {
    const rels = new Set(roads.map(f => f.slice(SRC.length + 1)))
    expect(Object.keys(EXEMPT).filter(k => !k.includes('#') && !rels.has(k))).toEqual([])
  })
})
