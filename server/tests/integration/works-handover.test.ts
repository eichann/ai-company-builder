/**
 * Integration Test: 任せた仕事's hand-over to the cloud (services/works/works.ts sweep, ports/works.ts `WorkCloudHandoff`). A
 * waiting work the cloud may take — the member allowed it, connected, its kind may leave the PC, nobody stopped it, its run free
 * to take — is offered to the dispatch, never run on the server; the offer makes no hold (概念の棚卸し 12-21 2-1: the runner's
 * claim takes it through the run core, tested end to end in cloud-works.test.ts). A work still held under an older build's hold
 * finishes on that hold's road and is never offered meanwhile. A stopped work is never resumed.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { db, initDatabase } from '../../src/db'
import { createWorkService } from '../../src/services/works'
import { sqliteWorks } from '../../src/adapters/sqlite/works'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { randomIds } from '../../src/adapters/system'
import type { WorkCloudAnswer, WorkCloudOffer } from '../../src/ports/works'
import { WORK_CLOUD_LEASE_MS, WORK_CLOUD_WAIT_WORDS, WORK_NOT_CONNECTED_RETRY_MS, WORK_PC_GRACE_MS } from '../../../shared/core/works'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'wh-co'
const TS = '2026-12-20T00:00:00.000Z'
const alice = { companyId: CO, userId: 'u-alice', role: 'member' as const }
const bob = { companyId: CO, userId: 'u-bob', role: 'member' as const }

let nowMs = Date.parse('2026-12-20T10:00:00.000Z')
const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
let stops: Record<string, { all: boolean; tools: string[] }> = {}
let connected = new Set<string>(['u-alice'])
const offers: WorkCloudOffer[] = []
/** Members who left the company. */
const gone = new Set<string>()
let answer: (o: WorkCloudOffer) => Promise<WorkCloudAnswer> = async () => ({ taken: true })
const log = { info: () => {}, warn: () => {} }
const handoff = { connected: (_c: string, u: string) => connected.has(u), offer: (o: WorkCloudOffer) => { offers.push(o); return answer(o) } }
const make = (withHandoff = true) => createWorkService({
  works: sqliteWorks(db), memberships: sqliteMembershipRepository(db), companyData: sqliteCompanyData(db), clock, ids: randomIds,
  aiStops: who => stops[who.userId] ?? { all: false, tools: [] }, placeExists: async () => true, handoff: withHandoff ? handoff : null, log: log as never,
  memberOf: (companyId, userId) => (gone.has(userId) ? null : { companyId, userId, role: 'member' as const }),
})
const works = make()

const ok = <T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const work = async (o: Record<string, unknown> = {}): Promise<Json> => ok(await works.create(alice, {
  title: '競合30社の比較表', goal: '競合30社を調べて比較表にする', inputs: [], doneWhen: '30社の比較表がある', place: 'auto', kind: 'company', source: 'chat', confirm: true, ...o,
}))
const PROGRESS = { done: 8, total: 30, unit: '社', step: '調査' }
const OLD_LEASE = 'old0lease0of0an0older0build0000'
/** A work held under an older build's hold (what the builds before this one made when they offered it). */
const heldTheOldWay = (id: string, untilMs = nowMs + WORK_CLOUD_LEASE_MS) =>
  db.prepare("UPDATE ai_works SET state = 'running', runner = 'cloud', lease_id = ?, lease_until = ?, version = version + 1 WHERE company_id = ? AND id = ?").run(OLD_LEASE, new Date(untilMs).toISOString(), CO, id)

beforeAll(() => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-alice', TS, TS)
  db.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${CO}-root`, CO, TS)
  db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, 'everyone', NULL, 1, 1, ?)").run(`${CO}-root-r`, CO, `${CO}-root`, TS)
  for (const user of ['u-alice', 'u-bob']) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${user}`, user, CO, 'member', TS, TS)
})

