/**
 * Integration Test: P3, the shelf offers a package to a company only when that company's signed,
 * fresh list allows its plugin and a release certificate by a signer the list trusts carries its
 * exact fingerprint (`.claude/rules/plugin-trust.md` "P3") — on the real services, with the
 * test-key fixtures (`client/tests/fixtures/plugin-trust/`, the certified `trust-probe@1.0.0`).
 *
 * Refused, each in every place the shelf answers (the admin's list of versions, installing, an
 * install's problem, the agent policy's list, the package route): no list, another company's list,
 * a list of the company's own without the plugin, no certificate, a certificate by a signer the list
 * does not trust, a package whose bytes differ from the certified fingerprint, a freshness document
 * past its time, a revoked version, a floor above it, and a newer list that drops the plugin.
 * `PLUGIN_SIGNATURES=not-required` lets everything through as before.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { SignedEnvelope } from '../../../shared/core/plugin-trust-documents'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

const FIXTURES = join(__dirname, '../../../client/tests/fixtures/plugin-trust')
const DOCS = JSON.parse(readFileSync(join(FIXTURES, 'documents.json'), 'utf8')) as Record<string, SignedEnvelope>
const text = (name: string) => JSON.stringify(DOCS[name])
const NOW = Date.parse('2026-11-21T12:00:00Z')
const ID = 'trust-probe'
const ts = () => new Date().toISOString()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any
let now = NOW
const dirs: string[] = []
const previousUrl = process.env.PUBLIC_URL
const owner = (companyId: string) => ({ companyId, userId: `ps-${companyId}-owner`, role: 'owner' })

function shelf(tamper = false): string {
  const dir = makeTempDir('acb-ps-shelf-')
  dirs.push(dir)
  cpSync(join(FIXTURES, `${ID}@1.0.0`), join(dir, `${ID}@1.0.0`), { recursive: true })
  if (tamper) writeFileSync(join(dir, `${ID}@1.0.0`, 'ui', 'index.html'), '<!doctype html>\n<title>確かめ</title>\n<p>changed</p>\n')
  for (const sub of ['root', 'targets', 'freshness', 'packages']) mkdirSync(join(dir, 'trust', sub), { recursive: true })
  writeFileSync(join(dir, 'trust', 'root', '1.json'), text('root-v1'))
  certificate(dir, 'p-probe')
  return dir
}
/** The one certificate of the probe on the shelf (or none). */
function certificate(dir: string, name: string | null): void {
  const file = join(dir, 'trust', 'packages', `${ID}@1.0.0.json`)
  if (name) writeFileSync(file, text(name))
  else rmSync(file, { force: true })
}
function lists(dir: string, companyId: string, targets: string | null, freshness: string | null): void {
  const put = (kind: string, name: string | null) => {
    const file = join(dir, 'trust', kind, `company-${companyId}.json`)
    if (name) writeFileSync(file, text(name))
    else rmSync(file, { force: true })
  }
  put('targets', targets)
  put('freshness', freshness)
}
async function servicesOn(dir: string, mode: 'required' | 'not-required' = 'required'): Promise<Json> {
  const { createServices } = await import('../../src/composition')
  const services = createServices(db, undefined, { pluginsDir: dir, pluginTrustNow: () => now, pluginSignatures: mode })
  expect((await services.pluginShelf.load()).refused).toEqual([])
  return services
}

/** What each place of the shelf says about the probe for this company's owner. */
async function offered(services: Json, companyId: string) {
  const m = owner(companyId)
  const list = await services.plugins.list(m)
  const item = (list.value.plugins as Json[]).find(p => p.id === ID)
  return { versions: (item?.versions ?? []).map((v: Json) => v.version) as string[], problem: item?.install?.problem ?? null }
}
const policyIds = async (services: Json, companyId: string) =>
  ((await services.agentPolicy.policyFor(owner(companyId))).plugins as Json[]).map(p => `${p.id}@${p.version}`)

beforeAll(async () => {
  process.env.PUBLIC_URL = 'https://acb.example/'
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  for (const co of ['c1', 'c2']) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, `ps-${co}`, 'x', ts(), ts())
    const m = owner(co)
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, co, 'owner', ts(), ts())
  }
})

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  if (previousUrl === undefined) delete process.env.PUBLIC_URL
  else process.env.PUBLIC_URL = previousUrl
})

