/**
 * One more target of a one-off plan's open run (services/browser-frames.ts `frameAdd`), against a real database. The site
 * is fictional. Each guard fails its test when removed:
 * - an added target lets nothing go without the person's press of that very write, once;
 * - only a one-off plan's run (never a Skill's, a draft's, one under test), while it is open, of its own member, from its PC,
 *   while the gate allows writing;
 * - only a literal path of the site with no query, and no fixed field but `_method`;
 * - a target the run already has is not added, also when it was used up: nothing is sent a second time this way;
 * - a lost answer asked again adds nothing; a run holds no more targets than a plan may.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { createHash, randomBytes } from 'crypto'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { sha256TokenDigest } from '../../src/adapters/system'
import { createBrowserFrameService, type BrowserFrameService } from '../../src/services/browser-frames'
import { parseBrowserSkillDeclaration } from '../../../shared/core/browser-skill'
import type { Member } from '../../src/services/access'
import { refuse, type Outcome, type Refusal } from '../../src/services/outcome'

const T0 = Date.parse('2026-11-25T00:00:00.000Z')
const DOMAIN = 'shop.example.test'
const PC = 'pc-1'
const alice: Member = { companyId: 'co-1', userId: 'u-alice', role: 'member' }
const bob: Member = { companyId: 'co-1', userId: 'u-bob', role: 'member' }
const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex')
const D = (v: string) => `hmac:${sha(`key\0${v}`)}`
const FP = sha('held')
const DRAFT = { id: `bd_${'0'.repeat(32)}`, version: `sha256:${'1'.repeat(64)}` }
const CHECK = { method: 'POST', path: '/api/requests/check', max: 1 }
const SEND = { method: 'POST', path: '/api/v2/requests/submit' }

let conn: Database.Database
let frames: BrowserFrameService
let level: 'read' | 'write'

function value<T>(r: Outcome<T>): T {
  if (!r.ok) throw new Error(JSON.stringify((r as Refusal).body))
  return r.value
}
const code = (r: { ok: boolean; body?: { code?: unknown } }) => (r.ok ? 'ok' : r.body?.code)
const no = () => refuse('not-found', 'none', { code: 'NONE' })

beforeEach(() => {
  conn = new Database(':memory:')
  initDatabase(conn)
  const at = new Date(T0).toISOString()
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('co-1', 'co-1', 'co-1', 'u-owner', at, at)
  level = 'write'
  frames = createBrowserFrameService({
    companyData: sqliteCompanyData(conn), transactions: sqliteTransactions(conn),
    clock: { now: () => at, nowMs: () => T0 }, ids: { newId: () => randomBytes(8).toString('hex'), newToken: () => randomBytes(32).toString('hex') },
    tokenDigest: sha256TokenDigest, monotonic: { bootId: 'boot-1', monoMs: () => 0 },
    browserPolicy: () => ({ mode: 'on', sites: [{ host: DOMAIN, level: 'write', assetHosts: [] }] }),
    aiStops: () => ({ all: false, tools: [] }),
    devices: { check: (_m, key) => (key === undefined ? refuse('forbidden', 'no PC', { code: 'BROWSER_DEVICE_NOT_REGISTERED' }) : { ok: true, value: { deviceId: `bd_${key}` } }) },
    siteGrants: { allows: (_m, host, effect) => host === DOMAIN && (effect === 'read' || level === 'write') },
    skills: { sendMarked: () => false, resolve: async () => no(), readsSkill: async () => false, approvedFrames: async () => no(), stillApproved: () => false, runCardShown: () => {}, stepsSeal: async () => null } as never,
    drafts: {
      forRun: () => {
        const parsed = parseBrowserSkillDeclaration(`domain: ${DOMAIN}\nwrites:\n  - { method: POST, path: /api/drafted, max: 1 }\n`)
        if (!parsed.ok) throw new Error('declaration')
        return { ok: true, value: { id: DRAFT.id, version: DRAFT.version, declaration: parsed.declaration, steps: '# 手順', fieldsUnknown: [false] } }
      },
      personSendsIn: () => [], stoppedIn: () => [null],
    } as never,
  })
})

const rows = () => conn.prepare('SELECT idx, path, max, used, confirm FROM browser_frames ORDER BY idx').all()
const add = (runId: string, body: unknown = SEND, m: Member = alice, key: string | undefined = PC) => frames.frameAdd(m, runId, body, key)
async function open(body: Record<string, unknown> = { plan: { domain: DOMAIN, writes: [CHECK] } }, promised = true): Promise<string> {
  const run = value(await frames.start(alice, body, PC))
  if (promised) value(frames.promise(alice, run.runId, { values: [{ digest: D('大阪'), source: 'person' }], binds: [], decisions: [] }, PC))
  value(await frames.approve(alice, run.runId, { planHash: run.planHash, approvalToken: run.approvalToken }, PC))
  return run.runId
}
const permit = (runId: string, frame: number, request: { method: string; path: string }, press?: { seq: number; fingerprint: string }) => frames.permit(alice, runId, {
  frame, request: { method: request.method, path: request.path, fields: {} }, check: { fields: { to: D('大阪') }, segments: request.path.split('/').slice(1).map(() => null) }, ...(press ? { press } : {}),
}, PC)
async function pressed(runId: string, frame: number) {
  const reg = value(await frames.registerPress(alice, runId, { frame, fingerprint: FP }, PC))
  value(await frames.press(alice, runId, String(reg.press), { pressToken: reg.pressToken, fingerprint: FP }, PC))
  return { seq: reg.press, fingerprint: FP }
}

describe('a target added to a one-off plan under way', () => {
  it('lets nothing go by itself: only the person\'s press of that very write, and once', async () => {
    const id = await open()
    const run = value(add(id))
    expect(run.frames.map(f => [f.path, f.max, f.confirm, f.showAll])).toEqual([[CHECK.path, 1, undefined, undefined], [SEND.path, 1, 'person', true]])
    expect(code(await permit(id, 2, SEND) as never)).toBe('BROWSER_PRESS_REQUIRED')
    const press = await pressed(id, 2)
    expect(code(await permit(id, 2, SEND, { ...press, fingerprint: sha('another body') }) as never)).not.toBe('ok')
    const p = value(await permit(id, 2, SEND, press))
    value(frames.report(alice, id, { write: p.write, result: 'done' }, PC))
    expect(code(await permit(id, 2, SEND, press) as never)).toBe('BROWSER_FRAME_USED_UP')
    // Sent once: the same target is not added again, so the run cannot send it a second time.
    expect(code(add(id) as never)).toBe('BROWSER_FRAME_THERE')
    expect(rows()).toHaveLength(2)
  })

  it('leaves the plan\'s own targets as approved, and one of them, used up or not, is not added', async () => {
    const id = await open()
    expect(code(add(id, { method: 'POST', path: CHECK.path }) as never)).toBe('BROWSER_FRAME_THERE')
    const p = value(await permit(id, 1, CHECK))
    value(frames.report(alice, id, { write: p.write, result: 'done' }, PC))
    expect(code(add(id, { method: 'POST', path: CHECK.path }) as never)).toBe('BROWSER_FRAME_THERE')
    // Another method, or another `_method`, acts on the site as another write.
    expect(add(id, { method: 'PUT', path: CHECK.path }).ok).toBe(true)
    expect(add(id, { method: 'POST', path: CHECK.path, fields: { _method: 'DELETE' } }).ok).toBe(true)
  })

  it('asked again after a lost answer: the same one', async () => {
    const id = await open()
    expect(value(add(id)).frames).toEqual(value(add(id)).frames)
    expect(rows()).toHaveLength(2)
  })

  it('takes only a literal path of the site: no pattern, no query, no other field, nothing more', async () => {
    const id = await open()
    for (const body of [
      { ...SEND, path: '/api/{x}/submit' }, { ...SEND, path: '/api/orders/{n}' }, { ...SEND, path: '/{x}' }, { ...SEND, path: '/api/submit?force=1' }, { ...SEND, path: 'https://elsewhere.test/a' },
      { ...SEND, path: '/api/{made:1}' }, { ...SEND, method: 'GET' }, { ...SEND, max: 5 }, { ...SEND, confirm: 'none' }, { ...SEND, fields: { total: '1' } }, { method: 'POST' }, null,
    ]) expect(add(id, body).ok, JSON.stringify(body)).toBe(false)
    expect(rows()).toHaveLength(1)
  })

  it('only its own member, from its PC, once the plan was approved and until the run ends', async () => {
    const waiting = value(await frames.start(alice, { plan: { domain: DOMAIN, writes: [CHECK] } }, PC))
    expect(code(add(waiting.runId) as never)).toBe('BROWSER_RUN_NOT_APPROVED')
    value(frames.end(alice, waiting.runId))
    const id = await open()
    expect(code(add(id, SEND, bob) as never)).toBe('BROWSER_FRAME_RUN_NOT_FOUND')
    value(frames.end(alice, id))
    expect(code(add(id) as never)).toBe('BROWSER_RUN_ENDED')
    const other = await open()
    expect(add(other, SEND, alice, 'pc-2').ok).toBe(false)
    expect(value(frames.get(alice, other)).state).toBe('ended')
  })

  it('the person lowered to 見るだけ meanwhile: refused, and the run ends', async () => {
    const id = await open()
    level = 'read'
    expect(add(id).ok).toBe(false)
    expect(value(frames.get(alice, id)).state).toBe('ended')
  })

  it('a draft\'s run keeps the targets it was made with, and a run without its promise takes none', async () => {
    const drafted = await open({ draft: DRAFT })
    expect(code(add(drafted) as never)).toBe('BROWSER_FRAME_PLAN_ONLY')
    value(frames.end(alice, drafted))
    const id = await open(undefined, false)
    expect(code(add(id) as never)).toBe('BROWSER_PROMISE_MISSING')
    expect(code(await permit(id, 1, CHECK) as never)).toBe('ok')
  })

  it('no more targets than a plan may hold', async () => {
    const id = await open()
    for (let i = 2; i <= 16; i++) expect(add(id, { ...SEND, path: `/api/part-${i}` }).ok).toBe(true)
    expect(code(add(id, { ...SEND, path: '/api/one-more' }) as never)).toBe('BROWSER_FRAMES_FULL')
  })
})
