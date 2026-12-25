/**
 * Who used which site (GET /browser-runs: services/browser-runs.ts `list` over services/browser-frames.ts `sendsOf`),
 * against a real database, two fictional sites. Guards: a member reads their own runs only, whatever they ask for, an
 * owner / admin their own company's; a send nobody knows the end of is given however old it is and whatever the period,
 * until its member answers; a send silent past its time is said to be unknown; a preview is never given the work's sends;
 * a Skill whose place the reader may not read is not named; older runs left out are said to be.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { sha256TokenDigest } from '../../src/adapters/system'
import { createBrowserFrameService } from '../../src/services/browser-frames'
import { createBrowserRunService, type BrowserRunService } from '../../src/services/browser-runs'
import type { Member } from '../../src/services/access'
import { ok, refuse } from '../../src/services/outcome'
import { BROWSER_RUN_LIMITS } from '../../../shared/core/browser-run-log'
import type { BrowserRunsList } from '../../../shared/types/browser-runs'

const T0 = Date.parse('2026-12-01T00:00:00.000Z')
const DAY = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString()
const CO = 'co-1'
const OTHER_CO = 'co-2'
const SHOP = 'shop.example.com'
const FORMS = 'forms.example.net'
const owner: Member = { companyId: CO, userId: 'u-owner', role: 'owner' }
const admin: Member = { companyId: CO, userId: 'u-admin', role: 'admin' }
const alice: Member = { companyId: CO, userId: 'u-alice', role: 'member' }
const otherOwner: Member = { companyId: OTHER_CO, userId: 'u-other', role: 'owner' }
/** A department folder the owner does not read (a private folder). */
const HIDDEN_SKILL = '内緒の部屋/.claude/skills/order-copy'

let conn: Database.Database
let runs: BrowserRunService
let now: number
let seeded: number

type Send = { at: number; state: 'permitted' | 'done' | 'not_sent' | 'unknown' | 'refused'; answer?: 'done' | 'not_done' }
const id = (prefix: string) => `${prefix}_${String(++seeded).padStart(32, '0')}`

