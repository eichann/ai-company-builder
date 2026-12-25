/**
 * The operator's read-only count of people's presses (`src/cli/press-counts.ts`, 段0 of 「慣れた仕事は、押さずに任せる」),
 * run as the operator runs it: its own process, DATA_DIR pointing at a made-up database.
 *
 * Guards:
 * - the database file is byte for byte the same afterwards, with nothing beside it;
 * - a count of one person is a range, never a number; a day only one person pressed on is not printed, nor left to be found
 *   by subtracting the printed days from the total;
 * - no person, department, title, site, address or digest is printed, and no owner-only or members-only record is counted;
 * - an AI's change and a migration's row are no press; a press covering several applications is one press;
 * - a day is the company's (a press at 23:30 UTC is the next day's in Japan), and each company's counts are its own.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { execFile } from 'child_process'
import { createHash } from 'crypto'
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { promisify } from 'util'
import { initDatabase } from '../../src/db'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const SERVER = join(__dirname, '../..')
const DAY_MS = 86_400_000
const ago = (days: number, time = '03:00:00.000') => `${new Date(Date.now() - days * DAY_MS).toISOString().slice(0, 10)}T${time}Z`
const jstDay = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10)
const HASH = `sha256:${'a'.repeat(64)}`
const HMAC = `hmac:${'b'.repeat(64)}`
const COMPANY_SKILL = '.claude/skills/order-copy'
const DEPARTMENT_SKILL = '秘密部/.claude/skills/secret-dept-skill'
let dir: string
let file: string
const digest = () => createHash('sha256').update(readFileSync(file)).digest('hex')

async function run(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  try {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/cli/press-counts.ts', ...args], { cwd: SERVER, env: { ...process.env, DATA_DIR: dir } })
    return { code: 0, out: stdout, err: stderr }
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string }
    return { code: e.code ?? -1, out: e.stdout ?? '', err: e.stderr ?? '' }
  }
}
/** One press of the run's first frame, born waiting as the server makes it, then made (`at` null: never). */
function pressAt(conn: Database.Database, runId: string, seq: number, user: string, at: string | null, state = 'used'): void {
  conn.prepare(`INSERT INTO browser_frame_presses (company_id, run_id, seq, frame_idx, fingerprint, press_token_hash, state, registered_at, expires_at, registered_mono_ms, registered_boot)
    VALUES ('co-a', ?, ?, 1, ?, ?, 'waiting', ?, ?, 1, 'b')`).run(runId, seq, 'c'.repeat(64), `t${seq}`, at ?? ago(5), at ?? ago(5))
  if (at === null) return
  const move = (sql: string, ...values: unknown[]) => conn.prepare(`UPDATE browser_frame_presses SET ${sql} WHERE company_id = 'co-a' AND run_id = ? AND seq = ?`).run(...values, runId, seq)
  move("state = 'pressed', pressed_by = ?, pressed_at = ?", user, at)
  move(state === 'used' ? "state = 'used', used_write = seq" : "state = 'gone'")
}
const linesOf = (out: string) => out.trimEnd().split('\n').map(l => l.trim())

