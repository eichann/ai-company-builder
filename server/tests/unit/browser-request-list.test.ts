// One press for the rest of a list (owner decision 2026-12-24, 案2; services/browser-requests.ts `listApproval`): the same
// input many times, each row its own Skill run and its own application. Two unlike, fictional subjects (equipment entered
// by a form post; a seat booked by a PUT on a numbered address) go through the same code by their declarations alone.
//
// Guards (each mutation-checked): only after two rows of the list were pressed one by one and done; only a Skill approved
// ahead and with no `confirm: person` write; 50 rows and 2 hours, for a list's press alone; only runs of that approval;
// two refusals in a row, or one row in doubt, stop the rest; a row is sent once.
import { beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { createHash, randomBytes } from 'crypto'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sha256TokenDigest } from '../../src/adapters/system'
import { createBrowserSkillService } from '../../src/services/browser-skills'
import { createBrowserFrameService } from '../../src/services/browser-frames'
import type { Member } from '../../src/services/access'
import type { Outcome, Refusal } from '../../src/services/outcome'

const MINUTE = 60_000
const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex')
const D = (v: string) => `hmac:${sha(v)}`
const value = <T>(r: Outcome<T>): T => { if (!r.ok) throw new Error(JSON.stringify((r as Refusal).body)); return r.value }
const code = (r: { ok: boolean; body?: { code?: unknown } }) => (r.ok ? 'ok' : r.body?.code)

interface Subject {
  name: string
  host: string
  writes: string
  /** Row n as the app holds it: the write, its bound fields and the values the person handed. */
  row: (n: number) => { method: string; path: string; bound: Record<string, string>; segments: Array<string | null>; values: string[] }
}
const EQUIPMENT: Subject = {
  name: 'equipment entered by a form', host: 'assets.example.test',
  writes: '  - { method: POST, path: /assets/new, max: 1, body: [title, serial], bind: { title: 品名, serial: 製造番号 } }\n',
  row: n => ({ method: 'POST', path: '/assets/new', bound: { title: `机 ${n}`, serial: `S-${n}` }, segments: [null, null], values: [`机 ${n}`, `S-${n}`] }),
}
const TRAINING: Subject = {
  name: 'a seat booked on a numbered address', host: 'training.example.test',
  writes: '  - { method: PUT, path: "/api/sessions/{n}/seat", max: 1, body: [attendee], bind: { attendee: 参加者 } }\n',
  row: n => ({ method: 'PUT', path: `/api/sessions/${100 + n}/seat`, bound: { attendee: `参加者 ${n}` }, segments: [null, null, D(String(100 + n)), null], values: [`参加者 ${n}`, String(100 + n)] }),
}
/** Two unlike subjects a person sends (`confirm: person`), one of them with an amount: only a mark lets a list's press stand for theirs. */
const EXPENSES: Subject = {
  name: 'expenses paid out by a form the person sends', host: 'keihi.example.test',
  writes: '  - { method: POST, path: /claims, max: 1, body: [who, yen], bind: { who: 受け取る人, yen: 金額 }, confirm: person, money: [yen] }\n',
  row: n => ({ method: 'POST', path: '/claims', bound: { who: `見本 ${n}`, yen: String(1000 * n) }, segments: [null], values: [`見本 ${n}`, String(1000 * n)] }),
}
const LOANS: Subject = {
  name: 'a loan extended on a numbered address the person sends', host: 'kashidashi.example.test',
  writes: '  - { method: PUT, path: "/loans/{n}/until", max: 1, body: [day], bind: { day: 返す日 }, confirm: person }\n',
  row: n => ({ method: 'PUT', path: `/loans/${300 + n}/until`, bound: { day: `2027-02-${String(n).padStart(2, '0')}` }, segments: [null, D(String(300 + n)), null], values: [`2027-02-${String(n).padStart(2, '0')}`, String(300 + n)] }),
}
const PERSON = '  - { method: POST, path: /contracts, max: 1, body: [title], bind: { title: 件名 }, confirm: person }\n'

