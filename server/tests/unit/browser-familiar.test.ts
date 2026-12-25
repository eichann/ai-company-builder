// Browser sends that may leave without the press (services/browser-familiar.ts, db/schema/browser-familiar.ts) against a real
// database, on two unlike sends of fictional sites: lending a notebook PC, booking a meeting room. The one rule itself:
// browser-familiar-rules.test.ts.
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { createBrowserFamiliarService, type FamiliarSend } from '../../src/services/browser-familiar'
import type { BrowserSkillApproved } from '../../src/services/browser-skills'
import type { Member } from '../../src/services/access'
import { BROWSER_FAMILIAR_PER_DAY } from '../../../shared/core/browser-familiar'
import { ok, refuse } from '../../src/services/outcome'
import type { BrowserSkillWrite } from '../../../shared/core/browser-skill'

const CO = 'co-1'
const admin: Member = { companyId: CO, userId: 'u-admin', role: 'admin' }
const ogawa: Member = { companyId: CO, userId: 'u-ogawa', role: 'member' }
const other: Member = { companyId: CO, userId: 'u-other', role: 'member' }
const DAY = 86_400_000
const START = Date.parse('2027-01-04T01:00:00.000Z')
const H = (c: string) => `hmac:${c.repeat(64)}`

const LOAN: BrowserSkillWrite = { method: 'POST', path: '/loans', query: null, max: 1, fields: {}, body: ['model', 'from', 'until'], bind: { from: '借りる日', until: '返す日' }, show: { model: '機種' }, confirm: 'person' }
const ROOM: BrowserSkillWrite = { method: 'PUT', path: '/rooms/{n}/slots', query: null, max: 3, fields: {}, body: ['slot'], bind: { slot: '時間' }, confirm: 'person' }
const PAID: BrowserSkillWrite = { ...ROOM, path: '/orders', money: ['slot'] }

/** The two subjects: a Skill of one send, and the second send of another Skill. */
const SUBJECTS = {
  loan: { skill: '.claude/skills/loan', approval: 1, frame: 1, writes: [LOAN], changing: ['from', 'until'] },
  room: { skill: '.claude/skills/room', approval: 2, frame: 2, writes: [PAID, ROOM], changing: ['slot'] },
}
type Subject = typeof SUBJECTS.loan | typeof SUBJECTS.room

let conn: Database.Database
let now: number
let runs: number
let inForce: Set<number>
let ids: number
const iso = () => new Date(now).toISOString()

function service() {
  const skillOf = (path: string) => Object.values(SUBJECTS).find(s => s.skill === path)
  return createBrowserFamiliarService({
    companyData: sqliteCompanyData(conn), transactions: sqliteTransactions(conn),
    clock: { now: iso, nowMs: () => now }, ids: { newId: () => `p-${++ids}`, newToken: () => 'token' },
    skills: {
      approvedFrames: async (_m, path) => {
        const s = skillOf(path)
        return s ? ok({ skill: path, declarationHash: 'sha256:x', approval: s.approval, frames: { writes: s.writes } } as unknown as BrowserSkillApproved) : refuse('not-found', 'x')
      },
      stillApproved: (_m, _p, _h, approval) => inForce.has(approval),
    },
    devices: { check: (_m, key) => (key === undefined ? refuse('forbidden', 'x', { code: 'BROWSER_DEVICE_REQUIRED' }) : ok({ deviceId: key })) } as Parameters<typeof createBrowserFamiliarService>[0]['devices'],
  })
}

const keyOf = (s: Subject, over: Partial<FamiliarSend['key']> = {}) => ({ userId: ogawa.userId, deviceId: 'pc-1', approvalSeq: s.approval, frameIdx: s.frame, sameMark: H('a'), ...over })
const sendOf = (s: Subject, whole: string, askId = `ask-${whole}-0000`): FamiliarSend => ({
  runId: 'run-next', key: keyOf(s), wholeMark: H(whole), askId, sent: ['model', ...s.changing], told: { given: s.changing, askedAgoMs: 1000, touchedAgoMs: 1000, byItself: false },
})

