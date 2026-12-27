/**
 * What `acb-kit reference` and `connectors <id>` say in sentences (not read from a parser), held to the core: an AI building
 * its first plugin on an outside tool had to open the core's source for each (2026-12-27). When the core changes, the
 * sentence here fails until it follows.
 *
 * Excluded from the kit's tsc, like server-contract.test.ts (it reaches into server/src); tsx runs it.
 */
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { sqliteCompanyData } from '../../server/src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../server/src/adapters/sqlite/transactions'
import { initDatabase } from '../../server/src/db'
import { storeBusinessTypes } from '../../server/src/services/plugins/plugin-service-common'
import { FRESH_ON_USE_MS, IMPORT_TIME_LIMIT_MS } from '../../server/src/services/plugins/plugin-import'
import { LIST_FRESH_MS } from '../../server/src/services/plugins/plugin-list-read'
import { createExternalRecordWriter } from '../../server/src/services/record-engine'
import { ensureCoreTypes } from '../../server/src/services/record-index'
import { APPROVER_RULES, mayApprove, stricterApprover } from '../../shared/core/approvals'
import { slotGate } from '../../shared/core/prepared-press'
import { IMPORT_MINUTES, SAMPLE_CONNECTOR_DIR, connectorSpec, importLines, readConnector, specLines } from '../src/connectors'
import { validateTypeDefinition, type PluginManifest } from '../src/contract'
import { approversByDefault, reference, renderReference } from '../src/reference'

const Database = createRequire(new URL('../../server/package.json', import.meta.url))('better-sqlite3')

test('取り込みの長さと、読み直すまでの間は、サーバーと同じ', () => {
  assert.deepEqual(IMPORT_MINUTES, { fresh: FRESH_ON_USE_MS / 60_000, list: LIST_FRESH_MS / 60_000, most: IMPORT_TIME_LIMIT_MS / 60_000 })
  assert.match(importLines().join('\n'), /^一覧を開いた時: /m)
})

test('外で受注になっても、取り込んだ記録の状態は変わらない（言っているとおり）', () => {
  const AT = '2026-12-27T00:00:00.000Z'
  const type = validateTypeDefinition('shop_deal', {
    label: '案件', version: 1, storage: 'server', states: ['open', 'won'], initial: 'open', final: ['won'],
    fields: { stage: { label: '段階', kind: 'choice', source: 'server', options: ['talking', 'won'] } },
  })
  assert.ok(type.ok)
  const conn = new Database(':memory:')
  try {
    initDatabase(conn)
    conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('c', 'c', 'c', 'u-owner', AT, AT)
    const source = sqliteCompanyData(conn)
    const { records } = source.forCompany('c')
    records.setEnabled(true, 'u-owner', AT)
    ensureCoreTypes(records, AT)
    assert.deepEqual(storeBusinessTypes(source, 'c', 'sample-shop', { shop_deal: type.definition }, AT), [])
    let n = 0
    const writer = createExternalRecordWriter({
      companyData: source, transactions: sqliteTransactions(conn), clock: { now: () => AT, nowMs: () => Date.parse(AT) },
      ids: { newId: () => `id-${n++}`, newToken: () => String(++n).padStart(16, '0') }, isMember: () => true, roleOf: () => 'owner', notify: () => {},
    } as never)
    const bring = (recordId: string | null, stage: string): string => {
      const r = writer.apply('c', {
        recordId, type: 'shop_deal', folder: null, audience: null, title: '見本', fields: { stage }, links: {}, action: 'sample-shop.import', source: 'sample-shop',
        receipt: { plugin: 'sample-shop', pluginVersion: '0.1.0', fingerprint: 'f', mappingVersion: 1, connectionId: 'k', accountId: 'a', object: 'deal', outsideId: '1', outsideModifiedAt: AT, operationId: null, kind: 'observed' },
      } as never)
      assert.ok(r.ok, JSON.stringify(r))
      return r.recordId
    }
    const id = bring(null, 'talking')
    bring(id, 'won')
    const now = records.states([id])[0]
    assert.equal(now.state, 'open')
    assert.equal(JSON.parse(now.fields).stage, 'won')
  } finally { conn.close() }
  assert.match(importLines().join('\n'), /取り込みでは変わらない/)
})

