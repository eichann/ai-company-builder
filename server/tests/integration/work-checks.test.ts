/**
 * 任せた仕事's check (概念の棚卸し 12-21 2-8, owner decision 7), over the composed services (the real run core and record engine):
 * a work whose checker is another member asks them with one やること, theirs alone; its 完了 ends the work. A work its requester
 * checks makes none. Each test names the decision it guards; each guard was broken once and its test failed.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))
import { db, initDatabase } from '../../src/db'
import { createServices } from '../../src/composition'
import { sqliteWorks } from '../../src/adapters/sqlite/works'
import { fakeCloudRunnerStarter } from '../helpers/fake-cloud-runner-starter'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'wc-co'
const TS = '2026-12-21T00:00:00.000Z'
const owner = { companyId: CO, userId: 'wc-owner', role: 'owner' as const }
const alice = { companyId: CO, userId: 'wc-alice', role: 'member' as const }
const bob = { companyId: CO, userId: 'wc-bob', role: 'member' as const }
vi.stubEnv('CLOUD_RUNNER_FOLLOW_UPS', 'on')
const starter = fakeCloudRunnerStarter(() => ({ accepted: true, runnerId: 'runner-wc-alice', externalStartId: 'start-1' }))
const { works, aiRuns, records, recordEngine } = createServices(db, undefined, { cloudRunnerStarter: starter })

const ok = <T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
/** A work of alice's, run once by her cloud runner to its end. */
async function finished(checker: string | null, title = '競合の比較表'): Promise<Json> {
  const w = ok(await works.create(alice, { title, goal: '競合を比べる', inputs: [], doneWhen: '表がある', place: 'cloud', kind: 'company', source: 'chat', confirm: true, checker })) as Json
  const { run } = ok(await aiRuns.claimCloudWork(alice, w.id, 'runner-wc-alice'))
  ok(aiRuns.finish(alice, run.id, { generation: run.generation, outcome: 'done', result: 'A社の利益率は秘密の数字です', conversation: 'conv-turn-1' }, 'cloud-runner'))
  return ok(works.get(alice, w.id))
}
const taskIdOf = (workId: string) => (db.prepare('SELECT check_task_id AS t FROM ai_works WHERE company_id = ? AND id = ?').get(CO, workId) as { t: string | null }).t
const taskState = (id: string) => db.prepare('SELECT state, version, fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json
const human = (userId: string) => ({ id: userId, kind: 'human' as const, source: null })

beforeAll(async () => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, TS, TS)
  for (const m of [owner, alice, bob]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, TS, TS)
  db.prepare('INSERT INTO ai_cloud_member_runners (company_id, user_id, runner_id, created_at) VALUES (?, ?, ?, ?)').run(CO, alice.userId, 'runner-wc-alice', TS)
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)
  db.prepare("INSERT INTO record_settings (company_id, enabled, updated_by, updated_at) VALUES (?, 1, ?, ?) ON CONFLICT (company_id) DO UPDATE SET enabled = 1").run(CO, owner.userId, TS)
  await records.refreshIndex(owner)
})

