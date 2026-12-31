/**
 * What `check` says the server always refuses, asked of the server's own engine too: each way of declaring a parent and
 * its child is checked by the kit and then really linked in a company in memory. When the server's rule
 * (server/src/services/record-engine/audience.ts) changes, this fails until the kit's words follow.
 *
 * Excluded from the kit's tsc, like server-contract.test.ts (it reaches into server/src); tsx runs it.
 */
import { strict as assert } from 'node:assert'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { initDatabase } from '../../server/src/db'
import { sqliteCompanyData } from '../../server/src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../server/src/adapters/sqlite/transactions'
import { createRecordEngine } from '../../server/src/services/record-engine'
import { ensureCoreTypes } from '../../server/src/services/record-index'
import { storeBusinessTypes } from '../../server/src/services/plugins/plugin-service-common'
import { concernedOver } from '../../server/tests/helpers/concerned'
import { checkFolder } from '../src/checker'

const Database = createRequire(new URL('../../server/package.json', import.meta.url))('better-sqlite3')
const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

const type = (label: string, more: string, link = '') => `---
label: ${label}
version: 1
storage: server
fields:
  keeper: { label: 担当, kind: person, source: server }
${link}states: [open, done]
initial: open
final: [done]
actions:
  finish: { label: 済にする, from: [open], to: done, who: [keeper], via: [screen, plugin] }
${more}---
`
const AUDIENCE = 'audience: [{ field: keeper }]\n'
const BY_ROLE = 'audience: [{ role: checker }]\n'
const TWO_ROLES = 'audience: [{ role: checker }, { role: keeper }]\n'
const OTHER_ORDER = 'audience: [{ role: keeper }, { role: checker }]\n'
const ROLE_AND_FIELD = 'audience: [{ role: checker }, { field: keeper }]\n'
const LINK = 'links:\n  of_order: { label: もとの注文, target: shop_order, cardinality: one }\n'
const parentOf = (parent: string) => type('注文', parent)
const childOf = (child: string) => type('確かめ', child, LINK)

/** The kit's findings over a plugin with these two types. */
function checked(parent: string, child: string) {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-refusals-'))
  roots.push(root)
  const dir = join(root, 'sample-shop@0.1.0')
  mkdirSync(join(dir, 'types'), { recursive: true })
  writeFileSync(join(dir, 'plugin.yaml'), 'id: sample-shop\nlabel: 見本の注文\nversion: 0.1.0\nkind: official\ncontract: 2\ndescription: 見本\ntypes: [shop_order, order_check]\nroles:\n  checker: { label: 確かめる人, description: 見本 }\n  keeper: { label: 預かる人, description: 見本 }\n')
  writeFileSync(join(dir, 'types', 'shop_order.md'), parent)
  writeFileSync(join(dir, 'types', 'order_check.md'), child)
  const r = checkFolder(dir)
  assert.ok(r.manifest, JSON.stringify(r.findings))
  return r
}

/** Whether the server's engine makes a child linked to a parent, of the types as the package check read them. */
function serverLinks(types: ReturnType<typeof checked>['types']) {
  const AT = '2026-12-27T00:00:00.000Z'
  const conn = new Database(':memory:')
  try {
    initDatabase(conn)
    const run = (sql: string, ...args: unknown[]) => conn.prepare(sql).run(...args)
    const source = sqliteCompanyData(conn)
    run('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', 'c', 'c', 'c', 'u-owner', AT, AT)
    run('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', 'm', 'u-owner', 'c', 'owner', AT, AT)
    run("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', 'c', '', 'company', ?)", AT)
    run("INSERT INTO scope_rules (id, scope_id, company_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('r', 'root', 'c', 'everyone', NULL, 1, 1, ?)", AT)
    source.forCompany('c').records.setEnabled(true, 'u-owner', AT)
    ensureCoreTypes(source.forCompany('c').records, AT)
    assert.deepEqual(storeBusinessTypes(source, 'c', 'sample-shop', types, AT), [])
    let n = 0
    const engine = createRecordEngine({
      companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => AT, nowMs: () => Date.parse(AT) },
      ids: { newId: () => crypto.randomUUID(), newToken: () => String(++n).padStart(16, '0') }, roleOf: () => 'owner', isMember: (_c: string, u: string) => u === 'u-owner', notify: () => {},
      concerned: concernedOver(source), files: { appendHistoryLine: async () => true, fileAtCommit: async () => true }, managedFolders: () => [],
    } as never)
    const make = (of: string, links = {}) => engine.create({ companyId: 'c', userId: 'u-owner', role: 'owner' }, { kind: 'human' }, { type: of, title: '見本', place: 'company', fields: { keeper: 'u-owner' }, links })
    const parent = make('shop_order')
    assert.ok(parent.ok, JSON.stringify(parent))
    const child = make('order_check', { of_order: parent.value.record.id })
    return child.ok ? 'linked' : (child.body as { code?: string }).code
  } finally { conn.close() }
}

test('親の型に audience があると、親に従う型は、同じ役割だけの時のほかはサーバーが断る。check は、同じ時にだけ言う', () => {
  const follows = 'place_follows: of_order\n'
  const table = [
    { name: '親だけ audience', parent: AUDIENCE, child: follows, refused: true },
    { name: '両方に同じ audience', parent: AUDIENCE, child: follows + AUDIENCE, refused: true },
    { name: '両方に同じ役割だけの audience', parent: BY_ROLE, child: follows + BY_ROLE, refused: false },
    { name: '同じ役割2つ、同じ順', parent: TWO_ROLES, child: follows + TWO_ROLES, refused: false },
    { name: '同じ役割2つ、順が違う', parent: TWO_ROLES, child: follows + OTHER_ORDER, refused: true },
    { name: '役割が足りない', parent: TWO_ROLES, child: follows + BY_ROLE, refused: true },
    { name: '役割と人の欄、両方同じ', parent: ROLE_AND_FIELD, child: follows + ROLE_AND_FIELD, refused: true },
    { name: '親は役割、子は無し', parent: BY_ROLE, child: follows, refused: true },
    { name: '子だけ audience', parent: '', child: follows + AUDIENCE, refused: false },
    { name: 'どちらも無し', parent: '', child: follows, refused: false },
    { name: '従わない、ふつうのつながり', parent: AUDIENCE, child: AUDIENCE, refused: false },
  ]
  for (const c of table) {
    const r = checked(parentOf(c.parent), childOf(c.child))
    assert.equal(serverLinks(r.types), c.refused ? 'WIDER_THAN_BUNDLE' : 'linked', `サーバー: ${c.name}`)
    const said = r.findings.filter(f => f.rule === 'parent-audience')
    assert.deepEqual(said.map(f => [f.severity, f.where]), c.refused ? [['error', 'types/order_check.md: place_follows']] : [], `check: ${c.name}`)
  }
})
