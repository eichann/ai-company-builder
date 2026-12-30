/**
 * A run that carries files with no company Skill (design 「ブラウザの添付」 12-30; services/browser-frames.ts `attach`), against
 * a real database. The site is fictional. Each guard fails its test when removed:
 * - every write of such a run goes only with the person's press of that very write, a target added later too;
 * - a file goes in any field of it, and in no field of a run not started for files;
 * - it is said at the start only, for a one-off plan or a draft (never a Skill, a test or a step's work), by an app that
 *   shows every field.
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

const T0 = Date.parse('2026-12-30T00:00:00.000Z')
const DOMAIN = 'shop.example.test'
const PC = 'pc-1'
const alice: Member = { companyId: 'co-1', userId: 'u-alice', role: 'member' }
const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex')
const D = (v: string) => `hmac:${sha(`key\0${v}`)}`
const FP = sha('held')
const FILE = `sha256:${sha('file')}`
const DRAFT = { id: `bd_${'0'.repeat(32)}`, version: `sha256:${'1'.repeat(64)}` }
const UPLOAD = { method: 'POST', path: '/api/upload', max: 1 }
const LATER = { method: 'POST', path: '/api/v2/submit' }

let conn: Database.Database
let frames: BrowserFrameService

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
  frames = createBrowserFrameService({
    companyData: sqliteCompanyData(conn), transactions: sqliteTransactions(conn),
    clock: { now: () => at, nowMs: () => T0 }, ids: { newId: () => randomBytes(8).toString('hex'), newToken: () => randomBytes(32).toString('hex') },
    tokenDigest: sha256TokenDigest, monotonic: { bootId: 'boot-1', monoMs: () => 0 },
    browserPolicy: () => ({ mode: 'on', sites: [{ host: DOMAIN, level: 'write', assetHosts: [] }] }),
    aiStops: () => ({ all: false, tools: [] }),
    devices: { check: (_m, key) => (key === undefined ? refuse('forbidden', 'no PC', { code: 'BROWSER_DEVICE_NOT_REGISTERED' }) : { ok: true, value: { deviceId: `bd_${key}` } }) },
    siteGrants: { allows: () => true },
    skills: { sendMarked: () => true, resolve: async () => no(), readsSkill: async () => false, approvedFrames: async () => no(), stillApproved: () => false, runCardShown: () => {}, stepsSeal: async () => null } as never,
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

const PLAN = { plan: { domain: DOMAIN, writes: [UPLOAD] }, press: 2 }
const ATTACH = { ...PLAN, attach: 1 }
const start = (body: Record<string, unknown>) => frames.start(alice, body, PC)
async function open(body: Record<string, unknown>): Promise<string> {
  const run = value(await start(body))
  value(frames.promise(alice, run.runId, { values: [{ digest: D('大阪'), source: 'person' }], binds: [], decisions: [] }, PC))
  value(await frames.approve(alice, run.runId, { planHash: run.planHash, approvalToken: run.approvalToken }, PC))
  return run.runId
}
const permit = (runId: string, frame: number, path: string, press?: { seq: number; fingerprint: string }, files?: Record<string, string>) => frames.permit(alice, runId, {
  frame, request: { method: 'POST', path, fields: {} }, check: { fields: {}, segments: path.split('/').slice(1).map(() => null) }, ...(press ? { press } : {}), ...(files ? { files } : {}),
}, PC)
async function pressed(runId: string, frame: number) {
  const reg = value(await frames.registerPress(alice, runId, { frame, fingerprint: FP }, PC))
  value(await frames.press(alice, runId, String(reg.press), { pressToken: reg.pressToken, fingerprint: FP }, PC))
  return { seq: reg.press, fingerprint: FP }
}
const shapeOf = async (runId: string) => value(frames.get(alice, runId)).frames.map(f => [f.path, f.confirm, f.showAll, f.anyFile])

describe('a run that carries files with no company Skill', () => {
  it('sends each write only with the person\'s own press, and takes a file in whatever field the page names', async () => {
    const id = await open(ATTACH)
    expect(await shapeOf(id)).toEqual([[UPLOAD.path, 'person', true, true]])
    expect(code(await permit(id, 1, UPLOAD.path, undefined, { page_named_it: FILE }) as never)).toBe('BROWSER_PRESS_REQUIRED')
    const press = await pressed(id, 1)
    expect(code(await permit(id, 1, UPLOAD.path, press, { page_named_it: FILE }) as never)).toBe('ok')
  })

  it('a run not started for files takes none', async () => {
    const id = await open(PLAN)
    expect(await shapeOf(id)).toEqual([[UPLOAD.path, undefined, undefined, undefined]])
    expect(code(await permit(id, 1, UPLOAD.path, undefined, { doc: FILE }) as never)).toBe('BROWSER_FRAME_FILE_NOT_DECLARED')
  })

  it('a target added later takes files only in a run that was started for them', async () => {
    const id = await open(ATTACH)
    value(frames.frameAdd(alice, id, LATER, PC))
    expect((await shapeOf(id))[1]).toEqual([LATER.path, 'person', true, true])
    value(frames.end(alice, id, {}))
    const plain = await open(PLAN)
    value(frames.frameAdd(alice, plain, LATER, PC))
    expect((await shapeOf(plain))[1]).toEqual([LATER.path, 'person', true, undefined])
    // Nothing in the added target's own request can ask for it.
    expect(code(frames.frameAdd(alice, plain, { ...LATER, path: '/api/other', attach: 1 }, PC) as never)).toBe('BROWSER_FRAME_BAD_REQUEST')
  })

  it('a draft\'s run may carry files too, each write pressed', async () => {
    const id = await open({ draft: DRAFT, press: 2, attach: 1 })
    expect(await shapeOf(id)).toEqual([['/api/drafted', 'person', true, true]])
  })

  it('is said at the start only: never for a Skill, a test or a step\'s work, and only by an app that shows every field', async () => {
    for (const body of [
      { skill: 'sales/.claude/skills/send', press: 2, attach: 1 },
      { ...ATTACH, forStep: { record: 'deal-abc123' } },
      { ...ATTACH, attach: true },
    ]) expect(code(await start(body) as never)).toBe('BROWSER_FRAME_BAD_REQUEST')
    // A test is a Skill's alone, so there is none with files.
    expect(code(await start({ ...ATTACH, trial: 1 }) as never)).toBe('BROWSER_FRAME_BAD_PLAN')
    expect(code(await start({ plan: PLAN.plan, press: 1, attach: 1 }) as never)).toBe('BROWSER_SKILL_PERSON_PRESS_WHOLE')
    expect(code(await start({ plan: PLAN.plan, attach: 1 }) as never)).toBe('BROWSER_SKILL_PERSON_PRESS_WHOLE')
  })

  it('the plan the person approves is another one with files than without', async () => {
    const plain = value(await start(PLAN)).planHash
    expect(value(await start(ATTACH)).planHash).not.toBe(plain)
  })
})
