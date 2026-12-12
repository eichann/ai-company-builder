/**
 * 受講生（旧） → 人物・受講契約・在籍: the conversion of one business type's records (型の移行 段C 順5, design memo
 * 「ACB 最初の型の移行」 2026-12-12 §1, §3, §6). It reads nothing and writes nothing: the old records in, a plan out —
 * what to make (each new record's group key, type, values, links by group key, the old ids it comes from and whose
 * place it takes) and 分からない所 (what a person must answer, with the candidates and where it shows). The operator's
 * migration commands (順6, `cli/type-migration.ts`) take it as `EDU_STUDENT_CONVERSION` (at the end: `eduPlanOf` puts
 * the plan in their shape without dropping anything), read the old records, show the plan, and hand the approved plan
 * to the migration writer (`services/record-engine/migration-writer.ts`), resolving the group keys of `links` to the
 * ids it made.
 *
 * Why here, under cli/: it is one business type's move, not a part of the core (no general migration machinery until
 * the same kind of move has been done three times), and only an operator command calls it. Nothing in services,
 * routes or the app may import cli/, so no route, screen, AI or plugin reaches it; tests may.
 *
 * What it holds to:
 * - **Nothing guessed.** An empty value stays empty (the contract's date is never taken from the start date); what
 *   the old type cannot tell (how long a past leave was, since when the coach is the coach) becomes a question.
 * - **The same person only on certain evidence**: the same name, the same non-empty address and the same place (who
 *   sees the record). A shared address with another name, the same name with another address, or the same person in
 *   another place stays two people, and the pair is a question. People are never matched by the company's 名寄せ.
 * - **Never wider than the old records**: records are grouped (one person of two rows, one company contract of five)
 *   only when every old record of the group has the same place, so the new record, which takes one of their places,
 *   is seen by no one who could not see each of them. A company's people in different places are not bundled: the
 *   rows wait (要確認) until a person chooses how.
 * - **Not carried over** (owner decision ③): the payment status, and the memo (the new types have no memo). Listed per
 *   row so the report can say so.
 * - **The same input, the same output**: records are taken in id order and keys come from old ids, whatever order
 *   they arrive in. Questions carry no record's text (only which records and fields), so a report can show a question
 *   to whoever reads the records it names.
 */
import type { LedgerEntry, LedgerValue } from '../../../../shared/core/record-ledger'
import type { TypeDefinition } from '../../../../shared/core/record-types'
import type { RecordAccessRow, RecordRow, RecordStateRow } from '../../ports/records'
import type {
  MigrationConversion, MigrationNote, MigrationPlan, MigrationPlannedRecord, MigrationQuestion, MigrationSourceRecord,
} from '../../services/type-migration'

export const EDU_OLD_TYPE = 'edu_student'
export const EDU_ROLE_TYPES = { person: 'edu_person', contract: 'edu_contract', enrollment: 'edu_enrollment' } as const
export type EduRole = keyof typeof EDU_ROLE_TYPES
const ROLES: EduRole[] = ['person', 'contract', 'enrollment']
const ENROLLMENT_STATES = ['enrolled', 'on_leave', 'completed'] as const

/** Who sees a record: every layer `placeWithin` compares. */
export type EduPlace = Pick<RecordAccessRow, 'scopeId' | 'folder' | 'personalOwner' | 'members' | 'memberSets' | 'audience'>

/** One old 受講生 record as the conversion needs it. */
export interface EduOldStudent {
  id: string
  title: string
  state: string | null
  fields: Record<string, LedgerValue>
  /**
   * Who sees it: the layers, or an opaque key from the operator's reader (`MigrationSourceRecord.placeKey`, which
   * compares every layer). Two records are in the same place only when these are equal.
   */
  place: EduPlace | string
  /** Its ledger, oldest first (undone entries are skipped here). */
  history: Pick<LedgerEntry, 'version' | 'action' | 'at' | 'reversesVersion'>[]
}