const me: Member = { companyId: 'co-1', userId: 'u-1', role: 'owner' }
const other: Member = { companyId: 'co-1', userId: 'u-2', role: 'member' }
const PC = 'pc-1'
let now: number
let boot: string

async function world(subject: Subject, over: { writes?: string; mode?: 'per_run' | 'pre_approved' } = {}) {
  const conn = new Database(':memory:')
  initDatabase(conn)
  const at = () => new Date(now).toISOString()
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('co-1', 'co-1', 'co-1', me.userId, at(), at())
  conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-1', me.userId, 'co-1', 'owner', at(), at())
  const path = '.claude/skills/enter-rows'
  const declaration = `domain: ${subject.host}\nwrites:\n${over.writes ?? subject.writes}`
  const content = { path, declaration, files: `git:${sha(declaration).slice(0, 40)}` }
  const shared = {
    companyData: sqliteCompanyData(conn), clock: { now: at, nowMs: () => now },
    ids: { newId: () => randomBytes(8).toString('hex'), newToken: () => randomBytes(32).toString('hex') },
  }
  const skills = createBrowserSkillService({
    ...shared, memberships: sqliteMembershipRepository(conn), accounts: { byIds: list => new Map(list.map(id => [id, { name: id, email: `${id}@example.test` }])) },
    source: {
      list: async () => ({ paths: [path], complete: true }), withName: async () => ({ paths: [path], complete: true, unseen: false }), read: async () => content,
      pushed: async () => [], shelfLanded: async () => null, stepFiles: async () => [{ name: 'SKILL.md', text: 'v1' }],
    },
    registeredHosts: () => [subject.host], sha256: sha, readsPath: () => true,
  })
  const frames = createBrowserFrameService({
    ...shared, transactions: sqliteTransactions(conn), tokenDigest: sha256TokenDigest, monotonic: { get bootId() { return boot }, monoMs: () => now },
    browserPolicy: () => ({ mode: 'on', sites: [{ host: subject.host, level: 'write', assetHosts: [] }] }), aiStops: () => ({ all: false, tools: [] }),
    devices: { check: () => ({ ok: true, value: { deviceId: 'bd_1' } }) }, siteGrants: { allows: () => true }, skills,
  } as Parameters<typeof createBrowserFrameService>[0])
  const approve = async (mode: 'per_run' | 'pre_approved') => {
    const [item] = value(await skills.list(me)).items
    value(await skills.approve(me, { skill: path, declarationHash: item.declarationHash as string, files: item.files, mode }))
  }
  await approve(over.mode ?? 'pre_approved')

  const part = (n: number) => D(JSON.stringify(subject.row(n).bound))
  const draft = (n: number) => value(frames.requestDraft(me, { origin: 'list-1', capability: 'row', item: `row-${n}`, host: subject.host, pages: 1, payload: part(n), parts: [part(n)] }))
  const refs = (ns: number[]) => ns.map((n) => { const v = draft(n); return { id: v.id, version: v.version } })
  const register = (ns: number[], list = true) => frames.requestRegisterPress(me, { requests: refs(ns), ...(list ? { list: true } : {}) }, PC)
  const press = (ns: number[], list = true) => {
    const card = register(ns, list)
    return card.ok ? frames.requestPress(me, { pressToken: card.value.pressToken, requests: refs(ns) }, PC) : card
  }
  /** One row sent as the app sends it: its own run of the Skill, the promise of its values, admission, permit, report. */
  async function send(n: number, report: Record<string, unknown> | Array<Record<string, unknown>> = { result: 'done' }, held = n) {
    const run = value(await frames.start(me, { skill: path, press: 1 }, PC))
    try {
      if (run.needsApproval) value(await frames.approve(me, run.runId, { planHash: run.planHash, approvalToken: run.approvalToken }, PC))
      const { bound, values } = subject.row(n)
      value(frames.promise(me, run.runId, {
        values: values.map(v => ({ digest: D(v), source: 'person' })), binds: Object.entries(bound).map(([field, v]) => ({ frame: 1, field, digest: D(v) })), decisions: [],
      }, PC))
      const admitted = await frames.requestAdmit(me, run.runId, draft(n).id, PC)
      if (!admitted.ok) return code(admitted)
      const w = subject.row(held)
      const permit = await frames.permit(me, run.runId, {
        frame: 1, request: { method: w.method, path: w.path, fields: {} }, application: { id: draft(n).id, page: 1, part: part(held) },
        check: { fields: Object.fromEntries(Object.entries(w.bound).map(([k, v]) => [k, D(v)])), segments: w.segments },
      }, PC)
      if (!permit.ok) return code(permit)
      for (const said of [report].flat()) value(frames.report(me, run.runId, { write: permit.value.write, ...said }, PC))
      return 'sent'
    } finally {
      frames.end(me, run.runId, {})
      now += 1000
    }
  }
  /** Rows let in all at once by one run (each its own write of it), then sent in this order. */
  async function sendLetInTogether(rows: Array<{ n: number; report: Record<string, unknown> }>) {
    const run = value(await frames.start(me, { skill: path, press: 1 }, PC))
    const title = (n: number) => D(subject.row(n).bound.title)
    value(frames.promise(me, run.runId, {
      values: rows.map(x => ({ digest: title(x.n), source: 'person' })), binds: rows.map((x, i) => ({ frame: i + 1, field: 'title', digest: title(x.n) })), decisions: [],
    }, PC))
    for (const x of rows) value(await frames.requestAdmit(me, run.runId, draft(x.n).id, PC))
    const said: unknown[] = []
    for (const [i, x] of rows.entries()) {
      const permit = await frames.permit(me, run.runId, {
        frame: i + 1, request: { method: 'POST', path: `/assets/new${i + 1}`, fields: {} }, application: { id: draft(x.n).id, page: 1, part: part(x.n) },
        check: { fields: { title: title(x.n) }, segments: [null, null] },
      }, PC)
      if (permit.ok) value(frames.report(me, run.runId, { write: permit.value.write, ...x.report }, PC))
      said.push(code(permit))
      now += 1000
    }
    frames.end(me, run.runId, {})
    now += 1000
    return said
  }
  const one = async (n: number, report?: Parameters<typeof send>[1]) => { value(press([n], false)); return send(n, report) }
  /** The admin's 「表で見て、まとめて押してよい」 for the declaration's write `write`; null takes it off. */
  const mark = async (undoWords: unknown = '一覧の［取り下げる］', write: unknown = 1, by: Member = me, more: Record<string, unknown> = undoWords === null ? {} : { inHouse: true }) => {
    const [item] = value(await skills.list(me)).items
    return skills.markSend(by, { skill: path, declarationHash: item.declarationHash, write, undoWords, ...more })
  }
  const listed = async () => { const run = value(await frames.start(me, { skill: path, press: 1 }, PC)); frames.end(me, run.runId, {}); return run.frames.map(f => f.listed) }
  return { mark, listed, conn, frames, draft, register, press, send, sendLetInTogether, one, approve, state: (n: number) => draft(n).state }
}
const REFUSED = { result: 'refused', checked: 'unchanged' }
const rest = Array.from({ length: 50 }, (_, i) => i + 3)

