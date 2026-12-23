/**
 * The "who" vocabulary (shared/core/who-subjects.ts): one matching rule for every list of people the core keeps.
 * Guards: a subject that names people through something stored elsewhere (group, department, role, field) names nobody
 * until its caller resolves it — a road that forgets to read who holds a role or a field shows less, never more; an
 * empty list names nobody; and an action's `anyone` is said as `everyone`, so a check can ask "who may change it" in
 * the words of "who reads it".
 */
import { describe, expect, it } from 'vitest'
import { subjectsInclude, subjectUserIds, whoWordsAsSubjects } from '../../shared/core/who-subjects'

describe('who subjects', () => {
  it('an unresolved group, department, role or field names nobody (fails closed)', () => {
    for (const type of ['group', 'department', 'role', 'field'] as const) {
      expect(subjectsInclude([{ type, id: 'u1' }], 'u1')).toBe(false)
      expect(subjectsInclude([{ type, id: 'x', memberIds: ['u1'] }], 'u1')).toBe(true)
    }
  })

  it('a person by id, everyone, and an empty list (nobody)', () => {
    expect(subjectsInclude([{ type: 'user', id: 'u1' }], 'u1')).toBe(true)
    expect(subjectsInclude([{ type: 'user', id: 'u2' }], 'u1')).toBe(false)
    expect(subjectsInclude([{ type: 'everyone', id: '' }], 'u1')).toBe(true)
    expect(subjectsInclude([], 'u1')).toBe(false)
  })

  it('who the subjects name, each once (everyone is not expanded)', () => {
    expect(subjectUserIds([{ type: 'user', id: 'u1' }, { type: 'field', id: 'rep', memberIds: ['u1', 'u2'] }, { type: 'everyone', id: '' }])).toEqual(['u1', 'u2'])
  })

  it("an action's who words in the same vocabulary: anyone is everyone, role: a role, a person field a field", () => {
    expect(whoWordsAsSubjects(['anyone', 'role:legal', 'sales_rep', 'admin', 'ai'], new Set(['sales_rep']))).toEqual([
      { type: 'everyone', id: '' }, { type: 'role', id: 'legal' }, { type: 'field', id: 'sales_rep' },
    ])
  })
})
