/**
 * The affiliation rule (shared/core/affiliation.ts; design memo 2026-12-11 §3): three states, never mixed, and an
 * affiliation not read is never the whole company — the department tab's absence meant "全社 chosen", and an unknown
 * affiliation read that way would put a member's records where everyone sees them.
 */
import { describe, expect, it } from 'vitest'
import { affiliatedInOrder, affiliationFromAnswer, homeDepartment } from '../../shared/core/affiliation'

const departments = [{ id: 'd1', folder: '総務' }, { id: 'd2', folder: '営業部' }]

describe('affiliation', () => {
  it('home is the first department in the company\'s order; none when they belong nowhere', () => {
    expect(homeDepartment({ state: 'known', departmentIds: ['d2', 'd1'] }, departments)).toEqual({ kind: 'department', department: departments[0] })
    expect(homeDepartment({ state: 'known', departmentIds: [] }, departments)).toEqual({ kind: 'none' })
    expect(homeDepartment({ state: 'known', departmentIds: ['gone'] }, departments)).toEqual({ kind: 'none' })
    expect(affiliatedInOrder({ state: 'known', departmentIds: ['d2', 'd1', 'gone'] }, departments)).toEqual(departments)
  })

  it('loading and unreadable are unknown — never a department, never the whole company', () => {
    for (const a of [{ state: 'loading' } as const, { state: 'unreadable' } as const]) {
      expect(homeDepartment(a, departments)).toEqual({ kind: 'unknown' })
      expect(affiliatedInOrder(a, departments)).toBeNull()
    }
  })

  it('the server\'s answer is known only when it is a list of ids; anything else is unreadable', () => {
    expect(affiliationFromAnswer({ departmentIds: ['d1', 'd1'] })).toEqual({ state: 'known', departmentIds: ['d1'] })
    expect(affiliationFromAnswer({ departmentIds: [] })).toEqual({ state: 'known', departmentIds: [] })
    for (const bad of [null, undefined, [], 'x', {}, { departmentIds: 'd1' }, { departmentIds: [1] }, { departmentIds: [''] }]) {
      expect(affiliationFromAnswer(bad)).toEqual({ state: 'unreadable' })
    }
  })
})
