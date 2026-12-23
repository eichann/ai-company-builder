/**
 * Integration Test: handing business plugins' packages to the members' apps
 * (plan C2 「配る道」, `.claude/rules/plugins.md` "Handing packages to the
 * app") on the real services and database.
 *
 * - The agent policy lists the company's turned-on contract-2 business
 *   plugins with their v2 fingerprint — not contract 1, not connectors, not
 *   another company's, not one turned off or stopped by the operator.
 * - Any member gets the files of a listed version, whose v2 fingerprint is
 *   the listed one; anything not listed is the same 404 as nothing; a package
 *   replaced on disk is not handed out.
 * - Pinned older versions (C5) are listed while on the shelf with the pinned
 *   fingerprint; the operator's stop and turning the plugin off override pins.
 * - A company's extension of a plugin type survives a newer version: the
 *   conflict is reported (409) and nothing is stored over it.
 * - A type a migration retired (the run table, through composition.ts) takes no plugin version, even an
 *   additive one: the same 409 at install and turning on, and the import's storing skips it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cpSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { createHash } from 'crypto'
import { join } from 'path'
import { pluginFingerprintV2 } from '../../../shared/core/plugin-fingerprint'
import { sheetCell, sheetShape } from '../../../shared/core/plugin-sheets-declaration'
import { canonicalTypeJson, parseTypeFile } from '../../../shared/core/record-types'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

const CO = 'pd-co'
const OTHER = 'pd-other'
const EXT = 'pd-ext'
const UPG = 'pd-upg'
const RET = 'pd-ret'
const LONG = 'pd-long'
const WORDS = 'pd-words'
const ts = () => new Date().toISOString()
const FIXTURES = join(__dirname, '../fixtures/plugins')
const sha256Hex = (d: Uint8Array | string) => createHash('sha256').update(d).digest('hex')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any, services: any
let shelfDir: string
const owner = { companyId: CO, userId: 'pd-owner', role: 'owner' }
const member = { companyId: CO, userId: 'pd-member', role: 'member' }
const otherOwner = { companyId: OTHER, userId: 'pd-other-owner', role: 'owner' }
const otherMember = { companyId: OTHER, userId: 'pd-other-member', role: 'member' }
const extOwner = { companyId: EXT, userId: 'pd-ext-owner', role: 'owner' }
const upgOwner = { companyId: UPG, userId: 'pd-upg-owner', role: 'owner' }
const retOwner = { companyId: RET, userId: 'pd-ret-owner', role: 'owner' }
const wordsOwner = { companyId: WORDS, userId: 'pd-words-owner', role: 'owner' }
const longOwner = { companyId: LONG, userId: 'pd-long-owner', role: 'owner' }

/** sample-flow under another version (no upgrade point: nothing older to move from). */
function putFlow(version: string, edit: (yaml: string) => string = y => y): void {
  const dir = join(shelfDir, `sample-flow@${version}`)
  cpSync(join(FIXTURES, 'sample-flow'), dir, { recursive: true })
  const file = join(dir, 'plugin.yaml')
  writeFileSync(file, edit(readFileSync(file, 'utf8').replace('version: 0.2.0', `version: ${version}`).replace(/\nupgrade:[\s\S]*$/, '\n')))
}

const policyOf = async (m: Json) => (await services.agentPolicy.policyFor(m)).plugins as Json[]
const fingerprintOf = (dir: string) => services.pluginShelf.find(CO, 'sample-flow', dir).fingerprint as string
const stop = (lines: string) => writeFileSync(join(shelfDir, 'stopped'), lines)
const unstop = () => rmSync(join(shelfDir, 'stopped'), { force: true })

