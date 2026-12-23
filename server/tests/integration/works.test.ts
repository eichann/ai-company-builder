/**
 * Integration Test: 「任せた仕事」 (shared/core/works.ts, services/works/). A task cut out of a consultation is one record: its
 * requester sees all of it, its checker what it is for and its state, nobody else anything; it reads only folders its
 * requester reads; it moves only by the requester's presses, at the version they saw; a stopped work never moves again;
 * the cloud is offered only when the member connected and the kind allows it.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

import '../helpers/cloud-works-on'
import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { jobsRoute } from '../../src/routes/jobs'
import { worksRoute } from '../../src/routes/works'
import { createWorkService } from '../../src/services/works'
import { sqliteWorks } from '../../src/adapters/sqlite/works'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sqliteMemberRunners } from '../../src/adapters/sqlite/member-runners'
import { randomIds } from '../../src/adapters/system'
import { AI_STOPPED_WORDS } from '../../../shared/core/agent-stop'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'wk-co'
const OTHER = 'wk-other'
const TS = '2026-12-20T00:00:00.000Z'
const m = (userId: string, role: string, companyId = CO) => ({ companyId, userId, role: role as 'member' })
const alice = m('u-alice', 'member')
const bob = m('u-bob', 'member')
const carol = m('u-carol', 'member')
const owner = m('u-owner', 'owner')

const logged: string[] = []
const log = { info: (...a: unknown[]) => { logged.push(JSON.stringify(a)) }, warn: (...a: unknown[]) => { logged.push(JSON.stringify(a)) } }
let stops: Record<string, { all: boolean; tools: string[] }> = {}
let connected = new Set<string>()
// The company's folders now (経理部: a private folder only alice reads).
const EXISTS = new Set(['営業部', '経理部'])
const deps = {
  memberOf: (companyId: string, userId: string) => { const role = sqliteMembershipRepository(db).roleOf(companyId, userId); return role === null ? null : { companyId, userId, role } },
  works: sqliteWorks(db), memberships: sqliteMembershipRepository(db), companyData: sqliteCompanyData(db),
  clock: { now: () => new Date().toISOString(), nowMs: () => Date.now() }, ids: randomIds,
  handoff: { connected: (_c: string, u: string) => connected.has(u), offer: async () => ({ taken: false as const, code: 'NOT_IN_THIS_TEST' }) },
  placeExists: async (_c: string, p: string) => EXISTS.has(p),
  log: log as never,
}
const works = createWorkService({ ...deps, aiStops: (who: { userId: string }) => stops[who.userId] ?? { all: false, tools: [] } })

const input = (o: Record<string, unknown> = {}): Json => ({
  title: '競合30社の比較表', goal: '競合30社の料金と強みを調べ、比較表と提案にまとめる', inputs: ['営業部'], doneWhen: '30社の比較表と、提案の下書きがある',
  due: '2026-12-25', checker: null, place: 'auto', kind: 'company', source: 'chat', conversationId: 'conv-1', confirm: true, ...o,
})
const ok = <T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const code = (r: { ok: boolean; body?: { code?: unknown } }) => (r.ok ? 'ok' : r.body?.code)

beforeAll(() => {
  initDatabase()
  for (const c of [CO, OTHER]) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(c, c, c, 'u-owner', TS, TS)
    db.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${c}-root`, c, TS)
    db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, 'everyone', NULL, 1, 1, ?)").run(`${c}-root-r`, c, `${c}-root`, TS)
  }
  // 経理部: a private folder only alice reads.
  db.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('wk-priv', ?, '経理部', 'folder', 'wk-priv-repo', ?)").run(CO, TS)
  db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('wk-priv-e', ?, 'wk-priv', 'everyone', NULL, 0, 0, ?)").run(CO, TS)
  db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES ('wk-priv-a', ?, 'wk-priv', 'user', 'u-alice', 1, 1, ?)").run(CO, TS)
  for (const [user, role] of [['u-owner', 'owner'], ['u-alice', 'member'], ['u-bob', 'member'], ['u-carol', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-${user}`, user, CO, role, TS, TS)
  }
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${OTHER}-u-alice`, 'u-alice', OTHER, 'member', TS, TS)
})

beforeEach(() => { connected = new Set(['u-alice', 'u-bob', 'u-carol']) })

describe('任せた仕事は1つの記録で、任せた人だけが中身のすべてを見る', () => {
  it('会話から切り出した仕事は、目的・読むもの・終わりの条件・期限・確かめる人と、元の会話へのリンクを持つ', async () => {
    const w = ok(await works.create(alice, input()))
    expect(w).toMatchObject({
      title: '競合30社の比較表', inputs: ['営業部'], doneWhen: '30社の比較表と、提案の下書きがある', due: '2026-12-25', checkerId: 'u-alice',
      place: 'auto', source: 'chat', conversationId: 'conv-1', state: 'waiting', version: 1,
    })
    expect(w.id).toMatch(/^wk_[0-9a-f]{32}$/)
    // The same one record, from the list and from its id (no second ticket anywhere).
    expect(ok(works.list(alice, 'mine')).works.filter((x: Json) => x.id === w.id)).toHaveLength(1)
    expect(ok(works.get(alice, w.id)).id).toBe(w.id)
  })

  it('ほかの人・ほかの会社からは、ないのと同じ答え（確かめる人でなければ）', async () => {
    const w = ok(await works.create(alice, input()))
    expect(code(works.get(bob, w.id))).toBe('WORK_NOT_FOUND')
    expect(code(works.get(owner, w.id))).toBe('WORK_NOT_FOUND')
    expect(code(works.get(m('u-alice', 'member', OTHER), w.id))).toBe('WORK_NOT_FOUND')
    expect(code(works.stop(bob, w.id))).toBe('WORK_NOT_FOUND')
    expect(ok(works.list(bob, 'mine')).works.some((x: Json) => x.id === w.id)).toBe(false)
  })

  it('確かめる人には目的と状態だけを見せ、読むフォルダと元の会話は見せない。押せるボタンもない', async () => {
    const w = ok(await works.create(alice, input({ checker: 'u-bob', inputs: ['営業部'] })))
    db.prepare("UPDATE ai_works SET inputs = ? WHERE company_id = ? AND id = ?").run(JSON.stringify(['経理部', '営業部']), CO, w.id)
    const seen = ok(works.get(bob, w.id))
    expect(seen).toMatchObject({ title: '競合30社の比較表', inputs: [], inputsHidden: 0, conversationId: null, can: { confirm: false, drop: false, stop: false } })
    expect(JSON.stringify(seen)).not.toContain('経理部')
    expect(ok(works.list(bob, 'check')).works.map((x: Json) => x.id)).toContain(w.id)
    expect(code(works.stop(bob, w.id))).toBe('WORK_NOT_REQUESTER')
  })

  it('下書きは、確かめる人にもまだ見えない', async () => {
    const w = ok(await works.create(alice, input({ checker: 'u-bob', confirm: false, source: 'phone', conversationId: null })))
    expect(code(works.get(bob, w.id))).toBe('WORK_NOT_FOUND')
    expect(ok(works.list(bob, 'check')).works.some((x: Json) => x.id === w.id)).toBe(false)
  })

  it('確かめる人は、この会社のメンバーだけ', async () => {
    expect(code(await works.create(alice, input({ checker: 'u-stranger' })))).toBe('WORK_CHECKER')
  })

  it('確かめる人が読めないフォルダの仕事は、始められないので作る前に断る（どのフォルダかは言わない）', async () => {
    const r = await works.create(alice, input({ checker: 'u-bob', inputs: ['経理部', '営業部'] }))
    expect(code(r)).toBe('WORK_CHECKER_PLACE')
    expect(JSON.stringify(r)).not.toContain('経理部')
  })

  it('確かめる人に見せるのは目的と状態だけ（進み具合・動いている場所・クラウドの事情も見せない）', async () => {
    const w = ok(await works.create(alice, input({ checker: 'u-bob' })))
    db.prepare("UPDATE ai_works SET state = 'running', runner = 'cloud', progress_done = 8, progress_total = 30, progress_unit = '社', version = version + 1 WHERE company_id = ? AND id = ?").run(CO, w.id)
    const seen = ok(works.get(bob, w.id))
    expect(seen).toMatchObject({ runner: null, progress: null, cloud: null, inputs: [], conversationId: null })
    expect(seen.line).toBe('任せた人のもとで進んでいます。できあがると、確認のお願いが届きます。')
    expect(ok(works.get(alice, w.id))).toMatchObject({ runner: 'cloud', progress: { done: 8, total: 30, unit: '社' } })
  })

  it('やめた下書きも、確かめる人には見えない', async () => {
    const d = ok(await works.create(alice, input({ checker: 'u-bob', confirm: false, source: 'phone', conversationId: null })))
    ok(works.drop(alice, d.id, { version: d.version }))
    expect(code(works.get(bob, d.id))).toBe('WORK_NOT_FOUND')
    expect(ok(works.list(bob, 'check')).works.some((x: Json) => x.id === d.id)).toBe(false)
  })

  it('同じ押し（同じ ref）をもう一度送っても、仕事は1つだけ', async () => {
    const a = ok(await works.create(alice, input({ ref: 'card-123' })))
    const b = ok(await works.create(alice, input({ ref: 'card-123' })))
    expect(b.id).toBe(a.id)
    // Retried after a folder went away: still the work it made, never a refusal of a press that worked.
    EXISTS.delete('営業部')
    try { expect(ok(await works.create(alice, input({ ref: 'card-123' }))).id).toBe(a.id) } finally { EXISTS.add('営業部') }
    expect((db.prepare('SELECT COUNT(*) AS n FROM ai_works WHERE company_id = ? AND ref = ?').get(CO, 'card-123') as Json).n).toBe(1)
    // Two presses at once, the second one's folders gone meanwhile: it answers the work the first made, not a refusal.
    const answers = [true, false]
    const slow = createWorkService({ ...deps, aiStops: () => ({ all: false, tools: [] }), placeExists: async () => { const yes = answers.shift()!; await new Promise(r => setTimeout(r, yes ? 5 : 30)); return yes } })
    const [first, second] = await Promise.all([slow.create(alice, input({ ref: 'card-twice' })), slow.create(alice, input({ ref: 'card-twice' }))])
    expect(ok(second).id).toBe(ok(first).id)
    // Another member's same ref is their own press.
    expect(ok(await works.create(bob, input({ ref: 'card-123' }))).id).not.toBe(a.id)
  })
})

describe('任せた仕事が読むのは、任せた人が読めるフォルダだけ', () => {
  it('読めないフォルダは、ないフォルダと同じ1つの答えで断る（名前を確かめさせない）', async () => {
    const refused = await works.create(bob, input({ inputs: ['経理部'] }))
    expect(code(refused)).toBe('WORK_PLACE')
    expect(JSON.stringify(refused)).not.toContain('経理部')
    const missing = await works.create(bob, input({ inputs: ['ない部'] }))
    expect(missing).toEqual({ ...refused })
    expect(code(await works.create(alice, input({ inputs: ['経理部'] })))).toBe('ok')
  })

  it('下書きを任せるときに、フォルダが読めるかをもう一度確かめる', async () => {
    const d = ok(await works.create(alice, input({ inputs: ['経理部'], confirm: false, source: 'phone', conversationId: null })))
    db.prepare("UPDATE scope_rules SET can_read = 0 WHERE id = 'wk-priv-a'").run()
    try {
      expect(code(await works.confirm(alice, d.id, { version: d.version }))).toBe('WORK_PLACE')
      expect(ok(works.get(alice, d.id)).state).toBe('draft')
    } finally {
      db.prepare("UPDATE scope_rules SET can_read = 1 WHERE id = 'wk-priv-a'").run()
    }
  })

  it('任せた後に読めなくなったフォルダは、本人にも見せずに数だけ言う', async () => {
    const w = ok(await works.create(alice, input({ inputs: ['経理部', '営業部'] })))
    db.prepare("UPDATE scope_rules SET can_read = 0 WHERE id = 'wk-priv-a'").run()
    try {
      const now = ok(works.get(alice, w.id))
      expect(now.inputs).toEqual(['営業部'])
      expect(now.inputsHidden).toBe(1)
    } finally {
      db.prepare("UPDATE scope_rules SET can_read = 1 WHERE id = 'wk-priv-a'").run()
    }
  })

  it('形の正しくない入力は、値を返さずに欄の名前だけで断る', async () => {
    const r = await works.create(alice, input({ title: '一行目\n二行目', place: 'server', extra: 'x', source: 'phone', due: '2026-02-31', inputs: ['/'], goal: '\u0000目的' }))
    expect(code(r)).toBe('BAD_WORK')
    expect((r as Json).body.problems).toEqual(expect.arrayContaining(['title', 'place', 'unknown:extra', 'conversationId', 'due', 'inputs', 'goal']))
    expect(JSON.stringify(r)).not.toContain('一行目')
  })
})

describe('任せた仕事は、本人の押した版でだけ動き、止めたものは二度と動かない', () => {
  it('スマホの依頼は下書きになり、本人が［任せる］を押して初めて任せたことになる', async () => {
    const d = ok(await works.create(alice, input({ source: 'phone', conversationId: null, confirm: false })))
    expect(d.state).toBe('draft')
    expect(d.line).toContain('［任せる］')
    expect(code(await works.confirm(alice, d.id, { version: d.version + 1 }))).toBe('WORK_CHANGED')
    const c = ok(await works.confirm(alice, d.id, { version: d.version, place: 'cloud' }))
    expect(c).toMatchObject({ state: 'waiting', place: 'cloud', version: d.version + 1 })
    expect(code(await works.confirm(alice, d.id, { version: c.version }))).toBe('WORK_STATE')
  })

  it('下書きをやめると、もう任せられない', async () => {
    const d = ok(await works.create(alice, input({ source: 'phone', conversationId: null, confirm: false })))
    expect(ok(works.drop(alice, d.id, { version: d.version })).state).toBe('dropped')
    expect(code(await works.confirm(alice, d.id, { version: d.version + 1 }))).toBe('WORK_STATE')
  })

  it('答えが届かなかった［任せる］のあとの［やめる］：できていればその仕事が返り、無ければ、遅れて届いた［任せる］も仕事にならない', async () => {
    const made = ok(await works.create(alice, input({ ref: 'card-lost' })))
    expect(ok(works.withdraw(alice, input({ ref: 'card-lost' })))).toMatchObject({ id: made.id, state: 'waiting', can: { stop: true } })
    const none = ok(works.withdraw(alice, input({ ref: 'card-late' })))
    expect(none.state).toBe('dropped')
    expect(ok(await works.create(alice, input({ ref: 'card-late' })))).toMatchObject({ id: none.id, state: 'dropped' })
    expect(works.runMayStart(CO, none.id)).toBe(false)
    // Another member's same ref is not touched; without a ref there is nothing to withdraw.
    expect(ok(works.withdraw(bob, input({ ref: 'card-lost' }))).id).not.toBe(made.id)
    expect(code(works.withdraw(alice, input({ ref: null })))).toBe('BAD_WORK')
    // A private folder and a missing one answer the same (never which it is).
    for (const [ref, folder] of [['card-priv', '経理部'], ['card-none', 'ない部']]) {
      expect(ok(works.withdraw(bob, input({ ref, inputs: [folder] })))).toMatchObject({ inputs: [], inputsHidden: 0 })
    }
  })

  it('［任せる］を確かめている途中に［やめる］が決まったら、その［任せる］は仕事を作らない（断られる条件でも同じ）', async () => {
    let go = () => {}
    const gate = new Promise<void>(r => { go = r })
    const slow = createWorkService({ ...deps, aiStops: () => ({ all: false, tools: [] }), placeExists: async () => { await gate; return true } })
    const late = slow.create(alice, input({ ref: 'card-race' }))
    connected = new Set()
    const withdrawn = ok(works.withdraw(alice, input({ ref: 'card-race' })))
    expect(withdrawn.state).toBe('dropped')
    connected = new Set(['u-alice'])
    go()
    expect(ok(await late)).toMatchObject({ id: withdrawn.id, state: 'dropped' })
  })

  it('［止める］はどの途中からでも効き、止めた仕事はデータベースでも二度と変わらない', async () => {
    const w = ok(await works.create(alice, input()))
    // A runner moved it meanwhile: the stop still wins (it stops at the version read now).
    db.prepare("UPDATE ai_works SET state = 'running', runner = 'pc', lease_until = ?, version = version + 1 WHERE company_id = ? AND id = ?").run('2099-01-01T00:00:00.000Z', CO, w.id)
    const s = ok(works.stop(alice, w.id))
    expect(s).toMatchObject({ state: 'stopped', runner: null, can: { stop: false } })
    expect(s.line).toBe('止めました。この仕事は、もう動きません。')
    expect(s.cloud).toBe('FINISHED')
    expect(code(works.stop(alice, w.id))).toBe('WORK_STATE')
    expect(() => db.prepare("UPDATE ai_works SET state = 'waiting' WHERE company_id = ? AND id = ?").run(CO, w.id)).toThrow(/finished work never changes/)
  })

  it('任せた人・会話のリンクは、あとから変えられない（データベースが断る）', async () => {
    const w = ok(await works.create(alice, input()))
    expect(() => db.prepare("UPDATE ai_works SET user_id = 'u-bob' WHERE company_id = ? AND id = ?").run(CO, w.id)).toThrow(/fixed column/)
    expect(() => db.prepare("UPDATE ai_works SET conversation_id = 'other' WHERE company_id = ? AND id = ?").run(CO, w.id)).toThrow(/fixed column/)
  })

  it('記録には、仕事の言葉も読むフォルダも書かない（番号と短いコードだけ）', async () => {
    logged.length = 0
    const w = ok(await works.create(alice, input({ inputs: ['経理部'] })))
    works.stop(alice, w.id)
    const all = logged.join('\n')
    expect(all).toContain(w.id)
    for (const word of ['競合', '経理部', '比較表', 'conv-1']) expect(all).not.toContain(word)
  })
})

describe('動く場所：始まる場所にだけ任せられ、始まらないなら作る前に理由と代わりにすることを言う', () => {
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM ai_works WHERE company_id = ?').get(CO) as Json).n as number
  const refusedWith = async (o: Record<string, unknown>, reason: string, service = works) => {
    const before = count()
    const r = await service.create(alice, input(o)) as Json
    expect(r).toMatchObject({ ok: false, body: { code: 'WORK_CANNOT_START', reason } })
    expect(count()).toBe(before)
    return r.body.error as string
  }

  it('会社の中のものだけを読む仕事は、クラウドだけを出し、前のアプリの「自動」もそのままクラウドで始まるのを待つ', async () => {
    expect(ok(await works.start(alice, undefined, undefined))).toEqual({ places: ['cloud'], reason: null, text: '', work: null })
    const w = ok(await works.create(alice, input({ place: undefined })))
    expect(w).toMatchObject({ place: 'auto', cloud: null, line: '始まるのを待っています。PCを閉じていても、クラウドで始められます。' })
  })

  it('PCにあるものを使う仕事は、どの場所でも作らず、そのPCの相談で頼むよう言う', async () => {
    const start = ok(await works.start(alice, 'this_pc', null))
    expect(start).toMatchObject({ places: [], reason: 'NEEDS_THIS_PC' })
    expect(start.text).toContain('そのPCのアプリの相談で')
    for (const place of ['auto', 'pc', 'cloud']) expect(await refusedWith({ kind: 'this_pc', place }, 'NEEDS_THIS_PC')).toBe(start.text)
  })

  it('前のアプリの「このPCのみ」は、作らずに断り、もう一度カードを出して「クラウド」を選ぶよう言う', async () => {
    expect(await refusedWith({ place: 'pc' }, 'PC_ONLY')).toContain('もう一度出してもらい')
  })

  it('契約をつないでいない人・用意していないサーバー・AI を止められた人にも、作る前に理由を言う', async () => {
    connected = new Set()
    expect(await refusedWith({}, 'NOT_CONNECTED')).toContain('「クラウドで動かす」')
    connected = new Set(['u-alice'])
    await refusedWith({}, 'NOT_OFFERED', createWorkService({ ...deps, handoff: null, aiStops: () => ({ all: false, tools: [] }) }))
    stops = { 'u-alice': { all: false, tools: ['write'] } }
    try { expect(await refusedWith({ place: 'cloud' }, 'STOPPED')).toBe(AI_STOPPED_WORDS) } finally { stops = {} }
  })

  it('つないであるかは実行係に聞く。つないでいないと答えたら断り、答えが無いときは断らない', async () => {
    let answer: () => Promise<boolean | null> = async () => false
    const asking = createWorkService({ ...deps, handoff: { ...deps.handoff, connectedNow: () => answer() }, aiStops: () => ({ all: false, tools: [] }) })
    await refusedWith({}, 'NOT_CONNECTED', asking)
    expect(ok(await asking.start(alice, 'company', null)).reason).toBe('NOT_CONNECTED')
    for (const silent of [async () => null, async () => { throw new Error('down') }]) {
      answer = silent
      expect(code(await asking.create(alice, input()))).toBe('ok')
    }
  })

  it('このカードがもう作った仕事は、任せる前の問い合わせで今の姿のまま返す（本人の物だけ）。断る時より先に答える', async () => {
    const w = ok(await works.create(alice, input({ ref: 'card-start' })))
    expect(ok(await works.start(alice, 'company', 'card-start')).work).toMatchObject({ id: w.id, state: 'waiting' })
    expect(ok(await works.start(bob, 'company', 'card-start')).work).toBeNull()
    expect(ok(await works.create(alice, input({ ref: 'card-start', place: 'pc' }))).id).toBe(w.id)
  })

  it('前から「このPCのみ」・PCにあるものを使う形で待っている仕事には、始まらないことと、できることを言う', async () => {
    const w = ok(await works.create(alice, input()))
    db.prepare("UPDATE ai_works SET place = 'pc' WHERE company_id = ? AND id = ?").run(CO, w.id)
    const kept = ok(works.get(alice, w.id))
    expect(kept.can).toMatchObject({ toCloud: true, stop: true })
    expect(kept.line).toContain('［クラウドで始める］')
    // Never moved without the place named; not by another member.
    expect(code(await works.confirm(alice, w.id, { version: kept.version }))).toBe('WORK_STATE')
    expect(code(await works.confirm(bob, w.id, { version: kept.version, place: 'cloud' }))).toBe('WORK_NOT_FOUND')
    // The cloud cannot take it: no such button, the stop is what is left.
    connected = new Set()
    expect(ok(works.get(alice, w.id))).toMatchObject({ can: { toCloud: false, stop: true } })
    expect(ok(works.get(alice, w.id)).line).toContain('［止める］')
    connected = new Set(['u-alice'])
    db.prepare("INSERT INTO ai_works (company_id, id, user_id, title, goal, inputs, done_when, checker_id, place, kind, source, state, version, created_at, updated_at) SELECT company_id, 'wk_' || lower(hex(randomblob(16))), user_id, 'PCの仕事', goal, inputs, done_when, checker_id, 'pc', 'this_pc', source, 'waiting', 1, created_at, updated_at FROM ai_works WHERE id = ?").run(w.id)
    const local = ok(works.list(alice, 'mine')).works.find((x: Json) => x.title === 'PCの仕事')!
    expect(local).toMatchObject({ cloud: 'NEEDS_THIS_PC', can: { toCloud: false, stop: true } })
    expect(local.line).toBe('まだ始まっていません。あなたのPCにあるものを使う仕事は、まだ任せられません。そのPCのアプリの相談で、AI にそのまま頼んでください。この仕事は［止める］で終わりにできます。')
    expect(code(await works.confirm(alice, local.id, { version: 1, place: 'cloud' }))).toBe('WORK_CANNOT_START')
  })

  it('始められなくなった下書きは［任せる］を出さず、理由を言う', async () => {
    const d = ok(await works.create(alice, input({ source: 'phone', conversationId: null, confirm: false })))
    connected = new Set()
    const now = ok(works.get(alice, d.id))
    expect(now.can).toMatchObject({ confirm: false, drop: true })
    expect(now.line).toContain('つながっていません')
    expect(code(await works.confirm(alice, d.id, { version: d.version }))).toBe('WORK_CANNOT_START')
  })
})

describe('道：セッションだけが通る', () => {
  const app = new Hono().route('/api/companies/:companyId', worksRoute)
  const call = (path: string, init?: RequestInit) => app.request(`/api/companies/${CO}${path}`, init)

  it('ログインしていなければ 401、会社のメンバーでなければ 404', async () => {
    currentUser.id = null
    expect((await call('/me/works')).status).toBe(401)
    currentUser.id = 'u-stranger'
    expect((await call('/me/works')).status).toBe(404)
  })

  it('一度もつないだことのない人には、実行係に届かないときも任せる前に断り、何も残さない（「自動」でも。PC が引き取る仕組みはない）', async () => {
    currentUser.id = 'u-bob'
    const count = () => (db.prepare("SELECT COUNT(*) AS n FROM ai_works WHERE user_id = 'u-bob'").get() as { n: number }).n
    const before = count()
    for (const place of ['auto', 'cloud']) {
      const made = await call('/me/works', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input({ inputs: [], place })) })
      expect([made.status, await made.json()]).toMatchObject([409, { code: 'WORK_CANNOT_START', reason: 'NOT_CONNECTED' }])
    }
    expect(count()).toBe(before)
  })

  it('本人がつながりを切ると、実行係に届かなくても新しい仕事は任せられなくなり、「消した」とは言わない', async () => {
    currentUser.id = 'u-bob'
    const runners = sqliteMemberRunners(db)
    const number = runners.numberFor(CO, 'u-bob', 'm-runner-of-bob', TS)
    const hand = () => call('/me/works', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input({ inputs: [] })) })
    const made = ((await (await hand()).json()) as Json).data
    expect(made).toMatchObject({ state: 'waiting', cloud: null })
    const jobs = new Hono().route('/api/companies/:companyId', jobsRoute)
    const mine = (method: string) => jobs.request(`/api/companies/${CO}/me/cloud-runner`, { method })
    const cut = await mine('DELETE')
    expect([cut.status, await cut.json()]).toEqual([200, { success: true, data: { removed: false } }])
    expect(runners.removed(number)).toBe(true)
    expect((await (await mine('GET')).json() as Json).data).toMatchObject({ setUp: true, connected: false, removing: true })
    expect(await (await hand()).json()).toMatchObject({ code: 'WORK_CANNOT_START', reason: 'NOT_CONNECTED' })
    // What was handed over stays, and says why it does not start.
    const kept = ((await (await call(`/me/works/${made.id}`)).json()) as Json).data
    expect(kept).toMatchObject({ state: 'waiting', cloud: 'NOT_CONNECTED' })
    expect(kept.line).toContain('つながっていません')
  })

  it('本人のセッションで任せ、一覧に1件として出る（つないだことがあれば、実行係がいま答えなくても任せられる）', async () => {
    currentUser.id = 'u-carol'
    sqliteMemberRunners(db).numberFor(CO, 'u-carol', 'm-runner-of-carol', TS)
    const made = await call('/me/works', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input({ inputs: [] })) })
    expect(made.status).toBe(201)
    const w = (await made.json() as Json).data
    const list = await call('/me/works?view=mine')
    expect(list.headers.get('Cache-Control')).toBe('no-store')
    expect(((await list.json()) as Json).data.works.map((x: Json) => x.id)).toEqual([w.id])
    const stopped = await call(`/me/works/${w.id}/stop`, { method: 'POST' })
    expect(((await stopped.json()) as Json).data.state).toBe('stopped')
    void carol
  })
})