/** The conversion's input from what the record store holds (row, state row, ledger). */
export function eduOldStudentOf(row: RecordRow, state: RecordStateRow, ledger: readonly LedgerEntry[]): EduOldStudent {
  return {
    id: row.id,
    title: row.title,
    state: state.state,
    fields: JSON.parse(state.fields) as Record<string, LedgerValue>,
    place: { scopeId: row.scopeId, folder: row.folder, personalOwner: row.personalOwner, members: row.members, memberSets: row.memberSets, audience: row.audience },
    history: ledger.map(e => ({ version: e.version, action: e.action, at: e.at, reversesVersion: e.reversesVersion })),
  }
}

/** One new record to make (the migration writer's `make`, with links still by group key). */
export interface EduMake {
  role: EduRole
  /** Made once per company for this key (`record_migration_made`). */
  groupKey: string
  type: string
  title: string
  state: string | null
  fields: Record<string, LedgerValue>
  /** Link name → group keys of makes earlier in `makes` (the writer wants their record ids). */
  links: Record<string, string[]>
  oldIds: string[]
  /** Whose place the new record takes: one of `oldIds`, and every one of them has the same place. */
  placeFrom: string
}

/** An old record left for a role (the writer's `leave`). */
export interface EduLeave {
  oldId: string
  role: EduRole
  result: 'needs_review'
  reason: string
}

export type EduQuestionKind = 'same_person' | 'corporate_contract' | 'leave_period' | 'coach_since'

/** 分からない所: one thing a person must answer. */
export interface EduQuestion {
  /** Stable for the same records (`<kind>:<old ids>`): answers name it. */
  id: string
  kind: EduQuestionKind
  oldIds: string[]
  /** What is not known, in the owner's words (no record's text in it). */
  question: string
  /** The answers a person may choose (`choice`); empty = answered in words (`text`). */
  candidates: { choice: string; label: string }[]
  /** Where it shows in the old records (fields and ledger entries, not their contents). */
  sources: string[]
  /** true: the rows wait (要確認) until it is answered. false: the plan is made on the safe side meanwhile. */
  blocking: boolean
  /** The answer taken (null = not answered: 未確認). */
  answer: EduAnswer | null
}

/**
 * A person's answer to a question.
 * - same_person: `separate` (the default), or `same` (only offered when every record is in the same place; `title`
 *   is required when the names differ — which name is the person's is not guessed);
 * - corporate_contract: `by_place` (one contract per place) or `each` (one contract per row);
 * - leave_period / coach_since: `text`, what the person knows (kept with the row; the new types have no field for it).
 */
export type EduAnswer =
  | { question: string; choice: 'separate' }
  | { question: string; choice: 'same'; title?: string }
  | { question: string; choice: 'by_place' | 'each' }
  | { question: string; text: string }

export type EduAnswerProblem = 'no-such-question' | 'choice-not-offered' | 'title-needed' | 'text-needed' | 'answered-twice'

/** Where one old record goes. */
export interface EduDestination {
  oldId: string
  result: 'migrated' | 'needs_review'
  /** Why it waits (needs_review only). */
  reason: string | null
  /** Group keys of its person, contract and enrollment (null while it waits). */
  person: string | null
  contract: string | null
  enrollment: string | null
  /** Questions about this row still unanswered (未確認), by id. */
  unconfirmed: string[]
  /** Answers in words about this row (確認済み). */
  answered: { question: string; text: string }[]
  /** What the new records do not take over (the old record keeps it, read only). */
  notCarried: string[]
}

export interface EduConversion {
  /** In write order: people, then contracts, then enrollments; each by group key. */
  makes: EduMake[]
  leaves: EduLeave[]
  /** One per old record, by old id. */
  destinations: EduDestination[]
  /** 分からない所, by id. */
  questions: EduQuestion[]
  /** Answers not taken, and why. */
  answerProblems: { question: string; problem: EduAnswerProblem }[]
}

export interface EduConvertInput {
  /** The old type's definition (its option labels name courses and payments). */
  oldType: TypeDefinition
  records: readonly EduOldStudent[]
  answers?: readonly EduAnswer[]
}

// ------------------------------------------------------------------ helpers

