/**
 * Every path that puts 相手 together or finds them by keys asks the one rule (名寄せ, design 2026-12-13 §9-5,
 * `shared/core/identity.ts` `autoMatchAllowed`: both sides' types carry the mark 「自動でまとめる」), or is a person's
 * own decision. The paths are found from the syntax tree only (no text search: agy 2026-12-14) — every call that
 * looks members up by their keys (`withKeys`), reads a whole group (`members`, `approvedPairs`) or writes a membership
 * (`putMember`, `moveAll`), and every records filter on a field that is or may be a matching key — and each must be
 * listed here with what it is. A new one fails until it is reviewed; one listed as automatic that stops calling the
 * rule (a call in its syntax tree, not a word in its text) fails too. How the rule behaves is `identities.test.ts`;
 * this keeps a new path from going round it.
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
/** Reads of a whole group: counted when called on the identities (`….identities.members(…)`), a common name elsewhere. */
const GROUP_CALLS = new Set(['members', 'approvedPairs'])
/**
 * The rule, and what asks it (each checked below to call the one before it): `autoMatchAllowed` itself; `autoMatch` and
 * `keysTie` (shared/core/identity.ts); `readableGroup` (through `keysTie`); the server's `groupOf` (through `readableGroup`).
 */
const RULE_CALLS = new Set(['autoMatchAllowed', 'autoMatch', 'keysTie', 'readableGroup', 'groupOf'])

/** `<file>\t<function>` → whether it is automatic (must ask the rule) and why it is here. */
const PATHS: Record<string, { automatic: boolean; why: string }> = {
  'server/src/services/identities.ts\tjoin': { automatic: true, why: 'catch-up: a new 相手 joins the group automatic matching finds (autoMatch)' },
  'server/src/services/identities.ts\tresolveAddress': { automatic: true, why: "an address expands to a reader's view of a group holding a marked 相手 (groupOf)" },
  'server/src/services/identities.ts\tgroupOf': { automatic: true, why: 'what a reader is told is one 相手: tied through readable members only (readableGroup)' },
  'server/src/services/identities.ts\tgroup': { automatic: false, why: 'membersSeen: the two groups a proposal names, kept on it for the approval to compare (server only, never answered)' },
  'server/src/services/identities.ts\treadsWhole': { automatic: false, why: 'whether the approver reads both groups whole: answers only yes or no' },
  'server/src/services/identities.ts\tcatchUp': { automatic: false, why: 'the mark put on: a member that joined unmatched and is with others a person put together is only marked as matched (moves nothing); a lone one goes through join' },
  'server/src/services/identities.ts\tdecide': { automatic: false, why: 'a person approves a proposal (identity.md "Approving")' },
  'server/src/services/identities.ts\tsplit': { automatic: false, why: 'a person takes a record out into a group of its own; it merges nothing' },
  // Searches of records by a key field (`{ name: 'domain' | 'email', values }`): another way to treat two 相手 as one.
  'server/src/services/plugins/plugin-operation-similar.ts\tcounterpartsOf': { automatic: true, why: 'similar records widen a 相手 to those automatic matching would tie by domain (keysTie)' },
  // Filters whose field is a variable: reviewed — person fields (assignee / next_actor), never a matching key.
  'server/src/services/plugins/plugin-steps.ts\tturns': { automatic: false, why: "「あなたの番」 of a plugin's steps: assignee / next_actor only" },
  'server/src/services/records.ts\toneStepFrom': { automatic: false, why: 'the records of a business whose own record field holds this one record\'s id: a field that points, never a key two 相手 might share, and it joins nothing' },
  'server/src/services/plugins/step-arrivals.ts\tlook': { automatic: false, why: 'an outside signal finds the records of its one declared type holding its number, letter for letter: it joins no two records, and two holding it start nothing' },
  'server/src/services/plugins/step-settled.ts\tchildrenOf': { automatic: false, why: 'the records of the step\'s one declared type whose own record field holds this one record\'s id: a field that points, as oneStepFrom; it joins nothing' },
  'server/src/services/records.ts\taiTurn': { automatic: false, why: "the AI's turn: assignee / next_actor only" },
  'server/src/services/insights.ts\tbyState': { automatic: false, why: "気づき's readers: the member's own id in assignee / next_actor only (callers pass those names)" },
  'server/src/services/minutes.ts\tlikelyBundles': { automatic: true, why: "a meeting's まとまり suggestions by the attendees' domains reach only marked 相手 types (autoMatchAllowed, the address the marked side)" },
}