beforeEach(() => {
  // Each test starts with no open work of alice's and a fresh clock (a sweep sees only its own works).
  db.prepare("UPDATE ai_works SET state = 'stopped', runner = NULL WHERE company_id = ? AND state NOT IN ('done', 'stopped', 'dropped')").run(CO)
  nowMs += 24 * 60 * 60_000
  stops = {}
  connected = new Set(['u-alice'])
  offers.length = 0
  gone.clear()
  answer = async () => ({ taken: true })
})

describe('クラウドへ渡すのは、許された待ちの仕事だけ（渡しは受け持ちを作らない：引き受けは実行の仕組みが取る）', () => {
  it('渡しても仕事は待ちのまま・受け持ちの番号を作らない（実行係の引き受けで動き出す）', async () => {
    const w = await work({ place: 'cloud' })
    await works.sweep(CO)
    expect(offers).toEqual([{ companyId: CO, userId: 'u-alice', workId: w.id }])
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'waiting', runner: null })
    const raw = db.prepare('SELECT lease_id, lease_until FROM ai_works WHERE company_id = ? AND id = ?').get(CO, w.id)
    expect(raw).toEqual({ lease_id: null, lease_until: null })
    expect(works.runMayStart(CO, w.id)).toBe(true)
  })

  it('クラウドが受けなければ、待ったまま理由を言う。答えが無い時も待ったまま、次の見回りでもう一度聞く', async () => {
    const w = await work({ place: 'cloud' })
    answer = async () => ({ taken: false, code: 'QUOTA_WAIT' })
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'waiting', runner: null, cloudWait: 'QUOTA_WAIT' })
    answer = async () => { throw new Error('down') }
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id)).state).toBe('waiting')
    expect(offers).toHaveLength(2)
  })

  it('「自動」でまだ何も受け持っていない仕事は、しばらくPCを待ってからクラウドへ。「クラウド」はすぐ', async () => {
    const auto = await work()
    const cloud = await work({ place: 'cloud' })
    await works.sweep(CO)
    expect(offers.map(o => o.workId)).toEqual([cloud.id])
    nowMs += WORK_PC_GRACE_MS + 1
    offers.length = 0
    await works.sweep(CO)
    // The 「クラウド」 one is asked again too (it waits for its runner's claim; the dispatch answers from its open delivery).
    expect(offers.map(o => o.workId).sort()).toEqual([cloud.id, auto.id].sort())
  })

  it('「このPCのみ」・PCにあるものを使う仕事・契約をつないでいない人・止められた人の仕事は、クラウドに渡さない', async () => {
    await work({ place: 'pc' })
    await work({ kind: 'this_pc' })
    nowMs += WORK_PC_GRACE_MS + 1
    await works.sweep(CO)
    expect(offers).toEqual([])
    connected = new Set()
    await work({ place: 'cloud' })
    await works.sweep(CO)
    expect(offers).toEqual([])
    connected = new Set(['u-alice'])
    stops = { 'u-alice': { all: false, tools: ['web'] } }
    await works.sweep(CO)
    expect(offers).toEqual([])
  })

  it('このサーバーにクラウドへの渡し口がなければ、何も渡さない', async () => {
    const plain = make(false)
    const w = await work({ place: 'cloud' })
    await plain.sweep(CO)
    expect(offers).toEqual([])
    expect(ok(plain.get(alice, w.id)).cloud).toBe('NOT_OFFERED')
  })

  it('［止める］を押した仕事は、二度とクラウドに渡さず、実行も取らない', async () => {
    const w = await work({ place: 'cloud' })
    ok(works.stop(alice, w.id))
    await works.sweep(CO)
    expect(offers).toEqual([])
    expect(works.runMayStart(CO, w.id)).toBe(false)
  })

  it('クラウドが受けなかった仕事は、待つ列の後ろへ戻る（同じ仕事ばかり聞かない）', async () => {
    const a = await work({ place: 'cloud' })
    nowMs += 1000
    const b = await work({ place: 'cloud' })
    answer = async () => ({ taken: false, code: 'BUSY' })
    await works.sweep(CO)
    expect(offers.map(o => o.workId)).toEqual([a.id, b.id])
    expect(ok(works.get(alice, a.id)).state).toBe('waiting')
  })
})

