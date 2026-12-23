/**
 * A browser flow (`flow.yaml`, shared/core/browser-flow.ts; design 「送らない試しと何サイトもまたぐ」 12-23 §3-2). The Skills
 * are fictional.
 *
 * Guards: only format 1 (a later one is refused whole), exactly the known keys at every level, 2–8 steps, each a Skill path
 * at the flow's own place or the company's and none twice (nor the flow itself), `carry` never on the first step and only
 * from an earlier one, a carried field never a login / session one; and against the steps' declarations: the `made` target
 * exists in the source step, the field is a free body field (never fixed or bound) and shown wherever the person presses.
 */
import { describe, expect, it } from 'vitest'
import {
  BROWSER_FLOW_LIMITS, browserFlowChildOf, browserFlowChildProblem, parseBrowserFlow,
  type BrowserFlow, type BrowserFlowChild,
} from '../../../shared/core/browser-flow'

const FLOW = '.claude/skills/weekly-flow'
const GOOD = `
flow: 1
steps:
  - skill: .claude/skills/apply-request
  - skill: .claude/skills/partner-entry
    carry:
      request_no: { from: 1, made: apply }
`
const parsed = (text: string, at = FLOW) => parseBrowserFlow(text, at)
const problem = (text: string, at = FLOW) => {
  const p = parsed(text, at)
  return p.ok ? null : p.problem
}
const flowOf = (text: string): BrowserFlow => {
  const p = parsed(text)
  if (!p.ok) throw new Error(p.problem)
  return p.flow
}

describe('flow.yaml: the shape', () => {
  it('reads the order and the wiring, frozen', () => {
    const f = flowOf(GOOD)
    expect(f.steps.map(s => s.skill)).toEqual(['.claude/skills/apply-request', '.claude/skills/partner-entry'])
    expect(f.steps[0].carry).toEqual({})
    expect(f.steps[1].carry).toEqual({ request_no: { from: 1, made: 'apply' } })
    expect(Object.isFrozen(f.steps) && Object.isFrozen(f.steps[1].carry) && Object.isFrozen(f.steps[1].carry.request_no)).toBe(true)
  })

  it('reads only format 1: a later format is refused whole, never read in part', () => {
    expect(problem(GOOD.replace('flow: 1', 'flow: 2'))).toBe('bad-format')
    expect(problem(GOOD.replace('flow: 1', 'flow: "1"'))).toBe('bad-format')
    expect(problem(GOOD.replace('flow: 1\n', ''))).toBe('bad-format')
  })

  it('refuses any key it does not know, at every level (an older reader never runs what it cannot read)', () => {
    expect(problem(`${GOOD}schedule: weekly\n`)).toBe('unknown-key')
    expect(problem(GOOD.replace('  - skill: .claude/skills/apply-request', '  - skill: .claude/skills/apply-request\n    when: monday'))).toBe('unknown-key')
    expect(problem(GOOD.replace('{ from: 1, made: apply }', '{ from: 1, made: apply, page: done }'))).toBe('bad-carry')
  })

  it('needs 2 to 8 steps', () => {
    expect(problem('flow: 1\nsteps:\n  - skill: .claude/skills/apply-request\n')).toBe('bad-steps')
    const many = Array.from({ length: BROWSER_FLOW_LIMITS.steps + 1 }, (_, i) => `  - skill: .claude/skills/step-${i}`).join('\n')
    expect(problem(`flow: 1\nsteps:\n${many}\n`)).toBe('bad-steps')
    const most = Array.from({ length: BROWSER_FLOW_LIMITS.steps }, (_, i) => `  - skill: .claude/skills/step-${i}`).join('\n')
    expect(problem(`flow: 1\nsteps:\n${most}\n`)).toBeNull()
  })

  it('names each step by a Skill path, at the flow\'s own place or the company\'s, none twice and never itself', () => {
    expect(problem(GOOD.replace('.claude/skills/apply-request', 'apply-request'))).toBe('bad-skill')
    expect(problem(GOOD.replace('.claude/skills/apply-request', 'a/b/.claude/skills/apply-request'))).toBe('bad-skill')
    expect(problem(GOOD.replace('.claude/skills/apply-request', '.claude/skills/partner-entry'))).toBe('same-skill')
    expect(problem(GOOD.replace('.claude/skills/apply-request', FLOW))).toBe('same-skill')
    // A company flow may not use a department's Skill (its readers may not read that department).
    expect(problem(GOOD.replace('.claude/skills/apply-request', '営業/.claude/skills/apply-request'))).toBe('skill-elsewhere')
    // A department's flow uses its own department's Skills and the company's, never another department's.
    expect(problem(GOOD.replace('.claude/skills/apply-request', '営業/.claude/skills/apply-request'), '営業/.claude/skills/weekly-flow')).toBeNull()
    expect(problem(GOOD.replace('.claude/skills/apply-request', '経理/.claude/skills/apply-request'), '営業/.claude/skills/weekly-flow')).toBe('skill-elsewhere')
    expect(problem(GOOD, 'not a path')).toBe('bad-skill')
  })

  it('carries only into a later step, only from an earlier one, into a plain non-login field', () => {
    expect(problem(GOOD.replace('{ from: 1, made: apply }', '{ from: 2, made: apply }'))).toBe('carry-later')
    expect(problem(GOOD.replace('{ from: 1, made: apply }', '{ from: 0, made: apply }'))).toBe('bad-carry')
    expect(problem(GOOD.replace('{ from: 1, made: apply }', '{ from: 1, made: Apply }'))).toBe('bad-carry')
    expect(problem(GOOD.replace('request_no:', 'session_id:'))).toBe('bad-carry')
    expect(problem(GOOD.replace('request_no:', '_method:'))).toBe('bad-carry')
    const first = GOOD.replace('  - skill: .claude/skills/apply-request', '  - skill: .claude/skills/apply-request\n    carry:\n      x: { from: 1, made: apply }')
    expect(problem(first)).toBe('carry-first')
  })

  it('is small and in the strict YAML subset', () => {
    expect(problem(`${GOOD}# ${'x'.repeat(BROWSER_FLOW_LIMITS.bytes)}\n`)).toBe('too-large')
    expect(problem('flow: 1\nsteps: &s\n  - skill: .claude/skills/a\n')).toBe('not-yaml')
    expect(problem('- 1\n')).toBe('not-object')
  })

})

