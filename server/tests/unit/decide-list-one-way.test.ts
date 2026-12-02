/**
 * 「決めること」 depends on what exists, never the other way (design 「新しい受け箱 A と B」 §3; `.claude/rules/decide-list.md`):
 * only the composition root reaches the service, only the app mounts its route, and no existing server module imports the new pieces —
 * so removing them (design §5 「戻し方」) touches only the files listed here.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '../../src')
/** Who may import each new module (paths under server/src). */
const ALLOWED: Record<string, string[]> = {
  'services/decide-list': ['composition.ts'],
  'routes/decide': ['app.ts'],
  'core/decide-list': ['services/decide-list.ts'],
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []
  })
}

describe('「決めること」 is imported only where it is wired', () => {
  it('each new module has exactly its listed importers in server/src', () => {
    const found: Record<string, string[]> = Object.fromEntries(Object.keys(ALLOWED).map(k => [k, []]))
    for (const file of files(SRC)) {
      const text = readFileSync(file, 'utf8')
      for (const mod of Object.keys(ALLOWED)) {
        const re = new RegExp(`from '[./]*(?:shared/)?${mod.replace('/', '\\/')}'`)
        if (re.test(text)) found[mod].push(relative(SRC, file))
      }
    }
    for (const mod of Object.keys(ALLOWED)) expect(found[mod].sort(), mod).toEqual([...ALLOWED[mod]].sort())
  })
})