describe('前の版の受け持ちで動いている仕事は、その受け持ちの道で終わる（動かす道はいつも1つ）', () => {
  it('前の版の受け持ちの仕事は、その番号で続けて終えられ、その間は渡されず、実行も取れない', async () => {
    const w = await work({ place: 'cloud' })
    heldTheOldWay(w.id)
    await works.sweep(CO)
    expect(offers).toEqual([])
    expect(works.runMayStart(CO, w.id)).toBe(false)
    expect(works.cloudMayContinue(CO, w.id, OLD_LEASE)).toBe(true)
    expect(works.cloudTurn(CO, w.id, OLD_LEASE)).toMatchObject({ workId: w.id })
    expect(works.cloudReturned(CO, w.id, OLD_LEASE, 'finished', PROGRESS, '30社の比較表')).toBe(true)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'check', result: '30社の比較表' })
  })

  it('前の版の受け持ちの仕事も、確かめる人が会社を離れたら続けられず、できたものも受けない', async () => {
    const w = await work({ place: 'cloud', checker: 'u-bob' })
    heldTheOldWay(w.id)
    gone.add('u-bob')
    expect(works.cloudMayContinue(CO, w.id, OLD_LEASE)).toBe(false)
    expect(works.cloudHolds(CO, w.id, OLD_LEASE)).toBe(false)
    expect(works.cloudReturned(CO, w.id, OLD_LEASE, 'finished', undefined, '結果')).toBe(false)
    expect(works.cloudReturned(CO, w.id, OLD_LEASE, 'gave_back')).toBe(true)
  })

  it('前の版の受け持ちが切れたら、仕事は待ちに戻り、次からは実行の仕組みで渡る（古い番号ではもう続けられない）', async () => {
    const w = await work({ place: 'cloud' })
    heldTheOldWay(w.id, nowMs + 60_000)
    nowMs += 2 * 60_000
    await works.sweep(CO)
    expect(works.cloudMayContinue(CO, w.id, OLD_LEASE)).toBe(false)
    expect(offers.map(o => o.workId)).toEqual([w.id])
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'waiting' })
    expect(works.runMayStart(CO, w.id)).toBe(true)
  })

  it('受け持ちの番号を持たずに動いている仕事（実行の仕組みのもの）は、古い道では続けられず、見回りの切れた受け持ちにも数えない', async () => {
    const w = await work({ place: 'cloud' })
    db.prepare("UPDATE ai_works SET state = 'running', runner = 'cloud', lease_until = ? WHERE company_id = ? AND id = ?").run(new Date(nowMs - 1).toISOString(), CO, w.id)
    expect(works.cloudMayContinue(CO, w.id, OLD_LEASE)).toBe(false)
    expect(sqliteWorks(db).lapsedHolds(CO, new Date(nowMs).toISOString(), 10).map(r => r.id)).not.toContain(w.id)
  })
})