/** One write as the frames' permit leaves it, with its shape kept by `record`; then what became of it. */
function send(s: Subject, how: Parameters<ReturnType<typeof service>['record']>[3], over: { request?: string; whole?: string; ends?: string; key?: Partial<FamiliarSend['key']> } = {}): string {
  const run = `run-${++runs}`
  const key = keyOf(s, over.key)
  conn.prepare(`INSERT INTO browser_frame_runs (company_id, id, user_id, host, device_id, source, skill, declaration_hash, files, approval_seq, plan_hash, state, approval, approved_at, created_at, expires_at)
    VALUES (?, ?, ?, 'desk.example.test', 'pc-1', 'skill', ?, 'sha256:x', 'git:1', ?, 'sha256:p', 'open', 'pre_approved', ?, ?, ?)`).run(CO, run, ogawa.userId, s.skill, s.approval, iso(), iso(), iso())
  conn.prepare(`INSERT INTO browser_frames (company_id, run_id, idx, method, path, fields, max) VALUES (?, ?, ?, 'POST', '/x', '{}', 1)`).run(CO, run, s.frame)
  conn.prepare(`INSERT INTO browser_frame_writes (company_id, run_id, seq, frame_idx, state, permitted_at) VALUES (?, ?, 1, ?, 'permitted', ?)`).run(CO, run, s.frame, iso())
  // A page of an application goes on the application's press: its card has none of its own.
  if ((how === 'pressed' || how === 'together') && !over.request) {
    conn.prepare(`INSERT INTO browser_frame_presses (company_id, run_id, seq, frame_idx, fingerprint, press_token_hash, state, registered_at, expires_at, registered_mono_ms, registered_boot)
      VALUES (?, ?, 1, ?, ?, 't', 'waiting', ?, ?, 1, 'b')`).run(CO, run, s.frame, 'f'.repeat(64), iso(), iso())
    conn.prepare("UPDATE browser_frame_presses SET state = 'pressed', pressed_by = ?, pressed_at = ? WHERE run_id = ?").run(ogawa.userId, iso(), run)
    conn.prepare("UPDATE browser_frame_presses SET state = 'used', used_write = 1 WHERE run_id = ?").run(run)
  }
  if (over.request) conn.prepare('INSERT INTO browser_request_writes (company_id, run_id, seq, request_id, page) VALUES (?, ?, 1, ?, 1)').run(CO, run, over.request)
  try { service().record(CO, { runId: run, seq: 1 }, { key, wholeMark: H(over.whole ?? '0') }, how) }
  finally {
    conn.prepare('UPDATE browser_frame_writes SET state = ?, settled_at = ? WHERE run_id = ?').run(over.ends ?? 'done', iso(), run)
    conn.prepare("UPDATE browser_frame_runs SET state = 'ended', ended_at = ? WHERE id = ?").run(iso(), run)
  }
  return run
}

/** An application pressed: those of one `batch` were pressed together. */
function batch(id: string, batch: string | null, token: string): void {
  conn.prepare(`INSERT INTO browser_requests (company_id, id, user_id, origin, capability, item, host, pages, version, payload_digest, parts, state, page_states, created_at)
    VALUES (?, ?, ?, 'o', 'c', ?, 'desk.example.test', 1, 1, ?, ?, 'drafted', '["none"]', 'x')`).run(CO, id, ogawa.userId, id, H('1'), JSON.stringify([H('1')]))
  conn.prepare('UPDATE browser_requests SET press_token_hash = ? WHERE id = ?').run(token, id)
  if (batch !== null) conn.prepare("UPDATE browser_requests SET state = 'approved', pressed_version = 1, pressed_by = ?, pressed_at = 'x', pressed_mono_ms = 1, pressed_boot = 'b', press_batch = ? WHERE id = ?").run(ogawa.userId, batch, id)
}

