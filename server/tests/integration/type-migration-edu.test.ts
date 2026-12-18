/**
 * The first type migration end to end (型の移行 段C 順7; design 「ACB 最初の型の移行」 2026-12-12 §5): 「みらい学舎」's sixty
 * old 受講生 moved to 人物・受講契約・在籍 by the operator's commands (`runTypeMigrationCommand`) with the real conversion
 * (`TYPE_MIGRATION_CONVERSIONS`) on a database file — no server is started. 試す → 答えを渡す → 切り替える (stopped
 * half-way, then resumed) → 照合する → 戻す → もう一度移す, with the owner's recommended answers (1 部署ごとに分ける ·
 * 2 別の人 · 3 別の人 · 4 空欄で未確認 · 5 台帳に変更があればその日).
 *
 * Guards:
 * - every old id goes where the answer key says (the split company per place once answered), each contract 終了 only
 *   when everyone it was for has completed; 漏れゼロ;
 * - no new record is read by anyone who does not read each old record it comes from;
 * - nobody is told, and every entry the move writes carries the migration origin;
 * - while switching, neither the old type nor the new ones take a write from a person or the AI (through
 *   composition.ts and the run table the command wrote); done opens the new ones;
 * - nothing made twice: a stop half-way resumes; the same package again does nothing; moving again after a rollback
 *   makes nothing;
 * - the old records (rows, state, ledger, lists, links) are the same before, after the move and after the rollback;
 * - the operator's lines and the package hold no name or address; a viewer's report holds only the records they read
 *   (no other id, no total) with 未確認 / 確認したこと / 移さなかった情報 in words;
 * - an approval is stale once one old record's title changes: nothing written;
 * - the same commands move the types when they are a business plugin's (stored with source `plugin`).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { copyFileSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { recordReaders } from '../../src/services/record-access'
import { runTypeMigrationCommand, TYPE_MIGRATION_CONVERSIONS } from '../../src/cli/type-migration'
import { buildEduCompanyFile, EDU_COMPANY_ID as CO } from '../fixtures/edu-company/company'
import { EDU_EXPECTED, EDU_PEOPLE, EDU_STUDENTS, type EduExpected } from '../fixtures/edu-company/students'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// Sixty records moved, rolled back and moved again on a file: seconds alone, more in the whole suite.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const OWNER = EDU_PEOPLE.owner.id
const people = Object.values(EDU_PEOPLE)
const ROLES = ['person', 'contract', 'enrollment'] as const

let dir: string
let template: string
let idOf: Map<string, string>
const keyOf = (id: string) => [...idOf.entries()].find(([, v]) => v === id)?.[0] as string

beforeAll(async () => {
  dir = makeTempDir('acb-type-migration-edu-')
  template = join(dir, 'template.sqlite')
  idOf = await buildEduCompanyFile(template)
})

let n = 0
function copy(from = template): string {
  const f = join(dir, `db-${n++}.sqlite`)
  copyFileSync(from, f)
  return f
}

/** Run one operator command on the file; its exit code and lines. */
function cmd(file: string, argv: string[], ids?: { newId: () => string; newToken: () => string }) {
  const lines: string[] = []
  const code = runTypeMigrationCommand(argv, { dbPath: file, conversions: TYPE_MIGRATION_CONVERSIONS, out: l => lines.push(l), ...(ids ? { ids } : {}) })
  return { code, lines, text: lines.join('\n') }
}

/** The expected groups: the answer key, and the split company (once answered by place) one person each, a contract per place. */
function expected(): Map<string, EduExpected & { person: string; contract: string }> {
  const out = new Map<string, EduExpected & { person: string; contract: string }>()
  for (const e of EDU_EXPECTED) {
    if (e.exception === 'corporate_split_place') {
      const row = EDU_STUDENTS.find(r => r.key === e.key)!
      out.set(e.key, { ...e, person: `X-${e.key}`, contract: `X-${JSON.stringify(row.place)}` })
    } else {
      out.set(e.key, e as EduExpected & { person: string; contract: string })
    }
  }
  return out
}

function stateOf(key: string): string {
  return EDU_STUDENTS.find(r => r.key === key)!.steps.reduce((s, st) => (st.action === 'take_leave' ? 'on_leave' : st.action === 'return_from_leave' ? 'enrolled' : st.action === 'complete' ? 'completed' : s), 'enrolled')
}