beforeEach(() => { now = Date.parse('2026-12-24T00:00:00.000Z'); boot = 'boot-1' })

describe.each([EQUIPMENT, TRAINING])('$name', (subject) => {
  it('two rows one by one, then fifty with one press: each is sent once, still in time an hour and a half later', async () => {
    const w = await world(subject)
    expect(await w.one(1)).toBe('sent')
    expect(await w.one(2)).toBe('sent')
    value(w.press(rest))
    expect(await w.send(3)).toBe('sent')
    now += 90 * MINUTE
    expect(await w.send(4)).toBe('sent')
    // A row done is never sent again.
    expect(await w.send(4)).toBe('BROWSER_REQUEST_NOT_PRESSED')
    expect([3, 4, 5].map(w.state)).toEqual(['done', 'done', 'approved'])
  })

  it('the row sent is the row pressed: another row\'s values are not permitted', async () => {
    const w = await world(subject)
    await w.one(1); await w.one(2)
    value(w.press([3, 4]))
    expect(await w.send(3, undefined, 4)).not.toBe('sent')
    expect(w.conn.prepare('SELECT COUNT(*) AS n FROM browser_frame_writes').get()).toEqual({ n: 2 })
  })
})

describe('when a list may be pressed', () => {
  it('only after two rows were done, each pressed on its own', async () => {
    const w = await world(EQUIPMENT)
    expect(code(w.register(rest))).toBe('BROWSER_REQUEST_LIST_FIRST')
    // Two rows of one card were not looked at one by one.
    value(w.press([1, 2], false))
    await w.send(1); await w.send(2)
    expect(code(w.register(rest))).toBe('BROWSER_REQUEST_LIST_FIRST')
    await w.one(60)
    expect(await w.one(61, REFUSED)).toBe('sent')
    expect(code(w.register(rest))).toBe('BROWSER_REQUEST_LIST_FIRST')
    await w.one(62)
    expect(code(w.register(rest))).toBe('ok')
  })

  it('another member\'s rows of the same name are not the first ones of this member\'s list', async () => {
    const w = await world(EQUIPMENT)
    await w.one(1); await w.one(2)
    const v = value(w.frames.requestDraft(other, { origin: 'list-1', capability: 'row', item: 'theirs', host: EQUIPMENT.host, pages: 1, payload: D('x'), parts: [D('x')] }))
    expect(code(w.frames.requestRegisterPress(other, { requests: [{ id: v.id, version: v.version }], list: true }, PC))).toBe('BROWSER_REQUEST_LIST_FIRST')
  })

  it('never for a Skill with a write the person sends one by one (confirm: person), nor one not approved ahead', async () => {
    const person = await world(EQUIPMENT, { writes: EQUIPMENT.writes + PERSON })
    await person.one(1); await person.one(2)
    expect(code(person.register(rest))).toBe('BROWSER_REQUEST_LIST_ONE_BY_ONE')
    const each = await world(EQUIPMENT, { mode: 'per_run' })
    await each.one(1); await each.one(2)
    expect(code(each.register(rest))).toBe('BROWSER_REQUEST_LIST_NOT_AHEAD')
  })

  it('fifty rows at most; without `list` still five, and the longer time is the list\'s alone', async () => {
    const w = await world(EQUIPMENT)
    await w.one(1); await w.one(2)
    expect(code(w.register([...rest, 99]))).toBe('BROWSER_REQUEST_BATCH_TOO_MANY')
    expect(code(w.register(rest.slice(0, 6), false))).toBe('BROWSER_REQUEST_BATCH_TOO_MANY')
    value(w.press([3], false))
    now += 10 * MINUTE
    expect(await w.send(3)).toBe('BROWSER_REQUEST_NOT_PRESSED')
    value(w.press([3, 4]))
    now += 120 * MINUTE
    expect(await w.send(3)).toBe('BROWSER_REQUEST_NOT_PRESSED')
  })
})

