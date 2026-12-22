/**
 * A business plugin step's `browser_skills` (design memo 「自動化の使い心地を作り直す」 §4-2, step 13): the browser
 * procedures (company Skills with a `browser.yaml`) the step uses, by name. Guards (each mutation-checked):
 * - read only on a step a person starts — a run with no person there does not drive the browser, so naming one on an
 *   `ai_turn` or a `when` step is refused rather than passed and ignored;
 * - Skill names only (never a department's path), at least one, none twice, at most `MAX_STEP_BROWSER_SKILLS`;
 * - a step that does not write it has none (every version written before reads as before).
 */
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { validatePluginPackage } from '../../../shared/core/plugins'
import { MAX_STEP_BROWSER_SKILLS } from '../../../shared/core/plugin-flow-declaration'

const DIR = join(__dirname, '../fixtures/plugins/sample-flow')
const FLOW = {
  manifest: readFileSync(join(DIR, 'plugin.yaml'), 'utf8'),
  types: Object.fromEntries(readdirSync(join(DIR, 'types')).map(f => [f.replace(/\.md$/, ''), readFileSync(join(DIR, 'types', f), 'utf8')])),
  steps: Object.fromEntries(readdirSync(join(DIR, 'steps')).map(f => [`steps/${f}`, readFileSync(join(DIR, 'steps', f), 'utf8')])),
  mapping: null, ui: ['ui/deal.html', 'ui/index.html'],
}

/** sample-flow with `line` added under one of its steps (`prepare_proposal` is a person's, `read_minutes` the AI's turn). */
function withLine(step: 'prepare_proposal' | 'read_minutes', line: string) {
  const at = FLOW.manifest.indexOf(`  ${step}:\n`)
  const end = FLOW.manifest.indexOf('\n', FLOW.manifest.indexOf('    connector_roles:', at))
  return validatePluginPackage({ ...FLOW, manifest: `${FLOW.manifest.slice(0, end)}\n    ${line}${FLOW.manifest.slice(end)}` })
}
const errorsOf = (r: ReturnType<typeof withLine>) => (r.ok ? '' : r.errors.join('\n'))

describe('a step\'s browser_skills', () => {
  it('a person\'s step names the browser procedures it uses; a step that does not has none', () => {
    const r = withLine('prepare_proposal', 'browser_skills: [ringi-apply, credit_check]')
    expect(errorsOf(r)).toBe('')
    expect(r.ok && r.value.manifest.steps.prepare_proposal.browserSkills).toEqual(['ringi-apply', 'credit_check'])
    const plain = validatePluginPackage(FLOW)
    expect(plain.ok && 'browserSkills' in plain.value.manifest.steps.prepare_proposal).toBe(false)
  })

  it('a step with no person there may not name one (it would be read and then do nothing)', () => {
    expect(errorsOf(withLine('read_minutes', 'browser_skills: [ringi-apply]'))).toMatch(/browser_skills は、start: person の手順だけに書けます/)
    const timed = FLOW.manifest.replace('\nui:', '  morning:\n    label: 朝\n    when: { every: day, at: "08:00" }\n    start: ai_turn\n    procedure: { default: steps/proposal.md }\n    tools: []\n    browser_skills: [ringi-apply]\n\nui:')
    const t = validatePluginPackage({ ...FLOW, manifest: timed })
    expect(t.ok ? '' : t.errors.join('\n')).toMatch(/手順「morning」の browser_skills は、start: person の手順だけ/)
  })

  it('names only: never a path, never empty, never twice, never more than the limit', () => {
    expect(errorsOf(withLine('prepare_proposal', 'browser_skills: [".claude/skills/ringi"]'))).toMatch(/Skill）の名前の並びです/)
    expect(errorsOf(withLine('prepare_proposal', 'browser_skills: [営業部/ringi]'))).toMatch(/Skill）の名前の並びです/)
    expect(errorsOf(withLine('prepare_proposal', 'browser_skills: []'))).toMatch(/使わないときは書きません/)
    expect(errorsOf(withLine('prepare_proposal', 'browser_skills: ringi'))).toMatch(/名前の並びです/)
    expect(errorsOf(withLine('prepare_proposal', 'browser_skills: [ringi, ringi]'))).toMatch(/同じ Skill が2回/)
    const many = Array.from({ length: MAX_STEP_BROWSER_SKILLS + 1 }, (_, i) => `s${i}`).join(', ')
    expect(errorsOf(withLine('prepare_proposal', `browser_skills: [${many}]`))).toMatch(new RegExp(`${MAX_STEP_BROWSER_SKILLS} つまで`))
    expect(errorsOf(withLine('prepare_proposal', `browser_skills: [${many.split(', ').slice(1).join(', ')}]`))).toBe('')
  })
})