describe('確かめが要る任せた仕事（確かめる人が別の人）は、その人のやることとつながり、完了で終わる', () => {
  it('できあがると確かめる人だけのやることが1つでき、できたものの中身は入らない', async () => {
    const w = await finished(bob.userId)
    expect(w.state).toBe('check')
    const id = taskIdOf(w.id) as string
    const seen = ok(await records.get(bob, id)) as Json
    expect(seen.record).toMatchObject({ title: '確かめる：競合の比較表' })
    expect(JSON.stringify([seen, taskState(id)])).not.toContain('秘密の数字')
    expect(JSON.parse(taskState(id).fields)).toMatchObject({ assignee: bob.userId, requested_by: bob.userId })
    // What was asked is on it (two works of one title are told apart), and no notice was sent (it is in 「あなたの番」).
    expect(JSON.stringify(seen)).toContain('競合を比べる')
    expect(db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE company_id = ? AND user_id = ?').get(CO, bob.userId)).toEqual({ n: 0 })
    // The requester and the owner do not read it: it is the checker's own.
    expect((await records.get(alice, id)).ok).toBe(false)
    expect((await records.get(owner, id)).ok).toBe(false)
  })

  it('確かめる人が完了にすると、仕事も終わる（まだ終わっていない仕事の数からも外れる）', async () => {
    const w = await finished(bob.userId)
    const id = taskIdOf(w.id) as string
    ok(await recordEngine.act(bob, human(bob.userId), id, 'complete', { expectedVersion: taskState(id).version }))
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'done', line: '確認が済みました。', result: 'A社の利益率は秘密の数字です' })
  })

  it('頼んだ本人が確かめる仕事では、やることを作らない', async () => {
    const w = await finished(null)
    expect(w.state).toBe('check')
    expect(taskIdOf(w.id)).toBeNull()
  })

  it('確かめる前に止めた仕事のやることは下げる。済んだやることは触らない', async () => {
    const w = await finished(bob.userId)
    const id = taskIdOf(w.id) as string
    ok(works.stop(alice, w.id))
    expect(taskState(id).state).toBe('dismissed')
    const other = await finished(bob.userId)
    const otherTask = taskIdOf(other.id) as string
    ok(await recordEngine.act(bob, human(bob.userId), otherTask, 'dismiss', { expectedVersion: taskState(otherTask).version }))
    const version = taskState(otherTask).version
    ok(works.stop(alice, other.id))
    expect(taskState(otherTask)).toMatchObject({ state: 'dismissed', version })
  })

  it('確かめる前に［続けて頼む］と、前のやることは下がり、次のできあがりで新しく1つできる', async () => {
    const w = await finished(bob.userId)
    const first = taskIdOf(w.id) as string
    ok(await works.followUp(alice, w.id, { version: w.version, note: '価格の列も足して' }))
    expect(taskState(first).state).toBe('dismissed')
    expect(taskIdOf(w.id)).toBeNull()
    const { run } = ok(await aiRuns.claimCloudWork(alice, w.id, 'runner-wc-alice'))
    ok(aiRuns.finish(alice, run.id, { generation: 1, outcome: 'done', result: 'v2', turn: 2, continued: 'conv-turn-1' }, 'cloud-runner'))
    const second = taskIdOf(w.id) as string
    expect(second).not.toBe(first)
    expect(taskState(second).state).toBe('todo')
  })

  it('確かめる人が完了にした直後に止まって仕事に伝わっていなくても、続けて頼むとその完了が勝つ', async () => {
    const w = await finished(bob.userId)
    const id = taskIdOf(w.id) as string
    const missed = vi.spyOn(works, 'checkActed').mockImplementation(() => {})
    try {
      ok(await recordEngine.act(bob, human(bob.userId), id, 'complete', { expectedVersion: taskState(id).version }))
    } finally { missed.mockRestore() }
    expect(await works.followUp(alice, w.id, { version: w.version, note: '価格の列も足して' })).toMatchObject({ ok: false, body: { code: 'WORK_CHANGED' } })
    expect(ok(works.get(alice, w.id)).state).toBe('done')
  })

  it('確かめる人が渡した相手が完了にしても、確かめたことにはならない。確かめる人がやり直して完了にすると終わる', async () => {
    const w = await finished(bob.userId)
    const id = taskIdOf(w.id) as string
    // Handed to someone else (as if shared and reassigned): their 完了 is not the checker's check.
    db.prepare('UPDATE records SET personal_owner = NULL WHERE company_id = ? AND id = ?').run(CO, id)
    db.prepare("UPDATE record_state SET fields = json_set(fields, '$.assignee', ?) WHERE company_id = ? AND record_id = ?").run(owner.userId, CO, id)
    ok(await recordEngine.act(owner, human(owner.userId), id, 'complete', { expectedVersion: taskState(id).version }))
    // The checker changing the finished やること (its tags) is no check either.
    ok(await recordEngine.act(bob, human(bob.userId), id, 'set_tags', { expectedVersion: taskState(id).version, args: { tags: ['あとで'] } }))
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id)).state).toBe('check')
    ok(await recordEngine.act(bob, human(bob.userId), id, 'reopen', { expectedVersion: taskState(id).version }))
    ok(await recordEngine.act(bob, human(bob.userId), id, 'complete', { expectedVersion: taskState(id).version }))
    expect(ok(works.get(alice, w.id)).state).toBe('done')
  })

  it('できあがった時に作れなかったやることは、作れるようになったら次の見回りで1つだけ作る', async () => {
    db.prepare('UPDATE record_settings SET enabled = 0 WHERE company_id = ?').run(CO)
    const w = await finished(bob.userId)
    expect(taskIdOf(w.id)).toBeNull()
    db.prepare('UPDATE record_settings SET enabled = 1 WHERE company_id = ?').run(CO)
    await works.sweep(CO)
    const id = taskIdOf(w.id) as string
    expect(taskState(id).state).toBe('todo')
    await works.sweep(CO)
    expect(taskIdOf(w.id)).toBe(id)
  })

  it('見回りは1ページぶんで止まらず、後ろの仕事まで見る', async () => {
    const ids = [await finished(bob.userId), await finished(bob.userId), await finished(bob.userId)].map(w => w.id)
    const store = sqliteWorks(db)
    db.prepare('UPDATE ai_works SET check_task_id = NULL WHERE company_id = ? AND id IN (?, ?, ?)').run(CO, ...ids)
    const seen: string[] = []
    for (let page = store.checksNotAsked(CO, 1); page.length > 0; page = store.checksNotAsked(CO, 1, page[0])) seen.push(page[0].id)
    expect(seen).toEqual(expect.arrayContaining(ids))
    expect(new Set(seen).size).toBe(seen.length)
  })

  it.each(['review', 'preparing'])('確かめる人の手を離れているやること（%s）も、仕事が止まれば下がる', async (state) => {
    const w = await finished(bob.userId)
    const id = taskIdOf(w.id) as string
    db.prepare("UPDATE record_state SET state = ? WHERE company_id = ? AND record_id = ?").run(state, CO, id)
    ok(works.stop(alice, w.id))
    expect(taskState(id).state).toBe('dismissed')
  })

  it('ほかのやることを完了にしても、仕事は動かない', async () => {
    const w = await finished(bob.userId)
    works.checkActed(CO, { type: 'task', entry: { recordId: 'task-somebodyelse00', toState: 'done' } })
    works.checkActed(CO, { type: 'task', entry: { recordId: taskIdOf(w.id) as string, toState: 'in_progress' } })
    expect(ok(works.get(alice, w.id)).state).toBe('check')
  })

  it('完了の知らせを取りこぼしたあと確かめる人がやり直したら、見回りも続けて頼むも、仕事を終わりにしない', async () => {
    const w = await finished(bob.userId)
    const id = taskIdOf(w.id) as string
    const missed = vi.spyOn(works, 'checkActed').mockImplementation(() => {})
    try {
      ok(await recordEngine.act(bob, human(bob.userId), id, 'complete', { expectedVersion: taskState(id).version }))
      ok(await recordEngine.act(bob, human(bob.userId), id, 'reopen', { expectedVersion: taskState(id).version }))
    } finally { missed.mockRestore() }
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id)).state).toBe('check')
    ok(await works.followUp(alice, w.id, { version: w.version, note: '価格の列も足して' }))
    expect(ok(works.get(alice, w.id)).state).toBe('waiting')
  })

  it('完了の知らせを取りこぼしたあとで止めても、確かめる人の完了が勝ち、仕事は終わったまま', async () => {
    const w = await finished(bob.userId)
    const id = taskIdOf(w.id) as string
    const missed = vi.spyOn(works, 'checkActed').mockImplementation(() => {})
    try {
      ok(await recordEngine.act(bob, human(bob.userId), id, 'complete', { expectedVersion: taskState(id).version }))
    } finally { missed.mockRestore() }
    expect(works.stop(alice, w.id)).toMatchObject({ ok: false })
    expect(ok(works.get(alice, w.id)).state).toBe('done')
    expect(taskState(id).state).toBe('done')
  })

  it('取りこぼしたあと確かめる人がやり直していたら、止めると止まる（昔の完了は確かめたことにならない）', async () => {
    const w = await finished(bob.userId)
    const id = taskIdOf(w.id) as string
    const missed = vi.spyOn(works, 'checkActed').mockImplementation(() => {})
    try {
      ok(await recordEngine.act(bob, human(bob.userId), id, 'complete', { expectedVersion: taskState(id).version }))
      ok(await recordEngine.act(bob, human(bob.userId), id, 'reopen', { expectedVersion: taskState(id).version }))
    } finally { missed.mockRestore() }
    ok(works.stop(alice, w.id))
    expect(ok(works.get(alice, w.id)).state).toBe('stopped')
    expect(taskState(id).state).toBe('dismissed')
  })

  it('完了の知らせを取りこぼしても、次の見回りで仕事が終わる', async () => {
    const w = await finished(bob.userId)
    const id = taskIdOf(w.id) as string
    const missed = vi.spyOn(works, 'checkActed').mockImplementation(() => {})
    try {
      ok(await recordEngine.act(bob, human(bob.userId), id, 'complete', { expectedVersion: taskState(id).version }))
    } finally { missed.mockRestore() }
    expect(ok(works.get(alice, w.id)).state).toBe('check')
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id)).state).toBe('done')
  })

  it.each([
    ['会社が記録を使わない', () => db.prepare('UPDATE record_settings SET enabled = 0 WHERE company_id = ?').run(CO), () => db.prepare('UPDATE record_settings SET enabled = 1 WHERE company_id = ?').run(CO)],
    ['確かめる人が「やること」を使わない', () => db.prepare('INSERT INTO member_record_switches (company_id, user_id, choices, updated_at) VALUES (?, ?, ?, ?)').run(CO, bob.userId, JSON.stringify({ tasks: 'off' }), TS), () => db.prepare('DELETE FROM member_record_switches WHERE company_id = ?').run(CO)],
  ])('%s なら、やることは作らず、仕事は「確かめる仕事」に残る', async (_name, off, on) => {
    off()
    try {
      const w = await finished(bob.userId)
      expect(w.state).toBe('check')
      expect(taskIdOf(w.id)).toBeNull()
      expect(ok(works.list(bob, 'check')).works.map((x: Json) => x.id)).toContain(w.id)
    } finally { on() }
  })
})