function operatorRun(o: { user?: string; host?: string; co?: string; at?: number; frame?: string; state?: string }): string {
  const run = id('bo')
  const at = o.at ?? T0
  conn.prepare(`INSERT INTO browser_runs (company_id, id, user_id, host, state, started_at, lease_until, ended_at, frame_run_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(o.co ?? CO, run, o.user ?? alice.userId, o.host ?? SHOP, o.state ?? 'done', iso(at), iso(at + 60_000), iso(at + 60_000), o.frame ?? null)
  return run
}
/** An ended frames run with its writes and their ledger rows, as the permits and the reports leave them. */
function frameRun(o: { user?: string; host?: string; co?: string; skill?: string; approvedAt?: number; sends?: Send[] }): string {
  const run = id('bf')
  const co = o.co ?? CO
  const skill = o.skill ?? null
  const of = skill ? 'x' : null
  conn.prepare(`INSERT INTO browser_frame_runs (company_id, id, user_id, host, source, skill, declaration_hash, files, approval_seq, plan_hash, state, approval, approved_at, created_at, expires_at, ended_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'sha256:x', 'ended', 'card', ?, ?, ?, ?)`)
    .run(co, run, o.user ?? alice.userId, o.host ?? SHOP, skill ? 'skill' : 'adhoc', skill, of, of, skill ? 1 : null, iso(o.approvedAt ?? T0 - 1000), iso(T0), iso(T0), iso(T0))
  conn.prepare("INSERT INTO browser_frames (company_id, run_id, idx, method, path, fields, max) VALUES (?, ?, 1, 'POST', '/orders', '{}', 9)").run(co, run)
  for (const [i, s] of (o.sends ?? []).entries()) {
    const seq = i + 1
    conn.prepare("INSERT INTO browser_frame_writes (company_id, run_id, seq, frame_idx, state, permitted_at) VALUES (?, ?, ?, 1, 'permitted', ?)").run(co, run, seq, iso(s.at))
    conn.prepare("INSERT INTO browser_write_ledger (company_id, run_id, seq, user_id, host, account, target, recorded_at) VALUES (?, ?, ?, ?, ?, 'a', ?, ?)")
      .run(co, run, seq, o.user ?? alice.userId, o.host ?? SHOP, `sha256:${'0'.repeat(63)}${seq}`, iso(s.at))
    if (s.state !== 'permitted') conn.prepare('UPDATE browser_frame_writes SET state = ? WHERE run_id = ? AND seq = ?').run(s.state, run, seq)
    if (s.answer) conn.prepare('INSERT INTO browser_frame_write_confirms (company_id, run_id, seq, answer, confirmed_by, confirmed_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, run, seq, s.answer, alice.userId, iso(now))
  }
  return run
}
function list(m: Member, query: Record<string, string> = {}): BrowserRunsList {
  const r = runs.list(m, query)
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const idsOf = (views: BrowserRunsList['runs']) => views.map(v => v.id)

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  now = T0 + DAY
  seeded = 0
  for (const co of [CO, OTHER_CO]) conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'u-owner', iso(T0), iso(T0))
  const shared = {
    companyData: sqliteCompanyData(conn), transactions: sqliteTransactions(conn), clock: { now: () => iso(now), nowMs: () => now },
    ids: { newId: () => 'x', newToken: () => 'x' }, aiStops: () => ({ all: false, tools: [] }), browserPolicy: () => ({ mode: 'on' as const, sites: [] }),
    devices: { check: () => { throw new Error('the list never asks for a PC') } }, siteGrants: { allows: () => false },
  }
  const no = () => { throw new Error('the list never reads a Skill') }
  const frames = createBrowserFrameService({
    ...shared, monotonic: { bootId: 'b', monoMs: () => now }, tokenDigest: sha256TokenDigest,
    skills: { resolve: no, readsSkill: no, approvedFrames: no, stillApproved: no, approvalMode: no, sendMarked: no, runCardShown: no, stepsSeal: no },
  })
  runs = createBrowserRunService({
    ...shared, sends: frames,
    readsSkill: (_m, skill) => (skill === HIDDEN_SKILL ? refuse('not-found', 'なし') : ok(skill)),
    accounts: { byIds: list => new Map(list.map(u => [u, { name: `${u}さん`, email: `${u}@example.com` }])) },
  })
})

describe('who used which site: who may read it', () => {
  it('an owner / admin reads everyone\'s of their company; a member their own only, whomever they ask for; never another company\'s', () => {
    const hers = operatorRun({})
    const theirs = operatorRun({ user: 'u-bob', host: FORMS, frame: frameRun({ user: 'u-bob', host: FORMS, sends: [{ at: T0 + 1, state: 'unknown' }] }) })
    const elsewhere = operatorRun({ co: OTHER_CO, user: otherOwner.userId, host: 'tickets.example.org', frame: frameRun({ co: OTHER_CO, user: otherOwner.userId, host: 'tickets.example.org', sends: [{ at: T0 + 1, state: 'unknown' }] }) })
    for (const m of [owner, admin]) {
      const all = list(m)
      expect(idsOf(all.runs).sort()).toEqual([hers, theirs].sort())
      expect(idsOf(all.unanswered)).toEqual([theirs])
      expect(all.hosts).toEqual([FORMS, SHOP])
      expect(all.people).toEqual([{ userId: 'u-alice', name: 'u-aliceさん' }, { userId: 'u-bob', name: 'u-bobさん' }])
    }
    for (const query of [{}, { user: 'u-bob' }, { host: FORMS }]) {
      const seen = list(alice, query)
      expect(JSON.stringify(seen)).not.toMatch(/u-bob|forms\.example/)
      expect(seen.unanswered).toEqual([])
    }
    expect(idsOf(list(alice).runs)).toEqual([hers])
    const other = list(otherOwner)
    expect([idsOf(other.runs), idsOf(other.unanswered), other.hosts]).toEqual([[elsewhere], [elsewhere], ['tickets.example.org']])
  })

  it('a Skill whose place the reader may not read is not named, nor its folder', () => {
    operatorRun({ frame: frameRun({ skill: '.claude/skills/order-copy' }) })
    operatorRun({ host: FORMS, frame: frameRun({ host: FORMS, skill: HIDDEN_SKILL }) })
    const all = list(owner)
    expect(all.runs.map(r => [r.host, r.skill]).sort()).toEqual([[FORMS, null], [SHOP, '.claude/skills/order-copy']])
    expect(JSON.stringify(all)).not.toContain('内緒の部屋')
  })
})

describe('who used which site: what was sent', () => {
  it('a send nobody knows the end of is given apart, however old and whatever the period, until its member answers', () => {
    const old = operatorRun({ at: T0 - 90 * DAY, frame: frameRun({ sends: [{ at: T0 - 90 * DAY + 1, state: 'done' }, { at: T0 - 90 * DAY + 2, state: 'unknown' }] }) })
    operatorRun({ host: FORMS, frame: frameRun({ host: FORMS, sends: [{ at: T0 + 1, state: 'unknown', answer: 'done' }] }) })
    for (let i = 0; i < BROWSER_RUN_LIMITS.list; i++) operatorRun({ at: T0 + i })
    const all = list(owner)
    expect(idsOf(all.unanswered)).toEqual([old])
    expect(all.unanswered[0].sends).toEqual([{ outcome: 'done', answer: null, inDoubt: false }, { outcome: 'unknown', answer: null, inDoubt: true }])
    expect(idsOf(all.runs)).not.toContain(old)
    expect([all.runs.length, all.more]).toEqual([BROWSER_RUN_LIMITS.list, true])
    const recent = list(owner, { from: iso(T0), host: SHOP })
    expect([idsOf(recent.unanswered), recent.runs.length, recent.more]).toEqual([[old], BROWSER_RUN_LIMITS.list, false])
    expect(list(owner, { host: FORMS }).unanswered).toEqual([])
    expect(list(owner, { host: FORMS }).runs[0].sends).toEqual([{ outcome: 'unknown', answer: 'done', inDoubt: false }])
  })

  it('a send silent past its time is said to be unknown, not on its way', () => {
    now = T0 + 2_000
    operatorRun({ frame: frameRun({ sends: [{ at: T0 + 1_000, state: 'permitted' }] }) })
    expect(list(owner).runs[0].sends).toEqual([{ outcome: 'sending', answer: null, inDoubt: false }])
    expect(list(owner).unanswered).toEqual([])
    now = T0 + DAY
    expect(list(owner).unanswered[0].sends).toEqual([{ outcome: 'unknown', answer: null, inDoubt: true }])
  })

  it('the preview and the work name one frames run: its sends are the work\'s alone', () => {
    const frame = frameRun({ approvedAt: T0 + 50_000, sends: [{ at: T0 + 70_000, state: 'done' }, { at: T0 + 80_000, state: 'refused' }] })
    const preview = operatorRun({ at: T0, frame })
    const work = operatorRun({ at: T0 + 60_000, frame })
    expect(list(owner).runs.map(r => [r.id, r.preview, r.sends.map(s => s.outcome)])).toEqual([
      [work, false, ['done', 'site-refused']], [preview, true, []],
    ])
  })
})

describe('who used which site: narrowing', () => {
  it('by person, site and period (`from` included, `to` not)', () => {
    const a = operatorRun({ at: T0 })
    const b = operatorRun({ at: T0 + DAY, user: 'u-bob' })
    const c = operatorRun({ at: T0 + 2 * DAY, host: FORMS })
    expect(idsOf(list(owner, { user: 'u-alice' }).runs)).toEqual([c, a])
    expect(idsOf(list(owner, { host: SHOP }).runs)).toEqual([b, a])
    expect(idsOf(list(owner, { from: iso(T0 + DAY), to: iso(T0 + 2 * DAY) }).runs)).toEqual([b])
  })

  it('a part that is not a time or a site is refused, never read as "everything"', () => {
    for (const query of [{ from: 'yesterday' }, { to: '' }, { host: 'Shop.Example.com' }, { user: '' }]) {
      expect(runs.list(owner, query as Record<string, string>)).toMatchObject({ ok: false, kind: 'bad-request' })
    }
  })
})
