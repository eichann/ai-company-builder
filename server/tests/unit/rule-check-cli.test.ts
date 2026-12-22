/**
 * The operator's count of the records that would not meet a plugin version's rules (src/cli/rule-check.ts), before the
 * version is chosen: every such record by rule, ids and counts only, nothing written.
 */
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { createHash } from 'crypto'
import { cpSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { ID_LINES, runRuleCheckCommand } from '../../src/cli/rule-check'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { PLUGIN_FIXTURES } from '../helpers/plugin-packages'

const TS = '2026-12-22T00:00:00.000Z'
const RULES = `rules:
  high_first: { when: { confidence: a }, need: { next_step: { filled: true } }, say: 確度Aには次のアクションを入れてください }
  final_dated: { when: { stage: final }, need: { close_date: { filled: true } }, say: 最終には受注予定日を入れてください }
`

function world(deals: Array<Record<string, unknown>>, extra = 0) {
  const home = makeTempDir('acb-rule-check-')
  const pkg = join(home, 'sample-sales@0.1.0')
  cpSync(join(PLUGIN_FIXTURES, 'sample-sales'), pkg, { recursive: true })
  const type = join(pkg, 'types', 'deal.md')
  writeFileSync(type, readFileSync(type, 'utf8').replace('states: [open', `${RULES}states: [open`))
  const path = join(home, 'app.sqlite')
  const conn = new Database(path)
  initDatabase(conn)
  for (const co of ['a', 'b', 'c']) conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'u-owner', TS, TS)
  // a and b use the plugin; c has a type of the same name of its own.
  for (const co of ['a', 'b']) {
    conn.prepare(`INSERT INTO plugin_installs (company_id, plugin_id, version, fingerprint, service, connection_id, enabled, updated_at, updated_by)
      VALUES (?, 'sample-sales', '0.1.0', 'f', 'none', 'conn-1', 1, ?, 'u-owner')`).run(co, TS)
  }
  const all = [...deals, ...Array.from({ length: extra }, () => ({ confidence: 'a' }))]
  for (const co of ['a', 'c']) all.forEach((fields, i) => {
    const records = sqliteCompanyData(conn).forCompany(co).records
    const id = `deal-${String(i + 1).padStart(16, '0')}`
    records.upsert({ id, type: 'deal', typeVersion: 2, scopeId: null, path: null, folder: '営業部', personalOwner: null, members: null, audience: null, title: '極秘の案件', summary: '', createdAt: TS, updatedAt: TS, removedAt: null })
    records.writeState({ recordId: id, state: 'open', fields: JSON.stringify(fields), version: 1, updatedAt: TS }, 0)
  })
  conn.pragma('journal_mode = DELETE')
  conn.close()
  return { pkg, path, home }
}
const run = async (dbPath: string, ...argv: string[]) => {
  const out: string[] = []
  return { code: await runRuleCheckCommand(argv, { dbPath, out: l => out.push(l) }), out }
}
const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

describe('the operator\'s count of records a version\'s rules would not let be', () => {
  it('lists them by rule, by id, in every company; writes nothing and says no value, title or words', async () => {
    const w = world([
      { confidence: 'a', next_step: '見積もり送付', stage: 'final', close_date: '2027-01-31' },
      { confidence: 'a', next_step: null, stage: 'final' },
      { confidence: 'b', stage: 'quote' },
      { confidence: 'a' },
    ])
    const before = digest(w.path)
    const r = await run(w.path, w.pkg)
    expect(digest(w.path)).toBe(before)
    expect(r).toEqual({ code: 0, out: [
      'company a',
      '  deal rule final_dated records 1', '    deal-0000000000000002',
      '  deal rule high_first records 2', '    deal-0000000000000002', '    deal-0000000000000004',
      'company b',
      'company c (the plugin is not installed)',
    ] })
    expect(r.out.join('\n')).not.toMatch(/[ぁ-んァ-ヶ一-龠]/)
    expect((await run(w.path, w.pkg, 'b')).out).toEqual(['company b'])
    // A record removed is not counted.
    const conn = new Database(w.path)
    conn.prepare("UPDATE records SET removed_at = ? WHERE company_id = 'a' AND id = 'deal-0000000000000004'").run(TS)
    conn.close()
    expect((await run(w.path, w.pkg, 'a')).out).toContain('  deal rule high_first records 1')
  })

  it('says how many more past the ids it prints', async () => {
    const w = world([], ID_LINES + 3)
    const r = await run(w.path, w.pkg, 'a')
    expect(r.out.slice(0, 2)).toEqual(['company a', `  deal rule high_first records ${ID_LINES + 3}`])
    expect(r.out.at(-1)).toBe('    … 3 more')
    expect(r.out).toHaveLength(2 + ID_LINES + 1)
  })

  it('refuses what it cannot read, and says when there is nothing to count', async () => {
    const w = world([{ confidence: 'a' }])
    expect((await run(w.path)).code).toBe(2)
    expect((await run(w.path, w.pkg, 'nobody')).code).toBe(1)
    expect((await run(w.path, join(w.home, 'nothing@0.1.0'))).code).toBe(1)
    const plain = join(w.home, 'plain', 'sample-sales@0.1.0')
    cpSync(join(PLUGIN_FIXTURES, 'sample-sales'), plain, { recursive: true })
    expect(await run(w.path, plain)).toEqual({ code: 0, out: ['No type of this package has rules or unique keys.'] })
    // A package with a problem is not quoted: its words may be anyone's.
    const type = join(plain, 'types', 'deal.md')
    writeFileSync(type, readFileSync(type, 'utf8').replace('states: [open', 'rules:\n  r: { when: { confidence: a }, need: { next_step: { filled: true } }, say: !社外秘の言葉 }\nstates: [open'))
    const bad = await run(w.path, plain)
    expect([bad.code, bad.out.join()]).toEqual([1, expect.not.stringContaining('社外秘')])
  })
})