beforeAll(() => {
  dir = makeTempDir('acb-press-counts-')
  file = join(dir, 'app.sqlite')
  const conn = new Database(file)
  initDatabase(conn)
  const put = (table: string, row: Record<string, unknown>) =>
    conn.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
  const T = ago(5)
  for (const co of ['co-a', 'co-b']) put('companies', { id: co, name: co, slug: co, owner_id: 'u-0', created_at: T, updated_at: T })

  let n = 0
  /** A record and one ledger row of it. */
  const change = (co: string, type: string, action: string, actor: string, over: Record<string, unknown> = {}, owner: string | null = null) => {
    const id = `${type}-${++n}`
    put('records', { company_id: co, id, type, title: '秘密商事の極秘案件', created_at: T, updated_at: T, personal_owner: owner })
    put('record_ledger', { company_id: co, record_id: id, version: 1, action, actor_id: actor, actor_kind: 'human', at: T, via: JSON.stringify({ plugin: 'sample-flow', version: '0.2.0' }), ...over })
  }
  // Two people, 12 presses, three of them (one person's) confirming what the AI proposed.
  for (let i = 0; i < 9; i++) change('co-a', 'deal', 'hold', 'u-saeki')
  for (let i = 0; i < 3; i++) change('co-a', 'deal', 'hold', 'u-mori', { proposed_by: 'ai' })
  // One person alone, 13 times.
  for (let i = 0; i < 13; i++) change('co-a', 'deal', 'resume', 'u-saeki')
  // ACB's own screen; and what is no press, too old, or nobody else's to know.
  for (const u of ['u-saeki', 'u-mori']) change('co-a', 'task', 'finish', u, { via: null })
  change('co-a', 'deal', 'by_ai', 'u-saeki', { actor_kind: 'ai' })
  change('co-a', 'deal', 'moved', 'u-saeki', { origin: 'migration' })
  change('co-a', 'deal', 'long_ago', 'u-saeki', { at: ago(90) })
  change('co-a', 'diary', 'owner_only', 'u-saeki', {}, 'u-saeki')
  change('co-a', 'diary', 'members_only', 'u-saeki', {}, '@members')
  change('co-a', 'deal', '秘密の操作', 'u-saeki')
  for (const u of ['u-1', 'u-2']) change('co-b', 'deal', 'hold', u)

  for (const skill of ['.claude/skills/other', DEPARTMENT_SKILL, COMPANY_SKILL]) {
    put('browser_skill_approvals', { company_id: 'co-a', skill_path: skill, declaration_hash: HASH, mode: 'pre_approved', how: 'approved', approved_by: 'u-0', approved_at: T })
  }
  let r = 0
  const frameRun = (skill: string | null, user: string, approval: 'card' | 'pre_approved') => {
    const id = `bf_${++r}`
    put('browser_frame_runs', {
      company_id: 'co-a', id, user_id: user, host: `secret-site-${r}.example.test`, source: skill ? 'skill' : 'adhoc', skill, declaration_hash: skill && HASH, files: skill && 'git:x', approval_seq: skill && 1,
      plan_hash: HASH, state: 'open', approval, approved_at: T, created_at: T, expires_at: T,
    })
    put('browser_frames', { company_id: 'co-a', run_id: id, idx: 1, method: 'POST', path: '/secret-address', fields: '{}', max: 9, confirm: 'person' })
    return id
  }
  /** A run with one press at each time given (null: registered, never pressed). */
  const presses = (skill: string, user: string, times: Array<string | null>, state = 'used') => {
    const id = frameRun(skill, user, 'pre_approved')
    times.forEach((at, i) => pressAt(conn, id, i + 1, user, at, state))
  }
  // Day 4: both people (one of them three times). Day 6: one person, late in the evening UTC (the next day in Japan).
  presses(COMPANY_SKILL, 'u-saeki', [ago(4), ago(4), ago(4), null])
  presses(COMPANY_SKILL, 'u-mori', [ago(4)])
  presses(COMPANY_SKILL, 'u-mori', [ago(7, '23:30:00.000')], 'gone')
  presses(DEPARTMENT_SKILL, 'u-saeki', [ago(4), ago(5)])
  frameRun(null, 'u-saeki', 'card')
  frameRun(null, 'u-mori', 'card')

  // Two applications by one press and one by another, sent by a Skill's run.
  const sender = frameRun(COMPANY_SKILL, 'u-saeki', 'pre_approved')
  const application = (id: string, user: string, batch: string | null) => {
    put('browser_requests', {
      company_id: 'co-a', id, user_id: user, origin: 'secret-origin', capability: 'submit', item: id, host: 'secret-site.example.test', pages: 1, version: 1,
      payload_digest: HMAC, parts: JSON.stringify([HMAC]), state: 'drafted', page_states: '["none"]', created_at: T,
    })
    conn.prepare("UPDATE browser_requests SET press_token_hash = 'tok' WHERE id = ?").run(id)
    conn.prepare("UPDATE browser_requests SET state = 'approved', pressed_version = 1, pressed_by = ?, pressed_at = ?, pressed_mono_ms = 1, pressed_boot = 'b', press_batch = ? WHERE id = ?").run(user, T, batch, id)
    conn.prepare("UPDATE browser_requests SET state = 'sending', sending_run_id = ?, admitted_at = ? WHERE id = ?").run(sender, T, id)
  }
  application('br_1', 'u-saeki', 'pb_1')
  application('br_2', 'u-saeki', 'pb_1')
  application('br_3', 'u-mori', null)
  conn.pragma('journal_mode = DELETE')
  conn.close()
})

