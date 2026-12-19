/**
 * 受講生（旧） → 人物・受講契約・在籍 (型の移行 段C 順5, `src/cli/type-migrations/edu-student.ts`), on 「みらい学舎」's
 * sixty records seeded through the real engine and read back as the operator's command would:
 *
 * - every old id goes where the answer key (`EDU_EXPECTED`) says — the same person / contract groups, the party, the
 *   在籍's state, coach, course and start, what is not carried over;
 * - each of the eight exceptions goes to its destination or to 分からない所 with the right question;
 * - no plan groups records of different places (never wider than an old record), and answers cannot make it;
 * - nothing guessed: an empty address never matches, the contract's date stays empty;
 * - answers change the plan only as offered; the same input gives the same output in any order;
 * - a contract is 終了 only when everyone it is for has completed (owner's recommendation 2026-12-13);
 * - in the operator commands' shape (`eduPlanOf`) nothing is dropped: links by role, every row's 未確認 (a question
 *   about several rows too, on each), 確認済み and 移さなかった情報, the questions, and answers not taken as problems.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { initDatabase } from '../../src/db'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { ensureCoreTypes } from '../../src/services/record-index'
import { createRecordEngine } from '../../src/services/record-engine'
import { checkValue } from '../../src/services/record-engine/values'
import { canonicalTypeJson, parseTypeFile, type TypeDefinition } from '../../../shared/core/record-types'
import {
  convertEduStudents, EDU_ROLE_TYPES, eduOldStudentOf, eduPlanOf, type EduAnswer, type EduConversion, type EduOldStudent,
} from '../../src/cli/type-migrations/edu-student'
import { EDU_NEW_TYPES, EDU_OLD_TYPES, EDU_STUDENT_TYPE } from '../fixtures/edu-company/types'
import { EDU_DEPARTMENTS, EDU_EXPECTED, EDU_PEOPLE, EDU_STUDENTS, type EduException } from '../fixtures/edu-company/students'
import { seedEduStudents } from '../fixtures/edu-company/seed'

const CO = 'mirai'
const TS = '2026-12-12T00:00:00.000Z'
const people = Object.values(EDU_PEOPLE)
const roleOf = (co: string, u: string) => (co === CO ? people.find(p => p.id === u)?.role ?? null : null)

function parsed(name: string, text: string): TypeDefinition {
  const p = parseTypeFile(name, text)
  if (!p.ok) throw new Error(p.errors.join())
  return p.definition
}
const OLD_TYPE = parsed('edu_student', EDU_STUDENT_TYPE)
const NEW_TYPES = new Map(Object.entries(EDU_NEW_TYPES).map(([n, t]) => [n, parsed(n, t)]))

/** key (S01…) → old record id, and the records as the conversion takes them. */
let idOf: Map<string, string>
let records: EduOldStudent[]
let plan: EduConversion

