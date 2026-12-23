/**
 * 「みらい学舎」: a fictional education company and its 受講生 records before the type migration
 * (design 2026-12-12 §1-2). Every name, address and company here is made up: people's names come
 * from word lists, addresses are `@example.invalid`, companies are 「架空…」. No real data.
 *
 * Sixty old records, the same every time (a fixed seed): mostly ordinary ones, and the exceptions
 * the conversion must get right, each with its right destination written down first — the answer
 * key of the conversion's tests (`EDU_EXPECTED`). A destination names groups by keys a person
 * would approve (「人物 P12」「契約 C07」), never record ids: the ids are made when the records
 * are written (`seed.ts`).
 *
 * What the answer key holds for every row:
 * - the payment status is never carried over (owner decision 2026-12-12 ③): it is in
 *   `notCarried`, with the memo when there is one (the new types have no memo);
 * - a contract's date is always empty: the old type never held it, and the start date is not it.
 *   It is not listed as 未確認 per row (no row could answer it);
 * - 未確認 lists what a person must still answer for that row; nothing is guessed.
 */
import { type Course, COURSES } from './types'

/** The company's people (members of ACB): staff and coaches. The 受講生 are not members. */
export const EDU_PEOPLE = {
  owner: { id: 'u-edu-owner', name: '学舎 オーナー', role: 'owner' },
  admin: { id: 'u-edu-admin', name: '学舎 事務局', role: 'admin' },
  kou: { id: 'u-coach-kou', name: '甲野 コーチ', role: 'member' },
  otsu: { id: 'u-coach-otsu', name: '乙川 コーチ', role: 'member' },
  hei: { id: 'u-coach-hei', name: '丙村 コーチ', role: 'member' },
  tei: { id: 'u-coach-tei', name: '丁原 コーチ', role: 'member' },
} as const
export type EduPersonKey = keyof typeof EDU_PEOPLE
const COACHES: EduPersonKey[] = ['kou', 'otsu', 'hei', 'tei']

/**
 * Where records are: two departments everyone reads. A server record cannot be placed in a private
 * folder (records.md), so a narrower place is owner-only or members-only.
 */
export const EDU_PLACES = {
  corporate: '法人研修部',
  individual: '個人コース部',
} as const
export const EDU_DEPARTMENTS = [EDU_PLACES.corporate, EDU_PLACES.individual] as const

/**
 * Where an old record is (three of the ways a server record's 見える範囲 is decided; an audience
 * is not used, a private folder cannot hold one): a department, owner-only (its maker), members-only.
 */
export type EduPlace = { folder: string } | { personal: true } | { members: EduPersonKey[] }

export type EduStep =
  | { action: 'take_leave' | 'return_from_leave' | 'complete'; by: EduPersonKey }
  | { action: 'change_coach'; by: EduPersonKey; coach: EduPersonKey }

export type EduState = 'enrolled' | 'on_leave' | 'completed'
export type Payment = 'unpaid' | 'paid' | 'corporate'
const PAYMENT_WORDS: Record<Payment, string> = { unpaid: '未払い', paid: '済み', corporate: '法人払い' }

/** One old 受講生 record: what is created, by whom, where, and the actions run on it afterwards. */
export interface EduStudentRow {
  /** The answer key's handle for this row (`S01`…), stable across runs. */
  key: string
  name: string
  email: string
  course: Course
  startedOn: string
  payment: Payment
  corporateName: string | null
  /** The coach when the record is made (a `change_coach` step may change it). */
  coach: EduPersonKey
  memo: string | null
  place: EduPlace
  /** Who makes the record (and must read it). */
  by: EduPersonKey
  steps: EduStep[]
}

export const EDU_EXCEPTIONS = [
  'two_courses', 'corporate_bulk', 'corporate_split_place', 'leave_and_return', 'coach_changed',
  'shared_email', 'same_person_other_place', 'retake_after_completion',
] as const
export type EduException = typeof EDU_EXCEPTIONS[number]

/** Where one old record must go (design §1-2's 「正しい行き先」). */
export interface EduExpected {
  key: string
  exception: EduException | null
  /** 移した, or 要確認 (nothing made until a person answers). Never 対象外 in this data. */
  result: 'migrated' | 'needs_review'
  /** Why it waits (needs_review only). */
  reviewReason: string | null
  /** The 人物 group: rows with the same key are one person. Null when the row waits. */
  person: string | null
  /** The 受講契約 group: rows with the same key share one contract. */
  contract: string | null
  /** The contract's side: 本人 or the company's name. */
  party: { kind: 'self' } | { kind: 'corporate'; name: string } | null
  /** The 在籍 made for this row (always one per migrated row). */
  enrollment: { state: EduState; coach: EduPersonKey; course: Course; startedOn: string } | null
  unconfirmed: string[]
  notCarried: string[]
}

// ------------------------------------------------------------------ the generator

