/**
 * Remove a member's runner record when they leave (db/schema/member-runners.ts, services/jobs/runner-removals.ts): the mark is
 * made by whatever ends the membership, says nothing of whose it was, outlives the company, and is asked again until the
 * runner confirms. Each guard was broken once and its test failed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteMemberRunners } from '../../src/adapters/sqlite/member-runners'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { createRunnerRemovals } from '../../src/services/jobs/runner-removals'
import { earlierRunnerNumber, newRunnerNumber } from '../../src/lib/cloud-runner-number'
import { RUNNER_ID_RE } from '../../../shared/core/cloud-runs'

const TS = '2026-12-21T00:00:00.000Z'
const HOUR = 60 * 60_000
let conn: Database.Database
let runners: ReturnType<typeof sqliteMemberRunners>
let nowMs: number
const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }

const addCompany = (id: string) => conn.prepare("INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, 'u-owner', ?, ?)").run(id, id, id, TS, TS)
const join = (co: string, user: string) => conn.prepare("INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, 'member', ?, ?)").run(`${co}-${user}`, user, co, TS, TS)
const leave = (co: string, user: string) => sqliteMembershipRepository(conn).delete(co, user)
const connect = (co: string, user: string) => runners.numberFor(co, user, newRunnerNumber(), TS)
const marks = () => conn.prepare('SELECT * FROM ai_cloud_runner_removals ORDER BY runner_id').all() as Array<Record<string, unknown>>

/** A runner side that answers as told, and the lines the operator reads. */
function sweeper(answer: (id: string) => Promise<boolean>) {
  const asked: string[] = []
  const lines: Array<{ what: string; fields: unknown }> = []
  const write = (_tag: string, what: string, fields?: unknown) => { lines.push({ what, fields }) }
  const removals = createRunnerRemovals({ runners, clock, log: { info: write, warn: write } as never, remover: { remove: id => { asked.push(id); return answer(id) } } })
  return { asked, lines, sweep: removals.sweep, disconnect: removals.disconnect }
}

beforeEach(() => {
  conn = new Database(':memory:')
  conn.pragma('foreign_keys = ON')
  initDatabase(conn)
  runners = sqliteMemberRunners(conn)
  nowMs = Date.now()
  addCompany('co')
  join('co', 'u-1')
})

describe('会社を離れたら、その人の実行係の記録を消す印が付く', () => {
  it('メンバーを外したときも、会社を消したとき（メンバーは連動して消える）も付き、会社が消えても印は残る', () => {
    const removed = connect('co', 'u-1')
    addCompany('co-2')
    join('co-2', 'u-1')
    const withCompany = connect('co-2', 'u-1')
    leave('co', 'u-1')
    expect(marks().map(m => m.runner_id)).toEqual([removed])
    conn.prepare("DELETE FROM companies WHERE id = 'co-2'").run()
    expect(marks().map(m => m.runner_id).sort()).toEqual([removed, withCompany].sort())
  })

  it('印にあるのは番号と時刻だけで、会社も人も分からない', () => {
    connect('co', 'u-1')
    leave('co', 'u-1')
    expect(Object.keys(marks()[0]).sort()).toEqual(['asked_at', 'confirmed_at', 'marked_at', 'runner_id', 'warned_at'])
    expect(JSON.stringify(marks())).not.toMatch(/u-1|"co"/)
  })

  it('つないだことのない人が離れても、印は付かない', () => {
    leave('co', 'u-1')
    expect(marks()).toEqual([])
  })

  it('戻ってきた人の番号は新しく、前の番号や会社と人からは作れない。いる間は同じ番号のまま', async () => {
    const before = connect('co', 'u-1')
    expect(connect('co', 'u-1')).toBe(before)
    leave('co', 'u-1')
    join('co', 'u-1')
    expect(runners.numberOf('co', 'u-1')).toBeNull()
    const after = connect('co', 'u-1')
    expect(after).toMatch(RUNNER_ID_RE)
    expect([before, earlierRunnerNumber('co', 'u-1')]).not.toContain(after)
    // The removal is of the earlier number only: what they connected again is not touched.
    const s = sweeper(async () => true)
    await s.sweep()
    expect(s.asked).toEqual([before])
    expect(runners.numberOf('co', 'u-1')).toBe(after)
    expect([runners.removed(before), runners.removed(after)]).toEqual([true, false])
  })
})

describe('版が上がったとき', () => {
  const beforeTheUpgrade = () => conn.exec('DROP TABLE ai_cloud_member_runners; DROP TABLE ai_cloud_runner_removals')
  /** What the builds before gave co / u-1 and co / u-left: these must never change (a member of that day is connected there). */
  const U_1 = 'm853a4caf5480f22a0fd68714f13976129e0a6c59'
  const waited = (co: string, user: string) => conn.prepare('INSERT INTO ai_cloud_quota_waits (company_id, user_id, until, updated_at) VALUES (?, ?, ?, ?)').run(co, user, TS, TS)

  const delivered = (co: string, user: string) => conn.prepare(`INSERT INTO ai_cloud_deliveries (company_id, id, occurrence_id, attempt, user_id, state, deadline_at, night, minutes, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, 'ended', ?, '2026-12-20', 30, ?, ?)`).run(co, `d-${user}`, `o-${user}`, user, TS, TS, TS)

  it('今いる人は今の番号のまま（つなぎ直さない）。すでに離れた人は、実行係を使った跡があれば印が付く', () => {
    beforeTheUpgrade()
    delivered('co', 'u-1')
    delivered('co', 'u-left')
    waited('co', 'u-waited')
    initDatabase(conn)
    expect(runners.numberOf('co', 'u-1')).toBe(U_1)
    expect(marks().map(m => m.runner_id).sort()).toEqual([earlierRunnerNumber('co', 'u-left'), earlierRunnerNumber('co', 'u-waited')].sort())
  })

  it('2回目の起動では何も足さない（あとから入った人・戻った人に、前の作り方の番号を付けない）', () => {
    join('co', 'u-2')
    initDatabase(conn)
    expect(runners.numberOf('co', 'u-2')).toBeNull()
  })
})

