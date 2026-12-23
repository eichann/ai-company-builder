/**
 * A business plugin step's `runs_as` (design memo 12-23 PR 11, 「まとめて整える」): the role whose holders run or use the step,
 * written by the FDE / AI while building, so the admin's choice starts pre-filled. Guards (each mutation-checked):
 * - written in the "who" vocabulary (shared/core/who-subjects.ts), `role` and `user` only in this version; a role must be one
 *   the plugin declares in `roles` (a typo or another plugin's role is refused, never read as "nobody");
 * - a hint only: it is kept on the step as written and nothing else; a step without it has none (versions before read as before).
 */
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { validatePluginPackage } from '../../../shared/core/plugins'

const DIR = join(__dirname, '../fixtures/plugins/sample-flow')
const FLOW = {
  manifest: readFileSync(join(DIR, 'plugin.yaml'), 'utf8'),
  types: Object.fromEntries(readdirSync(join(DIR, 'types')).map(f => [f.replace(/\.md$/, ''), readFileSync(join(DIR, 'types', f), 'utf8')])),
  steps: Object.fromEntries(readdirSync(join(DIR, 'steps')).map(f => [`steps/${f}`, readFileSync(join(DIR, 'steps', f), 'utf8')])),
  mapping: null, ui: ['ui/deal.html', 'ui/index.html'],
}
function withLine(step: 'prepare_proposal' | 'read_minutes', line: string) {
  const at = FLOW.manifest.indexOf(`  ${step}:\n`)
  const end = FLOW.manifest.indexOf('\n', FLOW.manifest.indexOf('    connector_roles:', at))
  return validatePluginPackage({ ...FLOW, manifest: `${FLOW.manifest.slice(0, end)}\n    ${line}${FLOW.manifest.slice(end)}` })
}
const errorsOf = (r: ReturnType<typeof withLine>) => (r.ok ? '' : r.errors.join('\n'))

describe('a step\'s runs_as', () => {
  it('names a declared role, on a person\'s step or the AI\'s; a step without it has none', () => {
    for (const step of ['prepare_proposal', 'read_minutes'] as const) {
      const r = withLine(step, 'runs_as: [{ type: role, id: sales_manager }, { type: user, id: u-sato }]')
      expect(errorsOf(r)).toBe('')
      expect(r.ok && r.value.manifest.steps[step].runsAs).toEqual([{ type: 'role', id: 'sales_manager' }, { type: 'user', id: 'u-sato' }])
    }
    const plain = validatePluginPackage(FLOW)
    expect(plain.ok && 'runsAs' in plain.value.manifest.steps.prepare_proposal).toBe(false)
  })

  it('a role the plugin does not declare, another kind of subject, or not the shape: refused (never read as nobody)', () => {
    expect(errorsOf(withLine('prepare_proposal', 'runs_as: [{ type: role, id: approver }]'))).toMatch(/役割「approver」が roles にありません/)
    for (const line of ['runs_as: sales_manager', 'runs_as: []', 'runs_as: [{ type: everyone, id: "" }]', 'runs_as: [{ type: department, id: 営業部 }]',
      'runs_as: [{ type: role, id: sales_manager, extra: 1 }]', 'runs_as: [{ type: role }]']) {
      expect(errorsOf(withLine('prepare_proposal', line)), line).toMatch(/runs_as は、この手順を動かす・使う人の並びです/)
    }
    expect(errorsOf(withLine('prepare_proposal', 'runs_as: [{ type: role, id: sales_manager }, { type: role, id: sales_manager }]'))).toMatch(/同じものが2回/)
  })
})
