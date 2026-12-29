// A business plugin's programs (shared/core/plugin-program-declaration.ts): which packages may declare one, which step's
// AI may run it, and that nothing run with nobody there may.
import { describe, expect, it } from 'vitest'
import { validatePluginPackage } from '../../shared/core/plugin-package'
import { jobStepCeiling } from '../../shared/core/plugin-step-jobs'
import { stepMayRunProgram } from '../../shared/core/plugin-step-runs'
import { programToolName } from '../../shared/core/plugin-program-declaration'

const TYPE = `---
label: 物
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
links: {}
states: [open, closed]
state_labels: { open: 開, closed: 済 }
initial: open
final: [closed]
actions:
  close: { label: 終える, from: [open], to: closed, who: [ai] }
---
`
const manifest = (extra: string) => `id: sample-x
label: 見本
version: 1.0.0
kind: official
contract: 2
types: [thing]
programs:
  join: { label: 結合, input: { files: { kind: files } }, function: programs/join.js }
${extra}`
const step = (programs: string) => `steps:
  s: { label: 手順, for: { type: thing, state: open }, start: ai_turn, procedure: { default: steps/s.md }, tools: [records], actions: [], programs: ${programs} }
`
const check = (extra: string, programs: Record<string, string> | undefined = { 'programs/join.js': 'function main() {}' }) =>
  validatePluginPackage({ manifest: manifest(extra), types: { thing: TYPE }, steps: { 'steps/s.md': '本文' }, programs })

describe('plugin programs', () => {
  it('a package declares them with their files, and a step names only declared ones', () => {
    const ok = check(step('[join]'))
    expect(ok.ok ? ok.value.manifest.steps?.s.programs : ok.errors).toEqual(['join'])
    expect(check(step('[other]')).ok).toBe(false)
    expect(check(step('[join]'), {}).ok).toBe(false)
  })

  it('refuses what could never be a tool: too long a name, or a step without records', () => {
    const long = manifest('').replace('id: sample-x', `id: ${'a'.repeat(40)}`).replace('  join:', `  ${'b'.repeat(20)}:`)
    expect(validatePluginPackage({ manifest: long, types: { thing: TYPE }, programs: { 'programs/join.js': 'function main() {}' } }).ok).toBe(false)
    expect(check(step('[join]').replace('tools: [records]', 'tools: []')).ok).toBe(false)
  })

  it('a step AI runs only what its step names, with records among its tools', () => {
    expect(stepMayRunProgram({ tools: ['records'], programs: ['join'] } as never, 'join')).toBe(true)
    expect(stepMayRunProgram({ tools: ['records'] } as never, 'join')).toBe(false)
    expect(stepMayRunProgram({ tools: [], programs: ['join'] } as never, 'join')).toBe(false)
  })

  it('a step started with nobody there is given none', () => {
    const ok = check(step('[join]'))
    if (!ok.ok) throw new Error(ok.errors.join())
    expect(jobStepCeiling(ok.value.manifest.steps!.s, ok.value.manifest.steps!.s).programs).toEqual([])
    expect(programToolName('sample-x', 'join')).toBe('sample-x__run-join')
  })
})