const markBody = (s: Subject) => ({ skill: s.skill, approval: s.approval, frame: s.frame, changing: [...s.changing], undoWords: '予定の一覧から取り消し', inHouse: true, noMoney: true })
const mark = (s: Subject) => service().mark(admin, markBody(s))
/** Eight pressed one by one, every other day, then a week. The last one's run. */
function pressEight(s: Subject): string {
  let run = ''
  for (let i = 0; i < 8; i++) { run = send(s, 'pressed', { whole: String(i) }); now += 2 * DAY }
  now += 5 * DAY
  return run
}
async function allowed(s: Subject): Promise<string> {
  expect((await mark(s)).ok).toBe(true)
  const run = pressEight(s)
  expect(service().answer(ogawa, { run, write: 1, answer: 'free' }, 'pc-1')).toEqual({ ok: true, value: { free: true } })
  return run
}
const pressOf = (s: Subject, over: Partial<FamiliarSend> = {}) => service().press(CO, { ...sendOf(s, 'e'), ...over })
const live = () => { const r = service().permissions(ogawa); return r.ok ? r.value : [] }

beforeEach(() => {
  conn = new Database(':memory:')
  conn.pragma('foreign_keys = ON')
  initDatabase(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', 'x', 'x')
  now = START; runs = 0; ids = 0; inForce = new Set([1, 2])
})

describe.each(Object.entries(SUBJECTS))('%s', (_name, s) => {
  it('marked, pressed eight times, let: the next one leaves without a press, once per request, and never the same again', async () => {
    await allowed(s)
    const may = pressOf(s)
    expect(may).toEqual({ free: live()[0].id })
    send(s, { free: live()[0].id, askId: 'ask-one-0000' }, { whole: 'e' })
    expect(pressOf(s)).toEqual({ press: 'sent-before' })
    expect(pressOf(s, { wholeMark: H('f'), askId: 'ask-one-0000' })).toEqual({ press: 'request-used' })
    expect(pressOf(s, { wholeMark: H('f'), askId: 'ask-two-0000' })).toHaveProperty('free')
  })

  it('another value of a field that may not change, another person and another PC are pressed', async () => {
    await allowed(s)
    for (const over of [{ sameMark: H('b') }, { userId: other.userId }, { deviceId: 'pc-2' }]) {
      expect(pressOf(s, { key: keyOf(s, over) })).toEqual({ press: 'no-permission' })
    }
  })

  it('refused, not known to have arrived, or said to be wrong or to differ: pressed again, for good, and counted from nothing', async () => {
    for (const how of ['refused', 'unknown', 'wrong', 'differs'] as const) {
      if (how === 'refused') await allowed(s)
      else expect(service().answer(ogawa, { run: pressEight(s), write: 1, answer: 'free' }, 'pc-1').ok, how).toBe(true)
      const run = send(s, { free: live()[0].id, askId: `ask-${how}-0000` }, { whole: 'e', ends: how === 'wrong' || how === 'differs' ? 'done' : how })
      if (how === 'wrong' || how === 'differs') expect(service().wrong(ogawa, { run, write: 1, said: how }).ok).toBe(true)
      expect(live(), how).toEqual([])
      expect(pressOf(s, { wholeMark: H('f') }), how).toEqual({ press: 'no-permission' })
      if (how === 'unknown') {
        conn.prepare("UPDATE browser_frame_writes SET state = 'done' WHERE run_id = ?").run(run)
        expect(live()).toEqual([])
      }
      expect(service().ask(ogawa, run, 1)).toEqual({ ok: true, value: { ask: false, count: 0, again: false } })
      now += DAY
    }
  })

  it('a send the person did press that goes wrong ends it too', async () => {
    await allowed(s)
    send(s, 'pressed', { whole: 'f', ends: 'refused' })
    expect(live()).toEqual([])
  })

  it('one the person pressed and says was wrong ends it too, once, and only their own', async () => {
    const pressed = await allowed(s)
    expect(service().wrong(other, { run: pressed, write: 1, said: 'wrong' }).ok).toBe(false)
    expect(live()).toHaveLength(1)
    expect(service().wrong(ogawa, { run: pressed, write: 1, said: 'wrong' }).ok).toBe(true)
    expect(live()).toEqual([])
    now += 60 * DAY
    expect(service().ask(ogawa, pressed, 1)).toMatchObject({ value: { ask: false, count: 0 } })
    expect(service().wrong(ogawa, { run: pressed, write: 1, said: 'differs' }).ok).toBe(true)
    expect(conn.prepare('SELECT said FROM browser_send_wrongs').all()).toEqual([{ said: 'wrong' }])
  })

  it('a send from before the mark can be said to be wrong too, by whose it is alone', async () => {
    const run = send(s, 'pressed')
    expect(conn.prepare('SELECT 1 FROM browser_send_shapes').all()).toEqual([])
    expect(service().wrong(other, { run, write: 1, said: 'differs' }).ok).toBe(false)
    expect(service().wrong(ogawa, { run, write: 2, said: 'differs' }).ok).toBe(false)
    expect(service().wrong(ogawa, { run, write: 1, said: 'differs' })).toEqual({ ok: true, value: { said: true } })
    expect(() => conn.prepare("INSERT INTO browser_send_wrongs VALUES (?, ?, 2, 'wrong', ?, 'x')").run(CO, run, ogawa.userId)).toThrow(/whose it is/)
    const again = send(s, 'pressed')
    expect(() => conn.prepare("INSERT INTO browser_send_wrongs VALUES (?, ?, 1, 'wrong', ?, 'x')").run(CO, again, other.userId)).toThrow(/whose it is/)
  })

  it('said to be wrong before any yes: the eight no longer count', async () => {
    await mark(s)
    const run = pressEight(s)
    expect(service().wrong(ogawa, { run, write: 1, said: 'wrong' }).ok).toBe(true)
    expect(service().answer(ogawa, { run, write: 1, answer: 'free' }, 'pc-1')).toMatchObject({ ok: false, body: { code: 'BROWSER_FREE_SEND_NOT_YET' } })
  })

  it('not used for ninety days: pressed, asked whether it still stands, and in force again only with a yes', async () => {
    await allowed(s)
    now += 80 * DAY
    send(s, { free: live()[0].id, askId: 'ask-one-0000' }, { whole: 'c' })
    now += 89 * DAY
    expect(pressOf(s)).toHaveProperty('free')
    now += DAY
    expect(pressOf(s)).toEqual({ press: 'unused' })
    expect(live()).toMatchObject([{ unused: true }])
    const run = send(s, 'pressed', { whole: 'd' })
    expect(service().ask(ogawa, run, 1)).toMatchObject({ value: { ask: true, again: true } })
    expect(service().answer(ogawa, { run, write: 1, answer: 'free' }, 'pc-1').ok).toBe(true)
    expect(pressOf(s)).toHaveProperty('free')
    expect(live()).toHaveLength(1)
  })

  it('asked again after ninety days, 今のままにする keeps what was counted, as the first time', async () => {
    const run = await allowed(s)
    now += 90 * DAY
    expect(service().answer(ogawa, { run, write: 1, answer: 'press' })).toEqual({ ok: true, value: { free: false } })
    expect(live()).toEqual([])
    now += 29 * DAY
    expect(service().ask(ogawa, run, 1)).toMatchObject({ value: { ask: false, count: 8 } })
    now += DAY
    expect(service().ask(ogawa, run, 1)).toMatchObject({ value: { ask: true, count: 8, again: false } })
  })

  it('no more than the day allows leave without a press; a day later they may again', async () => {
    await allowed(s)
    const free = live()[0].id
    for (let i = 0; i < BROWSER_FAMILIAR_PER_DAY; i++) {
      expect(pressOf(s), String(i)).toHaveProperty('free')
      send(s, { free, askId: `ask-many-${i}` }, { whole: 'c' })
    }
    expect(pressOf(s)).toEqual({ press: 'day-full' })
    now += DAY
    expect(pressOf(s)).toHaveProperty('free')
  })

  it('the mark taken off: everyone presses, and what was let is not in force under a new one', async () => {
    await allowed(s)
    expect(service().endMark(admin, { approval: s.approval, frame: s.frame }).ok).toBe(true)
    expect(pressOf(s)).toEqual({ press: 'no-mark' })
    now += 1000
    expect((await mark(s)).ok).toBe(true)
    expect(pressOf(s)).toEqual({ press: 'no-permission' })
  })
})

describe('the mark', () => {
  const s = SUBJECTS.room
  it('is an owner\'s or admin\'s, on the approval they saw, once, with their word that it stays in the company', async () => {
    expect(await service().mark(ogawa, markBody(s))).toMatchObject({ ok: false, body: { code: 'BROWSER_FREE_SEND_FORBIDDEN' } })
    expect(service().endMark(ogawa, { approval: 2, frame: 2 })).toMatchObject({ ok: false, body: { code: 'BROWSER_FREE_SEND_FORBIDDEN' } })
    for (const over of [{ inHouse: false }, { inHouse: undefined }, { noMoney: undefined }, { undoWords: '' }, { undoWords: 'a\nb' }, { extra: 1 }]) {
      expect(await service().mark(admin, { ...markBody(s), ...over }), JSON.stringify(over)).toMatchObject({ ok: false, body: { code: 'BROWSER_FREE_SEND_BAD_REQUEST' } })
    }
    expect(await service().mark(admin, { ...markBody(s), approval: 9 })).toMatchObject({ ok: false, body: { code: 'BROWSER_FREE_SEND_APPROVAL_CHANGED' } })
    expect((await mark(s)).ok).toBe(true)
    expect(await mark(s)).toMatchObject({ ok: false, body: { code: 'BROWSER_FREE_SEND_MARKED' } })
    expect(await service().marks(admin, s.skill)).toMatchObject({ ok: true, value: [{ frame: 2, changing: ['slot'] }] })
  })
  it('is never put on a send with money, nor on an approval taken back while the Skill was read', async () => {
    expect(await service().mark(admin, { ...markBody(s), frame: 1 })).toMatchObject({ ok: false, body: { code: 'BROWSER_FREE_SEND_NOT_MARKABLE', reason: 'money', field: 'slot' } })
    inForce.delete(2)
    expect(await mark(s)).toMatchObject({ ok: false, body: { code: 'BROWSER_FREE_SEND_APPROVAL_CHANGED' } })
  })
})

describe('the person\'s answer', () => {
  const s = SUBJECTS.loan
  it('is taken only when it is time to ask, and only about their own send', async () => {
    await mark(s)
    const first = send(s, 'pressed')
    expect(service().answer(ogawa, { run: first, write: 1, answer: 'free' }, 'pc-1')).toMatchObject({ ok: false, body: { code: 'BROWSER_FREE_SEND_NOT_YET' } })
    now += DAY
    const run = pressEight(s)
    expect(service().ask(other, run, 1).ok).toBe(false)
    expect(service().answer(other, { run, write: 1, answer: 'free' }, 'pc-1').ok).toBe(false)
    expect(service().ask(ogawa, run, 1)).toMatchObject({ value: { ask: true } })
  })
  it('a yes needs the key of the very PC that sent; a no does not', async () => {
    await mark(s)
    const run = pressEight(s)
    expect(service().answer(ogawa, { run, write: 1, answer: 'free' })).toMatchObject({ ok: false, body: { code: 'BROWSER_DEVICE_REQUIRED' } })
    expect(service().answer(ogawa, { run, write: 1, answer: 'free' }, 'pc-2')).toMatchObject({ ok: false, body: { code: 'BROWSER_DEVICE_ELSEWHERE' } })
    expect(live()).toEqual([])
    expect(service().answer(ogawa, { run, write: 1, answer: 'press' }).ok).toBe(true)
  })
  it('今のままにする: not asked for thirty days, then asked again with what was counted', async () => {
    await mark(s)
    const run = pressEight(s)
    expect(service().answer(ogawa, { run, write: 1, answer: 'press' })).toEqual({ ok: true, value: { free: false } })
    expect(live()).toEqual([])
    now += 29 * DAY
    expect(service().ask(ogawa, run, 1)).toMatchObject({ value: { ask: false, count: 8 } })
    now += DAY
    expect(service().ask(ogawa, run, 1)).toMatchObject({ value: { ask: true, count: 8 } })
  })
  it('is taken back by the person alone', async () => {
    await allowed(s)
    const [p] = live()
    expect(service().endPermission(other, { id: p.id }).ok).toBe(false)
    expect(service().endPermission(ogawa, { id: p.id }).ok).toBe(true)
    expect(pressOf(s)).toEqual({ press: 'no-permission' })
  })
})

describe('the tables, whatever the code does', () => {
  const s = SUBJECTS.loan
  it('no send without a press is kept but under a permission in force for that very shape, once per request', async () => {
    await allowed(s)
    const free = live()[0].id
    expect(() => send(s, { free: 'p-none', askId: 'ask-x-0000' })).toThrow(/beside its permitted write/)
    expect(() => send(s, { free, askId: 'ask-x-0000' }, { key: { sameMark: H('b') } })).toThrow(/beside its permitted write/)
    expect(() => send(s, { free, askId: 'ask-x-0000' }, { key: { userId: other.userId } })).toThrow(/beside its permitted write/)
    send(s, { free, askId: 'ask-x-0000' }, { whole: 'c' })
    expect(() => send(s, { free, askId: 'ask-x-0000' }, { whole: 'd' })).toThrow(/UNIQUE/)
    service().endPermission(ogawa, { id: free })
    expect(() => send(s, { free, askId: 'ask-y-0000' })).toThrow(/beside its permitted write/)
  })
  it('a shape is its run\'s own person\'s, PC\'s and approval\'s, and pressed only when they pressed', async () => {
    await mark(s)
    for (const key of [{ userId: other.userId }, { deviceId: 'pc-2' }]) expect(() => send(s, 'pressed', { key })).toThrow(/beside its permitted write/)
    const run = send(s, 'pressed')
    expect(() => service().record(CO, { runId: run, seq: 1 }, { key: keyOf(s), wholeMark: H('9') }, 'pressed')).toThrow(/beside its permitted write/)
  })
  it('the table itself tells a press from none, whatever the caller says', async () => {
    await allowed(s)
    const shape = conn.prepare("SELECT * FROM browser_send_shapes WHERE how = 'pressed' LIMIT 1").get() as Record<string, unknown>
    const insert = (over: Record<string, unknown>) => () => {
      const row = { ...shape, ...over }
      conn.prepare(`INSERT INTO browser_send_shapes (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
    }
    const run = shape.run_id as string
    const write = (seq: number) => conn.prepare("INSERT INTO browser_frame_writes (company_id, run_id, seq, frame_idx, state, permitted_at) VALUES (?, ?, ?, ?, 'permitted', ?)").run(CO, run, seq, s.frame, iso())
    write(2)
    expect(insert({ seq: 2, how: 'pressed' })).toThrow(/beside its permitted write/)
    expect(insert({ seq: 2, how: 'free', permission_id: live()[0].id, ask_id: 'ask-z-0000' })).not.toThrow()
    conn.prepare("UPDATE browser_frame_writes SET state = 'done' WHERE run_id = ? AND seq = 2").run(run)
    write(3)
    conn.prepare(`INSERT INTO browser_frame_presses (company_id, run_id, seq, frame_idx, fingerprint, press_token_hash, state, registered_at, expires_at, registered_mono_ms, registered_boot)
      VALUES (?, ?, 3, ?, ?, 't', 'waiting', ?, ?, 1, 'b')`).run(CO, run, s.frame, 'f'.repeat(64), iso(), iso())
    conn.prepare("UPDATE browser_frame_presses SET state = 'pressed', pressed_by = ?, pressed_at = ? WHERE run_id = ? AND seq = 3").run(ogawa.userId, iso(), run)
    conn.prepare("UPDATE browser_frame_presses SET state = 'used', used_write = 3 WHERE run_id = ? AND seq = 3").run(run)
    expect(insert({ seq: 3, how: 'free', permission_id: live()[0].id, ask_id: 'ask-w-0000' })).toThrow(/beside its permitted write/)
  })
  it('one run lets one leave without a press', async () => {
    await allowed(s)
    const free = live()[0].id
    const run = send(s, { free, askId: 'ask-x-0000' }, { whole: 'c' })
    expect(pressOf(s, { runId: run })).toEqual({ press: 'request-used' })
    conn.prepare("INSERT INTO browser_frame_writes (company_id, run_id, seq, frame_idx, state, permitted_at) VALUES (?, ?, 2, ?, 'permitted', ?)").run(CO, run, s.frame, iso())
    expect(() => service().record(CO, { runId: run, seq: 2 }, { key: keyOf(s), wholeMark: H('d') }, { free, askId: 'ask-y-0000' })).toThrow(/UNIQUE/)
  })
  it('a press that covered several is never kept as pressed one by one', async () => {
    await mark(s)
    batch('alone', 'b-1', 't-1'); batch('lone', 'b-4', 't-4'); batch('one', 'b-2', 't-2'); batch('two', 'b-2', 't-2'); batch('listed', 'b-3', 't-3')
    conn.prepare("INSERT INTO browser_request_cards (company_id, token_hash, user_id, registered_mono_ms, registered_boot, created_at, list_approval_seq) VALUES (?, 't-3', ?, 1, 'b', 'x', 1)").run(CO, ogawa.userId)
    const of = (id: string, how: 'pressed' | 'together', whole = '0') => () => send(s, how, { request: id, whole })
    expect(of('two', 'pressed')).toThrow(/beside its permitted write/)
    expect(of('listed', 'pressed')).toThrow(/beside its permitted write/)
    expect(of('lone', 'together')).toThrow(/beside its permitted write/)
    expect(of('alone', 'pressed')).not.toThrow()
    batch('unpressed', null, 't-5')
    expect(of('unpressed', 'pressed')).toThrow(/beside its permitted write/)
    now += 30 * DAY
    const run = of('one', 'together', 'c')()
    now += 30 * DAY
    expect(service().ask(ogawa, run, 1)).toMatchObject({ value: { count: 1 } })
  })
  it('one of several under a press is not sent wholly the same again without one, and going badly it ends what was let', async () => {
    await allowed(s)
    batch('two', 'b-2', 't-2'); batch('one', 'b-2', 't-2')
    send(s, 'together', { request: 'two', whole: 'c' })
    expect(pressOf(s, { wholeMark: H('c') })).toEqual({ press: 'sent-before' })
    expect(live()).toHaveLength(1)
    send(s, 'together', { request: 'one', whole: 'd', ends: 'refused' })
    expect(live()).toEqual([])
  })
  it('nothing is rewritten: a mark and a permission are only ended, once; a shape never', async () => {
    await allowed(s)
    const sql = (text: string) => () => conn.prepare(text).run()
    expect(sql(`UPDATE browser_send_free_marks SET changing = '["model"]'`)).toThrow(/only ended/)
    expect(sql(`UPDATE browser_send_free_permissions SET same_mark = '${H('b')}'`)).toThrow(/only ended/)
    expect(sql(`UPDATE browser_send_shapes SET same_mark = '${H('b')}'`)).toThrow(/kept as recorded/)
    expect(sql('DELETE FROM browser_send_shapes')).toThrow(/kept as recorded/)
    expect(service().wrong(ogawa, { run: 'run-1', write: 1, said: 'wrong' }).ok).toBe(true)
    expect(sql("UPDATE browser_send_wrongs SET said = 'differs'")).toThrow(/kept as said/)
    expect(sql('DELETE FROM browser_send_wrongs')).toThrow(/kept as said/)
    service().endMark(admin, { approval: 1, frame: 1 })
    expect(sql('UPDATE browser_send_free_permissions SET ended_at = NULL, end_reason = NULL')).toThrow(/only ended/)
    expect(sql('UPDATE browser_send_free_marks SET ended_at = NULL, ended_by = NULL')).toThrow(/only ended/)
  })
  it('goes with its company', async () => {
    await allowed(s)
    conn.prepare('DELETE FROM companies WHERE id = ?').run(CO)
    for (const t of ['browser_send_free_marks', 'browser_send_free_permissions', 'browser_send_shapes', 'browser_send_wrongs']) expect(conn.prepare(`SELECT count(*) AS n FROM ${t}`).get(), t).toEqual({ n: 0 })
  })
})