/** What is stored about the old records (rows, state, ledger, lists, links). */
function stored(conn: Database.Database): unknown[] {
  const ids = JSON.stringify([...idOf.values()])
  return ['records', 'record_state', 'record_ledger', 'record_viewers', 'record_links'].map(t => conn.prepare(
    `SELECT * FROM ${t} WHERE company_id = ? AND ${t === 'records' ? 'id' : t === 'record_links' ? 'source_id' : 'record_id'} IN (SELECT value FROM json_each(?)) ORDER BY 1, 2, 3`).all(CO, ids))
}

/** The recommended answers, from the trial's list of questions (ids) and the ledger (answer 5). */
function recommendedAnswers(file: string, questionIds: string[]): unknown[] {
  const conn = new Database(file, { readonly: true })
  try {
    return questionIds.flatMap(id => {
      const kind = id.split(':')[0]
      if (kind === 'corporate_contract') return [{ question: id, choice: 'by_place' }] // 1 部署ごとに分ける
      if (kind === 'same_person') return [{ question: id, choice: 'separate' }] // 2・3 別の人
      if (kind === 'leave_period') return [] // 4 空欄で未確認
      // 5 担当がいつから: the day of the ledger's change, when there is one.
      const recordId = id.slice(kind.length + 1)
      const change = conn.prepare("SELECT at FROM record_ledger WHERE company_id = ? AND record_id = ? AND action = 'change_coach' ORDER BY version DESC LIMIT 1").get(CO, recordId) as { at: string } | undefined
      return change ? [{ question: id, text: change.at.slice(0, 10) }] : []
    })
  } finally {
    conn.close()
  }
}

const questionsIn = (text: string) => [...text.matchAll(/^ {2}question (\S+) /gm)].map(m => m[1])

const count = (conn: Database.Database, sql: string) => (conn.prepare(sql).get(CO) as { n: number }).n