/** mulberry32: a small fixed-seed generator, so the data is the same on every run and machine. */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const EDU_SEED = 20261212
const FAMILY = ['青山', '森下', '川端', '星野', '若葉', '朝日', '春川', '野原', '雪村', '空井', '花岡', '月岡', '風間', '波多', '白石', '岬', '桜井', '秋元', '冬木', '水野']
const GIVEN = ['あかり', 'いつき', 'うた', 'えいじ', 'おと', 'かなで', 'きらら', 'くう', 'けい', 'こはる', 'さく', 'しずく', 'すばる', 'せな', 'そら', 'たいち', 'ちひろ', 'つばさ', 'てる', 'ともえ']

interface Built { rows: EduStudentRow[]; expected: EduExpected[] }

function build(): Built {
  const rnd = random(EDU_SEED)
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]
  const usedNames = new Set<string>()
  const newName = (): string => {
    for (;;) {
      const n = `${pick(FAMILY)} ${pick(GIVEN)}`
      if (!usedNames.has(n)) { usedNames.add(n); return n }
    }
  }
  const day = (month: number): string => `2026-${String(month).padStart(2, '0')}-${String(1 + Math.floor(rnd() * 28)).padStart(2, '0')}`
  const rows: EduStudentRow[] = []
  const expected: EduExpected[] = []
  let n = 0
  let personN = 0
  let contractN = 0
  const nextKey = () => `S${String(++n).padStart(2, '0')}`
  const person = () => `P${String(++personN).padStart(2, '0')}`
  const contract = () => `C${String(++contractN).padStart(2, '0')}`
  const email = (k: string) => `student-${k.toLowerCase()}@example.invalid`
  const stateAfter = (steps: EduStep[]): EduState =>
    steps.reduce<EduState>((s, st) => (st.action === 'take_leave' ? 'on_leave' : st.action === 'return_from_leave' ? 'enrolled' : st.action === 'complete' ? 'completed' : s), 'enrolled')
  const coachAfter = (r: EduStudentRow): EduPersonKey => r.steps.reduce<EduPersonKey>((c, st) => (st.action === 'change_coach' ? st.coach : c), r.coach)
  const notCarried = (r: EduStudentRow) => [`支払い：${PAYMENT_WORDS[r.payment]}`, ...(r.memo ? [`メモ：${r.memo}`] : [])]

  /** Add one row and its destination; `dest` null → 要確認 with `reason`. */
  function add(
    r: Omit<EduStudentRow, 'key' | 'email'> & { email?: string },
    dest: { exception: EduException | null; person: string; contract: string; unconfirmed?: string[] } | { exception: EduException; reason: string },
  ): EduStudentRow {
    const key = nextKey()
    const row: EduStudentRow = { ...r, key, email: r.email ?? email(key) }
    rows.push(row)
    if ('reason' in dest) {
      expected.push({ key, exception: dest.exception, result: 'needs_review', reviewReason: dest.reason, person: null, contract: null, party: null, enrollment: null, unconfirmed: [], notCarried: notCarried(row) })
    } else {
      expected.push({
        key, exception: dest.exception, result: 'migrated', reviewReason: null, person: dest.person, contract: dest.contract,
        party: row.corporateName ? { kind: 'corporate', name: row.corporateName } : { kind: 'self' },
        enrollment: { state: stateAfter(row.steps), coach: coachAfter(row), course: row.course, startedOn: row.startedOn },
        unconfirmed: dest.unconfirmed ?? [], notCarried: notCarried(row),
      })
    }
    return row
  }

  const individual = { folder: EDU_PLACES.individual }
  const corporate = { folder: EDU_PLACES.corporate }

  // ① 一人二講座: one person, two courses at once → 人物1・契約2・在籍2.
  {
    const name = newName(); const p = person(); const e = 'two-courses@example.invalid'
    add({ name, email: e, course: 'web', startedOn: day(4), payment: 'paid', corporateName: null, coach: 'hei', memo: null, place: individual, by: 'owner', steps: [] },
      { exception: 'two_courses', person: p, contract: contract() })
    add({ name, email: e, course: 'data', startedOn: day(5), payment: 'unpaid', corporateName: null, coach: 'tei', memo: null, place: individual, by: 'owner', steps: [] },
      { exception: 'two_courses', person: p, contract: contract() })
  }
  // ② 法人一括: 架空商事B's five people, paid by the company, same place → 人物5・契約1（受ける人5）・在籍5.
  {
    const c = contract()
    for (let i = 0; i < 5; i++) {
      add({ name: newName(), course: 'ai', startedOn: '2026-04-01', payment: 'corporate', corporateName: '架空商事B', coach: 'kou', memo: null, place: corporate, by: 'owner', steps: [] },
        { exception: 'corporate_bulk', person: person(), contract: c })
    }
  }
  // ③ 法人一括・範囲違い: 架空物流C's three, one in another department → not bundled, 要確認.
  for (const place of [corporate, corporate, individual]) {
    add({ name: newName(), course: 'data', startedOn: '2026-05-01', payment: 'corporate', corporateName: '架空物流C', coach: 'otsu', memo: null, place, by: 'owner', steps: [] },
      { exception: 'corporate_split_place', reason: '同じ法人の契約に見えるが、記録の見える範囲がそろっていない（1人だけ別の部署）。束ねるかは人が決める' })
  }
  // ④ 休学・復学: 在籍中 again, the memo says when → one 在籍 (在籍中), the leave's dates 未確認.
  add({ name: newName(), course: 'design', startedOn: day(3), payment: 'paid', corporateName: null, coach: 'hei', memo: '6月休学、9月復学', place: individual, by: 'owner',
    steps: [{ action: 'take_leave', by: 'hei' }, { action: 'return_from_leave', by: 'hei' }] },
  { exception: 'leave_and_return', person: person(), contract: contract(), unconfirmed: ['休学していた期間（メモには「6月休学、9月復学」。台帳の日付は入力した日）'] })
  // ⑤ 担当変更: the coach is 乙川 now; who had it before and since when is 未確認.
  add({ name: newName(), course: 'web', startedOn: day(2), payment: 'paid', corporateName: null, coach: 'kou', memo: '4月まで甲野さんが担当', place: individual, by: 'owner',
    steps: [{ action: 'change_coach', by: 'admin', coach: 'otsu' }] },
  { exception: 'coach_changed', person: person(), contract: contract(), unconfirmed: ['乙川さんがいつから担当か（甲野さんが担当だった期間。台帳の日付は入力した日）'] })
  // ⑥ 共有メール: two siblings under a parent's address → two people (never one).
  {
    const shared = 'family-hoshino@example.invalid'
    for (const given of ['ひなた', 'みなと']) {
      add({ name: `星野 ${given}`, email: shared, course: 'web', startedOn: day(6), payment: 'paid', corporateName: null, coach: 'tei', memo: '連絡先は保護者のメール', place: individual, by: 'owner', steps: [] },
        { exception: 'shared_email', person: person(), contract: contract() })
    }
  }
  // ⑦ 見える範囲が違う同じ人: same name and address in the company training and the individual course → two people (never merged).
  {
    const name = newName(); const e = 'same-person-07@example.invalid'
    add({ name, email: e, course: 'ai', startedOn: day(4), payment: 'corporate', corporateName: '架空工業D', coach: 'kou', memo: null, place: { members: ['kou', 'admin'] }, by: 'kou', steps: [] },
      { exception: 'same_person_other_place', person: person(), contract: contract() })
    add({ name, email: e, course: 'design', startedOn: day(7), payment: 'paid', corporateName: null, coach: 'tei', memo: null, place: individual, by: 'owner', steps: [] },
      { exception: 'same_person_other_place', person: person(), contract: contract() })
  }
  // ⑧ 卒業後の再受講: completed, then a new course → the same person, a new 在籍.
  {
    const name = newName(); const p = person(); const e = 'retake@example.invalid'
    add({ name, email: e, course: 'web', startedOn: '2026-01-10', payment: 'paid', corporateName: null, coach: 'hei', memo: null, place: individual, by: 'owner',
      steps: [{ action: 'complete', by: 'hei' }] },
    { exception: 'retake_after_completion', person: p, contract: contract() })
    add({ name, email: e, course: 'ai', startedOn: '2026-09-01', payment: 'unpaid', corporateName: null, coach: 'hei', memo: null, place: individual, by: 'owner', steps: [] },
      { exception: 'retake_after_completion', person: p, contract: contract() })
  }

  // The ordinary rows up to sixty: one person, one contract, one 在籍 each, spread over every place.
  while (rows.length < 60) {
    const i = rows.length
    const coach = pick(COACHES)
    const place: EduPlace = i % 14 === 0 ? { personal: true }
      : i % 14 === 7 ? { members: [coach, 'admin'] }
        : i % 3 === 0 ? corporate : individual
    // Who makes it must read it and may act on it: the coach for owner-only and members-only
    // records (owners and admins do not read either unless named), the owner in a department.
    const by: EduPersonKey = 'folder' in place ? 'owner' : coach
    const r = rnd()
    const steps: EduStep[] = r < 0.15 ? [{ action: 'complete', by: coach }] : r < 0.22 ? [{ action: 'take_leave', by: coach }] : []
    const payment: Payment = rnd() < 0.7 ? 'paid' : 'unpaid'
    add({ name: newName(), course: pick(COURSES), startedOn: day(1 + Math.floor(rnd() * 10)), payment, corporateName: null, coach: coach, memo: null, place, by, steps },
      { exception: null, person: person(), contract: contract() })
  }
  return { rows, expected }
}

const BUILT = build()
/** The sixty old records, in the order they are made. */
export const EDU_STUDENTS: readonly EduStudentRow[] = BUILT.rows
/** The answer key: where each old record must go, by `key`. */
export const EDU_EXPECTED: readonly EduExpected[] = BUILT.expected
/** For a test that wants to see that two builds are the same. */
export const buildEduStudents = build