describe('when a list stops', () => {
  it('one refused row (read again unchanged) is passed over; two in a row stop the rest until they are pressed again', async () => {
    const w = await world(EQUIPMENT)
    await w.one(1); await w.one(2)
    value(w.press([3, 4, 5, 6, 7, 8]))
    expect(await w.send(3, REFUSED)).toBe('sent')
    expect(await w.send(4)).toBe('sent')
    expect(await w.send(5, REFUSED)).toBe('sent')
    expect(await w.send(6, REFUSED)).toBe('sent')
    expect(await w.send(7)).toBe('BROWSER_REQUEST_LIST_STOPPED')
    expect([3, 4, 5, 6, 7, 8].map(w.state)).toEqual(['not_sent', 'done', 'not_sent', 'not_sent', 'drafted', 'drafted'])
    value(w.press([7, 8]))
    expect(await w.send(7)).toBe('sent')
  })

  it('a row let in before the two refusals is not sent either, and its own end does not start the list again', async () => {
    const three: Subject = { ...EQUIPMENT, row: n => ({ method: 'POST', path: '/assets/new1', bound: { title: `机 ${n}` }, segments: [null, null], values: [`机 ${n}`] }) }
    const w = await world(three, { writes: [1, 2, 3].map(i => `  - { method: POST, path: /assets/new${i}, max: 1, body: [title], bind: { title: 品名 } }\n`).join('') })
    await w.one(1); await w.one(2)
    value(w.press([3, 4, 5, 6]))
    expect(await w.sendLetInTogether([{ n: 3, report: REFUSED }, { n: 4, report: REFUSED }, { n: 5, report: { result: 'done' } }])).toEqual(['ok', 'ok', 'BROWSER_REQUEST_LIST_STOPPED'])
    expect(w.state(5)).toBe('not_sent')
    expect(await w.send(6)).toBe('BROWSER_REQUEST_LIST_STOPPED')
  })

  it('a refusal the app read again only afterwards counts as one too', async () => {
    const w = await world(EQUIPMENT)
    await w.one(1); await w.one(2)
    value(w.press([3, 4, 5]))
    for (const n of [3, 4]) expect(await w.send(n, [{ result: 'refused' }, REFUSED])).toBe('sent')
    expect(await w.send(5)).toBe('BROWSER_REQUEST_LIST_STOPPED')
  })

  it('a row whose result nobody knows stops the rest', async () => {
    const w = await world(TRAINING)
    await w.one(1); await w.one(2)
    value(w.press([3, 4]))
    expect(await w.send(3, { result: 'unknown' })).toBe('sent')
    expect(await w.send(4)).toBe('BROWSER_REQUEST_IN_DOUBT')
  })

  it('the Skill approved again since: the press was for the version its first rows went with', async () => {
    const w = await world(EQUIPMENT)
    await w.one(1); await w.one(2)
    value(w.press([3, 4]))
    await w.approve('pre_approved')
    expect(await w.send(3)).toBe('BROWSER_REQUEST_LIST_OTHER_SKILL')
    expect(w.state(4)).toBe('drafted')
    expect(code(w.register([3, 4]))).toBe('BROWSER_REQUEST_LIST_FIRST')
  })

  it('the server restarted: nothing more goes until the rest is pressed again', async () => {
    const w = await world(EQUIPMENT)
    await w.one(1); await w.one(2)
    value(w.press([3, 4]))
    boot = 'boot-2'
    expect(await w.send(3)).toBe('BROWSER_REQUEST_NOT_PRESSED')
    value(w.press([3, 4]))
    expect(await w.send(3)).toBe('sent')
  })
})

