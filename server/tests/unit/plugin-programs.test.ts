// A business plugin's programs (shared/core/plugin-program-declaration.ts): which packages may declare one, which step's
// AI may run it, and that nothing run with nobody there may.
import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { diskPluginShelf } from '../../src/adapters/plugin-shelf'
import { validatePluginPackage } from '../../shared/core/plugin-package'
import { jobStepCeiling } from '../../shared/core/plugin-step-jobs'
import { stepMayRunProgram, stepRunMayRunProgram } from '../../shared/core/plugin-step-runs'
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
  s: { label: 手順, for: { type: thing, state: open }, start: ai_turn, procedure: { default: steps/s.md }, tools: [records, files_read, files_write], actions: [], programs: ${programs} }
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
    expect(check(step('[join]').replace('tools: [records, files_read, files_write]', 'tools: [files_read, files_write]')).ok).toBe(false)
  })

  it('a step the AI starts must read and write files to name one', () => {
    expect(check(step('[join]').replace('tools: [records, files_read, files_write]', 'tools: [records]')).ok).toBe(false)
    expect(stepRunMayRunProgram({ tools: ['records'], programs: ['join'] } as never, 'join')).toBe(false)
    expect(stepRunMayRunProgram({ tools: ['records', 'files_read', 'files_write'], programs: ['join'] } as never, 'join')).toBe(true)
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

describe('the shelf', () => {
  it('refuses a package with programs that the app would refuse whole (over 12 MB in all)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'acb-shelf-programs-'))
    try {
      const dir = join(root, 'sample-x@1.0.0')
      mkdirSync(join(dir, 'programs'), { recursive: true })
      mkdirSync(join(dir, 'types'))
      writeFileSync(join(dir, 'plugin.yaml'), manifest(''))
      writeFileSync(join(dir, 'programs', 'join.js'), 'function main() {}')
      for (let i = 0; i < 13; i++) writeFileSync(join(dir, 'types', `filler_${i}.md`), 'x'.repeat(250 * 1024))
      expect((await diskPluginShelf(root).scan()).problems).toEqual([])
      for (let i = 0; i < 50; i++) writeFileSync(join(dir, 'types', `filler_${i}.md`), 'x'.repeat(256 * 1024 - 1))
      expect((await diskPluginShelf(root).scan()).problems.map(p => p.reason)).toEqual(['the package is over 12 MB'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