describe('クラウドが受けなかった仕事は、なぜ待つかを本人に言い、つないでいない間は何度も聞かない', () => {
  it('実行係が「契約がつながっていない」と断ると、本人の仕事に理由が残り、1行が設定でつなぐよう言う（確かめる人には出さない）', async () => {
    const w = await work({ place: 'cloud', checker: 'u-bob' })
    answer = async () => ({ taken: false, code: 'NOT_CONNECTED' })
    await works.sweep(CO)
    const mine = ok(works.get(alice, w.id))
    expect(mine).toMatchObject({ state: 'waiting', cloudWait: 'NOT_CONNECTED' })
    expect(mine.line).toContain(WORK_CLOUD_WAIT_WORDS.NOT_CONNECTED)
    const listed = ok(works.list(alice, 'mine')).works.find(x => x.id === w.id)!
    expect(listed.cloudWait).toBe('NOT_CONNECTED')
    const theirs = ok(works.get(bob, w.id))
    expect(theirs.cloudWait).toBeNull()
    expect(theirs.line).not.toContain('つながっていません')
  })

  it('知らない答えは「始められませんでした」として残し、答えそのものは残さない', async () => {
    const w = await work({ place: 'cloud' })
    answer = async () => ({ taken: false, code: 'SOMETHING_NEW' })
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id)).cloudWait).toBe('NOT_STARTED')
    const raw = db.prepare('SELECT cloud_wait FROM ai_works WHERE company_id = ? AND id = ?').get(CO, w.id) as { cloud_wait: string }
    expect(raw.cloud_wait).toBe('NOT_STARTED')
  })

  it('つないでいないと断られた仕事は、毎分は聞かず、しばらく（15分）たってからもう一度聞く', async () => {
    const w = await work({ place: 'cloud' })
    answer = async () => ({ taken: false, code: 'NOT_CONNECTED' })
    await works.sweep(CO)
    expect(offers).toHaveLength(1)
    nowMs += 60_000
    await works.sweep(CO)
    expect(offers).toHaveLength(1)
    nowMs += WORK_NOT_CONNECTED_RETRY_MS
    answer = async () => ({ taken: true })
    await works.sweep(CO)
    expect(offers.map(o => o.workId)).toEqual([w.id, w.id])
    // Taken: the reason is gone (the work waits for its runner's claim).
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'waiting', cloudWait: null })
  })

  it('混み合っているなど、ほかの理由で断られた仕事は、次の見回りでもう一度聞く', async () => {
    const w = await work({ place: 'cloud' })
    answer = async () => ({ taken: false, code: 'BUSY' })
    await works.sweep(CO)
    nowMs += 60_000
    await works.sweep(CO)
    expect(offers.map(o => o.workId)).toEqual([w.id, w.id])
    expect(ok(works.get(alice, w.id)).cloudWait).toBe('BUSY')
  })

  it('本人が契約をつないだと分かったら、待たずに次の見回りで聞く（ほかの人の仕事には触れない）', async () => {
    const w = await work({ place: 'cloud' })
    answer = async () => ({ taken: false, code: 'NOT_CONNECTED' })
    await works.sweep(CO)
    works.cloudConnected(CO, 'u-bob')
    nowMs += 60_000
    await works.sweep(CO)
    expect(offers).toHaveLength(1)
    const before = ok(works.get(alice, w.id))
    works.cloudConnected(CO, 'u-alice')
    const after = ok(works.get(alice, w.id))
    expect(after.cloudWait).toBeNull()
    expect(after.line).not.toContain('つながっていません')
    // Nothing moved (an 「自動」 work's wait for the PC is not started again).
    expect(after.version).toBe(before.version)
    answer = async () => ({ taken: true })
    await works.sweep(CO)
    expect(offers).toHaveLength(2)
  })

  it('聞いている最中につないだら、その時の「つながっていない」の答えは残さず、次の見回りで聞く', async () => {
    const w = await work({ place: 'cloud' })
    answer = async () => { nowMs += 1000; works.cloudConnected(CO, 'u-alice'); nowMs += 1000; return { taken: false, code: 'NOT_CONNECTED' } }
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id)).cloudWait).toBeNull()
    answer = async () => ({ taken: true })
    nowMs += 60_000
    await works.sweep(CO)
    expect(offers).toHaveLength(2)
  })

  it('つないだ後にもう一度「つながっていない」と言われたら、また理由を出して間を空ける', async () => {
    const w = await work({ place: 'cloud' })
    works.cloudConnected(CO, 'u-alice')
    nowMs += 1000
    answer = async () => ({ taken: false, code: 'NOT_CONNECTED' })
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id)).cloudWait).toBe('NOT_CONNECTED')
    nowMs += 60_000
    await works.sweep(CO)
    expect(offers).toHaveLength(1)
  })

  it('渡せたら、前の理由は消える', async () => {
    const w = await work({ place: 'cloud' })
    answer = async () => ({ taken: false, code: 'BUSY' })
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id)).cloudWait).toBe('BUSY')
    answer = async () => ({ taken: true })
    nowMs += 60_000
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'waiting', cloudWait: null })
  })
})

