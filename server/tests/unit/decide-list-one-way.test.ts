/**
 * 「決めること」 depends on what exists, never the other way (design 「新しい受け箱 A と B」 §3; `.claude/rules/decide-list.md`):
 * only the composition root reaches the service, only the app mounts its route, and no existing server module imports the new pieces —
 * so removing them (design §5 「戻し方」) touches only the files listed here.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COME_BACKS, DECIDE_DETAILS, DECIDE_KINDS } from '../../../shared/core/decide-list'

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

describe('every row of 「決めること」 is classified by the one rule (design 型の型の入れ替え §9-4)', () => {
  const service = readFileSync(join(SRC, 'services/decide-list.ts'), 'utf8')

  it('the server writes no kind, come-back or detail of its own: each row\'s are the verdict of `decisionKindOf`', () => {
    const words = [...DECIDE_KINDS, ...COME_BACKS, ...DECIDE_DETAILS].join('|')
    const literal = new RegExp(String.raw`\b(?:kind|back|detail)\s*:\s*['"\x60](?:${words})['"\x60]`, 'g')
    expect(service.match(literal) ?? []).toEqual([])
    // Every candidate — a turn, a department's message, a stopped run's record — becomes a row only through this one call.
    expect(service.match(/\bdecisionKindOf\(/g)?.length).toBe(1)
    expect(service.match(/\bkind: v\.kind\b/g)?.length).toBe(1)
  })

  it('no row source reaches a part of the rule past its order (⑦, or another type\'s first arrival, on their own)', () => {
    for (const file of files(SRC)) {
      const imports = readFileSync(file, 'utf8').match(/^import[^;]*?from\s+'[^']+'/gms) ?? []
      expect(imports.filter(i => /\b(?:comeBackOf|workArrivalOf)\b/.test(i)), relative(SRC, file)).toEqual([])
    }
  })
})