beforeAll(async () => {
  shelfDir = makeTempDir('acb-pd-shelf-')
  putFlow('0.1.0')
  putFlow('0.2.0')
  // A newer version whose deal type goes past a company's extension (EXT).
  putFlow('0.3.0', y => y)
  const deal3 = join(shelfDir, 'sample-flow@0.3.0', 'types', 'deal.md')
  writeFileSync(deal3, readFileSync(deal3, 'utf8').replace('version: 2', 'version: 4').replace('  purpose:', '  region:     { label: 地域, kind: text, source: server }\n  purpose:'))
  // A version whose deal drops a field the earlier ones had (close_date): a breaking change of a type in force.
  putFlow('0.4.0')
  const deal4 = join(shelfDir, 'sample-flow@0.4.0', 'types', 'deal.md')
  writeFileSync(deal4, readFileSync(deal4, 'utf8').replace('version: 2', 'version: 5').replace(/ {2}close_date:.*\n/, ''))
  // A version whose deal keeps 0.3.0's version (4) but lacks its region: changed without a higher version.
  putFlow('0.5.0')
  const deal5 = join(shelfDir, 'sample-flow@0.5.0', 'types', 'deal.md')
  writeFileSync(deal5, readFileSync(deal5, 'utf8').replace('version: 2', 'version: 4'))
  // A version that copies 確度 into a company spreadsheet (WORDS).
  putFlow('0.6.0', y => `${y.trimEnd()}\nsheets:\n  forecast: { label: 係数表, type: deal, fields: [confidence] }\n`)
  // A plugin whose step name, joined to the plugin's (`long-flow__…`), would not fit a run's name (40 characters).
  const longDir = join(shelfDir, 'long-flow@0.1.0')
  cpSync(join(FIXTURES, 'sample-flow'), longDir, { recursive: true })
  writeFileSync(join(longDir, 'plugin.yaml'), readFileSync(join(longDir, 'plugin.yaml'), 'utf8').replace('id: sample-flow', 'id: long-flow').replace('version: 0.2.0', 'version: 0.1.0')
    .replace(/\nupgrade:[\s\S]*$/, '\n').replace('  prepare_proposal:', '  prepare_proposal_for_the_new_customer:') + `available_to: [${LONG}]\n`)
  cpSync(join(FIXTURES, 'sample-sales'), join(shelfDir, 'sample-sales@0.1.0'), { recursive: true })
  cpSync(join(FIXTURES, 'sample-hub'), join(shelfDir, 'sample-hub@0.1.0'), { recursive: true })

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  for (const co of [CO, OTHER, EXT, UPG, RET, LONG, WORDS]) db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'x', ts(), ts())
  for (const m of [owner, member, otherOwner, otherMember, extOwner, upgOwner, retOwner, longOwner, wordsOwner]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, m.companyId, m.role, ts(), ts())
  }
  const { createServices } = await import('../../src/composition')
  services = createServices(db, undefined, { pluginsDir: shelfDir })
  await services.pluginShelf.load()
})

afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
})