const text = (v: LedgerValue | undefined): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)
const normName = (s: string) => s.replace(/[\s\u3000]+/g, ' ').trim()
const normEmail = (v: LedgerValue | undefined) => text(v)?.toLowerCase() ?? null
const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** The place as one comparable key (lists sorted; a group's current members are not part of it). */
function placeKey(p: EduPlace | string): string {
  if (typeof p === 'string') return JSON.stringify(['key', p])
  return JSON.stringify([
    p.scopeId, p.folder, p.personalOwner,
    p.members === null ? null : [...p.members].sort(byString),
    (p.memberSets ?? []).map(s => `${s.type}:${s.id}`).sort(byString),
    p.audience?.id ?? null,
  ])
}

/** The ledger's actions that still stand (an undone entry and the undo itself left out). */
function standingActions(r: EduOldStudent): { action: string; at: string }[] {
  const undone = new Set(r.history.filter(e => e.reversesVersion !== null).map(e => e.reversesVersion))
  return r.history.filter(e => e.reversesVersion === null && !undone.has(e.version)).map(e => ({ action: e.action, at: e.at }))
}

/** Disjoint sets over indices (keys stay the smallest id: rows are in id order). */
function unionFind(n: number) {
  const parent = Array.from({ length: n }, (_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  return { find, union: (a: number, b: number) => { const x = find(a); const y = find(b); if (x !== y) parent[Math.max(x, y)] = Math.min(x, y) } }
}

const QUESTION_WORDS = {
  sameAddress: '同じメールの記録が、名前の違う人で複数ある（家族の共有メールなど）。別の人として人物を分けて作る。同じ人なら答えてください',
  sameName: '同じ名前で、メールが違う（または空の）記録がある。別の人として人物を分けて作る。同じ人なら答えてください',
  otherPlace: '同じ名前・メールの記録が、見える範囲の違う所にある。1人にまとめると見える人が広がるため、別の人として分けて作る（まとめる案は出さない）',
  corporate: '同じ法人・講座・開始日の記録が、見える範囲の違う所にある。1つの契約に束ねると見える人が広がるため、束ねずに止めた。どう分けるか決めてください',
  leave: '休学して復学している。休学していた期間が分からない（新しい在籍には休学の経緯が残らない。台帳の日付は入力した日で、実際の日とは限らない）',
  coach: '担当コーチが替わっている。今の担当がいつからか（前の担当の期間）が分からない（台帳の日付は入力した日で、実際の日とは限らない）',
} as const

// ------------------------------------------------------------------ the conversion

/**
 * Convert the old 受講生 records into the plan for the three new types, taking the answers given so far. Pure: the
 * same records and answers give the same plan, in any order.
 */
export function convertEduStudents(input: EduConvertInput): EduConversion {
  const rows = [...input.records].sort((a, b) => byString(a.id, b.id))
  const labelOf = (field: string, v: string | null) => (v === null ? null : input.oldType.fields[field]?.optionLabels?.[v] ?? v)
  const place = rows.map(r => placeKey(r.place))
  const name = rows.map(r => normName(r.title))
  const email = rows.map(r => normEmail(r.fields.email))

  // --- questions (from the records alone, so their ids stay put whatever is answered)
  const questions: EduQuestion[] = []
  const ask = (q: Omit<EduQuestion, 'id' | 'answer'>) => questions.push({ ...q, id: `${q.kind}:${q.oldIds.join(',')}`, answer: null })

  // People: certain = same name, same non-empty address, same place.
  const certain = unionFind(rows.length)
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (email[i] !== null && email[i] === email[j] && name[i] === name[j] && place[i] === place[j]) certain.union(i, j)
    }
  }
  // Maybe the same: a shared address or a shared name between two certain groups. Clusters of those are one question.
  const maybe = unionFind(rows.length)
  const pairs: { i: number; reason: keyof typeof QUESTION_WORDS }[] = []
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      if (certain.find(i) === certain.find(j)) continue
      const sameEmail = email[i] !== null && email[i] === email[j]
      const sameName = name[i] === name[j]
      if (!sameEmail && !sameName) continue
      maybe.union(certain.find(i), certain.find(j))
      pairs.push({ i, reason: sameEmail && sameName ? 'otherPlace' : sameEmail ? 'sameAddress' : 'sameName' })
    }
  }
  const why = new Map<number, Set<keyof typeof QUESTION_WORDS>>()
  for (const { i, reason } of pairs) {
    const root = maybe.find(certain.find(i))
    why.set(root, (why.get(root) ?? new Set()).add(reason))
  }
  const clusters = new Map<number, number[]>()
  rows.forEach((_, i) => { const root = maybe.find(certain.find(i)); clusters.set(root, [...(clusters.get(root) ?? []), i]) })
  for (const members of clusters.values()) {
    if (members.length < 2 || new Set(members.map(i => certain.find(i))).size < 2) continue
    const reasons = [...(why.get(maybe.find(certain.find(members[0]))) ?? [])].sort(byString)
    const onePlace = new Set(members.map(i => place[i])).size === 1
    ask({
      kind: 'same_person', oldIds: members.map(i => rows[i].id), blocking: false,
      question: reasons.map(r => QUESTION_WORDS[r]).join(' / '),
      candidates: [{ choice: 'separate', label: '別の人（このまま）' }, ...(onePlace ? [{ choice: 'same', label: '同じ人（1人にまとめる）' }] : [])],
      sources: [...new Set(reasons.flatMap(r => (r === 'sameName' ? ['題名（氏名）'] : r === 'sameAddress' ? ['メール欄'] : ['題名（氏名）', 'メール欄', '見える範囲'])))],
    })
  }

  // Company contracts: the same company, course and start date are one contract when all are in one place.
  const corporate = new Map<string, number[]>()
  rows.forEach((r, i) => {
    const corp = text(r.fields.corporate_name)
    if (corp === null) return
    const key = JSON.stringify([corp, text(r.fields.course), text(r.fields.started_on)])
    corporate.set(key, [...(corporate.get(key) ?? []), i])
  })
  for (const members of corporate.values()) {
    if (new Set(members.map(i => place[i])).size === 1) continue
    ask({
      kind: 'corporate_contract', oldIds: members.map(i => rows[i].id), blocking: true, question: QUESTION_WORDS.corporate,
      candidates: [{ choice: 'by_place', label: '見える範囲が同じ記録どうしで1つの契約にする' }, { choice: 'each', label: '1人ずつ別の契約にする' }],
      sources: ['法人名欄', '講座欄', '開始日欄', '見える範囲'],
    })
  }

  // Facts the old type never held.
  rows.forEach((r, i) => {
    const acts = standingActions(r)
    const memo = text(r.fields.memo) !== null ? ['メモ欄'] : []
    const leaves = acts.filter(a => a.action === 'take_leave' || a.action === 'return_from_leave')
    if (leaves.some(a => a.action === 'take_leave') && r.state !== 'on_leave') {
      ask({ kind: 'leave_period', oldIds: [rows[i].id], blocking: false, question: QUESTION_WORDS.leave, candidates: [],
        sources: [...leaves.map(a => `台帳：${a.action === 'take_leave' ? '休学にする' : '復学にする'}（${a.at}）`), ...memo] })
    }
    const changes = acts.filter(a => a.action === 'change_coach')
    if (changes.length > 0) {
      ask({ kind: 'coach_since', oldIds: [rows[i].id], blocking: false, question: QUESTION_WORDS.coach, candidates: [],
        sources: [...changes.map(a => `台帳：担当を替える（${a.at}）`), ...memo] })
    }
  })
  questions.sort((a, b) => byString(a.id, b.id))

  // --- answers
  const answerProblems: EduConversion['answerProblems'] = []
  const given = [...(input.answers ?? [])].sort((x, y) => byString(x.question, y.question))
  const count = new Map<string, number>()
  for (const a of given) count.set(a.question, (count.get(a.question) ?? 0) + 1)
  for (const a of given) {
    const q = questions.find(x => x.id === a.question)
    const problem = ((): EduAnswerProblem | null => {
      if (!q) return 'no-such-question'
      // Two answers to one question: neither is taken (which one a person meant is not guessed).
      if ((count.get(q.id) ?? 0) > 1) return 'answered-twice'
      if (q.candidates.length === 0) return 'text' in a && a.text.trim() !== '' ? null : 'text-needed'
      if (!('choice' in a) || !q.candidates.some(c => c.choice === a.choice)) return 'choice-not-offered'
      if (a.choice === 'same' && new Set(q.oldIds.map(id => name[rows.findIndex(r => r.id === id)])).size > 1 && !(a.title && a.title.trim())) return 'title-needed'
      return null
    })()
    if (problem || !q) { answerProblems.push({ question: a.question, problem: problem ?? 'no-such-question' }); continue }
    q.answer = 'text' in a ? { question: a.question, text: a.text.trim() } : a
  }

  // --- people (answers to same_person merge)
  const idx = new Map(rows.map((r, i) => [r.id, i]))
  const titleOf = new Map<number, string>()
  for (const q of questions) {
    if (q.kind !== 'same_person' || q.answer === null || !('choice' in q.answer) || q.answer.choice !== 'same') continue
    const members = q.oldIds.map(id => idx.get(id) as number)
    for (const m of members) certain.union(members[0], m)
    if ('title' in q.answer && q.answer.title?.trim()) titleOf.set(certain.find(members[0]), q.answer.title.trim())
  }

  // --- who waits
  const waiting = new Map<number, string>()
  rows.forEach((r, i) => {
    if (r.state === null || !(ENROLLMENT_STATES as readonly string[]).includes(r.state)) waiting.set(i, '状態が受講生の型のどれでもない')
  })
  for (const q of questions) {
    if (q.blocking && q.answer === null) for (const id of q.oldIds) waiting.set(idx.get(id) as number, q.question)
  }

  // --- contracts
  const contractOf = new Map<number, number>()
  rows.forEach((_, i) => contractOf.set(i, i))
  for (const members of corporate.values()) {
    const q = questions.find(x => x.kind === 'corporate_contract' && x.oldIds[0] === rows[members[0]].id)
    const answer = q?.answer && 'choice' in q.answer ? q.answer.choice : null
    if (q && answer !== 'by_place') continue // unanswered (waits) or one contract each
    for (const m of members) contractOf.set(m, members.find(o => place[o] === place[m]) as number)
  }

  // --- the plan
  const migrated = rows.map((_, i) => i).filter(i => !waiting.has(i))
  const personKey = (i: number) => `person:${rows[certain.find(i)].id}`
  const contractKey = (i: number) => `contract:${rows[contractOf.get(i) as number].id}`
  const enrollmentKey = (i: number) => `enrollment:${rows[i].id}`
  const groups = (keyOf: (i: number) => string) => {
    const m = new Map<string, number[]>()
    for (const i of migrated) m.set(keyOf(i), [...(m.get(keyOf(i)) ?? []), i])
    return [...m.entries()].sort(([a], [b]) => byString(a, b))
  }
  const fieldsOf = (pairs: [string, LedgerValue | null][]) => Object.fromEntries(pairs.filter(([, v]) => v !== null)) as Record<string, LedgerValue>
  const ids = (members: number[]) => members.map(i => rows[i].id)
  const courseLabel = (i: number) => labelOf('course', text(rows[i].fields.course))
  const named = (...parts: (string | null)[]) => parts.filter(p => p !== null).join('・')

  const makes: EduMake[] = []
  for (const [groupKey, members] of groups(personKey)) {
    const first = members[0]
    makes.push({
      role: 'person', groupKey, type: EDU_ROLE_TYPES.person, title: titleOf.get(certain.find(first)) ?? rows[first].title, state: null,
      fields: fieldsOf([['email', text(rows[first].fields.email)]]), links: {}, oldIds: ids(members), placeFrom: rows[first].id,
    })
  }
  for (const [groupKey, members] of groups(contractKey)) {
    const first = rows[members[0]]
    const corp = text(first.fields.corporate_name)
    const start = text(first.fields.started_on)
    makes.push({
      role: 'contract', groupKey, type: EDU_ROLE_TYPES.contract,
      title: corp !== null ? `${named(corp, courseLabel(members[0]))}${start ? `（${start}〜）` : ''}` : named(first.title, courseLabel(members[0])),
      // 終了 when everyone it was for has completed (owner's recommendation, 2026-12-13: a contract whose course is
      // over is not 有効), 有効 otherwise. A row on leave keeps it 有効.
      state: members.every(i => rows[i].state === 'completed') ? 'ended' : 'active',
      // contracted_on stays empty: the old type never held it, and the start date is not it.
      fields: fieldsOf([['course', text(first.fields.course)], ['party_kind', corp !== null ? 'corporate' : 'self'], ['corporate_name', corp]]),
      links: { learners: [...new Set(members.map(personKey))].sort(byString) }, oldIds: ids(members), placeFrom: first.id,
    })
  }
  for (const [groupKey, [i]] of groups(enrollmentKey)) {
    const r = rows[i]
    makes.push({
      role: 'enrollment', groupKey, type: EDU_ROLE_TYPES.enrollment, title: named(r.title, courseLabel(i)), state: r.state,
      fields: fieldsOf([['course', text(r.fields.course)], ['started_on', text(r.fields.started_on)], ['coach', text(r.fields.coach)]]),
      links: { person: [personKey(i)], contract: [contractKey(i)] }, oldIds: [r.id], placeFrom: r.id,
    })
  }

  const leaves: EduLeave[] = [...waiting.entries()].sort(([a], [b]) => a - b)
    .flatMap(([i, reason]) => ROLES.map(role => ({ oldId: rows[i].id, role, result: 'needs_review' as const, reason })))

  const destinations: EduDestination[] = rows.map((r, i) => {
    const mine = questions.filter(q => q.oldIds.length === 1 && q.oldIds[0] === r.id)
    const payment = text(r.fields.payment)
    const memo = text(r.fields.memo)
    const waits = waiting.get(i)
    return {
      oldId: r.id,
      result: waits === undefined ? 'migrated' : 'needs_review',
      reason: waits ?? null,
      person: waits === undefined ? personKey(i) : null,
      contract: waits === undefined ? contractKey(i) : null,
      enrollment: waits === undefined ? enrollmentKey(i) : null,
      unconfirmed: mine.filter(q => q.answer === null).map(q => q.id),
      answered: mine.flatMap(q => (q.answer && 'text' in q.answer ? [{ question: q.id, text: q.answer.text }] : [])),
      notCarried: [...(payment !== null ? [`支払い：${labelOf('payment', payment)}`] : []), ...(memo !== null ? [`メモ：${memo}`] : [])],
    }
  })

  return { makes, leaves, destinations, questions, answerProblems }
}

