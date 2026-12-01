/**
 * Integration Test: what a restore asks owners / admins to check names the company's own connectors (owner decision
 * after D13, 2026-12-01; deployment.md "After a restore"; `shared/core/outside-words.ts` `companyRestoredText` /
 * `restoreStopReason`). The core names no service: the bell's `company_restored` text and the emergency stop's reason
 * take the display names of the connectors the company installed (`plugins.connectorNames`, wired in composition.ts),
 * and 「つなぎ先」 when it has none. With the built-in HubSpot connector they read word for word as before.
 * Guards: the composition's two bindings (`connectorNamesOf` for the notices and for the restore), the names, and a
 * built-in connector named while its package is not on the shelf (the operator's restore command, cli/company-archive.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, cpSync, rmSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'
import { join } from 'path'
import { PLUGIN_FIXTURES } from '../helpers/plugin-packages'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

/** The two sentences as they were written before 2026-12-01, word for word. */
const BEFORE_NOTICE = '会社のデータをバックアップから戻したため、定期の仕事と AI を止めました。戻す前にもう済んでいた仕事（送ったメール・Google Drive に置いたファイル・HubSpot への書き込みなど）がないか確かめてから、管理画面で「定期の仕事」と「AI の緊急停止」を元に戻してください'
const BEFORE_STOP = 'バックアップから戻したため、自動で止めました。戻す前にもう済んでいた仕事（送ったメール・Google Drive に置いたファイル・HubSpot への書き込みなど）を確かめてから、止めるのをやめてください。'

const HUB = 'rn-hub'
const PORTAL = 'rn-portal'
const NONE = 'rn-none'
const OFF_SHELF = 'rn-off-shelf'
const ts = () => new Date().toISOString()
const owner = (co: string) => ({ companyId: co, userId: `${co}-owner`, role: 'owner' })

let kekDir = ''
let shelfDir = ''
let db: Json
let services: Json

beforeAll(async () => {
  kekDir = makeTempDir('acb-rn-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-rn-shelf-')
  cpSync(join(PLUGIN_FIXTURES, 'sample-hub'), join(shelfDir, 'sample-hub@0.1.0'), { recursive: true })
  cpSync(join(PLUGIN_FIXTURES, 'sample-portal'), join(shelfDir, 'sample-portal@1.0.0'), { recursive: true })
  Object.assign(process.env, { BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toEqual(expect.arrayContaining(['sample-hub@0.1.0', 'sample-portal@1.0.0']))

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  for (const co of [HUB, PORTAL, NONE, OFF_SHELF]) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, `${co}-owner`, ts(), ts())
    ensureCompanyScope(db, co)
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${co}`, `${co}-owner`, co, 'owner', ts(), ts())
  }
  for (const [co, plugin, version, service, host] of [[HUB, 'sample-hub', '0.1.0', 'hubspot', 'api.hubapi.com'], [OFF_SHELF, 'sample-hub', '0.1.0', 'hubspot', 'api.hubapi.com'], [PORTAL, 'sample-portal', '1.0.0', 'sample-portal', 'portal.sample.example']]) {
    const key = await services.keyBroker.create(owner(co), { service, displayName: service, secret: `pat-fake-NOT-REAL-${service}-0123456789`, audience, destinations: { hosts: [host], pathPrefixes: [], models: [] } })
    expect(key.ok, JSON.stringify(key)).toBe(true)
    const keyId = key.value.keys.find((k: Json) => k.service === service).id
    const installed = await services.plugins.install(owner(co), plugin, { version, keyId })
    expect(installed.ok, JSON.stringify(installed)).toBe(true)
  }
})

afterAll(() => {
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
})

/** What a restore leaves: the stop's reason and the owner's bell. */
function restore(co: string): { stop: string; notice: string } {
  services.restorePause.pauseAfterRestore(co)
  const stop = db.prepare('SELECT reason FROM agent_stops WHERE company_id = ? AND user_id IS NULL AND tool IS NULL').get(co) as { reason: string }
  const bell = services.notifications.list(owner(co))
  expect(bell.ok).toBe(true)
  const items = bell.value.items.filter((i: Json) => i.kind === 'company_restored')
  expect(items).toHaveLength(1)
  return { stop: stop.reason, notice: items[0].text }
}

describe('a restore names the company\'s own connectors', () => {
  it('with the built-in HubSpot connector, both sentences read word for word as before', () => {
    expect(restore(HUB)).toEqual({ stop: BEFORE_STOP, notice: BEFORE_NOTICE })
  })

  it('another connector is named by its own label, never HubSpot', () => {
    const { stop, notice } = restore(PORTAL)
    for (const text of [stop, notice]) {
      expect(text).toContain('Google Drive に置いたファイル・見本のポータル への書き込みなど')
      expect(text).not.toMatch(/hubspot/i)
    }
  })

  it('a built-in connector whose package is not on the shelf is still named (the restore command before its shelf is read)', async () => {
    rmSync(join(shelfDir, 'sample-hub@0.1.0'), { recursive: true, force: true })
    expect((await services.pluginShelf.load()).loaded).not.toContain('sample-hub@0.1.0')
    expect(restore(OFF_SHELF)).toEqual({ stop: BEFORE_STOP, notice: BEFORE_NOTICE })
  })

  it('a company without a connector reads 「つなぎ先」', () => {
    const { stop, notice } = restore(NONE)
    for (const text of [stop, notice]) {
      expect(text).toContain('Google Drive に置いたファイル・つなぎ先 への書き込みなど')
      expect(text).not.toMatch(/hubspot/i)
    }
  })
})