describe('再現（4原則の点検 指摘3）：先に並んだ200件が動かせなくても、201件目の仕事は待たされない', () => {
  /** `n` works of a member, older than any made after them, written as they are stored. */
  const older = (n: number, userId: string, state: 'waiting' | 'running') => {
    const insert = db.prepare(`INSERT INTO ai_works (company_id, id, user_id, title, goal, done_when, checker_id, place, kind, source, state, runner, version, created_at, updated_at)
      VALUES (?, ?, ?, '仕事', '目的', '終わりの条件', ?, 'cloud', 'company', 'phone', ?, ?, 1, ?, ?)`)
    const at = new Date(nowMs - 60 * 60_000).toISOString()
    const ids = Array.from({ length: n }, (_, i) => `wk_${userId === 'u-bob' ? 'b' : 'c'}${i.toString(16).padStart(31, '0')}`)
    db.prepare(`DELETE FROM ai_works WHERE company_id = ? AND user_id = ? AND id LIKE 'wk_b000%'`).run(CO, userId)
    db.transaction(() => { for (const id of ids) insert.run(CO, id, userId, userId, state, state === 'running' ? 'cloud' : null, at, at) })()
    return ids
  }

  it.each([
    ['AI を止められた人', () => { stops = { 'u-bob': { all: true, tools: [] } } }],
    ['会社を離れた人', () => { gone.add('u-bob') }],
    ['契約をつないでいない人', () => { connected = new Set(['u-alice']) }],
  ])('%s の仕事が200件並んでいても、別の人の201件目が同じ見回りで渡る', async (_who, unrunnable) => {
    connected = new Set(['u-alice', 'u-bob'])
    older(200, 'u-bob', 'waiting')
    unrunnable()
    const mine = await work({ place: 'cloud' })
    await works.sweep(CO)
    expect(offers.map(o => o.workId)).toEqual([mine.id])
  })

  it('渡したがまだ始まっていない仕事が10件あっても、11件目は同じ見回りで渡る（渡し済みは枠に数えない）', async () => {
    connected = new Set(['u-alice', 'u-bob'])
    const onTheirWay = new Set(older(10, 'u-bob', 'waiting'))
    answer = async o => (onTheirWay.has(o.workId) ? { taken: true, already: true } : { taken: true })
    const mine = await work({ place: 'cloud' })
    await works.sweep(CO)
    expect(offers.map(o => o.workId)).toContain(mine.id)
  })

  it('動いている仕事が200件並んでいても、実行の切れた201件目が待ちに戻る', async () => {
    const ids = older(201, 'u-bob', 'running')
    gone.add('u-bob')
    // The first 200 are held by live runs; the last one's lease ran out (its runner went silent).
    const run = db.prepare(`INSERT INTO ai_runs (id, company_id, subject_kind, record_id, step, user_id, state, generation, attempts, device_id, conversation_id, claim_expires_at, created_at, updated_at)
      VALUES (?, ?, 'work', ?, 'work-cloud', 'u-bob', 'running', 1, 0, 'cloud-runner-bob', 'c', ?, ?, ?)`)
    const at = new Date(nowMs).toISOString()
    db.transaction(() => { ids.forEach((id, i) => run.run(`run-${id}`, CO, id, new Date(nowMs + (i < 200 ? 60_000 : -60_000)).toISOString(), at, at)) })()
    await works.sweep(CO)
    const states = (db.prepare('SELECT id, state FROM ai_works WHERE company_id = ? AND user_id = ?').all(CO, 'u-bob') as Json[]).filter(r => ids.includes(r.id))
    expect(states.filter(r => r.state === 'waiting').map(r => r.id)).toEqual([ids[200]])
  })
})