// ------------------------------------------------------------------ the operator's commands' contract

/** The question kinds in the report's words (what a 確認済み / 未確認 line is about). */
const KIND_WORDS: Record<EduQuestionKind, string> = {
  same_person: '同じ人か', corporate_contract: '法人の契約の分け方', leave_period: '休学していた期間', coach_since: '今の担当がいつからか',
}

/** An answers file: a list of answers (or nothing). Anything else is one problem, and no answer is taken. */
function answersOf(input: unknown): { answers: EduAnswer[]; problems: string[] } {
  if (input === null || input === undefined) return { answers: [], problems: [] }
  const one = (a: unknown): a is EduAnswer => {
    if (typeof a !== 'object' || a === null || Array.isArray(a)) return false
    const o = a as Record<string, unknown>
    if (typeof o.question !== 'string') return false
    const keys = Object.keys(o).sort().join(',')
    if (keys === 'question,text') return typeof o.text === 'string'
    if (keys === 'choice,question') return ['separate', 'same', 'by_place', 'each'].includes(o.choice as string)
    return keys === 'choice,question,title' && o.choice === 'same' && typeof o.title === 'string'
  }
  if (!Array.isArray(input) || !input.every(one)) return { answers: [], problems: ['answers: not a list of answers ({ question, choice[, title] } or { question, text })'] }
  return { answers: input, problems: [] }
}