describe('the agent policy lists the packages the app keeps', () => {
  it('a turned-on contract-2 business plugin, with its v2 fingerprint; not contract 1, not a connector, not another company', async () => {
    expect(await policyOf(member)).toEqual([])
    const before = (await services.agentPolicy.policyFor(member)).version
    // The other company turns on a contract-1 business plugin and a connector: nothing for its apps.
    expect((await services.plugins.install(otherOwner, 'sample-sales', { version: '0.1.0', keyId: null })).ok).toBe(true)
    expect((await services.plugins.setEnabled(otherOwner, 'sample-sales', { enabled: true })).ok).toBe(true)
    expect(await policyOf(otherMember)).toEqual([])

    // Installing turns a business plugin on at once (「使い始める」 = 「オン」, 管理画面の見直し 2-4).
    expect((await services.plugins.install(owner, 'sample-flow', { version: '0.2.0', keyId: null })).value.plugin.install.enabled).toBe(true)
    const listed = await policyOf(member)
    expect(listed).toEqual([{ id: 'sample-flow', version: '0.2.0', fingerprint: fingerprintOf('0.2.0'), use: 'current' }])
    expect((await services.agentPolicy.policyFor(member)).version).not.toBe(before)
    expect(await policyOf(otherMember)).toEqual([])
  })

  it('any member gets the files of a listed version, and they make the listed fingerprint', async () => {
    const got = await services.pluginDistribution.packageFor(member, 'sample-flow', '0.2.0')
    expect(got.ok).toBe(true)
    const files = (got.value.files as Json[]).map(f => ({ path: f.path as string, bytes: new Uint8Array(Buffer.from(f.base64, 'base64')) }))
    expect(files.map(f => f.path).sort()).toEqual([
      'plugin.yaml', 'steps/proposal.md', 'steps/read-minutes.md', 'types/customer.md', 'types/deal.md',
      'ui/assets/app.js', 'ui/deal.html', 'ui/index.html',
    ])
    expect(pluginFingerprintV2(files, sha256Hex)).toBe(fingerprintOf('0.2.0'))
    expect(got.value.fingerprint).toBe(fingerprintOf('0.2.0'))
  })

  it('turned off, or the member removed, while the files are read: nothing is handed out (follow-up round 3)', async () => {
    const real = services.pluginShelf.files.bind(services.pluginShelf)
    const during = async (meanwhile: () => void) => {
      const spy = vi.spyOn(services.pluginShelf, 'files').mockImplementationOnce(async (...a: Json[]) => {
        const r = await (real as (...x: Json[]) => Promise<Json>)(...a)
        meanwhile()
        return r
      })
      try { return await services.pluginDistribution.packageFor(member, 'sample-flow', '0.2.0') } finally { spy.mockRestore() }
    }
    try {
      expect(await during(() => db.prepare("UPDATE plugin_installs SET enabled = 0 WHERE company_id = ? AND plugin_id = 'sample-flow'").run(CO)))
        .toMatchObject({ ok: false, kind: 'not-found' })
    } finally {
      db.prepare("UPDATE plugin_installs SET enabled = 1 WHERE company_id = ? AND plugin_id = 'sample-flow'").run(CO)
    }
    const row = db.prepare('SELECT * FROM memberships WHERE company_id = ? AND user_id = ?').get(CO, member.userId) as Json
    try {
      expect(await during(() => db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, member.userId)))
        .toMatchObject({ ok: false, kind: 'not-found' })
    } finally {
      db.prepare(`INSERT OR IGNORE INTO memberships (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
    }
    expect((await services.pluginDistribution.packageFor(member, 'sample-flow', '0.2.0')).ok).toBe(true)
  })

  it('anything not listed is the same 404 as nothing: another company, another version, a connector, a contract-1 plugin', async () => {
    const missing = await services.pluginDistribution.packageFor(member, 'no-such-plugin', '0.1.0')
    expect(missing).toMatchObject({ ok: false, kind: 'not-found', body: { code: 'PLUGIN_NOT_FOUND' } })
    expect(await services.pluginDistribution.packageFor(otherMember, 'sample-flow', '0.2.0')).toEqual(missing)
    expect(await services.pluginDistribution.packageFor(member, 'sample-flow', '0.1.0')).toEqual(missing)
    expect(await services.pluginDistribution.packageFor(otherMember, 'sample-sales', '0.1.0')).toEqual(missing)
    expect(await services.pluginDistribution.packageFor(otherMember, 'sample-hub', '0.1.0')).toEqual(missing)
  })

  it('the operator\'s stop removes it from the policy and stops the files at once', async () => {
    stop('sample-flow@0.2.0\n')
    try {
      expect(await policyOf(member)).toEqual([])
      expect(await services.pluginDistribution.packageFor(member, 'sample-flow', '0.2.0')).toMatchObject({ ok: false, kind: 'not-found' })
    } finally { unstop() }
    expect(await policyOf(member)).toHaveLength(1)
  })

  it('a package replaced on disk under the same version is not handed out', async () => {
    const file = join(shelfDir, 'sample-flow@0.2.0', 'ui', 'index.html')
    const original = readFileSync(file)
    writeFileSync(file, Buffer.concat([original, Buffer.from(' ')]))
    try {
      expect(await services.pluginDistribution.packageFor(member, 'sample-flow', '0.2.0')).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'PACKAGE_CHANGED' } })
    } finally { writeFileSync(file, original) }
    expect((await services.pluginDistribution.packageFor(member, 'sample-flow', '0.2.0')).ok).toBe(true)
  })

  it('pinned older versions are kept while pinned; the operator\'s stop and turning off override pins', async () => {
    const { createPluginDistribution } = await import('../../src/services/plugins/plugin-distribution')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    let pins = [{ version: '0.1.0', fingerprint: fingerprintOf('0.1.0') }]
    const pinned = createPluginDistribution({ companyData: sqliteCompanyData(db), shelf: services.pluginShelf, pinnedVersions: () => pins, isMember: () => true })
    expect(await pinned.pluginsFor(CO)).toEqual([
      { id: 'sample-flow', version: '0.1.0', fingerprint: fingerprintOf('0.1.0'), use: 'pinned' },
      { id: 'sample-flow', version: '0.2.0', fingerprint: fingerprintOf('0.2.0'), use: 'current' },
    ])
    expect((await pinned.packageFor(member, 'sample-flow', '0.1.0')).ok).toBe(true)
    // A pin to other content than the shelf's is not handed out.
    pins = [{ version: '0.1.0', fingerprint: '0'.repeat(64) }]
    expect((await pinned.pluginsFor(CO)).map(p => p.version)).toEqual(['0.2.0'])
    pins = [{ version: '0.1.0', fingerprint: fingerprintOf('0.1.0') }]
    stop('sample-flow@0.1.0\n')
    try {
      expect((await pinned.pluginsFor(CO)).map(p => p.version)).toEqual(['0.2.0'])
    } finally { unstop() }
    expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: false })).ok).toBe(true)
    expect(await pinned.pluginsFor(CO)).toEqual([])
    expect(await policyOf(member)).toEqual([])
    expect(await services.pluginDistribution.packageFor(member, 'sample-flow', '0.2.0')).toMatchObject({ ok: false, kind: 'not-found' })
  })
})

describe('a company\'s extension of a plugin type survives a newer plugin version', () => {
  const typeRows = () => db.prepare("SELECT name, version, source FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version").all(EXT)

  it('reports the conflict and stores nothing over the company\'s fields', async () => {
    expect((await services.plugins.install(extOwner, 'sample-flow', { version: '0.2.0', keyId: null })).ok).toBe(true)
    expect((await services.plugins.setEnabled(extOwner, 'sample-flow', { enabled: true })).ok).toBe(true)
    // The company extends deal (version 3: one field of its own), as its .acb/types/deal.md would.
    const base = readFileSync(join(FIXTURES, 'sample-flow', 'types', 'deal.md'), 'utf8')
    const extended = parseTypeFile('deal', base.replace('version: 2', 'version: 3').replace('  purpose:', '  budget_code: { label: 予算コード, kind: text, source: server }\n  purpose:'))
    if (!extended.ok) throw new Error(extended.errors.join(' / '))
    db.prepare('INSERT INTO record_types (company_id, name, version, definition, source, commit_sha, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(EXT, 'deal', 3, canonicalTypeJson(extended.definition), 'file', 'abc', ts())
    const before = typeRows()

    // Turning it off and on again with the same version: the extension holds everything, no conflict.
    expect((await services.plugins.setEnabled(extOwner, 'sample-flow', { enabled: false })).ok).toBe(true)
    expect((await services.plugins.setEnabled(extOwner, 'sample-flow', { enabled: true })).ok).toBe(true)
    expect(typeRows()).toEqual(before)

    // 0.3.0's deal (version 4, a new field) would go over the company's version 3.
    const changed = await services.plugins.install(extOwner, 'sample-flow', { version: '0.3.0', keyId: null })
    expect(changed).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'TYPE_EXTENSION_CONFLICT' } })
    const conflicts = changed.body.conflicts as string[]
    expect(conflicts.some(c => c.includes('版 3') && c.includes('版 4'))).toBe(true)
    expect(conflicts.some(c => c.includes('region'))).toBe(true)
    expect(db.prepare("SELECT version FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-flow'").get(EXT).version).toBe('0.2.0')
    expect(typeRows()).toEqual(before)

    // Off, the version can be chosen; turning it on is refused the same way.
    expect((await services.plugins.setEnabled(extOwner, 'sample-flow', { enabled: false })).ok).toBe(true)
    expect((await services.plugins.install(extOwner, 'sample-flow', { version: '0.3.0', keyId: null })).ok).toBe(true)
    expect(await services.plugins.setEnabled(extOwner, 'sample-flow', { enabled: true })).toMatchObject({ ok: false, body: { code: 'TYPE_EXTENSION_CONFLICT' } })
    expect(typeRows()).toEqual(before)
  })
})

describe('a sheet of a plugin says a choice in the company\'s own words (.acb/types), and its approval stays bound to the package\'s shape', () => {
  it('an option the company added or relabelled is in the words a cell uses, not in the shape the approval is bound to', async () => {
    expect(await services.plugins.install(wordsOwner, 'sample-flow', { version: '0.6.0', keyId: null })).toMatchObject({ ok: true })
    expect((await services.plugins.setEnabled(wordsOwner, 'sample-flow', { enabled: true })).ok).toBe(true)
    const [before] = services.plugins.sheetsFor(WORDS, 'deal') as Json[]
    const packaged = before.def.fields.confidence
    expect(before.words).toEqual(before.def)
    const [known] = packaged.options as string[]

    const base = readFileSync(join(FIXTURES, 'sample-flow', 'types', 'deal.md'), 'utf8')
    const extended = parseTypeFile('deal', base.replace('version: 2', 'version: 3'))
    if (!extended.ok) throw new Error(extended.errors.join(' / '))
    const c = extended.definition.fields.confidence
    c.options = [...(c.options ?? []), 'hot']
    c.optionLabels = { ...c.optionLabels, [known]: '会社の言い方', hot: '至急' }
    c.label = '見込みの強さ'
    db.prepare('INSERT INTO record_types (company_id, name, version, definition, source, commit_sha, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(WORDS, 'deal', 3, canonicalTypeJson(extended.definition), 'file', 'abc', ts())

    const [now] = services.plugins.sheetsFor(WORDS, 'deal') as Json[]
    expect([known, 'hot'].map(v => sheetCell(v, now.words.fields.confidence))).toEqual([{ text: '会社の言い方' }, { text: '至急' }])
    expect(now.def).toEqual(before.def)
    expect(sheetShape(now.sheet, now.def)).toBe(sheetShape(before.sheet, before.def))

    // A newer definition in force, whatever its source (a plugin put back to an older version), that leaves a word out:
    // the screens show the value then, and so does the cell; the package's word is not brought back.
    c.optionLabels = { hot: '特急' }
    db.prepare('INSERT INTO record_types (company_id, name, version, definition, source, commit_sha, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(WORDS, 'deal', 9, canonicalTypeJson({ ...extended.definition, version: 9 }), 'plugin', null, ts())
    const [later] = services.plugins.sheetsFor(WORDS, 'deal') as Json[]
    expect([known, 'hot'].map(v => sheetCell(v, later.words.fields.confidence))).toEqual([{ text: known }, { text: '特急' }])
    expect(later.def).toEqual(before.def)
  })
})

describe('a newer plugin version is checked like a company\'s own type change (2026-12-12)', () => {
  const typeRows = () => db.prepare("SELECT version, source FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version").all(UPG)
  const installed = () => db.prepare("SELECT version FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-flow'").get(UPG).version

  it('the first install stores its types; an additive version is stored; one that removes a field is refused with the reason, nothing stored', async () => {
    expect((await services.plugins.install(upgOwner, 'sample-flow', { version: '0.2.0', keyId: null })).ok).toBe(true)
    expect(typeRows()).toEqual([{ version: 2, source: 'plugin' }])
    // 0.3.0 only adds a field (deal version 4): stored as before.
    expect((await services.plugins.install(upgOwner, 'sample-flow', { version: '0.3.0', keyId: null })).ok).toBe(true)
    expect(typeRows()).toEqual([{ version: 2, source: 'plugin' }, { version: 4, source: 'plugin' }])

    // 0.4.0's deal (version 5) drops close_date and region: refused, the install and the types unchanged.
    const changed = await services.plugins.install(upgOwner, 'sample-flow', { version: '0.4.0', keyId: null })
    expect(changed).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'TYPE_EXTENSION_CONFLICT' } })
    expect(changed.body.error).toContain('消す・名前を変える')
    const conflicts = changed.body.conflicts as string[]
    expect(conflicts.some(c => c.includes('型「deal」') && c.includes('close_date'))).toBe(true)
    expect(conflicts.some(c => c.includes('region'))).toBe(true)
    expect(installed()).toBe('0.3.0')
    expect(typeRows()).toEqual([{ version: 2, source: 'plugin' }, { version: 4, source: 'plugin' }])

    // 0.5.0 keeps deal's version 4 and drops region: a change without a higher version, refused too.
    const same = await services.plugins.install(upgOwner, 'sample-flow', { version: '0.5.0', keyId: null })
    expect(same).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'TYPE_EXTENSION_CONFLICT' } })
    expect((same.body.conflicts as string[]).some(c => c.includes('型「deal」') && c.includes('region'))).toBe(true)
    expect(installed()).toBe('0.3.0')

    // Off, the version can be chosen; turning it on is refused the same way, and storing never writes it.
    expect((await services.plugins.setEnabled(upgOwner, 'sample-flow', { enabled: false })).ok).toBe(true)
    expect((await services.plugins.install(upgOwner, 'sample-flow', { version: '0.4.0', keyId: null })).ok).toBe(true)
    expect(await services.plugins.setEnabled(upgOwner, 'sample-flow', { enabled: true })).toMatchObject({ ok: false, body: { code: 'TYPE_EXTENSION_CONFLICT' } })
    // The import's storing (storeBusinessTypes) skips it the same way.
    const { storeBusinessTypes } = await import('../../src/services/plugins/plugin-service-common')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const pkg = services.pluginShelf.find(UPG, 'sample-flow', '0.4.0').pkg
    expect(storeBusinessTypes(sqliteCompanyData(db), UPG, 'plugin-test', pkg.types, ts()).length).toBeGreaterThan(0)
    expect(typeRows()).toEqual([{ version: 2, source: 'plugin' }, { version: 4, source: 'plugin' }])
  })
})

describe('a type a migration retired takes no plugin version (records.md "Retired names are never used again")', () => {
  const typeRows = () => db.prepare("SELECT version, source FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version").all(RET)

  it('through the run table: an additive version is a conflict at install and turning on; the import stores nothing; a rollback opens it', async () => {
    expect((await services.plugins.install(retOwner, 'sample-flow', { version: '0.2.0', keyId: null })).ok).toBe(true)
    expect(typeRows()).toEqual([{ version: 2, source: 'plugin' }])
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const book = sqliteCompanyData(db).forCompany(RET).recordMigrations
    const at = ts()
    expect(book.startRun({ id: 'mig.ret', oldType: 'deal', newTypes: ['deal_v2'], state: 'switching', packageFingerprint: 'sha256:x', oldIds: [], approvedBy: retOwner.userId, approvedAt: at, startedAt: at, updatedAt: at })).toBe(true)
    book.setRunState('mig.ret', 'switching', 'done', at)
    // 0.3.0 only adds a field (deal version 4): refused, because deal is retired.
    const changed = await services.plugins.install(retOwner, 'sample-flow', { version: '0.3.0', keyId: null })
    expect(changed).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'TYPE_EXTENSION_CONFLICT' } })
    expect((changed.body.conflicts as string[]).some(c => c.includes('型「deal」は新しい形に移して引退した型です'))).toBe(true)
    expect((await services.plugins.setEnabled(retOwner, 'sample-flow', { enabled: false })).ok).toBe(true)
    expect((await services.plugins.install(retOwner, 'sample-flow', { version: '0.3.0', keyId: null })).ok).toBe(true)
    expect(await services.plugins.setEnabled(retOwner, 'sample-flow', { enabled: true })).toMatchObject({ ok: false, body: { code: 'TYPE_EXTENSION_CONFLICT' } })
    expect(typeRows()).toEqual([{ version: 2, source: 'plugin' }])
    // 戻した: the old type is open again, and so is its definition.
    book.setRunState('mig.ret', 'done', 'rolled_back', ts())
    expect((await services.plugins.setEnabled(retOwner, 'sample-flow', { enabled: true })).ok).toBe(true)
    expect(typeRows()).toEqual([{ version: 2, source: 'plugin' }, { version: 4, source: 'plugin' }])
  })
})

describe('a step whose run name would not fit is refused when the version is installed, by name', () => {
  it('installing it says which step is too long and how long, and writes nothing', async () => {
    expect(services.pluginShelf.find(LONG, 'long-flow', '0.1.0')).not.toBeNull()
    const refused = await services.plugins.install(longOwner, 'long-flow', { version: '0.1.0', keyId: null })
    expect(refused).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'STEP_NAME_TOO_LONG' } })
    expect(refused.body.error).toContain('手順「prepare_proposal_for_the_new_customer」の名前が長すぎます（プラグインの名前と合わせて 48 文字。40 文字までです）')
    expect(refused.body.error).not.toContain('read_minutes')
    expect(db.prepare('SELECT COUNT(*) AS n FROM plugin_installs WHERE company_id = ?').get(LONG)).toEqual({ n: 0 })
  })
})
