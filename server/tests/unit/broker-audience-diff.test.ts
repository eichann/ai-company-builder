/**
 * Who may use a company key, before and after the owner decision of 2026-12-12 (`key-broker.md` "Who may use a company
 * key"): the people dial decides, the work dial (the department the app sends) only narrows among two or more keys.
 *
 * Guards, over seeded generated companies of keys saved before 12/12 (no 所属 / group lists):
 * - **nobody is narrowed or widened**: for every key, the people who may use it are exactly those of the old rule;
 * - **nobody loses a key on a call**: whenever the old rule gave a company key (or asked the admin to choose), the new
 *   gives the same; it never answers by order. Under 会社優先 a member who used their own key because the work dial refused
 *   the department now gets the company key they may use (counted, `ownKeyNowCompanyKey`);
 * - the only calls whose answer changes are the ones where the old work dial refused the department the app sent — the
 *   dial the decision turns into a clue — and there the new key is one the person may use;
 * - 所属 not readable grants nothing through a department, never 全社; a group or 所属 adds exactly its people.
 * The old rule is copied here from the code before the change (commit 8f97dfd92) so the comparison does not move.
 */
import { describe, expect, it } from 'vitest'
import {
  chooseBrokerKeySource,
  companyKeyPeople,
  decideCompanyKey,
  settleCompanyKey,
  type BrokerAudience,
  type BrokerKeyRule,
} from '../../shared/core/key-broker'

// ---- the rule before 2026-12-12, as it was ----
function oldEligible(a: BrokerAudience, userId: string): boolean {
  if (a.removeUserIds.includes(userId)) return false
  if (a.addUserIds.includes(userId)) return true
  return a.everyone
}
function oldCovers(a: BrokerAudience, departmentId: string | null): boolean {
  if (a.allDepartments) return true
  return departmentId !== null && a.departmentIds.includes(departmentId)
}
interface Key { id: string; audience: BrokerAudience; active: boolean }
function oldCompanyKey(keys: Key[], userId: string, dept: string | null, includeStopped: boolean, conn: string | null, chosen: string | null) {
  const candidates = keys.filter(k => oldEligible(k.audience, userId) && oldCovers(k.audience, dept))
  const live = (k: Key) => includeStopped || k.active
  if (!candidates.some(live)) return null
  if (candidates.length === 1) return candidates[0]
  const active = candidates.filter(k => k.active)
  return active.find(k => k.id === conn) ?? active.find(k => k.id === chosen) ?? 'not-chosen' as const
}
function oldResolve(rule: BrokerKeyRule, company: Key | 'not-chosen' | null, own: boolean) {
  const source = chooseBrokerKeySource(rule, { company: !!company, user: own })
  return source === 'company' ? company : source === 'user' ? 'own' as const : null
}
// ---- the new decision as the server uses it (broker-tokens.ts resolveKey) ----
function newResolve(rule: BrokerKeyRule, decided: Key | 'not-chosen' | 'unsettled' | null, own: boolean) {
  const company = settleCompanyKey(decided, rule, own)
  const source = chooseBrokerKeySource(rule, { company: !!company, user: own })
  return source === 'company' ? company : source === 'user' ? 'own' as const : null
}

function rng(seed: number) {
  let s = seed >>> 0
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
}
const DEPTS = ['d1', 'd2']
const USERS = ['u1', 'u2']
function legacyAudience(r: () => number): BrokerAudience {
  const all = r() < 0.4
  return {
    allDepartments: all,
    departmentIds: all ? [] : DEPTS.filter(() => r() < 0.5),
    everyone: r() < 0.5,
    addUserIds: USERS.filter(() => r() < 0.3),
    removeUserIds: USERS.filter(() => r() < 0.2),
  }
}