describe('試す → 答えを渡す → 切り替える → 照合する → 戻す → もう一度移す, through the operator\'s commands', () => {
  it('moves every old record where it must go, never wider, telling nobody; resumes, rolls back and moves again without making anything twice', async () => {
    const file = copy()
    const exp = expected()
    const before = (() => { const c = new Database(file, { readonly: true }); try { return stored(c) } finally { c.close() } })()

    // 試す without answers: the split company waits; the five questions are listed for the answers file.
    const first = cmd(file, ['trial', CO, 'edu_student'])
    expect(first.code).toBe(0)
    expect(first.text).toContain('needs_review 3,')
    const questions = questionsIn(first.text)
    expect(questions.map(q => q.split(':')[0]).sort()).toEqual(['coach_since', 'corporate_contract', 'leave_period', 'same_person', 'same_person'])
    expect(first.text).toMatch(/question corporate_contract:\S+ open \(rows wait\) choices by_place\|each/)

    // 答えを渡す.
    const answersFile = join(dir, `answers-${n}.json`)
    writeFileSync(answersFile, JSON.stringify(recommendedAnswers(file, questions)))
    const pkgFile = join(dir, `package-${n}.json`)
    const trial = cmd(file, ['trial', CO, 'edu_student', '--answers', answersFile, '--package', pkgFile])
    expect(trial.code, trial.text).toBe(0)
    const persons = new Set([...exp.values()].map(e => e.person)).size
    const contracts = new Set([...exp.values()].map(e => e.contract)).size
    expect(trial.text).toContain(`person: make ${persons}, reuse 0`)
    expect(trial.text).toContain(`contract: make ${contracts}, reuse 0`)
    expect(trial.text).toContain('enrollment: make 60, reuse 0')
    expect(trial.text).toContain('needs_review 0, excluded 0, unconfirmed 1, confirmed')
    expect(trial.text).toContain('problems 0')
    const pkgText = readFileSync(pkgFile, 'utf8')
    for (const s of EDU_STUDENTS) {
      for (const t of [trial.text, first.text, pkgText]) {
        expect(t.includes(s.name), s.key).toBe(false)
        expect(t.includes(s.email), s.key).toBe(false)
      }
    }

    // A viewer's report: only what they read, nothing else named, the words of each note.
    const conn = new Database(file)
    const source = sqliteCompanyData(conn)
    const members = people.map(p => ({ userId: p.id, role: p.role }))
    const readers = (id: string) => recordReaders(CO, source.forCompany(CO).records.byIds([id])[0], members, source.forCompany(CO).scopes.listWithRules())
    for (const p of people) {
      const r = cmd(file, ['trial', CO, 'edu_student', '--answers', answersFile, '--viewer', p.id])
      expect(r.code).toBe(0)
      const readable = [...idOf.values()].filter(id => readers(id).includes(p.id)).sort()
      expect(r.lines.filter(l => /^\| edu_student-/.test(l)).map(l => l.split(' | ')[0].slice(2))).toEqual(readable)
      for (const id of idOf.values()) if (!readable.includes(id)) expect(r.text.includes(id), `${p.id} ${keyOf(id)}`).toBe(false)
      expect(r.lines.at(-1)).toBe('あなたが見られない記録があれば、見られる人に別の表を渡します。')
      expect(r.text).not.toMatch(/件中|合計|total/)
    }
    const ownerReport = cmd(file, ['trial', CO, 'edu_student', '--answers', answersFile, '--viewer', OWNER]).lines
    const row = (key: string) => ownerReport.find(l => l.startsWith(`| ${idOf.get(key)} `)) as string
    const coachKey = EDU_EXPECTED.find(e => e.exception === 'coach_changed')!.key
    const leaveKey = EDU_EXPECTED.find(e => e.exception === 'leave_and_return')!.key
    const sharedKey = EDU_EXPECTED.find(e => e.exception === 'shared_email')!.key
    expect(row(coachKey)).toMatch(/今の担当がいつからか：2026-12-12/)
    expect(row(leaveKey)).toMatch(/休学して復学している/)
    expect(row(leaveKey)).toMatch(/メモ：6月休学、9月復学/)
    expect(row(sharedKey)).toMatch(/同じ人か：別の人/)
    for (const e of EDU_EXPECTED) if (row(e.key)) expect(row(e.key), e.key).toMatch(/支払い：/)

    // 切り替える, stopped half-way (the 40th new token, a record id, fails): the run stays switching.
    let made = 0
    const failing = { newId: () => crypto.randomUUID(), newToken: () => { if (++made === 40) throw new Error('stopped'); return crypto.randomUUID().replace(/-/g, '') } }
    expect(() => cmd(file, ['apply', CO, pkgFile, '--approved-by', OWNER], failing)).toThrow('stopped')
    expect(cmd(file, ['runs', CO]).text).toMatch(/switching/)

    // While switching: neither the old type nor a new one takes a write from a person or the AI (the run table, via composition).
    const { createServices } = await import('../../src/composition')
    const services = createServices(conn, { enabled: false, reason: 'missing', detail: '' } as never)
    const m = { companyId: CO, userId: OWNER, role: 'owner' }
    const HUMAN = { kind: 'human' as const }
    const AI = { kind: 'ai' as const, source: 'claude-code', conversationId: 'c-1' }
    const code = (r: { ok: boolean; body?: unknown }) => (r.ok ? 'ok' : (r.body as { code?: string }).code)
    const student = { type: 'edu_student', title: '架空 太郎', folder: '個人コース部', fields: { coach: OWNER } }
    const person = { type: 'edu_person', title: '架空 太郎', folder: '個人コース部' }
    expect([code(services.recordEngine.create(m, HUMAN, student)), code(services.recordEngine.createByAi(m, AI, student))]).toEqual(['TYPE_RETIRED', 'TYPE_RETIRED'])
    expect([code(services.recordEngine.create(m, HUMAN, person)), code(services.recordEngine.createByAi(m, AI, person))]).toEqual(['TYPE_MIGRATING', 'TYPE_MIGRATING'])
    const enrolled = idOf.get(EDU_EXPECTED.find(e => e.exception === 'corporate_bulk')!.key) as string
    expect(code(await services.recordEngine.act(m, HUMAN, enrolled, 'take_leave', { expectedVersion: 1 }))).toBe('TYPE_RETIRED')

    // Resumed: done, nothing made twice.
    const applied = cmd(file, ['apply', CO, pkgFile, '--approved-by', OWNER])
    expect(applied.code, applied.text).toBe(0)
    expect(applied.text).toContain('(resumed)')
    const newRows = () => count(conn, "SELECT count(*) AS n FROM records WHERE company_id = ? AND type IN ('edu_person', 'edu_contract', 'edu_enrollment')")
    expect(newRows()).toBe(persons + contracts + 60)
    expect(cmd(file, ['apply', CO, pkgFile, '--approved-by', OWNER]).text).toMatch(/is already done/)
    expect(newRows()).toBe(persons + contracts + 60)
    // Done: the new types open, the old one stays closed.
    expect(code(services.recordEngine.create(m, HUMAN, student))).toBe('TYPE_RETIRED')
    expect(services.recordEngine.whoMay(m, enrolled, ['take_leave'])).toBeNull()

    // Where each old id went: the expected partition, never wider, contracts 終了 only when all completed.
    const book = source.forCompany(CO).recordMigrations
    const recs = source.forCompany(CO).records
    const pairs: Record<string, Map<string, string>> = { person: new Map(), contract: new Map() }
    const contractMembers = new Map<string, string[]>()
    for (const [key, e] of exp) {
      const oldId = idOf.get(key) as string
      for (const role of ROLES) {
        const d = book.destination('edu_student', oldId, role)
        expect(d?.result, `${key} ${role}`).toBe('migrated')
        const made = book.made('edu_student', role, d!.groupKey as string)!.recordId
        const oldReaders = new Set(readers(oldId))
        for (const u of readers(made)) expect(oldReaders.has(u), `${key} ${role} ${u}`).toBe(true)
        if (role === 'person' || role === 'contract') {
          const theirs = e[role]
          expect(pairs[role].get(theirs) ?? made, `${key} ${role}`).toBe(made)
          pairs[role].set(theirs, made)
        }
        if (role === 'contract') contractMembers.set(made, [...(contractMembers.get(made) ?? []), key])
        if (role === 'enrollment') expect(recs.states([made])[0].state, key).toBe(stateOf(key))
      }
    }
    for (const role of ['person', 'contract']) expect(new Set(pairs[role].values()).size, role).toBe(pairs[role].size)
    for (const [contract, keys] of contractMembers) {
      expect(recs.states([contract])[0].state, keys.join()).toBe(keys.every(k => stateOf(k) === 'completed') ? 'ended' : 'active')
    }
    expect([...contractMembers.values()].some(keys => keys.every(k => stateOf(k) === 'completed'))).toBe(true)
    // Nobody told; the move's entries carry the migration origin.
    expect(count(conn, 'SELECT count(*) AS n FROM notifications WHERE company_id = ?')).toBe(0)
    expect(count(conn, "SELECT count(*) AS n FROM record_ledger l JOIN records r ON r.company_id = l.company_id AND r.id = l.record_id WHERE l.company_id = ? AND r.type IN ('edu_person', 'edu_contract', 'edu_enrollment') AND (l.origin IS NULL OR l.origin != 'migration')")).toBe(0)
    expect(stored(conn)).toEqual(before)

    // 照合する.
    const verified = cmd(file, ['verify', CO, pkgFile])
    expect(verified.code, verified.text).toBe(0)
    expect(verified.text).toContain(`verify: old records 60, destinations 180, new records ${persons + contracts + 60}, problems 0`)

    // 戻す: the old type opens, the new ones are view only, nothing deleted, the old records as before.
    const runId = /^run (\S+):/m.exec(cmd(file, ['runs', CO]).text)![1]
    const rolled = cmd(file, ['rollback', CO, runId])
    expect(rolled.code, rolled.text).toBe(0)
    expect(newRows()).toBe(persons + contracts + 60)
    expect(stored(conn)).toEqual(before)
    expect([code(services.recordEngine.create(m, HUMAN, person)), code(services.recordEngine.create(m, HUMAN, { ...student, title: '戻した後' }))]).toEqual(['TYPE_MIGRATION_WITHDRAWN', 'ok'])

    // もう一度移す: a person added an old record meanwhile, so the earlier package is stale; a new trial and apply
    // reuse every record the first run made and make only the new row's.
    expect(cmd(file, ['apply', CO, pkgFile, '--approved-by', OWNER]).text).toMatch(/apply stopped: package-stale/)
    const pkg2 = join(dir, `package2-${n}.json`)
    expect(cmd(file, ['trial', CO, 'edu_student', '--answers', answersFile, '--package', pkg2]).code).toBe(0)
    const again = cmd(file, ['apply', CO, pkg2, '--approved-by', OWNER])
    expect(again.code, again.text).toBe(0)
    expect(again.text).toContain(`person: created 1, reused ${persons}`)
    expect(again.text).toContain(`contract: created 1, reused ${contracts}`)
    expect(again.text).toContain('enrollment: created 1, reused 60')
    expect(newRows()).toBe(persons + contracts + 60 + 3)
    expect(cmd(file, ['verify', CO, pkg2]).code).toBe(0)
    expect(count(conn, 'SELECT count(*) AS n FROM notifications WHERE company_id = ?')).toBe(0)
    conn.close()
  })

  it('an approval is stale once one old record\'s title changes: nothing written', () => {
    const f = copy()
    const questions = questionsIn(cmd(f, ['trial', CO, 'edu_student']).text)
    const answersFile = join(dir, `answers-stale-${n}.json`)
    writeFileSync(answersFile, JSON.stringify(recommendedAnswers(f, questions)))
    const pkgFile = join(dir, `package-stale-${n}.json`)
    expect(cmd(f, ['trial', CO, 'edu_student', '--answers', answersFile, '--package', pkgFile]).code).toBe(0)
    const conn = new Database(f)
    const one = [...idOf.values()][5]
    conn.prepare('UPDATE records SET title = ? WHERE company_id = ? AND id = ?').run('題名だけ変えた', CO, one)
    const r = cmd(f, ['apply', CO, pkgFile, '--approved-by', OWNER])
    expect(r.code).toBe(1)
    expect(r.text).toContain('package-stale')
    expect(r.text).toContain(one)
    expect(count(conn, 'SELECT count(*) AS n FROM record_migration_runs WHERE company_id = ?')).toBe(0)
    expect(count(conn, "SELECT count(*) AS n FROM records WHERE company_id = ? AND type IN ('edu_person', 'edu_contract', 'edu_enrollment')")).toBe(0)
    conn.close()
  })

  it('an answer the conversion cannot take stops the trial: no package', () => {
    const f = copy()
    const answersFile = join(dir, `answers-bad-${n}.json`)
    writeFileSync(answersFile, JSON.stringify([{ question: 'same_person:nope', choice: 'separate' }]))
    const r = cmd(f, ['trial', CO, 'edu_student', '--answers', answersFile])
    expect(r.code).toBe(1)
    expect(r.text).toContain('conversion: answer (to no question): no-such-question')
    writeFileSync(answersFile, JSON.stringify({ not: 'a list' }))
    expect(cmd(f, ['trial', CO, 'edu_student', '--answers', answersFile]).text).toContain('conversion: answers: not a list of answers')
  })

  it('the same commands move a business plugin\'s types (source plugin)', async () => {
    const pluginTemplate = join(dir, 'plugin-template.sqlite')
    const ids = await buildEduCompanyFile(pluginTemplate, 'plugin', EDU_STUDENTS.filter(r => 'folder' in r.place))
    const f = copy(pluginTemplate)
    const conn = new Database(f, { readonly: true })
    expect(conn.prepare("SELECT DISTINCT source FROM record_types WHERE company_id = ? AND name IN ('edu_student', 'edu_person', 'edu_contract', 'edu_enrollment')").all(CO)).toEqual([{ source: 'plugin' }])
    conn.close()
    const questions = questionsIn(cmd(f, ['trial', CO, 'edu_student']).text)
    const answersFile = join(dir, `answers-plugin-${n}.json`)
    // The plugin company's records have other ids: its answers name its own questions.
    writeFileSync(answersFile, JSON.stringify(recommendedAnswers(f, questions)))
    const pkgFile = join(dir, `package-plugin-${n}.json`)
    const trial = cmd(f, ['trial', CO, 'edu_student', '--answers', answersFile, '--package', pkgFile])
    expect(trial.code, trial.text).toBe(0)
    expect(trial.text).toContain('needs_review 0,')
    const applied = cmd(f, ['apply', CO, pkgFile, '--approved-by', OWNER])
    expect(applied.code, applied.text).toBe(0)
    expect(cmd(f, ['verify', CO, pkgFile]).text).toContain(`verify: old records ${ids.size}, destinations ${ids.size * 3}, `)
    expect(cmd(f, ['verify', CO, pkgFile]).code).toBe(0)
  })
})
