/**
 * The operator's read-only report of what leans on each interface in the real companies, and what a proposed
 * change would break (`src/cli/interface-usage.ts`, records.md "Interface inventory"), run as the operator
 * runs it — its own process, DATA_DIR and PLUGINS_DIR pointing at made-up data.
 *
 * Guards:
 * - the database file is byte for byte the same afterwards (no writable connection, no WAL, nothing beside it);
 * - only internal names and counts are printed — never a record's title, a definition's label or a person;
 * - each company's counts are its own (counted through its own handle);
 * - with a proposal: the claiming types that would break, with their record counts, and the installed
 *   plugin's peek whose interface would go (named by plugin and version);
 * - a proposal not in INTERFACES' shape and an unknown company are refused, echoing nothing.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { cpSync, readdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { promisify } from 'util'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { ensureCoreTypes } from '../../src/services/record-index'
import { parseTypeFile, INTERFACES } from '../../shared/core/record-types'
import { readProposal } from '../../src/cli/interface-usage'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const TS = '2026-12-13T00:00:00.000Z'
const SERVER = join(__dirname, '../..')
const FLOW = join(__dirname, '../fixtures/plugins/sample-flow')
const SECRET = '秘密商事の極秘案件'
let dir: string
let shelf: string
let file: string
const digest = () => createHash('sha256').update(readFileSync(file)).digest('hex')

async function run(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/cli/interface-usage.ts', ...args], { cwd: SERVER, env: { ...process.env, DATA_DIR: dir, PLUGINS_DIR: shelf } })
    return { code: 0, out: stdout, err: stderr }
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string }
    return { code: e.code ?? -1, out: e.stdout ?? '', err: e.stderr ?? '' }
  }
}

beforeAll(() => {
  dir = makeTempDir('acb-iface-usage-')
  shelf = makeTempDir('acb-iface-shelf-')
  cpSync(FLOW, join(shelf, 'sample-flow@0.2.0'), { recursive: true })
  file = join(dir, 'app.sqlite')
  const conn = new Database(file)
  initDatabase(conn)
  for (const co of ['co-a', 'co-b']) conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'u', TS, TS)
  const source = sqliteCompanyData(conn)
  let n = 0
  const put = (co: string, type: string, title: string) => source.forCompany(co).records.upsert({
    id: `${type}-${String(++n).padStart(8, '0')}`, type, typeVersion: 1, scopeId: null, path: null, folder: null, personalOwner: null, members: null,
    title, summary: '', createdAt: TS, updatedAt: TS, removedAt: null, audience: null,
  } as Parameters<ReturnType<typeof source.forCompany>['records']['upsert']>[0])
  for (const co of ['co-a', 'co-b']) ensureCoreTypes(source.forCompany(co).records, TS)
  // co-a uses the business plugin: its deal (bundle) and customer (counterpart), and three deals, one customer.
  for (const name of ['deal', 'customer']) {
    const r = parseTypeFile(name, readFileSync(join(FLOW, 'types', `${name}.md`), 'utf-8'))
    if (!r.ok) throw new Error(r.errors.join(' / '))
    source.forCompany('co-a').records.insertTypeVersion({ name, version: r.definition.version, definition: JSON.stringify(r.definition), source: 'plugin', commitSha: null, createdAt: TS })
  }
  conn.prepare(`INSERT INTO plugin_installs (company_id, plugin_id, version, fingerprint, service, connection_id, enabled, updated_at, updated_by)
    VALUES ('co-a', 'sample-flow', '0.2.0', 'f', 'none', 'conn-1', 1, ?, 'u')`).run(TS)
  for (let i = 0; i < 3; i++) put('co-a', 'deal', SECRET)
  put('co-a', 'customer', SECRET)
  put('co-a', 'task', SECRET)
  // co-b: core types only, two tasks.
  put('co-b', 'task', SECRET)
  put('co-b', 'task', SECRET)
  conn.pragma('journal_mode = DELETE')
  conn.close()
})

describe('the interface usage report', () => {
  it('reads without writing, counts per company and prints internal names and counts only', async () => {
    const before = digest()
    const { code, out } = await run()
    expect(code).toBe(0)
    const lines = out.trimEnd().split('\n')
    const a = lines.slice(lines.indexOf('company co-a'), lines.indexOf('company co-b'))
    const b = lines.slice(lines.indexOf('company co-b'))
    expect(a).toContain('  bundle claimed-by deal records 3')
    expect(a).toContain('  actor claimed-by customer records 1')
    expect(a).toContain('  work claimed-by task records 1')
    expect(a).toContain('  work peek sample-flow@0.2.0')
    expect(a).toContain('  bundle who owner decision.confirm')
    expect(b).toContain('  work claimed-by task records 2')
    expect(b.some(l => l.includes('deal') || l.includes('peek'))).toBe(false)
    expect(out).not.toContain('秘密')
    expect(out).not.toMatch(/[ぁ-んァ-ヶ一-龠]/)
    expect(digest()).toBe(before)
    expect(readFileSync(file).subarray(18, 20)).toEqual(Buffer.from([1, 1]))
    expect(readdirSync(dir).sort()).toEqual(['app.sqlite'])
  }, 60_000)

  it('with a proposal: what would break, and the installed peek of an interface that goes', async () => {
    const proposal = JSON.parse(JSON.stringify(INTERFACES))
    proposal.bundle.fields.due = 'date'
    delete proposal.work
    const p = join(makeTempDir('acb-iface-proposal-'), 'proposal.json')
    writeFileSync(p, JSON.stringify(proposal))
    const before = digest()
    const { code, out } = await run('--proposal', p, 'co-a')
    expect(code).toBe(0)
    const lines = out.trimEnd().split('\n')
    expect(lines[0]).toBe('company co-a')
    expect(lines).toContain('  impact broken bundle deal records 3')
    expect(lines).toContain('  impact broken work task records 1')
    expect(lines).toContain('  impact peek work sample-flow@0.2.0')
    expect(lines.some(l => l.includes('impact broken bundle project'))).toBe(false)
    expect(lines.some(l => l.startsWith('company co-b'))).toBe(false)
    expect(digest()).toBe(before)
  }, 60_000)

  it('refuses a proposal of another shape and an unknown company, echoing nothing', async () => {
    const p = join(makeTempDir('acb-iface-proposal-'), 'bad.json')
    writeFileSync(p, JSON.stringify({ bundle: { label: SECRET, fields: { owner: 'person' }, extra: SECRET } }))
    const bad = await run('--proposal', p)
    expect(bad.code).toBe(1)
    expect(`${bad.out}${bad.err}`).not.toContain('秘密')
    expect((await run('co-nope')).code).toBe(1)
  }, 60_000)

  it('reads a proposal strictly', () => {
    expect(readProposal(JSON.stringify(INTERFACES))).toEqual(INTERFACES)
    expect(readProposal('{"bundle":{"label":"x","fields":{"owner":"people"}}}')).toBeNull()
    expect(readProposal('{"bundle":{"label":"x","fields":{"kind":"text"},"options":{"kind":["a"]}}}')).toBeNull()
    expect(readProposal('{"bundle":{"label":"x","fields":{},"finishes":false}}')).toBeNull()
    expect(readProposal('[]')).toBeNull()
  })

  it('reads a proposal written with the old names as today\'s interfaces; one written twice is refused', () => {
    const old = Object.fromEntries(Object.entries(INTERFACES).map(([n, d]) => [({ work: 'request', actor: 'counterpart', artifact: 'prepared' } as Record<string, string>)[n] ?? n, d]))
    expect(Object.keys(old)).toContain('counterpart')
    expect(readProposal(JSON.stringify(old))).toEqual(INTERFACES)
    expect(readProposal(JSON.stringify({ ...INTERFACES, counterpart: INTERFACES.actor }))).toBeNull()
  })
})
