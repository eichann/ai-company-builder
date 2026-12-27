/**
 * A 「ブラウザ操作」 run waiting for its member's sign-in (services/browser-runs.ts `loginWaits`), on the real schema: the app names a
 * run only, and the server's own record decides whether anyone is told — the member's own run, stopped at a sign-in, five to
 * thirty minutes ago, not gone on from, on a site the company still lists — once, in words that hold the site's name only.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { randomBytes } from 'crypto'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import type { CompanyDataSource } from '../../src/ports/company-data'
import type { NotificationRow } from '../../src/ports/notifications'
import type { Member } from '../../src/services/access'
import { createBrowserRunService, type BrowserRunService } from '../../src/services/browser-runs'
import type { BrowserOperationSettings } from '../../../shared/core/browser-operation'
import { BROWSER_LOGIN_WAIT } from '../../../shared/core/browser-login-wait'

type LoginWaits = BrowserRunService['loginWaits']
const T0 = Date.parse('2026-12-24T00:00:00.000Z')
const HOST = 'shop.example.com'
const iso = (ms: number) => new Date(ms).toISOString()
const runId = (n: number) => `bo_${String(n).padStart(32, '0')}`
const alice: Member = { companyId: 'c1', userId: 'u-alice', role: 'member' }
const owner: Member = { companyId: 'c1', userId: 'u-owner', role: 'owner' }

/** What starting a run asks: no run starts here (the rows are written as the service keeps them). */
const NO_GATE = {
  aiStops: () => ({ all: false, tools: [] }), siteGrants: { allows: () => false },
  devices: { check: () => { throw new Error('no run starts here') } },
}

let data: CompanyDataSource
let now: number
let policy: BrowserOperationSettings
let sent: Array<{ companyId: string; rows: NotificationRow[] }>
let waits: LoginWaits

function run(n: number, opts: { userId?: string; host?: string; at?: number; reason?: string | null; state?: 'stopped' | 'failed'; conversationId?: string | null } = {}): string {
  const { userId = alice.userId, host = HOST, at = T0 - 60_000, reason = 'need-login', state = 'stopped', conversationId = 'conv-SECRET' } = opts
  const runs = data.forCompany('c1').browserRuns
  expect(runs.insert({
    id: runId(n), userId, host, deviceId: null, conversationId, state: 'running', reason: null, startedAt: iso(at), leaseUntil: iso(at + 120_000),
    endedAt: null, budget: 'standard', steps: 0, frameRunId: null, endsAt: iso(at + 600_000),
  })).toBe(true)
  runs.end(runId(n), state, reason, iso(at + 60_000))
  return runId(n)
}
const code = (r: ReturnType<LoginWaits['tell']>) => (r.ok ? (r.value.told ? 'told' : 'already') : r.body.code)

beforeEach(() => {
  const conn = new Database(':memory:')
  initDatabase(conn)
  for (const co of ['c1', 'c2']) conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'u-owner', iso(T0), iso(T0))
  data = sqliteCompanyData(conn)
  now = T0 + BROWSER_LOGIN_WAIT.tellAfterMs
  policy = { mode: 'on', sites: [{ host: HOST, level: 'write', assetHosts: [] }] }
  sent = []
  waits = createBrowserRunService({
    ...NO_GATE, transactions: sqliteTransactions(conn), companyData: data, clock: { now: () => iso(now), nowMs: () => now }, ids: { newId: () => randomBytes(8).toString('hex'), newToken: () => randomBytes(32).toString('hex') },
    browserPolicy: () => policy, noticesChanged: () => {}, outside: (companyId, rows) => { sent.push({ companyId, rows }) },
  }).loginWaits
})

describe('telling a member their browser work waits for their sign-in', () => {
  it('five minutes after the stop: its member alone, in fixed words with the site as registered and nothing else', () => {
    const id = run(1)
    expect(code(waits.tell(alice, id))).toBe('told')
    expect(sent.map(s => [s.companyId, s.rows.map(r => r.userId)])).toEqual([['c1', ['u-alice']]])
    expect(waits.outsideText('c1', sent[0].rows[0])).toBe(`ACB：ブラウザの仕事が、ログインのところで止まりました（サイト：${HOST}）。\nACB を開いてログインすると、続けられます。時間がたっていたら、もう一度頼んでください。`)
    expect(waits.noticeText(alice, `browser_login_waiting:${id}`)).toContain(HOST)
  })

  it('of a run no consultation asked for: nothing to open there and nothing to ask for again', () => {
    const id = run(1, { conversationId: null })
    waits.tell(alice, id)
    for (const words of [waits.outsideText('c1', sent[0].rows[0]), waits.noticeText(alice, `browser_login_waiting:${id}`)]) {
      expect(words).toContain(`自動の仕事が、ログインを待っています（サイト：${HOST}）`)
      expect(words).not.toMatch(/相談|もう一度頼んで/)
    }
  })

  it('once per stop: asked again (a retry, another PC, after a restart) nothing more is sent', () => {
    const id = run(1)
    waits.tell(alice, id)
    expect(code(waits.tell(alice, id))).toBe('already')
    expect(sent.length).toBe(1)
  })

  it('another member\'s run, another company\'s or none: not found, nobody told — whatever the role', () => {
    const id = run(1)
    for (const who of [owner, { ...alice, companyId: 'c2' }]) expect(code(waits.tell(who, id))).toBe('BROWSER_RUN_NOT_FOUND')
    expect(code(waits.tell(alice, runId(9)))).toBe('BROWSER_RUN_NOT_FOUND')
    expect(waits.noticeText(owner, `browser_login_waiting:${id}`)).toBeNull()
    expect(sent).toEqual([])
  })

  it('not yet five minutes, or past the time its card can go on: nobody told', () => {
    const id = run(1)
    now -= 1
    expect(code(waits.tell(alice, id))).toBe('BROWSER_LOGIN_NOT_WAITING')
    now = T0 + BROWSER_LOGIN_WAIT.goneAfterMs + 1
    expect(code(waits.tell(alice, id))).toBe('BROWSER_LOGIN_NOT_WAITING')
    expect(sent).toEqual([])
  })

  it('a run that ended for another reason: nobody told', () => {
    expect(code(waits.tell(alice, run(1, { reason: 'need-person' })))).toBe('BROWSER_LOGIN_NOT_WAITING')
    expect(sent).toEqual([])
  })

  it('the member went on (a later run on that site): nobody told, and a notice already there is gone; another site\'s run changes nothing', () => {
    const id = run(1)
    run(2, { host: 'tickets.example.net', at: T0 + 60_000, reason: null })
    expect(code(waits.tell(alice, id))).toBe('told')
    run(3, { at: T0 + 200_000, reason: null })
    expect(waits.noticeText(alice, `browser_login_waiting:${id}`)).toBeNull()
    const again = run(4, { at: T0 - 600_000 })
    expect(code(waits.tell(alice, again))).toBe('BROWSER_LOGIN_NOT_WAITING')
    expect(sent.length).toBe(1)
  })

  it('a site the company took off its list, or the operation turned off: nobody told', () => {
    const id = run(1)
    policy = { mode: 'on', sites: [] }
    expect(code(waits.tell(alice, id))).toBe('BROWSER_LOGIN_NOT_WAITING')
    policy = { mode: 'off', sites: [{ host: HOST, level: 'write', assetHosts: [] }] }
    expect(code(waits.tell(alice, id))).toBe('BROWSER_LOGIN_NOT_WAITING')
    expect(sent).toEqual([])
  })
})