describe.each([EXPENSES, LOANS])('a write the person sends, marked by the company: $name', (subject) => {
  it('two rows one by one, then the rest with one press; without the mark nothing but its own press will do', async () => {
    const w = await world(subject)
    expect(await w.listed()).toEqual([undefined])
    // Not marked: not even one row's own press on a list's card stands for the person's own.
    expect(await w.one(1)).toBe('BROWSER_PRESS_REQUIRED')
    value(await w.mark())
    expect(await w.listed()).toEqual([true])
    expect([await w.one(2), await w.one(3)]).toEqual(['sent', 'sent'])
    value(w.press([4, 5, 6]))
    for (const n of [4, 5, 6]) expect(await w.send(n)).toBe('sent')
    // Once each: a row sent is not sent again.
    expect(await w.send(4)).not.toBe('sent')
  })
  it('the mark taken off after the press: the next row does not go, and no list is pressed', async () => {
    const w = await world(subject)
    value(await w.mark())
    await w.one(1)
    await w.one(2)
    value(w.press([3, 4]))
    expect(await w.send(3)).toBe('sent')
    value(await w.mark(null))
    expect(await w.send(4)).toBe('BROWSER_PRESS_REQUIRED')
    expect(code(w.register([5]))).toBe('BROWSER_REQUEST_LIST_ONE_BY_ONE')
  })
  it('another approval starts without the mark', async () => {
    const w = await world(subject)
    value(await w.mark())
    await w.approve('pre_approved')
    expect(await w.listed()).toEqual([undefined])
    expect(await w.one(1)).toBe('BROWSER_PRESS_REQUIRED')
  })
  it('another row than the one pressed is refused, marked or not', async () => {
    const w = await world(subject)
    value(await w.mark())
    await w.one(1)
    await w.one(2)
    value(w.press([3, 4]))
    expect(await w.send(3, undefined, 4)).not.toBe('sent')
  })
})