/** A property's name as written (`name`, `'name'`, `"name"`), or null when computed. */
const propName = (p: ts.ObjectLiteralElementLike): string | null =>
  p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) ? p.name.text : null

/**
 * A records filter that is or may be on a matching key: an object literal with `name` and `values` in a `fields` list,
 * whose `name` is `domain` or `email` in any quotes — or anything not a literal (a variable, a call, a spread: it may
 * hold one).
 */
function keyFilter(node: ts.Node): boolean {
  if (!ts.isObjectLiteralExpression(node)) return false
  if (!node.properties.some(p => propName(p) === 'values')) return false
  const list = node.parent
  if (!ts.isArrayLiteralExpression(list) || !ts.isPropertyAssignment(list.parent) || propName(list.parent) !== 'fields') return false
  const name = node.properties.find(p => propName(p) === 'name')
  if (!name) return node.properties.some(ts.isSpreadAssignment)
  if (!ts.isPropertyAssignment(name)) return true
  return ts.isStringLiteralLike(name.initializer) ? ['domain', 'email'].includes(name.initializer.text) : true
}

/** Whether `fn`'s syntax tree calls one of `names` (`f(…)` or `x.f(…)`). */
function calls(fn: ts.Node, names: ReadonlySet<string>): boolean {
  let hit = false
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const e = n.expression
      const name = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : null
      if (name !== null && names.has(name)) hit = true
    }
    if (!hit) ts.forEachChild(n, visit)
  }
  visit(fn)
  return hit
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

function scan(): Map<string, ts.Node | null> {
  const out = new Map<string, ts.Node | null>()
  for (const file of SCANNED.flatMap(files)) {
    const sf = ts.createSourceFile(file, readFileSync(join(REPO_ROOT, file), 'utf-8'), ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node) => {
      const call = ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) ? node.expression : null
      const onIdentities = (e: ts.PropertyAccessExpression) => /\bidentities$/.test(e.expression.getText(sf))
      if ((call && (CALLS.has(call.name.text) || (GROUP_CALLS.has(call.name.text) && onIdentities(call)))) || keyFilter(node)) {
        const fn = enclosing(node)
        out.set(`${file}\t${fn ? nameOf(fn) : '(top level)'}`, fn)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return out
}

/** The named function `name` declared anywhere in `file` (a declaration, or a variable / property holding one). */
function declared(file: string, name: string): ts.Node | null {
  const sf = ts.createSourceFile(file, readFileSync(join(REPO_ROOT, file), 'utf-8'), ts.ScriptTarget.Latest, true)
  let found: ts.Node | null = null
  const visit = (n: ts.Node) => {
    if (!found && (ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n) || ts.isMethodDeclaration(n)) && n.name && ts.isIdentifier(n.name) && n.name.text === name) found = n
    if (!found) ts.forEachChild(n, visit)
  }
  visit(sf)
  return found
}

describe('every way 相手 are put together or found by keys (名寄せ)', () => {
  const found = scan()

  it('is listed and reviewed', () => {
    expect([...found.keys()].sort()).toEqual(Object.keys(PATHS).sort())
  })

  it('asks the one rule where it is automatic', () => {
    const skipping = Object.entries(PATHS).filter(([k, p]) => {
      const fn = found.get(k)
      return p.automatic && (!fn || !calls(fn, RULE_CALLS))
    }).map(([k]) => k)
    expect(skipping).toEqual([])
  })

  it('what stands for the rule asks it in turn', () => {
    const chain: Array<[string, string, string]> = [
      ['shared/core/identity.ts', 'autoMatch', 'autoMatchAllowed'],
      ['shared/core/identity.ts', 'keysTie', 'autoMatchAllowed'],
      ['shared/core/identity.ts', 'readableGroup', 'keysTie'],
      ['server/src/services/identities.ts', 'groupOf', 'readableGroup'],
    ]
    const broken = chain.filter(([file, fn, rule]) => { const d = declared(file, fn); return !d || !calls(d, new Set([rule])) })
    expect(broken).toEqual([])
  })
})