/**
 * The conversion's plan in the operator's shape, nothing dropped: makes → records (links by group key → by role and
 * group key), leaves → left, each destination's 未確認 / 確認済み / 移さなかった情報 → notes (a question about several
 * rows — 同じ人か — is a note on each of them, never naming the others), questions as they are, and every answer not
 * taken as a problem (the plan is not packaged while one is: an answer the people gave is never silently ignored).
 */
export function eduPlanOf(c: EduConversion, problems: readonly string[] = []): MigrationPlan {
  const roleOfKey = new Map(c.makes.map(m => [m.groupKey, m.role]))
  const out: string[] = [...problems]
  const records: MigrationPlannedRecord[] = c.makes.map(m => ({
    role: m.role, groupKey: m.groupKey, type: m.type, oldIds: [...m.oldIds], placeFrom: m.placeFrom, title: m.title, state: m.state, fields: { ...m.fields },
    links: Object.fromEntries(Object.entries(m.links).map(([name, keys]) => [name, keys.map(k => {
      const role = roleOfKey.get(k)
      if (!role) out.push(`link ${name} of ${m.role} to a group not made`)
      return { role: role ?? 'unknown', groupKey: k }
    })])),
  }))
  const byId = new Map(c.questions.map(q => [q.id, q]))
  const notes: MigrationNote[] = []
  for (const d of c.destinations) {
    for (const id of d.unconfirmed) notes.push({ oldId: d.oldId, kind: 'unconfirmed', text: byId.get(id)?.question ?? id })
    for (const a of d.answered) {
      const q = byId.get(a.question)
      notes.push({ oldId: d.oldId, kind: 'confirmed', text: `${q ? KIND_WORDS[q.kind] : a.question}：${a.text}` })
    }
    // A question about several rows (同じ人か, 法人の契約の分け方): on each row, in words, without the other rows.
    for (const q of c.questions.filter(x => x.oldIds.length > 1 && x.oldIds.includes(d.oldId))) {
      if (q.answer === null) {
        // A blocking one already is the row's reason to wait (left); a non-blocking one was made on the safe side.
        if (!q.blocking) notes.push({ oldId: d.oldId, kind: 'unconfirmed', text: q.kind === 'same_person' ? '同じ人か（答えがないため、別の人として作る）' : KIND_WORDS[q.kind] })
      } else if ('choice' in q.answer) {
        const choice = q.answer.choice
        notes.push({ oldId: d.oldId, kind: 'confirmed', text: `${KIND_WORDS[q.kind]}：${q.candidates.find(x => x.choice === choice)?.label ?? choice}` })
      }
    }
    for (const t of d.notCarried) notes.push({ oldId: d.oldId, kind: 'not_carried', text: t })
  }
  for (const p of c.answerProblems) out.push(`answer ${byId.has(p.question) ? p.question : '(to no question)'}: ${p.problem}`)
  const questions: MigrationQuestion[] = c.questions.map(q => ({
    id: q.id, kind: q.kind, oldIds: [...q.oldIds], choices: q.candidates.map(x => x.choice), blocking: q.blocking, answered: q.answer !== null,
  }))
  return {
    roles: [...ROLES], records,
    left: c.leaves.map(l => ({ oldId: l.oldId, role: l.role, result: l.result, reason: l.reason })),
    notes, questions, ...(out.length > 0 ? { problems: out } : {}),
  }
}