async function seedCompany(): Promise<void> {
  const conn = new Database(':memory:')
  initDatabase(conn)
  const source = sqliteCompanyData(conn)
  conn.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, 'みらい学舎', CO, EDU_PEOPLE.owner.id, TS, TS)
  for (const p of people) conn.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${p.id}`, p.id, CO, p.role, TS, TS)
  const rule = (id: string, scope: string) =>
    conn.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'everyone', NULL, 1, 1, ?)").run(id, scope, TS)
  conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('root', ?, '', 'company', ?)").run(CO, TS)
  rule('root-r', 'root')
  EDU_DEPARTMENTS.forEach((d, i) => {
    conn.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, ?, 'folder', ?)").run(`d${i}`, CO, d, TS)
    rule(`d${i}-r`, `d${i}`)
    conn.prepare('INSERT INTO departments (id, company_id, name, folder, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(`dep${i}`, CO, d, d, i, TS, TS)
  })
  const repo = source.forCompany(CO).records
  repo.setEnabled(true, EDU_PEOPLE.owner.id, TS)
  ensureCoreTypes(repo, TS)
  for (const [name, text] of Object.entries(EDU_OLD_TYPES)) {
    repo.insertTypeVersion({ name, version: 1, definition: canonicalTypeJson(parsed(name, text)), source: 'file', commitSha: null, createdAt: TS })
  }
  let tick = 0
  let n = 0
  const engine = createRecordEngine({
    companyData: source,
    transactions: sqliteTransactions(conn),
    clock: { now: () => `2026-12-12T01:${String(Math.floor(tick / 60) % 60).padStart(2, '0')}:${String(tick++ % 60).padStart(2, '0')}.000Z`, nowMs: () => 0 },
    ids: { newId: () => `id-${++n}`, newToken: () => (++n).toString(16).padStart(16, '0') },
    files: { appendHistoryLine: async () => true, fileAtCommit: async () => true },
    managedFolders: () => [],
    isMember: (co, u) => roleOf(co, u) !== null,
    roleOf,
    notify: () => {},
  })
  const member = (userId: string) => ({ companyId: CO, userId, role: roleOf(CO, userId) as string })
  idOf = await seedEduStudents({
    async create(userId, body) {
      const r = await engine.create(member(userId), { kind: 'human' }, body)
      if (!r.ok) throw new Error(JSON.stringify(r.body))
      return r.value.record.id
    },
    async act(userId, recordId, action, body) {
      const r = await engine.act(member(userId), { kind: 'human' }, recordId, action, body)
      if (!r.ok) throw new Error(JSON.stringify(r.body))
    },
  })
  const ids = [...idOf.values()]
  const states = new Map(repo.states(ids).map(s => [s.recordId, s]))
  records = repo.byIds(ids).map(r => eduOldStudentOf(r, states.get(r.id)!, repo.ledger(r.id)))
}

beforeAll(async () => {
  await seedCompany()
  plan = convertEduStudents({ oldType: OLD_TYPE, records })
})

const keyOf = (id: string) => [...idOf.entries()].find(([, v]) => v === id)![0]
const expectedOf = (x: EduException) => EDU_EXPECTED.filter(e => e.exception === x)
const destOf = (p: EduConversion, key: string) => p.destinations.find(d => d.oldId === idOf.get(key))!
const questionsOf = (p: EduConversion, key: string) => p.questions.filter(q => q.oldIds.includes(idOf.get(key)!))
const makeOf = (p: EduConversion, groupKey: string | null) => p.makes.find(m => m.groupKey === groupKey)!

describe('where each old record goes', () => {
  it('matches the answer key for every old id: groups, party, 在籍, what is not carried over', () => {
    expect(plan.destinations).toHaveLength(60)
    // A group of the answer key is one group of the plan and the other way round (keys differ, partitions match).
    const pairs = { person: new Map<string, string>(), contract: new Map<string, string>() }
    for (const e of EDU_EXPECTED) {
      const d = destOf(plan, e.key)
      expect(d.result, e.key).toBe(e.result)
      expect(d.notCarried, e.key).toEqual(e.notCarried)
      if (e.result === 'needs_review') {
        expect([d.person, d.contract, d.enrollment], e.key).toEqual([null, null, null])
        continue
      }
      for (const role of ['person', 'contract'] as const) {
        const mine = d[role] as string
        const theirs = e[role] as string
        expect(pairs[role].get(theirs) ?? mine, `${e.key} ${role}`).toBe(mine)
        pairs[role].set(theirs, mine)
      }
      const contract = makeOf(plan, d.contract)
      expect(e.party!.kind === 'corporate' ? { kind: 'corporate', name: contract.fields.corporate_name } : { kind: contract.fields.party_kind }, e.key).toEqual(e.party)
      expect(contract.fields.party_kind).toBe(e.party!.kind)
      const enrollment = makeOf(plan, d.enrollment)
      expect([enrollment.state, enrollment.fields.coach, enrollment.fields.course, enrollment.fields.started_on], e.key)
        .toEqual([e.enrollment!.state, EDU_PEOPLE[e.enrollment!.coach].id, e.enrollment!.course, e.enrollment!.startedOn])
      expect(enrollment.links, e.key).toEqual({ person: [d.person], contract: [d.contract] })
      expect(makeOf(plan, d.person).oldIds, e.key).toContain(idOf.get(e.key))
      // What is 未確認 for the row itself: the answer key's count, as questions.
      expect(d.unconfirmed, e.key).toHaveLength(e.unconfirmed.length)
    }
    for (const role of ['person', 'contract'] as const) expect(new Set(pairs[role].values()).size, role).toBe(pairs[role].size)
  })

  it('makes one record per group, every one fitting its new type (fields, states, links in write order)', () => {
    const made = new Map<string, string>()
    for (const m of plan.makes) {
      expect(made.has(m.groupKey), m.groupKey).toBe(false)
      const def = NEW_TYPES.get(m.type)!
      expect(def, m.type).toBeTruthy()
      expect(m.type).toBe(EDU_ROLE_TYPES[m.role])
      expect(def.states.length === 0 ? m.state === null : def.states.includes(m.state as string), m.groupKey).toBe(true)
      for (const [f, v] of Object.entries(m.fields)) {
        const fd = def.fields[f]
        expect(fd?.source, `${m.groupKey} ${f}`).toBe('server')
        expect(checkValue(fd.kind, v, fd.options, () => true), `${m.groupKey} ${f}`).toBe(v)
      }
      for (const [name, keys] of Object.entries(m.links)) {
        expect(def.links[name], `${m.groupKey} ${name}`).toBeTruthy()
        for (const k of keys) expect(made.get(k), `${m.groupKey} → ${k}`).toBe(def.links[name].target)
      }
      made.set(m.groupKey, m.type)
    }
    const migrated = plan.destinations.filter(d => d.result === 'migrated').length
    expect(plan.makes.filter(m => m.role === 'enrollment')).toHaveLength(migrated)
  })

  it('leaves every role of a waiting row with its reason, and makes nothing from it', () => {
    const waiting = plan.destinations.filter(d => d.result === 'needs_review').map(d => d.oldId)
    expect(waiting.map(keyOf).sort()).toEqual(expectedOf('corporate_split_place').map(e => e.key))
    expect(plan.leaves.map(l => `${l.oldId}:${l.role}`).sort()).toEqual(waiting.flatMap(id => ['contract', 'enrollment', 'person'].map(r => `${id}:${r}`)).sort())
    for (const l of plan.leaves) expect(l.reason).toMatch(/見える範囲/)
    for (const m of plan.makes) for (const id of m.oldIds) expect(waiting).not.toContain(id)
  })
})

describe('the eight exceptions', () => {
  const keys = (x: EduException) => expectedOf(x).map(e => e.key)

  it('一人二講座 and 再受講: one person on certain evidence, no question', () => {
    for (const x of ['two_courses', 'retake_after_completion'] as const) {
      const [a, b] = keys(x)
      expect(destOf(plan, a).person, x).toBe(destOf(plan, b).person)
      expect(destOf(plan, a).contract, x).not.toBe(destOf(plan, b).contract)
      expect(questionsOf(plan, a), x).toEqual([])
    }
  })

  it('法人一括: one company contract whose learners are the five people', () => {
    const ks = keys('corporate_bulk')
    const contract = makeOf(plan, destOf(plan, ks[0]).contract)
    expect(ks.map(k => destOf(plan, k).contract)).toEqual(ks.map(() => contract.groupKey))
    expect(contract.links.learners).toEqual(ks.map(k => destOf(plan, k).person).sort())
    expect(contract.fields).toEqual({ course: 'ai', party_kind: 'corporate', corporate_name: '架空商事B' })
  })

  it('法人一括・範囲違い: one blocking question with the ways that keep each place', () => {
    const ks = keys('corporate_split_place')
    const [q] = questionsOf(plan, ks[0])
    expect(q).toMatchObject({ kind: 'corporate_contract', blocking: true, answer: null, oldIds: ks.map(k => idOf.get(k)) })
    expect(q.candidates.map(c => c.choice)).toEqual(['by_place', 'each'])
  })

  it('休学・復学 and 担当変更: migrated as they are now, the dates asked with the ledger as source', () => {
    const [leave] = keys('leave_and_return')
    const [lq] = questionsOf(plan, leave)
    expect(lq).toMatchObject({ kind: 'leave_period', blocking: false, candidates: [] })
    expect(lq.sources).toEqual([expect.stringMatching(/^台帳：休学にする/), expect.stringMatching(/^台帳：復学にする/), 'メモ欄'])
    expect(destOf(plan, leave).unconfirmed).toEqual([lq.id])
    const [coach] = keys('coach_changed')
    const [cq] = questionsOf(plan, coach)
    expect(cq).toMatchObject({ kind: 'coach_since', blocking: false })
    expect(cq.sources[0]).toMatch(/^台帳：担当を替える/)
    // A row on leave now keeps its state: nothing about it is unknown.
    const onLeave = EDU_STUDENTS.find(r => r.steps.length === 1 && r.steps[0].action === 'take_leave')!
    expect(questionsOf(plan, onLeave.key)).toEqual([])
  })

  it('共有メール: two people, and a question that offers 同じ人 (names differ)', () => {
    const [a, b] = keys('shared_email')
    expect(destOf(plan, a).person).not.toBe(destOf(plan, b).person)
    const [q] = questionsOf(plan, a)
    expect(q).toMatchObject({ kind: 'same_person', blocking: false, answer: null, sources: ['メール欄'] })
    expect(q.oldIds.sort()).toEqual([idOf.get(a), idOf.get(b)].sort())
    expect(q.candidates.map(c => c.choice)).toEqual(['separate', 'same'])
  })

  it('見える範囲が違う同じ人: two people, a question that never offers 同じ人', () => {
    const [a, b] = keys('same_person_other_place')
    expect(destOf(plan, a).person).not.toBe(destOf(plan, b).person)
    const [q] = questionsOf(plan, a)
    expect(q.kind).toBe('same_person')
    expect(q.candidates.map(c => c.choice)).toEqual(['separate'])
  })

  it('the questions are exactly these (no question about an ordinary row)', () => {
    const asked = new Set(plan.questions.flatMap(q => q.oldIds.map(keyOf)))
    const expected = EDU_EXPECTED.filter(e => ['corporate_split_place', 'leave_and_return', 'coach_changed', 'shared_email', 'same_person_other_place'].includes(e.exception ?? '')).map(e => e.key)
    expect([...asked].sort()).toEqual(expected.sort())
    expect(plan.questions.map(q => q.kind).sort()).toEqual(['coach_since', 'corporate_contract', 'leave_period', 'same_person', 'same_person'])
  })
})

describe('never wider than the old records', () => {
  const placeOf = (id: string) => JSON.stringify(records.find(r => r.id === id)!.place)
  const allWithin = (p: EduConversion) => {
    for (const m of p.makes) {
      expect(m.oldIds, m.groupKey).toContain(m.placeFrom)
      for (const id of m.oldIds) expect(placeOf(id), m.groupKey).toBe(placeOf(m.placeFrom))
    }
  }

  it('every new record takes the place of old records that all have that same place', () => {
    allWithin(plan)
  })

  it('an answer cannot merge people of different places, and a split company is bundled per place only', () => {
    const [a] = expectedOf('same_person_other_place').map(e => e.key)
    const q = questionsOf(plan, a)[0]
    const split = questionsOf(plan, expectedOf('corporate_split_place')[0].key)[0]
    const p = convertEduStudents({ oldType: OLD_TYPE, records, answers: [{ question: q.id, choice: 'same' }, { question: split.id, choice: 'by_place' }] })
    expect(p.answerProblems).toEqual([{ question: q.id, problem: 'choice-not-offered' }])
    allWithin(p)
    const ks = expectedOf('corporate_split_place').map(e => e.key)
    expect(ks.map(k => destOf(p, k).result)).toEqual(['migrated', 'migrated', 'migrated'])
    expect(new Set(ks.map(k => destOf(p, k).contract)).size).toBe(2)
  })

  it('same name and address in two places are two people even without the fixture (records edited)', () => {
    const [a, b] = expectedOf('two_courses').map(e => records.find(r => r.id === idOf.get(e.key))!)
    const moved = records.map(r => (r.id === b.id ? { ...r, place: { ...r.place, folder: EDU_DEPARTMENTS[0] } } : r))
    const p = convertEduStudents({ oldType: OLD_TYPE, records: moved })
    expect(destOf(p, keyOf(a.id)).person).not.toBe(destOf(p, keyOf(b.id)).person)
    allWithin(p)
  })
})

describe('nothing guessed', () => {
  it('an empty address never makes two rows one person, and no field is filled from another', () => {
    const [a, b] = expectedOf('two_courses').map(e => records.find(r => r.id === idOf.get(e.key))!)
    const blank = records.map(r => (r.id === a.id || r.id === b.id ? { ...r, fields: { ...r.fields, email: '' } } : r))
    const p = convertEduStudents({ oldType: OLD_TYPE, records: blank })
    expect(destOf(p, keyOf(a.id)).person).not.toBe(destOf(p, keyOf(b.id)).person)
    expect(questionsOf(p, keyOf(a.id)).map(q => q.kind)).toEqual(['same_person'])
    expect(makeOf(p, destOf(p, keyOf(a.id)).person).fields).toEqual({})
    for (const m of plan.makes.filter(x => x.role === 'contract')) expect(m.fields.contracted_on, m.groupKey).toBeUndefined()
  })

  it('an undone coach change is not a coach change', () => {
    const [k] = expectedOf('coach_changed').map(e => e.key)
    const undone = records.map(r => (r.id === idOf.get(k)
      ? { ...r, history: [...r.history, { version: 3, action: 'undo', at: TS, reversesVersion: 2 }] }
      : r))
    expect(questionsOf(convertEduStudents({ oldType: OLD_TYPE, records: undone }), k)).toEqual([])
  })
})

describe('answers', () => {
  const sharedQuestion = () => questionsOf(plan, expectedOf('shared_email')[0].key)[0]

  it('同じ人 merges the people only with the person\'s name given when the names differ', () => {
    const q = sharedQuestion()
    const without = convertEduStudents({ oldType: OLD_TYPE, records, answers: [{ question: q.id, choice: 'same' }] })
    expect(without.answerProblems).toEqual([{ question: q.id, problem: 'title-needed' }])
    const [a, b] = expectedOf('shared_email').map(e => e.key)
    expect(destOf(without, a).person).not.toBe(destOf(without, b).person)
    const p = convertEduStudents({ oldType: OLD_TYPE, records, answers: [{ question: q.id, choice: 'same', title: '星野 ひなた' }] })
    expect(p.answerProblems).toEqual([])
    expect(destOf(p, a).person).toBe(destOf(p, b).person)
    expect(makeOf(p, destOf(p, a).person)).toMatchObject({ title: '星野 ひなた', oldIds: q.oldIds })
    expect(p.questions.find(x => x.id === q.id)!.answer).toMatchObject({ choice: 'same' })
  })

  it('a fact answered in words leaves 未確認; unknown, doubled and empty answers are refused and change nothing', () => {
    const [k] = expectedOf('leave_and_return').map(e => e.key)
    const q = questionsOf(plan, k)[0]
    const p = convertEduStudents({ oldType: OLD_TYPE, records, answers: [{ question: q.id, text: ' 6/3〜9/1 ' }] })
    expect(destOf(p, k)).toMatchObject({ unconfirmed: [], answered: [{ question: q.id, text: '6/3〜9/1' }] })
    const shared = sharedQuestion()
    const bad: EduAnswer[] = [
      { question: 'same_person:nope', choice: 'separate' },
      { question: q.id, text: '  ' },
      { question: shared.id, choice: 'separate' }, { question: shared.id, choice: 'same', title: 'x' },
    ]
    const refused = convertEduStudents({ oldType: OLD_TYPE, records, answers: bad })
    expect(refused.answerProblems.map(x => x.problem).sort()).toEqual(['answered-twice', 'answered-twice', 'no-such-question', 'text-needed'])
    expect(refused.makes).toEqual(plan.makes)
    expect(refused.destinations).toEqual(plan.destinations)
  })
})

describe('the same input, the same output', () => {
  it('in any order of records and answers', () => {
    const q = questionsOf(plan, expectedOf('shared_email')[0].key)[0]
    const l = questionsOf(plan, expectedOf('leave_and_return')[0].key)[0]
    const answers: EduAnswer[] = [{ question: q.id, choice: 'separate' }, { question: l.id, text: '分からない' }]
    const once = convertEduStudents({ oldType: OLD_TYPE, records, answers })
    const shuffled = [...records].reverse()
    shuffled.push(shuffled.splice(7, 1)[0])
    expect(convertEduStudents({ oldType: OLD_TYPE, records: shuffled, answers: [...answers].reverse() })).toEqual(once)
    expect(convertEduStudents({ oldType: OLD_TYPE, records, answers })).toEqual(once)
  })
})

describe('the contract\'s state', () => {
  it('終了 only when everyone it is for has completed; a row on leave keeps it 有効', () => {
    const completed = new Set(records.filter(r => r.state === 'completed').map(r => r.id))
    const contracts = plan.makes.filter(m => m.role === 'contract')
    for (const m of contracts) expect(m.state, m.groupKey).toBe(m.oldIds.every(id => completed.has(id)) ? 'ended' : 'active')
    expect(contracts.some(m => m.state === 'ended')).toBe(true)
    const retake = expectedOf('retake_after_completion').map(e => makeOf(plan, destOf(plan, e.key).contract).state)
    expect(retake).toEqual(['ended', 'active'])
  })
})

describe('in the operator commands\' shape (eduPlanOf)', () => {
  it('nothing dropped: links by role, notes per row (a question about several rows on each), questions', () => {
    const p = eduPlanOf(plan)
    expect(p.roles).toEqual(['person', 'contract', 'enrollment'])
    expect(p.records.map(r => [r.role, r.groupKey, r.placeFrom, r.oldIds])).toEqual(plan.makes.map(m => [m.role, m.groupKey, m.placeFrom, m.oldIds]))
    for (const r of p.records) {
      for (const targets of Object.values(r.links)) for (const t of targets) expect(t.role).toBe(makeOf(plan, t.groupKey).role)
    }
    expect(p.left).toEqual(plan.leaves)
    expect(p.problems).toBeUndefined()
    const notesOf = (key: string, kind: string) => p.notes.filter(n => n.oldId === idOf.get(key) && n.kind === kind).map(n => n.text)
    const [shared] = expectedOf('shared_email').map(e => e.key)
    expect(notesOf(shared, 'unconfirmed')).toEqual(['同じ人か（答えがないため、別の人として作る）'])
    const [leave] = expectedOf('leave_and_return').map(e => e.key)
    expect(notesOf(leave, 'unconfirmed')).toEqual([questionsOf(plan, leave)[0].question])
    expect(p.notes.filter(n => n.kind === 'not_carried')).toHaveLength(plan.destinations.reduce((a, d) => a + d.notCarried.length, 0))
    // The split company waits: its reason is the left-out one, not repeated as a note.
    for (const e of expectedOf('corporate_split_place')) expect(notesOf(e.key, 'unconfirmed'), e.key).toEqual([])
    expect(p.questions?.map(q => [q.id, q.blocking, q.answered])).toEqual(plan.questions.map(q => [q.id, q.blocking, false]))
    // No note names another row.
    for (const n of p.notes) for (const id of idOf.values()) if (id !== n.oldId) expect(n.text.includes(id)).toBe(false)
  })

  it('answers become 確認済み on each row; an answer not taken is a problem', () => {
    const [shared] = expectedOf('shared_email').map(e => e.key)
    const [leave] = expectedOf('leave_and_return').map(e => e.key)
    const q = questionsOf(plan, shared)[0]
    const l = questionsOf(plan, leave)[0]
    const p = eduPlanOf(convertEduStudents({ oldType: OLD_TYPE, records, answers: [{ question: q.id, choice: 'separate' }, { question: l.id, text: '6/3〜9/1' }, { question: 'same_person:nope', choice: 'separate' }] }))
    for (const id of q.oldIds) expect(p.notes.filter(n => n.oldId === id).map(n => [n.kind, n.text])).toContainEqual(['confirmed', '同じ人か：別の人（このまま）'])
    expect(p.notes.filter(n => n.oldId === idOf.get(leave) && n.kind !== 'not_carried').map(n => [n.kind, n.text])).toEqual([['confirmed', '休学していた期間：6/3〜9/1']])
    expect(p.problems).toEqual(['answer (to no question): no-such-question'])
  })
})