describe('実行係が「消した」と言うまで頼み直す', () => {
  it('届かないうちは印を残して次の見回りで頼み、確かめたらもう頼まない（番号は使えないまま）', async () => {
    const id = connect('co', 'u-1')
    leave('co', 'u-1')
    let up = false
    const s = sweeper(async () => { if (!up) throw new Error('unreachable'); return true })
    await s.sweep()
    expect(runners.toRemove(10)).toEqual([id])
    up = true
    await s.sweep()
    await s.sweep()
    expect(s.asked).toEqual([id, id])
    expect(runners.toRemove(10)).toEqual([])
    expect(runners.removed(id)).toBe(true)
  })

  it('答えない実行係がいくつあっても、ほかの番は必ず来る', async () => {
    for (let i = 0; i < 25; i++) { join('co', `u-x${i}`); connect('co', `u-x${i}`); leave('co', `u-x${i}`) }
    const s = sweeper(async () => false)
    for (let i = 0; i < 3; i++) { await s.sweep(); nowMs += 60_000 }
    expect(new Set(s.asked).size).toBe(25)
  })

  it('24時間たっても確かめられないときだけ、件数と一番古い待ち時間を運用者のログに出す。1日に1回まで', async () => {
    const id = connect('co', 'u-1')
    leave('co', 'u-1')
    const s = sweeper(async () => false)
    nowMs += 23 * HOUR
    await s.sweep()
    expect(s.lines).toEqual([])
    nowMs += 2 * HOUR
    await s.sweep()
    nowMs += 23 * HOUR
    await s.sweep()
    // A restarted server does not tell again either: it is kept with the marks.
    const restarted = sweeper(async () => false)
    await restarted.sweep()
    expect(s.lines).toEqual([{ what: 'runner records wait to be removed', fields: { count: 1, oldest: '25h' } }])
    expect(restarted.lines).toEqual([])
    nowMs += 2 * HOUR
    await s.sweep()
    expect(s.lines).toHaveLength(2)
    expect(JSON.stringify(s.lines)).not.toContain(id)
  })

  it('クラウド実行を使わないサーバーでは、頼みも知らせもしない（印は待つ）', async () => {
    const id = connect('co', 'u-1')
    leave('co', 'u-1')
    nowMs += 48 * HOUR
    const lines: unknown[] = []
    await createRunnerRemovals({ runners, clock, remover: null, log: { info: () => {}, warn: () => { lines.push(1) } } as never }).sweep()
    expect(lines).toEqual([])
    expect(runners.toRemove(10)).toEqual([id])
  })
})

describe('本人がつながりを切る（離れた時と同じ消し方・同じ頼み直し）', () => {
  it('実行係が「消した」と言ったときだけ済みと答える。番号はすぐ使えなくなり、だれの物かは残らない', async () => {
    const id = connect('co', 'u-1')
    const s = sweeper(async () => true)
    expect(await s.disconnect('co', 'u-1')).toBe(true)
    expect(s.asked).toEqual([id])
    expect([runners.numberOf('co', 'u-1'), runners.removed(id), runners.removing('co', 'u-1')]).toEqual([null, true, false])
    expect(conn.prepare('SELECT * FROM ai_cloud_member_disconnects').all()).toEqual([])
    await s.sweep()
    expect(s.asked).toHaveLength(1)
  })

  it('届かないときは済みと言わず、見回りが消しにいく。確かめるまでは本人の画面に「まだ」と出せる', async () => {
    const id = connect('co', 'u-1')
    let up = false
    const s = sweeper(async () => { if (!up) throw new Error('unreachable'); return true })
    expect(await s.disconnect('co', 'u-1')).toBe(false)
    expect([runners.numberOf('co', 'u-1'), runners.removed(id), runners.removing('co', 'u-1')]).toEqual([null, true, true])
    // Pressed again before it is confirmed: still not done.
    expect(await s.disconnect('co', 'u-1')).toBe(false)
    // Connected again meanwhile: the new one is theirs, and only the earlier one is removed.
    const after = connect('co', 'u-1')
    expect(runners.removing('co', 'u-1')).toBe(true)
    up = true
    await s.sweep()
    expect(runners.removing('co', 'u-1')).toBe(false)
    expect(runners.numberOf('co', 'u-1')).toBe(after)
    expect(s.asked).not.toContain(after)
  })

  it('答えの遅い実行係を、押した人は8秒より長く待たない。遅れて来た返事も数える', async () => {
    const id = connect('co', 'u-1')
    let answer: (gone: boolean) => void = () => {}
    const s = sweeper(() => new Promise(resolve => { answer = resolve }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const pressed = s.disconnect('co', 'u-1')
      await vi.advanceTimersByTimeAsync(8_000)
      expect(await pressed).toBe(false)
      answer(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(runners.toRemove(10)).not.toContain(id)
      expect(runners.removing('co', 'u-1')).toBe(false)
    } finally { vi.useRealTimers() }
  })

  it('切ったあと、消える前に会社を離れても、頼み直しは続き、本人との結びつきは消える', async () => {
    const id = connect('co', 'u-1')
    const s = sweeper(async () => false)
    await s.disconnect('co', 'u-1')
    leave('co', 'u-1')
    expect(runners.toRemove(10)).toEqual([id])
    expect(conn.prepare('SELECT * FROM ai_cloud_member_disconnects').all()).toEqual([])
  })
})
