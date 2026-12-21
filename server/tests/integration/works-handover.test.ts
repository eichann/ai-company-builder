/**
 * Integration Test: 任せた仕事's hand-over (services/works/works.ts claim / report / finish / release / sweep, ports/works.ts
 * `WorkCloudHandoff`). The member's PC takes a work and holds it while it reports; when the PC stops answering or lets go,
 * the work waits again with what is saved; a work the cloud may take — the member allowed it, connected, its kind may leave
 * the PC, nobody stopped it — is offered to the dispatch, never run on the server. A stopped work is never resumed.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { db, initDatabase } from '../../src/db'
import { createWorkService } from '../../src/services/works'
import { sqliteWorks } from '../../src/adapters/sqlite/works'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { randomIds } from '../../src/adapters/system'
import type { WorkCloudOffer } from '../../src/ports/works'
import { AI_STOPPED_WORDS } from '../../../shared/core/agent-stop'
import { WORK_CLOUD_LEASE_MS, WORK_CLOUD_WAIT_WORDS, WORK_NOT_CONNECTED_RETRY_MS, WORK_PC_GRACE_MS, WORK_PC_LEASE_MS } from '../../../shared/core/works'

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
let answer: (o: WorkCloudOffer) => Promise<{ taken: true } | { taken: false; code: string }> = async () => ({ taken: true })
const log = { info: () => {}, warn: () => {} }
const handoff = { connected: (_c: string, u: string) => connected.has(u), offer: (o: WorkCloudOffer) => { offers.push(o); return answer(o) } }
const make = (withHandoff = true) => createWorkService({
  works: sqliteWorks(db), memberships: sqliteMembershipRepository(db), companyData: sqliteCompanyData(db), clock, ids: randomIds,
  aiStops: who => stops[who.userId] ?? { all: false, tools: [] }, placeExists: async () => true, handoff: withHandoff ? handoff : null, log: log as never,
})
const works = make()

const ok = <T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const code = (r: { ok: boolean; body?: { code?: unknown } }) => (r.ok ? 'ok' : r.body?.code)
const work = async (o: Record<string, unknown> = {}): Promise<Json> => ok(await works.create(alice, {
  title: '競合30社の比較表', goal: '競合30社を調べて比較表にする', inputs: [], doneWhen: '30社の比較表がある', place: 'auto', kind: 'company', source: 'chat', confirm: true, ...o,
}))
const PROGRESS = { done: 8, total: 30, unit: '社', step: '調査' }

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
  answer = async () => ({ taken: true })
})

describe('PCが受け持つ：本人のPCだけが、止められていない時に受け持ち、知らせで受け持ちを延ばす', () => {
  it('PCが受け持つと「30社中8社の調査が完了しました。PCを閉じても続けられます。」と出る', async () => {
    const w = await work()
    const held = ok(works.claim(alice, w.id))
    expect(held).toMatchObject({ state: 'running', runner: 'pc' })
    const r = ok(works.report(alice, w.id, { leaseId: held.leaseId, progress: PROGRESS }))
    expect(r.line).toBe('30社中8社の調査が完了しました。PCを閉じても続けられます。')
  })

  it('ほかの人のPC・「クラウド」の仕事・止められている時は、受け持てない', async () => {
    const w = await work()
    expect(code(works.claim(bob, w.id))).toBe('WORK_NOT_FOUND')
    expect(code(works.claim(alice, (await work({ place: 'cloud' })).id))).toBe('WORK_NOT_FOR_PC')
    stops = { 'u-alice': { all: true, tools: [] } }
    const r = works.claim(alice, w.id)
    expect(code(r)).toBe('AI_STOPPED')
    expect((r as Json).body.error).toBe(AI_STOPPED_WORDS)
  })

  it('動いている途中で止められたら、PCの知らせは断られ、［止める］の後はもう受け持てない', async () => {
    const w = await work()
    const { leaseId } = ok(works.claim(alice, w.id))
    stops = { 'u-alice': { all: false, tools: ['write'] } }
    expect(code(works.report(alice, w.id, { leaseId, progress: PROGRESS }))).toBe('AI_STOPPED')
    stops = {}
    ok(works.stop(alice, w.id))
    expect(code(works.claim(alice, w.id))).toBe('WORK_NOT_HELD')
    expect(code(works.report(alice, w.id, { leaseId }))).toBe('WORK_NOT_HELD')
  })

  it('PCが知らせている間（受け持ちが切れていない間）は、見回りでも取り上げない', async () => {
    const w = await work({ place: 'auto' })
    ok(works.claim(alice, w.id))
    nowMs += WORK_PC_LEASE_MS - 1000
    await works.sweep(CO)
    expect(offers).toEqual([])
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', runner: 'pc' })
  })

  it('PCが終えると、確かめる人の確認を待つ', async () => {
    const w = await work()
    const { leaseId } = ok(works.claim(alice, w.id))
    expect(ok(works.finish(alice, w.id, { leaseId }))).toMatchObject({ state: 'check', runner: null })
  })
})

describe('PCが答えなくなった・手放した仕事は、保存した分を持って待ち、許されていればクラウドへ渡す（サーバーでは動かさない）', () => {
  it('受け持ちが切れると「接続が切れました。保存済みの8社分を確認し、再開を準備しています。」になり、次の見回りでクラウドへ渡す', async () => {
    const w = await work()
    const { leaseId } = ok(works.claim(alice, w.id))
    ok(works.report(alice, w.id, { leaseId, progress: PROGRESS }))
    nowMs += WORK_PC_LEASE_MS + 1
    await works.sweep(CO)
    // The lapse and the offer happen in one sweep; the offer names the version it saw.
    expect(offers.map(o => o.workId)).toEqual([w.id])
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', runner: 'cloud' })
    expect(ok(works.get(alice, w.id)).line).toBe('30社中8社の調査が完了しました。クラウドで続けています。PCを閉じていても進みます。')
  })

  it('クラウドが受けなければ、待ったまま「再開を準備しています」と言う', async () => {
    const w = await work()
    const { leaseId } = ok(works.claim(alice, w.id))
    ok(works.report(alice, w.id, { leaseId, progress: PROGRESS }))
    nowMs += WORK_PC_LEASE_MS + 1
    answer = async () => ({ taken: false, code: 'QUOTA_WAIT' })
    await works.sweep(CO)
    const now = ok(works.get(alice, w.id))
    expect(now).toMatchObject({ state: 'waiting', runner: null, cloudWait: 'QUOTA_WAIT' })
    expect(now.line).toBe(`保存済みの8社分は残っています。クラウドでまだ始められていません。${WORK_CLOUD_WAIT_WORDS.QUOTA_WAIT}PCでアプリを開いても始められます。`)
    // No answer at all (the call threw): still waiting, asked again at the next sweep.
    answer = async () => { throw new Error('down') }
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id)).state).toBe('waiting')
    expect(offers).toHaveLength(2)
  })

  it('PCが手放した（［クラウドで続行］）仕事は、待たずに次の見回りでクラウドへ渡す', async () => {
    const w = await work()
    const { leaseId } = ok(works.claim(alice, w.id))
    expect(ok(works.release(alice, w.id, { leaseId })).state).toBe('waiting')
    await works.sweep(CO)
    expect(offers.map(o => o.workId)).toEqual([w.id])
  })

  it('「自動」でまだどのPCも受け持っていない仕事は、しばらくPCを待ってからクラウドへ。「クラウド」はすぐ', async () => {
    const auto = await work()
    const cloud = await work({ place: 'cloud' })
    await works.sweep(CO)
    expect(offers.map(o => o.workId)).toEqual([cloud.id])
    nowMs += WORK_PC_GRACE_MS + 1
    await works.sweep(CO)
    expect(offers.map(o => o.workId)).toEqual([cloud.id, auto.id])
  })

  it('「このPCのみ」・PCにあるものを使う仕事・契約をつないでいない人・止められた人の仕事は、クラウドに渡さない', async () => {
    const pcOnly = await work({ place: 'pc' })
    const thisPc = await work({ kind: 'this_pc' })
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
    void pcOnly
    void thisPc
  })

  it('このサーバーにクラウドへの渡し口がなければ、何も渡さない（受け持ちが切れた仕事は待つだけ）', async () => {
    const plain = make(false)
    const w = await work({ place: 'cloud' })
    await plain.sweep(CO)
    expect(offers).toEqual([])
    expect(ok(plain.get(alice, w.id)).cloud).toBe('NOT_OFFERED')
  })

  it('［止める］を押した仕事は、切断と同じには扱わず、二度とクラウドにもPCにも渡さない', async () => {
    const w = await work()
    ok(works.claim(alice, w.id))
    ok(works.stop(alice, w.id))
    nowMs += WORK_PC_GRACE_MS + WORK_PC_LEASE_MS
    await works.sweep(CO)
    expect(offers).toEqual([])
    expect(code(works.claim(alice, w.id))).toBe('WORK_NOT_HELD')
  })

  it('渡している途中で止められた仕事は、クラウドが受けても動かしたことにしない', async () => {
    const w = await work({ place: 'cloud' })
    answer = async () => {
      ok(works.stop(alice, w.id))
      return { taken: true }
    }
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id)).state).toBe('stopped')
    expect(works.cloudMayContinue(CO, w.id, offers[0].leaseId)).toBe(false)
  })

  it('クラウドの実行係が、渡しの答えより先に聞いてきても、続けてよいと答える（受け持ちは渡す前にクラウドのもの）', async () => {
    const w = await work({ place: 'cloud' })
    let early: boolean | null = null
    answer = async o => { early = works.cloudMayContinue(CO, o.workId, o.leaseId); return { taken: true } }
    await works.sweep(CO)
    expect(early).toBe(true)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', runner: 'cloud' })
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

  it('止められた後のPCの「終わった」は受け取らない。遅れて届いた古い進み具合は数を戻さない', async () => {
    const w = await work()
    const { leaseId } = ok(works.claim(alice, w.id))
    ok(works.report(alice, w.id, { leaseId, progress: PROGRESS }))
    ok(works.report(alice, w.id, { leaseId, progress: { ...PROGRESS, done: 5 } }))
    expect(ok(works.get(alice, w.id)).progress).toMatchObject({ done: 8 })
    stops = { 'u-alice': { all: true, tools: [] } }
    expect(code(works.finish(alice, w.id, { leaseId }))).toBe('AI_STOPPED')
    stops = {}
  })

  it('クラウドは各段で続けてよいかを聞き、止められたら続けない。終えたら確認を待つ', async () => {
    const w = await work({ place: 'cloud' })
    await works.sweep(CO)
    const lease = offers[0].leaseId
    expect(works.cloudMayContinue(CO, w.id, lease)).toBe(true)
    stops = { 'u-alice': { all: true, tools: [] } }
    expect(works.cloudMayContinue(CO, w.id, lease)).toBe(false)
    stops = {}
    connected = new Set()
    expect(works.cloudMayContinue(CO, w.id, lease)).toBe(false)
    connected = new Set(['u-alice'])
    expect(works.cloudReturned(CO, w.id, lease, 'finished', PROGRESS, '30社の比較表')).toBe(true)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'check', runner: null, progress: { done: 8, total: 30 } })
    expect(works.cloudReturned(CO, w.id, lease, 'finished', undefined, '結果')).toBe(false)
  })

  it('クラウドが手放した仕事は、保存した分を持って待ち、前の実行係（古い受け持ちの番号）は続けられない', async () => {
    const w = await work({ place: 'cloud' })
    await works.sweep(CO)
    const first = offers[0].leaseId
    expect(works.cloudReturned(CO, w.id, first, 'gave_back', PROGRESS)).toBe(true)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'waiting', progress: { done: 8 } })
    await works.sweep(CO)
    const second = offers[1].leaseId
    expect(second).not.toBe(first)
    expect(works.cloudMayContinue(CO, w.id, first)).toBe(false)
    expect(works.cloudReturned(CO, w.id, first, 'finished', undefined, '結果')).toBe(false)
    expect(works.cloudMayContinue(CO, w.id, second)).toBe(true)
  })

  it('クラウドが受けた後でも、その間に契約を外した人の仕事は動かしたことにしない', async () => {
    const w = await work({ place: 'cloud' })
    answer = async () => { connected = new Set(); return { taken: true } }
    await works.sweep(CO)
    // The runner's first question is answered no, and no result is taken; the hold lapses and the work waits again.
    expect(works.cloudMayContinue(CO, w.id, offers[0].leaseId)).toBe(false)
    expect(works.cloudReturned(CO, w.id, offers[0].leaseId, 'finished', undefined, '結果')).toBe(false)
    nowMs += WORK_CLOUD_LEASE_MS + 1
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'waiting', runner: null })
  })

  it('2つのPCが同じ仕事を取り合っても、受け持つのは1つ。もう一方は知らせも終わりも手放しもできない', async () => {
    const w = await work()
    const a = ok(works.claim(alice, w.id))
    expect(code(works.claim(alice, w.id))).toBe('WORK_NOT_HELD')
    for (const other of [{ leaseId: 'other-pc' }, {}]) {
      expect(code(works.report(alice, w.id, other))).toBe('WORK_NOT_HELD')
      expect(code(works.finish(alice, w.id, other))).toBe('WORK_NOT_HELD')
      expect(code(works.release(alice, w.id, other))).toBe('WORK_NOT_HELD')
    }
    expect(ok(works.report(alice, w.id, { leaseId: a.leaseId })).state).toBe('running')
  })

  it('知らせると受け持ちが延び、延びた期限を過ぎて初めて切れる。切れた受け持ちは知らせでは戻らない', async () => {
    const w = await work()
    const { leaseId } = ok(works.claim(alice, w.id))
    nowMs += WORK_PC_LEASE_MS - 1000
    ok(works.report(alice, w.id, { leaseId }))
    nowMs += 2000
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id)).state).toBe('running')
    nowMs += WORK_PC_LEASE_MS
    expect(code(works.report(alice, w.id, { leaseId }))).toBe('WORK_NOT_HELD')
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id)).runner).not.toBe('pc')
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
    // Taken: the reason is gone with the wait.
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', runner: 'cloud', cloudWait: null })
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

  it('PCが受け持つと、前の理由は消える', async () => {
    const w = await work()
    nowMs += WORK_PC_GRACE_MS + 1
    answer = async () => ({ taken: false, code: 'QUOTA_WAIT' })
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id)).cloudWait).toBe('QUOTA_WAIT')
    const { leaseId } = ok(works.claim(alice, w.id))
    expect(ok(works.release(alice, w.id, { leaseId }))).toMatchObject({ state: 'waiting', cloudWait: null })
  })
})