/** One old record as the operator's reader gives it, as the conversion takes it (its place by the reader's key). */
export function eduOldStudentFrom(r: MigrationSourceRecord): EduOldStudent {
  return { id: r.id, title: r.title, state: r.state, fields: { ...r.fields }, place: r.placeKey, history: r.history.map(e => ({ ...e })) }
}

/**
 * 受講生 for the operator's commands (`TYPE_MIGRATION_CONVERSIONS`). The id is part of the approval's fingerprint:
 * change it whenever what the conversion makes changes, so an approval of the earlier plan does not apply.
 */
export const EDU_STUDENT_CONVERSION: MigrationConversion = {
  id: 'edu-student@1',
  oldType: EDU_OLD_TYPE,
  newTypes: ROLES.map(r => EDU_ROLE_TYPES[r]),
  convert({ records, answers, types }) {
    const oldType = Object.prototype.hasOwnProperty.call(types, EDU_OLD_TYPE) ? types[EDU_OLD_TYPE] : undefined
    if (!oldType) return { roles: [...ROLES], records: [], left: [], notes: [], problems: [`no definition of ${EDU_OLD_TYPE}`] }
    const given = answersOf(answers)
    return eduPlanOf(convertEduStudents({ oldType, records: records.map(eduOldStudentFrom), answers: given.answers }), given.problems)
  },
}