describe('flow.yaml: the wiring against the steps\' Skills', () => {
  const source: BrowserFlowChild = { writes: [{ fields: {} }], writeIds: new Map([['apply', 1]]) }
  const target = (w: Partial<BrowserFlowChild['writes'][number]>): BrowserFlowChild => ({ writes: [{ fields: {}, body: ['request_no', 'memo'], ...w }], writeIds: new Map() })
  const f = flowOf(GOOD)

  it('fits a free body field and a made target the earlier step declares', () => {
    expect(browserFlowChildProblem(f, [source, target({})])).toBeNull()
  })

  it('refuses a made target the source step does not declare', () => {
    expect(browserFlowChildProblem(f, [{ ...source, writeIds: new Map([['other', 1]]) }, target({})])).toBe('no-made')
  })

  it('refuses a field no write target lists in its body (it could never be sent)', () => {
    expect(browserFlowChildProblem(f, [source, target({ body: ['memo'] })])).toBe('no-field')
    expect(browserFlowChildProblem(f, [source, target({ body: undefined })])).toBe('no-field')
  })

  it('refuses a field fixed or bound to the person\'s value in any target', () => {
    expect(browserFlowChildProblem(f, [source, target({ fields: { request_no: 'x' } })])).toBe('field-taken')
    expect(browserFlowChildProblem(f, [source, target({ bind: { request_no: '番号' } })])).toBe('field-taken')
  })

  it('on a target the person presses for, the carried field is shown to them', () => {
    expect(browserFlowChildProblem(f, [source, target({ confirm: 'person' })])).toBe('not-shown')
    expect(browserFlowChildProblem(f, [source, target({ confirm: 'person', show: { request_no: '申請番号' } })])).toBeNull()
  })

  it('needs one Skill per step', () => {
    expect(browserFlowChildProblem(f, [source])).toBe('steps-mismatch')
  })
})

describe('a step\'s Skill read for the wiring (browserFlowChildOf)', () => {
  const SOURCE = [
    'domain: apply.example.test',
    'writes:',
    '  - { method: POST, path: /api/search, max: 3 }',
    '  - { id: apply, method: POST, path: /api/requests, max: 1 }',
    '',
  ].join('\n')
  const TARGET = [
    'domain: partner.example.test',
    'writes:',
    '  - { method: POST, path: /api/partners, max: 1, body: [request_no, memo] }',
    '',
  ].join('\n')

  it('keeps each named target\'s place (the declaration itself drops the ids), so a flow wires to the right write', () => {
    const child = browserFlowChildOf(SOURCE)
    expect(child && [...child.writeIds]).toEqual([['apply', 2]])
    const target = browserFlowChildOf(TARGET)
    expect(target).not.toBeNull()
    expect(browserFlowChildProblem(flowOf(GOOD), [child as BrowserFlowChild, target as BrowserFlowChild])).toBeNull()
  })

  it('reads nothing from a Skill whose declaration is refused (a step that cannot be read fits no wiring)', () => {
    expect(browserFlowChildOf(SOURCE.replace('max: 1 }', 'max: 1, color: red }'))).toBeNull()
    expect(browserFlowChildOf('domain: [')).toBeNull()
  })
})
