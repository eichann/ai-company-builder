/**
 * The runs a dead app left behind (services/browser-runs.ts `leftBehind`), against a real database with the real PC
 * registrations, frames service and operator runs, joined as composition.ts joins them. The site is fictional.
 *
 * Guards: a PC is told of its member's own unended runs from that registration only; ending those as the app does frees
 * the site; a send of the dead run keeps the site busy until it becomes `unknown`, and is never read as not sent.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { randomBytes } from 'crypto'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { sha256TokenDigest } from '../../src/adapters/system'
import { createBrowserDeviceService, type BrowserDeviceService } from '../../src/services/browser-devices'
import { BROWSER_FRAME_TIMES, createBrowserFrameService, type BrowserFrameService } from '../../src/services/browser-frames'
import { createBrowserRunService, type BrowserRunService } from '../../src/services/browser-runs'
import type { Member } from '../../src/services/access'
import { refuse, type Outcome, type Refusal } from '../../src/services/outcome'
import type { BrowserOperationSettings } from '../../../shared/core/browser-operation'
import type { BrowserFrameRunStart } from '../../../shared/types/browser-frames'

const T0 = Date.parse('2026-11-25T00:00:00.000Z')
const CO = 'co-1'
const DOMAIN = 'shop.example.test'
const owner: Member = { companyId: CO, userId: 'u-owner', role: 'owner' }
const alice: Member = { companyId: CO, userId: 'u-alice', role: 'member' }
const bob: Member = { companyId: CO, userId: 'u-bob', role: 'member' }
const adhoc = { domain: DOMAIN, writes: [{ method: 'POST', path: '/api/orders/register', max: 2 }] }
const write = { frame: 1, request: { method: 'POST', path: '/api/orders/register', fields: {} } }
const policy: BrowserOperationSettings = { mode: 'on', sites: [{ host: DOMAIN, level: 'write', assetHosts: [] }] }

let conn: Database.Database
let now: number
let dev: BrowserDeviceService
let frames: BrowserFrameService
let runs: BrowserRunService
let pc: string
let otherPc: string
let bobPc: string
const iso = (ms: number) => new Date(ms).toISOString()
const ids = { newId: () => randomBytes(8).toString('hex'), newToken: () => randomBytes(32).toString('hex') }

function value<T>(r: Outcome<T>): T {
  if (!r.ok) throw new Error(JSON.stringify((r as Refusal).body))
  return r.value
}
const code = (r: { ok: boolean; body?: { code?: unknown } }) => (r.ok ? 'ok' : r.body?.code)

function enabledPc(m: Member): string {
  const key = `v1.${randomBytes(32).toString('base64url')}`
  if (value(dev.register(m, key, { label: 'PC' })).device.state === 'enabled') return key
  value(dev.enable(owner, value(dev.list(owner)).items.find(d => d.userId === m.userId && d.state === 'pending')!.id))
  return key
}

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, iso(T0), iso(T0))
  for (const m of [owner, alice, bob]) conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, iso(T0), iso(T0))
  now = T0
  const companyData = sqliteCompanyData(conn)
  const clock = { now: () => iso(now), nowMs: () => now }
  const transactions = sqliteTransactions(conn)
  dev = createBrowserDeviceService({ companyData, transactions, clock, ids, tokenDigest: sha256TokenDigest, accounts: { byIds: list => new Map(list.map(id => [id, { name: id, email: `${id}@example.test` }])) } })
  const shared = { companyData, transactions, clock, ids, browserPolicy: () => policy, aiStops: () => ({ all: false, tools: [] }), devices: dev.gate, siteGrants: { allows: () => true } }
  frames = createBrowserFrameService({
    ...shared, tokenDigest: sha256TokenDigest, monotonic: { bootId: 'boot-1', monoMs: () => now - T0 },
    operatorRunOn: (companyId, host) => runs.runningOn(companyId, host),
    workRunOver: (companyId, frameRunId) => runs.workRunOver(companyId, frameRunId),
    // Only free-operation plans here: no Skill is read.
    skills: {
      sendMarked: () => false, resolve: async () => refuse('not-found', ''), readsSkill: () => refuse('not-found', ''),
      approvedFrames: async () => refuse('not-found', ''), stillApproved: () => false, runCardShown: () => {}, stepsSeal: async () => null,
    },
  })
  runs = createBrowserRunService({
    ...shared, frameRunOn: (companyId, host) => frames.holderOn(companyId, host),
    sends: frames, readsSkill: () => refuse('not-found', ''), accounts: { byIds: () => new Map() },
  })
  pc = enabledPc(alice)
  otherPc = enabledPc(alice)
  bobPc = enabledPc(bob)
})

const openRun = async (m: Member, key: string): Promise<BrowserFrameRunStart> => {
  const run = value(await frames.start(m, { plan: adhoc }, key))
  value(await frames.approve(m, run.runId, { planHash: run.planHash, approvalToken: run.approvalToken }, key))
  return run
}
/** What the next process of a PC does with its list (client electron/features/browser/left-behind.ts). */
const restart = (m: Member, key: string) => {
  const left = value(runs.leftBehind(m, key))
  for (const id of left.frameRuns) value(frames.end(m, id))
  for (const id of left.runs) value(runs.finish(m, id, { outcome: 'stopped', reason: 'context-changed', steps: [] }))
  return left
}
const frameState = (id: string) => (conn.prepare('SELECT state FROM browser_frame_runs WHERE id = ?').get(id) as { state: string }).state
const runState = (id: string) => conn.prepare('SELECT state, reason FROM browser_runs WHERE id = ?').get(id)

