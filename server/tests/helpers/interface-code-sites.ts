/**
 * The code that leans on an interface (型の型), read from the source with the TypeScript compiler
 * (records.md "Interface inventory"; the inventory test compares it, through `interfaceInventoryLines`,
 * with `shared/core/interface-inventory.txt`).
 *
 * Over the server, the app (renderer, main process, its shared code), the admin console and `shared/core`,
 * tests left out:
 * - `sites`: each `implementsInterface(…, '<name>')` call (the name, or `*` when it is not a literal), and
 *   each interface name written into code as `implements: '<name>'` / `implements: ['<name>']` (a query, a
 *   look at a record) or `implements: "<name>"` inside a string (the AI's instructions) — once per name and
 *   place, a place being the nearest named function around it (`whereOf`), so a branch in a new function is a
 *   new line of the inventory;
 * - `bypasses`: every way around the one accessor — `.includes` / `.some` / `.indexOf` / … on an
 *   `implements` list, and `INTERFACES` read outside the two files that own it.
 */
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import ts from 'typescript'
import { VARIABLE_INTERFACE, type InterfaceCodeSite } from '../../shared/core/interface-usage'

export const REPO_ROOT = join(__dirname, '../../..')

/** Where code may lean on an interface. */
export const SCANNED_DIRS = ['server/src', 'client/src', 'client/electron', 'client/shared', 'admin/src', 'shared/core']

/** The two files that own the interface table: the definition and the inventory's reader. */
export const INTERFACE_TABLE_OWNERS = ['shared/core/record-types.ts', 'shared/core/interface-usage.ts']

const LIST_METHODS = new Set(['includes', 'indexOf', 'lastIndexOf', 'some', 'every', 'find', 'findIndex']) // not filter: copying a list (editorTabs.ts) asks nothing of it
const IN_STRING = /\bimplements["']?\s*:\s*\[?\s*"([a-z_]+)"/g

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (abs: string) => {
    for (const name of readdirSync(abs).sort()) {
      if (name === 'node_modules' || name === 'tests' || name.startsWith('.')) continue
      const p = join(abs, name)
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.tsx?$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name) && !name.endsWith('.d.ts')) out.push(p)
    }
  }
  walk(join(REPO_ROOT, dir))
  return out
}

/** `x.implements` or `(x.implements ?? [])`: an interface list read directly. */
function isImplementsList(e: ts.Expression): boolean {
  if (ts.isPropertyAccessExpression(e)) return e.name.text === 'implements'
  if (ts.isParenthesizedExpression(e)) return isImplementsList(e.expression)
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) return isImplementsList(e.left)
  return false
}

/** The nearest named function (or method, or variable / property holding a function) around `n`; `(module)` at the top. */
function whereOf(n: ts.Node): string {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p) || ts.isClassDeclaration(p)) && p.name) return p.name.getText()
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && p.parent) {
      const h = p.parent
      if ((ts.isVariableDeclaration(h) || ts.isPropertyAssignment(h) || ts.isPropertyDeclaration(h)) && h.name) return h.name.getText()
    }
  }
  return '(module)'
}

const literalOf = (e: ts.Expression | undefined): string | null =>
  e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) ? e.text : null

export interface InterfaceCodeScan {
  sites: InterfaceCodeSite[]
  /** `<file>:<line> <what>` for each way around the accessor. */
  bypasses: string[]
}

/** Scan one file's text (`file`: its repository path). */
export function scanInterfaceCode(file: string, text: string): InterfaceCodeScan {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const sites = new Map<string, InterfaceCodeSite>()
  const site = (name: string, n: ts.Node) => { const where = whereOf(n); sites.set(`${name}\t${where}`, { interface: name, file, where }) }
  const bypasses: string[] = []
  const at = (n: ts.Node) => `${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      if (ts.isIdentifier(n.expression) && n.expression.text === 'implementsInterface') site(literalOf(n.arguments[1]) ?? VARIABLE_INTERFACE, n)
      if (ts.isPropertyAccessExpression(n.expression) && LIST_METHODS.has(n.expression.name.text) && isImplementsList(n.expression.expression)) {
        bypasses.push(`${at(n)} reads an implements list directly (use implementsInterface)`)
      }
    }
    if (ts.isPropertyAssignment(n) && (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) && n.name.text === 'implements') {
      const init = n.initializer
      const one = literalOf(init)
      if (one !== null) site(one, n)
      if (ts.isArrayLiteralExpression(init)) for (const el of init.elements) { const v = literalOf(el); if (v !== null) site(v, n) }
    }
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      for (const m of n.text.matchAll(IN_STRING)) site(m[1], n)
    }
    if (ts.isIdentifier(n) && n.text === 'INTERFACES' && !INTERFACE_TABLE_OWNERS.includes(file)) {
      bypasses.push(`${at(n)} reads INTERFACES (use interfaceDef / isInterfaceName / interfaceNames)`)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return { sites: [...sites.values()], bypasses }
}

/** Every scanned file of the repository. */
export function scanRepositoryInterfaceCode(): InterfaceCodeScan {
  const out: InterfaceCodeScan = { sites: [], bypasses: [] }
  for (const dir of SCANNED_DIRS) {
    for (const abs of sourceFiles(dir)) {
      const file = relative(REPO_ROOT, abs).split('\\').join('/')
      const r = scanInterfaceCode(file, readFileSync(abs, 'utf-8'))
      out.sites.push(...r.sites)
      out.bypasses.push(...r.bypasses)
    }
  }
  return out
}
