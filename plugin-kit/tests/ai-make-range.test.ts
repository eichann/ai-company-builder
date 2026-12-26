/**
 * What `check` says of a type the AI may make (`create_who` with `ai`), asked of the server's own engine too: in each
 * situation the member's AI really makes the record in a company in memory, and is refused exactly when the kit says so.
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
import { SITUATIONS, refusedTimes } from '../src/ai-make-range'
import { checkFolder } from '../src/checker'

const Database = createRequire(new URL('../../server/package.json', import.meta.url))('better-sqlite3')
const roots: string[] = []
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })

const type = (label: string, more: string) => `---
label: ${label}
version: 1
storage: server
fields:
  keeper: { label: 担当, kind: person, source: server }
${more}states: [open, done]
initial: open
final: [done]
actions:
  finish: { label: 済にする, from: [open], to: done, who: [keeper], via: [screen, plugin] }
---
`
const AI = 'create_who: [anyone, ai]\n'
const LINK = 'links:\n  of_order: { label: もとの注文, target: shop_order, cardinality: one }\n'
const FOLLOWS = `${LINK}place_follows: of_order\n`

function checked(child: string) {
  const root = mkdtempSync(join(tmpdir(), 'acb-kit-ai-make-'))
  roots.push(root)
  const dir = join(root, 'sample-shop@0.1.0')
  mkdirSync(join(dir, 'types'), { recursive: true })
  writeFileSync(join(dir, 'plugin.yaml'), 'id: sample-shop\nlabel: 見本の注文\nversion: 0.1.0\nkind: official\ncontract: 2\ndescription: 見本\ntypes: [shop_order, order_check]\n')
  writeFileSync(join(dir, 'types', 'shop_order.md'), type('注文', ''))
  writeFileSync(join(dir, 'types', 'order_check.md'), type('確かめ', child))
  const r = checkFolder(dir)
  assert.ok(r.manifest, JSON.stringify(r.findings))
  return r
}

/** What the engine answers the member's AI making a 確かめ: with nothing that says where, linked to its parent, or in a department. */
function serverMakes(types: ReturnType<typeof checked>['types'], { readers, asked }: { readers: 'everyone' | 'some' | null; asked: boolean }, given: 'parent' | 'folder' | null = null) {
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
    // The readers an owner chose for the business (管理画面の「見られる人」), stored as the console stores them.
    const kept = source.forCompany('c').records
    if (readers !== null) kept.createAudience('aud', [readers === 'everyone' ? { type: 'everyone', id: '' } : { type: 'user', id: 'u-owner' }], AT, 'u-owner')
    const audience = readers === null ? null : kept.audience('aud')
    assert.equal(audience === null, readers === null)
    let n = 0
    const engine = createRecordEngine({
      companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => AT, nowMs: () => Date.parse(AT) },
      ids: { newId: () => crypto.randomUUID(), newToken: () => String(++n).padStart(16, '0') }, roleOf: () => 'owner', isMember: (_c: string, u: string) => u === 'u-owner', notify: () => {},
      concerned: concernedOver(source), files: { appendHistoryLine: async () => true, fileAtCommit: async () => true }, managedFolders: () => [],
      typeAudience: () => audience, typePlace: () => ({ folder: null }),
    } as never)
    const member = { companyId: 'c', userId: 'u-owner', role: 'owner' } as const
    const parent = given === 'parent' ? engine.create(member, { kind: 'human' }, { type: 'shop_order', title: '見本', place: 'company', fields: {} }) : null
    assert.ok(parent === null || parent.ok, JSON.stringify(parent))
    const made = engine.createByAi(
      member, { kind: 'ai', askedTurn: asked ? { tokenId: 't' } : null } as never,
      { type: 'order_check', title: '見本', fields: {}, ...(given === 'folder' ? { folder: '見本部' } : {}), links: parent?.ok ? { of_order: parent.value.record.id } : {} }, undefined, { asked, inRun: !asked, unpressed: false },
    )
    return made.ok ? 'made' : (made.body as { code?: string }).code
  } finally { conn.close() }
}

test('AI も作れると書いた型は、check が言う時にだけ、サーバーが断る', () => {
  for (const [name, more, times] of [['親に従わない型', AI, 2], ['親に従う型', FOLLOWS + AI, 3]] as const) {
    const r = checked(more)
    const refused = refusedTimes(r.types.order_check)
    assert.equal(refused.length, times, name)
    for (const s of SITUATIONS) assert.equal(serverMakes(r.types, s), refused.includes(s) ? 'PLACE_REQUIRED' : 'made', `サーバー: ${name}・${s.words}`)
    const said = r.findings.filter(f => f.rule === 'ai-make-range')
    assert.deepEqual(said.map(f => [f.severity, f.where]), [['info', 'types/order_check.md: create_who']], name)
    for (const s of SITUATIONS) assert.equal(said[0].message.includes(s.words), refused.includes(s), `check: ${name}・${s.words}`)
  }
})

test('check の直し方のとおり、相手か置く部署を渡せば、どの時も AI が作れる', () => {
  const { types, findings } = checked(FOLLOWS + AI)
  assert.match(findings.find(f => f.rule === 'ai-make-range')!.message, /「もとの注文」の相手を必ず渡す/)
  for (const s of SITUATIONS) assert.equal(serverMakes(types, s, 'parent'), 'made', s.words)
  for (const more of [AI, FOLLOWS + AI]) for (const s of SITUATIONS) assert.equal(serverMakes(checked(more).types, s, 'folder'), 'made', s.words)
})

test('何を決めれば作れるかを、頼まれた時と、自動の時で言い分ける', () => {
  const said = checked(AI).findings.find(f => f.rule === 'ai-make-range')!.message
  assert.match(said, /置く部署が決まらないと.*まだ決めていない時（本人が頼んでも）.*一部の人に決めた会社で、手順の中や自動で/)
  assert.doesNotMatch(said, /本人が相談で頼んだ時|会社全体に決めた/)
})

test('AI も作れると書いていない型には、何も言わない', () => {
  for (const more of ['', 'create_who: [anyone]\n']) assert.deepEqual(checked(more).findings.filter(f => f.rule === 'ai-make-range'), [])
})