describe('the runs a dead app left behind', () => {
  it('the same PC is told of them, and ending them frees the site at once', async () => {
    const framed = await openRun(alice, pc)
    const operator = value(runs.start(alice, { host: DOMAIN, frameRunId: framed.runId }, pc))
    expect(code(await frames.start(alice, { plan: adhoc }, pc))).toBe('BROWSER_RUN_BUSY')
    expect(restart(alice, pc)).toEqual({ frameRuns: [framed.runId], runs: [operator.runId] })
    expect(frameState(framed.runId)).toBe('ended')
    expect(runState(operator.runId)).toEqual({ state: 'stopped', reason: 'context-changed' })
    expect(code(await frames.start(bob, { plan: adhoc }, bobPc))).toBe('ok')
    // Ended ones are not told again.
    expect(value(runs.leftBehind(alice, pc))).toEqual({ frameRuns: [], runs: [] })
  })

  it('another member, and the same member\'s other PC, are never told of a run', async () => {
    const framed = await openRun(alice, pc)
    value(runs.start(alice, { host: DOMAIN, frameRunId: framed.runId }, pc))
    for (const [m, key] of [[alice, otherPc], [bob, bobPc], [owner, enabledPc(owner)]] as const) {
      expect(value(runs.leftBehind(m, key))).toEqual({ frameRuns: [], runs: [] })
    }
    // Bob naming Alice's PC key: the key is not a registration of his.
    expect(code(runs.leftBehind(bob, pc))).toBe('BROWSER_DEVICE_NOT_REGISTERED')
    expect(code(runs.leftBehind(alice, undefined))).toBe('BROWSER_DEVICE_NOT_REGISTERED')
  })

  it('a send on its way keeps the site busy, then reads as not known: never as not sent, and not sent again', async () => {
    const framed = await openRun(alice, pc)
    value(await frames.permit(alice, framed.runId, write, pc))
    restart(alice, pc)
    // Ended, its send still on its way: not told again.
    expect(value(runs.leftBehind(alice, pc))).toEqual({ frameRuns: [], runs: [] })
    expect(code(await frames.start(alice, { plan: adhoc }, pc))).toBe('BROWSER_RUN_BUSY')
    now += BROWSER_FRAME_TIMES.permit + BROWSER_FRAME_TIMES.grace
    const next = await openRun(alice, pc)
    expect(value(frames.get(alice, framed.runId)).writes.map(w => w.state)).toEqual(['unknown'])
    expect(next.doubts?.length).toBe(1)
    expect(code(await frames.permit(alice, next.runId, write, pc))).toBe('BROWSER_WRITE_IN_DOUBT')
    // The dead run itself permits nothing more.
    expect(code(await frames.permit(alice, framed.runId, write, pc))).toBe('BROWSER_RUN_ENDED')
  })
})