test('approval_by に選べる値は、本体の一覧のまま出る。書かない時の人も、本体に聞いた答え', () => {
  const rule = reference().find(p => p.id === 'mapping')!.keys.find(k => k.key === 'approval_by')!.rule!
  for (const r of APPROVER_RULES) assert.ok(rule.includes(r), r)
  const who = (of: RegExp) => approversByDefault().find(a => of.test(a.of))!.who
  assert.match(who(/お金の欄/), /^dept_manager/)
  assert.match(who(/受注・失注/), /^dept_manager/)
  assert.match(who(/名前が stage/), /^self/)
})

test('OK を出せる人についての言葉は、本体の決まりと同じ', () => {
  const nobody = { isRequester: false, isDeptManager: false, isAdmin: false }
  for (const r of [...APPROVER_RULES, 'role:x'] as const) assert.ok(mayApprove(r, { ...nobody, isAdmin: true }), r)
  assert.equal(mayApprove('self', { ...nobody, isDeptManager: true }), true)
  assert.equal(mayApprove('role:x', { ...nobody, isDeptManager: true }), false)
  assert.equal(stricterApprover('role:x', 'role:y'), 'admin')
  const order = ['self', 'dept_manager', 'role:x', 'admin'] as const
  order.forEach((a, i) => order.slice(i).forEach(b => assert.equal(stricterApprover(a, b), b)))
})

test('sends の見本は、言っているとおりに止まり、待つ', () => {
  const text = renderReference('plugin')
  assert.match(text, /- \{ slot: deal, kind: operation, operation: create_deal, optional: true \}\n {6}- \{ slot: thanks, kind: mail, rests_on: \[deal\] \}/)
  const slots = [{ slot: 'deal', kind: 'operation', operation: 'create_deal', optional: true }, { slot: 'thanks', kind: 'mail', restsOn: ['deal'], optional: false }] as const
  const next = (before: Parameters<typeof slotGate>[2][number], rest: string[] = ['deal']) => slotGate([slots[0], { ...slots[1], restsOn: rest }], 1, [before])
  assert.deepEqual([next('sent'), next('not-sent'), next('unknown'), next('waiting'), next('absent'), next('waiting', []), next('not-sent', [])], ['go', 'hold', 'hold', 'wait', 'go', 'go', 'go'])
})

test('一覧で取り込める連携だけが、取り込みの動く時を言う', () => {
  const hub = readConnector(SAMPLE_CONNECTOR_DIR) as PluginManifest
  assert.match(specLines(connectorSpec(hub)).join('\n'), /［取り込む］を押した時。時刻では動かない[\s\S]*省くと 500/)
  const linkedOnly = { ...hub, objects: { company: hub.objects.company } } as PluginManifest
  assert.doesNotMatch(specLines({ ...connectorSpec(linkedOnly) }).join('\n'), /取り込みが動く時/)
})

test('actions と creates を書けるアプリの版は、reference と README で同じ', () => {
  const keys = reference().find(p => p.id === 'step')!.keys
  const said = keys.find(k => k.key === 'actions')!.means
  const readme = readFileSync(join(import.meta.dirname, '../README.md'), 'utf8').split('\n').find(l => l.startsWith('- 画面（`ui`）のあるプラグインに書けるのは'))!
  const versions = (t: string) => t.match(/0\.\d+\.\d+/g)!.slice(0, 2)
  assert.deepEqual(versions(said), versions(readme))
})

test('approvals.status の行の下に、OK のお願いと outdated の意味が1行で出る', () => {
  assert.match(renderReference('screen'), /approvals\.status（[^\n]*\n {6}[^\n]*records\.request_ok[^\n]*outdated: true[^\n]*もう一度頼む\n/)
})