describe('P3: a package is offered only when the company\'s signed, fresh list carries it', () => {
  it('signed for c1: offered, installed, listed for the apps and handed out', async () => {
    const dir = shelf()
    lists(dir, 'c1', 't-c1-probe', 'f-c1-probe')
    const services = await servicesOn(dir)
    expect(await offered(services, 'c1')).toEqual({ versions: ['1.0.0'], problem: null })
    expect((await services.plugins.install(owner('c1'), ID, { version: '1.0.0', keyId: null })).ok).toBe(true)
    expect(await policyIds(services, 'c1')).toEqual([`${ID}@1.0.0`])
    expect((await services.pluginDistribution.packageFor(owner('c1'), ID, '1.0.0')).ok).toBe(true)
  })

  it('unsigned (c2 has no list), another company\'s list, or c2\'s own list without it: not offered and not installable', async () => {
    const dir = shelf()
    lists(dir, 'c1', 't-c1-probe', 'f-c1-probe')
    const services = await servicesOn(dir)
    const refusedForC2 = async () => {
      expect(await offered(services, 'c2')).toEqual({ versions: [], problem: null })
      const r = await services.plugins.install(owner('c2'), ID, { version: '1.0.0', keyId: null })
      expect(r.ok).toBe(false)
      expect(r.body.code).toBe('PLUGIN_NOT_SIGNED')
    }
    await refusedForC2()
    // c1's list and freshness under c2's name: signed for company:c1, so not c2's
    lists(dir, 'c2', 't-c1-probe', 'f-c1-probe')
    await refusedForC2()
    // c2's own list, which does not carry the probe (the certificate alone allows nothing)
    lists(dir, 'c2', 't-c2-probe-less', 'f-c2-probe-less')
    await refusedForC2()
    // the same shelf without the switch: offered as before, and the operator is told what would be refused (once an hour)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const open = await servicesOn(dir, 'not-required')
      expect(await offered(open, 'c2')).toEqual({ versions: ['1.0.0'], problem: null })
      expect(await offered(open, 'c2')).toEqual({ versions: ['1.0.0'], problem: null })
      const told = warn.mock.calls.map(c => String(c[0])).filter(l => l.startsWith('[plugins] signatures: would refuse'))
      expect(told).toEqual([`[plugins] signatures: would refuse ${ID}@1.0.0 for company=c2 (not-in-list); PLUGIN_SIGNATURES=not-required lets it run`])
      // a signed company is not mentioned
      expect(await offered(open, 'c1')).toMatchObject({ versions: ['1.0.0'] })
      expect(warn.mock.calls.filter(c => String(c[0]).includes('company=c1'))).toEqual([])
    } finally {
      warn.mockRestore()
    }
  })

  it('tampered: bytes that are not the signed fingerprint are not offered', async () => {
    // c1 installed the signed bytes (here too, so this test stands alone)
    const signed = shelf()
    lists(signed, 'c1', 't-c1-probe', 'f-c1-probe')
    expect((await (await servicesOn(signed)).plugins.install(owner('c1'), ID, { version: '1.0.0', keyId: null })).ok).toBe(true)
    const dir = shelf(true)
    lists(dir, 'c1', 't-c1-probe', 'f-c1-probe')
    const services = await servicesOn(dir)
    // the version stays on its page, stopped; it cannot be chosen again
    expect(await offered(services, 'c1')).toEqual({ versions: ['1.0.0'], problem: 'package-changed' })
    expect((await services.plugins.install(owner('c1'), ID, { version: '1.0.0', keyId: null })).body.code).toBe('PLUGIN_NOT_SIGNED')
  })

  it('stale freshness, a revocation, or a floor above it: an installed package stops (not-signed), leaves the apps\' list and is not handed out', async () => {
    const dir = shelf()
    lists(dir, 'c1', 't-c1-probe', 'f-c1-probe')
    const services = await servicesOn(dir)
    // installed and running while signed (installed here too, so this test stands alone)
    expect((await services.plugins.install(owner('c1'), ID, { version: '1.0.0', keyId: null })).ok).toBe(true)
    expect(await policyIds(services, 'c1')).toEqual([`${ID}@1.0.0`])
    const stopped = async () => {
      // the installed version stays on its page (its role, why it stopped); choosing it again is refused
      expect(await offered(services, 'c1')).toEqual({ versions: ['1.0.0'], problem: 'not-signed' })
      expect((await services.plugins.install(owner('c1'), ID, { version: '1.0.0', keyId: null })).body?.code).toBe('PLUGIN_NOT_SIGNED')
      expect(await policyIds(services, 'c1')).toEqual([])
      expect((await services.pluginDistribution.packageFor(owner('c1'), ID, '1.0.0')).ok).toBe(false)
    }
    // a newer list without it: revoked
    lists(dir, 'c1', 't-c1-probe-revoked', 'f-c1-probe-revoked')
    await stopped()
    // a newer list whose floor is above its version
    lists(dir, 'c1', 't-c1-probe-floor', 'f-c1-probe-floor')
    await stopped()
    // a newer list that no longer allows the plugin
    lists(dir, 'c1', 't-c1-probe-dropped', 'f-c1-probe-dropped')
    await stopped()
    // the list allows it, but its certificate is gone, or is by a signer the list does not trust for it
    lists(dir, 'c1', 't-c1-probe', 'f-c1-probe')
    certificate(dir, null)
    await stopped()
    certificate(dir, 'p-probe-by-targets-a')
    await stopped()
    certificate(dir, 'p-probe')
    // signed again: back
    lists(dir, 'c1', 't-c1-probe', 'f-c1-probe')
    expect(await policyIds(services, 'c1')).toEqual([`${ID}@1.0.0`])
    // the checks with no await (the package route's and the bridge's last look) follow the last read and the clock
    const fingerprint = services.pluginShelf.find('c1', ID, '1.0.0').fingerprint
    expect(services.pluginDistribution.listedNow('c1', ID, '1.0.0', fingerprint)).toBe(true)
    lists(dir, 'c1', 't-c1-probe-revoked', 'f-c1-probe-revoked')
    await services.pluginSignatures.allows('c1', { id: ID, version: '1.0.0', fingerprint })
    expect(services.pluginDistribution.listedNow('c1', ID, '1.0.0', fingerprint)).toBe(false)
    lists(dir, 'c1', 't-c1-probe', 'f-c1-probe')
    expect(await policyIds(services, 'c1')).toEqual([`${ID}@1.0.0`])
    now = Date.parse('2026-11-24T00:00:01Z')
    expect(services.pluginSignatures.allowsNow('c1', { id: ID, version: '1.0.0', fingerprint })).toBe(false)
    now = NOW
    expect(services.pluginSignatures.allowsNow('c1', { id: ID, version: '1.0.0', fingerprint })).toBe(true)
    // the freshness document ran out (2026-11-24T00:00Z)
    now = Date.parse('2026-11-24T00:00:01Z')
    await stopped()
    now = NOW
  })
})