describe('company key decision: before and after 2026-12-12', () => {
  it('over generated companies of keys saved before: nobody narrowed or widened, nobody loses a key on a call', () => {
    const r = rng(20261212)
    let calls = 0, sameAnswer = 0, gainedWhereDialRefused = 0, ownReplaced = 0
    for (let world = 0; world < 4000; world++) {
      const keys: Key[] = Array.from({ length: 1 + Math.floor(r() * 3) }, (_, i) => ({ id: `k${i}`, audience: legacyAudience(r), active: r() < 0.8 }))
      const pick = () => (r() < 0.5 ? null : keys[Math.floor(r() * keys.length)].id)
      const conn = pick(), chosen = pick()
      for (const k of keys) {
        for (const userId of USERS) {
          // ① the people of each key: exactly the old ones (所属 and groups do not matter for a key without lists).
          for (const departmentIds of [null, [], ['d1'], DEPTS]) {
            expect(companyKeyPeople(k.audience, { userId, departmentIds, groupIds: ['g1'] }) !== null).toBe(oldEligible(k.audience, userId))
          }
        }
      }
      for (const userId of USERS) {
        for (const dept of [null, 'd1', 'd2']) {
          for (const includeStopped of [false, true]) {
            for (const rule of ['company-only', 'user-only', 'company-first'] as const) {
              for (const own of [false, true]) {
                calls++
                const before = oldResolve(rule, oldCompanyKey(keys, userId, dept, includeStopped, conn, chosen), own)
                const decided = decideCompanyKey({ keys, person: { userId, departmentIds: [], groupIds: [] }, hintDepartmentId: dept, includeStopped, connectionKeyId: conn, chosenKeyId: chosen })
                const after = newResolve(rule, decided, own)
                const refusedByDial = keys.some(k => oldEligible(k.audience, userId) && !oldCovers(k.audience, dept))
                if (before === 'own' && after !== 'own' && after !== null) {
                  // 会社優先 with the member's own key: a company key they may use, refused before only by the work dial,
                  // now comes first (it is the only one they may use, or the clue settled it).
                  expect(rule).toBe('company-first')
                  expect(refusedByDial).toBe(true)
                  // Never 'ask the admin' in place of the key they used: that would be losing it.
                  expect(after).not.toBe('not-chosen')
                  if (after !== 'not-chosen') expect(oldEligible(after.audience, userId)).toBe(true)
                  ownReplaced++
                  continue
                }
                if (before !== null) {
                  expect(after, JSON.stringify({ keys, userId, dept, rule, own, conn, chosen })).toEqual(before)
                  sameAnswer++
                  continue
                }
                if (after === null) { sameAnswer++; continue }
                // A new answer only where the old work dial refused this department for a key the person may use.
                expect(refusedByDial).toBe(true)
                if (after !== 'own' && after !== 'not-chosen') expect(oldEligible(after.audience, userId)).toBe(true)
                gainedWhereDialRefused++
              }
            }
          }
        }
      }
    }
    // The run really covered both kinds of call.
    expect(sameAnswer).toBeGreaterThan(calls / 2)
    expect(gainedWhereDialRefused).toBeGreaterThan(0)
    console.log(`[broker-audience-diff] calls=${calls} same=${sameAnswer} gainedWhereTheWorkDialRefused=${gainedWhereDialRefused} ownKeyNowCompanyKey=${ownReplaced} lost=0`)
  }, 60_000) // 288k decisions: seconds on a busy CI runner

  const audience = (over: Partial<BrokerAudience>): BrokerAudience =>
    ({ allDepartments: true, departmentIds: [], everyone: false, addUserIds: [], removeUserIds: [], ...over })

  it('所属 and groups add exactly their people; 所属 not readable grants nothing, never 全社; removal by name wins', () => {
    const byDept = audience({ memberDepartmentIds: ['d1'] })
    expect(companyKeyPeople(byDept, { userId: 'u1', departmentIds: ['d1'], groupIds: [] })).toBe('department')
    expect(companyKeyPeople(byDept, { userId: 'u1', departmentIds: ['d2'], groupIds: [] })).toBeNull()
    expect(companyKeyPeople(byDept, { userId: 'u1', departmentIds: null, groupIds: [] })).toBeNull()
    const byGroup = audience({ groupIds: ['g1'] })
    expect(companyKeyPeople(byGroup, { userId: 'u1', departmentIds: null, groupIds: ['g1'] })).toBe('group')
    expect(companyKeyPeople(byGroup, { userId: 'u1', departmentIds: null, groupIds: ['g2'] })).toBeNull()
    expect(companyKeyPeople({ ...byGroup, removeUserIds: ['u1'] }, { userId: 'u1', departmentIds: ['d1'], groupIds: ['g1'] })).toBeNull()
  })

  it('the work clue narrows among usable keys only — never lets a key in, never chooses by order', () => {
    const person = { userId: 'u1', departmentIds: [], groupIds: [] }
    const sales = { id: 'sales', audience: audience({ allDepartments: false, departmentIds: ['d1'], everyone: true }), active: true }
    const all = { id: 'all', audience: audience({ everyone: true }), active: true }
    const notMine = { id: 'nm', audience: audience({ allDepartments: false, departmentIds: ['d2'] }), active: true }
    const base = { person, includeStopped: false, connectionKeyId: null, chosenKeyId: null }
    // Two usable keys: the clue picks the one for its work; another department's key the person may not use is never chosen.
    expect(decideCompanyKey({ ...base, keys: [sales, all, notMine], hintDepartmentId: 'd1' })).toBe('not-chosen')
    expect(decideCompanyKey({ ...base, keys: [sales, all, notMine], hintDepartmentId: 'd2' })).toBe(all)
    expect(decideCompanyKey({ ...base, keys: [sales, notMine], hintDepartmentId: 'd2' })).toBe(sales)
    // Several left and nothing chosen: no answer by order.
    const sales2 = { ...sales, id: 'sales2' }
    expect(decideCompanyKey({ ...base, keys: [sales, sales2], hintDepartmentId: 'd2' })).toBe('unsettled')
    expect(decideCompanyKey({ ...base, keys: [sales, sales2], hintDepartmentId: 'd2', chosenKeyId: 'sales2' })).toBe(sales2)
    // The chosen key stopped: another is not handed over (ask the admin), and alone it is no key.
    expect(decideCompanyKey({ ...base, keys: [{ ...sales, active: false }, all], hintDepartmentId: 'd1', chosenKeyId: 'sales' })).toBe('not-chosen')
    expect(decideCompanyKey({ ...base, keys: [{ ...sales, active: false }, notMine], hintDepartmentId: 'd1' })).toBeNull()
  })
})
