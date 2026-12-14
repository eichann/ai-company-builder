/**
 * Every path that puts 相手 together or finds them by keys asks the one rule (名寄せ, design 2026-12-13 §9-5,
 * `shared/core/identity.ts` `autoMatchAllowed`: both sides' types carry the mark 「自動でまとめる」), or is a person's
 * own decision. The paths are found from the syntax tree — every call that looks members up by their keys
 * (`withKeys`) or writes a membership (`putMember`, `moveAll`) — and each must be listed here with what it is. A new
 * one fails until it is reviewed; one listed as automatic that stops asking the rule fails too. How the rule behaves
 * is `identities.test.ts`; this keeps a new path from going round it.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import ts from 'typescript'
import { REPO_ROOT } from '../helpers/interface-code-sites'

/** Where a merge or a key lookup could be written (adapters and ports define them; they do not decide). */
const SCANNED = ['server/src', 'shared/core', 'client/electron', 'client/shared', 'client/src', 'admin/src']
const SKIPPED = ['server/src/adapters/', 'server/src/ports/']
const CALLS = new Set(['withKeys', 'putMember', 'moveAll'])
const RULE_CALLS = ['autoMatchAllowed', 'autoMatch']

/** `<file>\t<function>` → whether it is automatic (must ask the rule) and why it is here. */
const PATHS: Record<string, { automatic: boolean; why: string }> = {
  'server/src/services/identities.ts\tjoin': { automatic: true, why: 'catch-up: a new 相手 joins the group automatic matching finds (autoMatch)' },
  'server/src/services/identities.ts\tresolveAddress': { automatic: true, why: 'an address expands only through marked 相手 (autoMatchAllowed, the address the other side)' },
  'server/src/services/identities.ts\tdecide': { automatic: false, why: 'a person approves a proposal (identity.md "Approving")' },
  'server/src/services/identities.ts\tsplit': { automatic: false, why: 'a person takes a record out into a group of its own; it merges nothing' },
  // Searches of records by a key field (`{ name: 'domain' | 'email', values }`): another way to treat two 相手 as one.
  'server/src/services/plugin-operation-similar.ts\tcounterpartsOf': { automatic: true, why: 'similar records widen a 相手 to those of the same domain only when both types are marked (autoMatchAllowed)' },
  'server/src/services/minutes.ts\tbundleCandidates': { automatic: false, why: "a meeting's まとまり suggestions by the attendees' domains: a person picks one; no 相手 is treated as another" },
}

/** A records filter on a matching key, `{ name: 'domain' | 'email', values: … }`. */
function keyFilter(node: ts.Node): boolean {
  if (!ts.isObjectLiteralExpression(node)) return false
  const props = node.properties.filter(ts.isPropertyAssignment)
  const named = props.some(p => ts.isIdentifier(p.name) && p.name.text === 'name' && ts.isStringLiteral(p.initializer) && ['domain', 'email'].includes(p.initializer.text))
  return named && props.some(p => ts.isIdentifier(p.name) && p.name.text === 'values')
}

function files(dir: string): string[] {
  const abs = join(REPO_ROOT, dir)
  let names: string[]
  try { names = readdirSync(abs) } catch { return [] }
  return names.flatMap(n => {
    const p = join(abs, n)
    const rel = relative(REPO_ROOT, p)
    if (n === 'node_modules' || SKIPPED.some(s => `${rel}/`.startsWith(s))) return []
    if (statSync(p).isDirectory()) return files(rel)
    return /\.tsx?$/.test(n) && !/\.(test|spec)\.tsx?$/.test(n) ? [rel] : []
  })
}

/** The name of the nearest named function around `node` (a declaration, a method, a property or variable holding one). */
function enclosing(node: ts.Node): ts.Node | null {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)) && n.name) return n
    if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && (ts.isVariableDeclaration(n.parent) || ts.isPropertyAssignment(n.parent))) return n.parent
  }
  return null
}
const nameOf = (n: ts.Node): string => {
  const named = n as ts.Node & { name?: ts.Node }
  return named.name && ts.isIdentifier(named.name) ? named.name.text : '?'
}

function scan(): Map<string, string> {
  const out = new Map<string, string>()
  for (const file of SCANNED.flatMap(files)) {
    const text = readFileSync(join(REPO_ROOT, file), 'utf-8')
    if (![...CALLS].some(c => text.includes(c)) && !/name: '(domain|email)'/.test(text)) continue
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node) => {
      if ((ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && CALLS.has(node.expression.name.text)) || keyFilter(node)) {
        const fn = enclosing(node)
        out.set(`${file}\t${fn ? nameOf(fn) : '(top level)'}`, fn ? fn.getText(sf) : '')
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return out
}

describe('every way 相手 are put together or found by keys (名寄せ)', () => {
  const found = scan()

  it('is listed and reviewed', () => {
    expect([...found.keys()].sort()).toEqual(Object.keys(PATHS).sort())
  })

  it('asks the one rule where it is automatic', () => {
    const skipping = Object.entries(PATHS).filter(([k, p]) => p.automatic && !RULE_CALLS.some(c => (found.get(k) ?? '').includes(`${c}(`))).map(([k]) => k)
    expect(skipping).toEqual([])
  })

  it('the automatic match itself asks it', () => {
    const sf = ts.createSourceFile('identity.ts', readFileSync(join(REPO_ROOT, 'shared/core/identity.ts'), 'utf-8'), ts.ScriptTarget.Latest, true)
    const fn = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === 'autoMatch')
    expect(fn?.getText(sf)).toContain('autoMatchAllowed(')
  })
})