describe('who may mark which write', () => {
  it('owners and admins only, a write a person sends without a file only, with where it is taken back; once', async () => {
    const w = await world(EXPENSES)
    expect(code(await w.mark('x', 1, other))).toBe('BROWSER_SKILL_FORBIDDEN')
    for (const bad of ['', '  ', 'あ'.repeat(201), 'a\u202eb', 3, undefined]) expect(code(await w.mark(bad === undefined ? {} : bad))).toBe('BROWSER_SKILL_BAD_REQUEST')
    for (const n of [0, 2, 99]) expect(code(await w.mark('一覧', n))).toBe('BROWSER_SKILL_NOT_MARKABLE')
    // The admin's own word that it reaches nobody outside and is no contract: asked for, and kept.
    for (const more of [{}, { inHouse: false }, { inHouse: 'yes' }]) expect(code(await w.mark('一覧', 1, me, more))).toBe('BROWSER_SKILL_BAD_REQUEST')
    const v = value(await w.mark(' 一覧の［取り下げる］ '))
    expect(v.sends?.map(s => [s.write, s.mark?.undoWords, s.mark?.byName])).toEqual([[1, '一覧の［取り下げる］', me.userId]])
    expect(code(await w.mark('べつ'))).toBe('BROWSER_SKILL_MARK_MOVED')
    value(await w.mark(null))
    expect(code(await w.mark(null))).toBe('BROWSER_SKILL_MARK_MOVED')
    // Off and on again: another row, the ended one kept as it was.
    now += 1000
    value(await w.mark('また'))
    expect(w.conn.prepare('SELECT count(*) n, count(ended_at) ended FROM browser_send_list_marks').get()).toEqual({ n: 2, ended: 1 })
    expect(() => w.conn.prepare("UPDATE browser_send_list_marks SET ended_at = 'x', ended_by = 'x' WHERE ended_at IS NOT NULL").run()).toThrow(/ends once/)
    expect(() => w.conn.prepare("UPDATE browser_send_list_marks SET undo_words = 'x'").run()).toThrow(/fixed once written/)
  })
  it('never one with a file, nor one no person sends', async () => {
    const file = await world(EXPENSES, { writes: '  - { method: POST, path: /claims, max: 1, body: [who], bind: { who: 受け取る人 }, confirm: person, files: { doc: 領収書 } }\n' })
    expect(code(await file.mark())).toBe('BROWSER_SKILL_NOT_MARKABLE')
    expect(code(await (await world(EQUIPMENT)).mark())).toBe('BROWSER_SKILL_NOT_MARKABLE')
    for (const taking of ['method: DELETE, path: /claims', 'method: POST, path: /claims, fields: { _method: DELETE }']) {
      const w = await world(EXPENSES, { writes: `  - { ${taking}, max: 1, body: [who], bind: { who: 受け取る人 }, confirm: person }\n` })
      expect(code(await w.mark()), taking).toBe('BROWSER_SKILL_NOT_MARKABLE')
    }
    // A row put there by hand is not enough either: a file is never sent by a list's press.
    file.conn.prepare("INSERT INTO browser_send_list_marks (company_id, approval_seq, frame_idx, undo_words, in_house, marked_by, marked_at) SELECT company_id, seq, 1, 'x', 1, 'u', 't' FROM browser_skill_approvals").run()
    expect(await file.listed()).toEqual([undefined])
  })
})