describe('the count of people\'s presses', () => {
  it('counts per operation and per send, one person only as a range, and writes nothing', async () => {
    const before = digest()
    const { code, out, err } = await run()
    expect(err).toBe('')
    expect(code).toBe(0)
    const send = 'browser press skill order-copy version aaaaaaaa send 1'
    const dept = 'browser press department-skill#2 version aaaaaaaa send 1'
    expect(linesOf(out)).toEqual([
      'company co-a last 30 days',
      'screen unmarked task.finish changes 2 people 2',
      'screen plugin sample-flow deal.hold changes 12 people 2 on-ai-proposal 1-9',
      'screen plugin sample-flow deal.resume changes 10-49 (one person)',
      'screen plugin sample-flow deal.(unnamed) changes 1-9 (one person)',
      'browser start-card no-skill presses 2 people 2',
      `${send} presses 4 and on days of one person 1-9 people 2 person-days-with-one 1-9 with-several 1-9`,
      `${send} day ${jstDay(ago(4))} presses 4 people 2`,
      `${dept} presses 1-9 (one person) person-days-with-one 1-9 with-several 0`,
      'browser application-press card skill order-copy presses 2 applications 3 people 2',
      'company co-b last 30 days',
      'screen plugin sample-flow deal.hold changes 2 people 2',
    ])
    expect(out).not.toMatch(/[ぁ-んァ-ヶ一-龠]|u-|secret|example|hmac|秘密/)
    expect(digest()).toBe(before)
    expect(readdirSync(dir)).toEqual(['app.sqlite'])
  }, 60_000)

  it('cuts a day where the company is: 23:30 UTC and the next morning are one day in Japan', async () => {
    // The same evening press beside another person's the next morning makes a day of two people, printed as Japan's.
    const conn = new Database(file)
    const id = conn.prepare("SELECT id FROM browser_frame_runs WHERE user_id = 'u-saeki' AND skill = ? ORDER BY id LIMIT 1").pluck().get(COMPANY_SKILL)
    pressAt(conn, String(id), 9, 'u-saeki', ago(6))
    conn.close()
    const { out } = await run('co-a')
    expect(linesOf(out)).toContain(`browser press skill order-copy version aaaaaaaa send 1 day ${jstDay(ago(6))} presses 2 people 2`)
    // No day of one person is left: the numbers are whole again.
    expect(linesOf(out)).toContain('browser press skill order-copy version aaaaaaaa send 1 presses 6 people 2 person-days-with-one 3 with-several 1')
    expect(out).not.toContain('company co-b')
  }, 60_000)

  it('takes the days asked for, and refuses anything else without echoing it', async () => {
    expect(linesOf((await run('--days', '365', 'co-a')).out)).toContain('screen plugin sample-flow deal.long_ago changes 1-9 (one person)')
    for (const args of [['--days', '0'], ['--days', '秘密'], ['--days', '900'], ['co-a', '秘密']]) {
      const { code, out, err } = await run(...args)
      expect([code, out], args.join(' ')).toEqual([2, ''])
      expect(err).not.toContain('秘密')
    }
    expect(await run('秘密')).toMatchObject({ code: 1, out: '', err: 'No such company.\n' })
  }, 60_000)
})
