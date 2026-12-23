/**
 * The code that leans on an interface (型の型), read from the source with the TypeScript compiler
 * (records.md "Interface inventory"; the inventory test compares it, through `interfaceInventoryLines`,
 * with `shared/core/interface-inventory.txt`).
 *
 * Over the server, the app (renderer, main process, its shared code), the admin console and `shared/core`,
 * tests left out:
 * - `sites`: each call of an accessor (`implementsInterface`, `interfaceDef`, `isInterfaceName`,
 *   `interfaceNames`, `interfaceProblems`: the name, or `*` when it is not a literal),
 *   each interface name written into code as a property `implements:` / `interface:` (any string literal in
 *   its value: a query, a look at a record, a link declared in code, also under a condition), and each
 *   `implements: <name>` / `interface: <name>` inside a string (the AI's instructions, YAML; quoted or not)
 *   — once per name and place, a place being the nearest named function around it (`whereOf`), so a branch
 *   in a new function is a new line of the inventory. The core types' YAML (`core-types.ts`) is left out
 *   here: the inventory lists its claims and links as facts of their own.
 * - `bypasses`: **every read** of an `implements` property (`x.implements`, `x?.implements`,
 *   `x['implements']`, `{ implements } = x`) outside the accessor and the reviewed copies in
 *   `IMPLEMENTS_READS`, every read of `INTERFACES` outside the accessors that own it, and every read of the retired
 *   names' table (`RETIRED_INTERFACE_NAMES`) outside the parser's sentence and the one-time migration — structurally, from the syntax tree, so assigning the list to a variable first, `.filter`, or a
 *   computed key does not get round it. (A fully dynamic key — `x[k]` with `k` computed — is not seen.)
 */
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative } from 'path'
import ts from 'typescript'
import { VARIABLE_INTERFACE, type InterfaceCodeSite } from '../../shared/core/interface-usage'
import { isInterfaceName, RETIRED_INTERFACE_NAMES } from '../../shared/core/record-types'

export const REPO_ROOT = join(__dirname, '../../..')

/** Where code may lean on an interface. */
export const SCANNED_DIRS = ['server/src', 'client/src', 'client/electron', 'client/shared', 'admin/src', 'shared/core']

/** In a string: `implements: <name>` / `interface: <name>`, the name quoted (either way) or not (YAML). */
const IN_STRING = /\b(?:implements|interface)\s*:\s*\[?\s*["']?([a-z][a-z_]*)/g

/** Accessors and where the interface's name is among their arguments (`null`: they name none — every interface). */
const ACCESSORS: Record<string, number | null> = {
  implementsInterface: 1, interfaceDef: 0, isInterfaceName: 0, interfaceProblems: 0, interfaceNames: null,
}

/**
 * Where an interface's name is held as a value: a link's `target` / `interface`, a list of claims. Comparing one of
 * these with a literal interface name (`l.target === 'actor'`, `case 'work':`, `.includes('bundle')`) asks about an
 * interface around the accessor, so it must go through it (`implementsInterface`). A retired name (`'counterpart'`)
 * compared there is flagged the same: it would be code still reading an old name. Link names (`l.name ===
 * 'counterpart'`) and kinds are other words.
 */
const HOLDS_INTERFACE = new Set(['target', 'interface', 'implements', 'typeImplements'])
/** Methods whose callback is handed each element of the list they are called on. */
const ELEMENT_CALLBACKS = new Set(['some', 'every', 'find', 'findIndex', 'filter', 'map', 'forEach', 'flatMap'])
const isScope = (n: ts.Node) => ts.isSourceFile(n) || ts.isFunctionLike(n)
/**
 * Names that hold an interface's name, per scope: `const t = l.target`, `const { target } = l`, a callback's first
 * parameter over such a list (`list.some(i => …)`). Looked up through the enclosing scopes of a use.
 */
type HeldNames = Map<ts.Node, Set<string>>
const scopeOf = (n: ts.Node): ts.Node => { let p = n.parent; while (p && !isScope(p)) p = p.parent; return p ?? n }
const isHeldName = (id: ts.Identifier, held: HeldNames): boolean => {
  for (let p: ts.Node | undefined = id.parent; p; p = p.parent) if (held.get(p)?.has(id.text)) return true
  return false
}
const holdsInterface = (e: ts.Expression, held: HeldNames = new Map()): boolean => {
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) e = e.expression
    // `(x.implements ?? [])`, `(override ?? item.typeImplements)`: either side may hold it.
    else if (ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)) {
      return holdsInterface(e.left, held) || holdsInterface(e.right, held)
    }
    // One element of a held list: `item.typeImplements[0]`.
    else if (ts.isElementAccessExpression(e) && ts.isNumericLiteral(e.argumentExpression)) e = e.expression
    else break
  }
  if (ts.isIdentifier(e)) return isHeldName(e, held)
  if (ts.isPropertyAccessExpression(e)) return HOLDS_INTERFACE.has(e.name.text)
  if (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression)) return HOLDS_INTERFACE.has(e.argumentExpression.text)
  return false
}
/** The names of a file that hold an interface's name (`HeldNames`), found before the file is checked. */
function heldNamesOf(sf: ts.SourceFile): HeldNames {
  const held: HeldNames = new Map()
  const count = () => [...held.values()].reduce((a, s) => a + s.size, 0)
  const add = (scope: ts.Node, name: string) => { const set = held.get(scope) ?? new Set<string>(); set.add(name); held.set(scope, set) }
  const visit = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && n.initializer) {
      if (ts.isIdentifier(n.name) && holdsInterface(n.initializer, held)) add(scopeOf(n), n.name.text)
      if (ts.isObjectBindingPattern(n.name)) {
        for (const el of n.name.elements) {
          const key = el.propertyName ?? el.name
          if ((ts.isIdentifier(key) || ts.isStringLiteral(key)) && HOLDS_INTERFACE.has(key.text) && ts.isIdentifier(el.name)) add(scopeOf(n), el.name.text)
        }
      }
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ELEMENT_CALLBACKS.has(n.expression.name.text)
      && holdsInterface(n.expression.expression, held)) {
      const cb = n.arguments[0]
      if (cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) && cb.parameters[0] && ts.isIdentifier(cb.parameters[0].name)) add(cb, cb.parameters[0].name.text)
    }
    ts.forEachChild(n, visit)
  }
  // Again until nothing is added: a name may come from another held name.
  for (let before = -1; before !== count();) { before = count(); visit(sf) }
  return held
}
const EQUALITY = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken])

/**
 * Where the table and the retired names may be read (`<file>\t<function>`): `INTERFACES` inside its accessors of
 * `record-types.ts`; `RETIRED_INTERFACE_NAMES` only to say what to write instead (the parser's sentence) and in the
 * one-time rewrite of stored definitions — never to read an old name as a new one.
 */
const TABLE_READERS: Record<string, readonly string[]> = {
  INTERFACES: ['isInterfaceName', 'interfaceDef', 'interfaceNames'].map(f => `shared/core/record-types.ts\t${f}`),
  RETIRED_INTERFACE_NAMES: ['shared/core/record-types.ts\tinterfaceNameProblem', 'server/src/adapters/sqlite/records.ts\trenamed', 'shared/core/record-query.ts\tparseRecordQuery'],
}

/**
 * The reviewed places that read an `implements` property without asking about one interface — each copies,
 * hands on or enumerates the list (or reads an interface's name out of a request or a declaration to hand to
 * an accessor). `<file>\t<function>` → why. A new read anywhere else fails the inventory test.
 */
export const IMPLEMENTS_READS: Record<string, string> = {
  'shared/core/record-types.ts\timplementsInterface': 'the accessor itself',
  'shared/core/record-types.ts\tvalidateTypeDefinition': 'the parser reads the YAML key and checks each name with isInterfaceName',
  'server/src/adapters/sqlite/records.ts\tmigrateCompanyRetiredInterfaceNames': 'the one-time rewrite of stored definitions: each claim renamed (RETIRED_INTERFACE_NAMES), never asked about',
  'shared/core/record-types.ts\tcompareTypeDefinitions': 'every claim of the earlier version must still be claimed (asked through implementsInterface)',
  'shared/core/interface-usage.ts\tinterfaceUsage': 'enumerates the claims, each name made canonical',
  'shared/core/interface-usage.ts\tinterfaceImpact': 'enumerates the claims, each checked with interfaceProblems',
  'shared/core/plugin-flow-declaration.ts\tparseUi': 'reads ui.peek.implements out of plugin.yaml and checks it with isInterfaceName',
  'client/electron/features/plugins/screens.ts\tscreensOfPackage': 'reads ui.peek.implements out of a verified package\'s plugin.yaml (the server checked the name) and hands it to the renderer',
  'server/src/cli/interface-usage.ts\tinstalledPeeks': 'hands an installed plugin\'s peek interface to interfaceImpact',
  'shared/core/record-query.ts\tparseRecordQuery': 'reads a query\'s implements and keeps it (the query asks implementsInterface)',
  'server/src/services/records.ts\trunQuery': 'hands the query\'s implements to implementsInterface',
  'client/src/features/plugins/model.ts\tpeekItems': 'hands the peek\'s interface name to implementsInterface',
  'client/electron/features/tasks/ipc.ts\tlist': 'copies each type\'s claims to the renderer (typeImplements)',
  'client/shared/link-drop.ts\ttypeWord': 'copies the claims into thingName, which asks implementsInterface',
  'client/shared/records-table.ts\tkindsOf': 'copies the claims into thingName',
  'client/shared/record-drop.ts\tthingOf': 'copies the claims into thingName',
  'client/shared/record-views.ts\tsummaryView': 'copies the claims into thingName / thingKindOf',
  'client/shared/consultation-topics.ts\tlookOf': 'copies the claims into thingName',
  'client/src/app/AppShell.tsx\topenListItem': 'copies an item\'s claims into the recent looks',
  'client/src/features/editor/editorTabs.ts\tparseRecordLooks': 'reads stored recent looks back (strings only)',
}

const readsImplements = (n: ts.Node): boolean => {
  if (ts.isPropertyAccessExpression(n) && n.name.text === 'implements') return true
  if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && n.argumentExpression.text === 'implements') return true
  if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
    const key = n.propertyName ?? n.name
    return (ts.isIdentifier(key) || ts.isStringLiteral(key)) && key.text === 'implements'
  }
  return false
}
/** A property access on the left of `=` writes, it does not read. */
const isWritten = (n: ts.Node) => ts.isBinaryExpression(n.parent) && n.parent.left === n && n.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken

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

/** The nearest named function (or method, or variable / property holding a function) around `n`; `(module)` at the top. */
function whereOf(n: ts.Node): string {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p) || ts.isClassDeclaration(p)) && p.name) return p.name.getText()
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && p.parent) {
      const h = p.parent
      if ((ts.isVariableDeclaration(h) || ts.isPropertyAssignment(h) || ts.isPropertyDeclaration(h)) && h.name) return h.name.getText()
      // `const openListItem = useCallback((…) => …)`: the variable the wrapped function is kept in.
      if (ts.isCallExpression(h) && ts.isIdentifier(h.expression) && h.parent && ts.isVariableDeclaration(h.parent)) return h.parent.name.getText()
    }
  }
  return '(module)'
}

const literalOf = (e: ts.Expression | undefined): string | null =>
  e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) ? e.text : null
const interfaceLiteral = (e: ts.Expression | undefined): string | null => {
  const v = literalOf(e)
  return v !== null && (isInterfaceName(v) || Object.prototype.hasOwnProperty.call(RETIRED_INTERFACE_NAMES, v)) ? v : null
}

export interface InterfaceCodeScan {
  sites: InterfaceCodeSite[]
  /** `<file>:<line> <what>` for each way around the accessor. */
  bypasses: string[]
  /** The `IMPLEMENTS_READS` entries a read was found in (an entry no read uses is stale). */
  readsAllowed: string[]
}

/** Scan one file's text (`file`: its repository path). */
export function scanInterfaceCode(file: string, text: string): InterfaceCodeScan {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const sites = new Map<string, InterfaceCodeSite>()
  const site = (name: string, n: ts.Node) => { const where = whereOf(n); sites.set(`${name}\t${where}`, { interface: name, file, where }) }
  const bypasses: string[] = []
  const readsAllowed = new Set<string>()
  const at = (n: ts.Node) => `${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`
  const strings = file !== 'shared/core/core-types.ts'
  const held = heldNamesOf(sf)
  const holds = (e: ts.Expression) => holdsInterface(e, held)
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && Object.prototype.hasOwnProperty.call(ACCESSORS, n.expression.text)) {
      const arg = ACCESSORS[n.expression.text]
      site(arg === null ? VARIABLE_INTERFACE : literalOf(n.arguments[arg]) ?? VARIABLE_INTERFACE, n)
    }
    if (ts.isPropertyAssignment(n) && (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) && (n.name.text === 'implements' || n.name.text === 'interface')) {
      // The literal itself, an array of them, either side of a condition (`cond ? ['bundle'] : undefined`) — not
      // what a function in the value compares (`.filter(x => typeof x === 'string')`).
      const literals = (e: ts.Expression): void => {
        const v = literalOf(e)
        if (v !== null) site(v, n)
        else if (ts.isArrayLiteralExpression(e)) e.elements.forEach(literals)
        else if (ts.isConditionalExpression(e)) { literals(e.whenTrue); literals(e.whenFalse) }
        else if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) literals(e.expression)
        else if (ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)) { literals(e.left); literals(e.right) }
      }
      literals(n.initializer)
    }
    if (strings && (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n))) {
      for (const m of n.text.matchAll(IN_STRING)) site(m[1], n)
    }
    // A literal interface name compared with where an interface's name is held, around the accessor.
    const literalCompare = (lit: string) => bypasses.push(`${at(n)} compares an interface name with '${lit}' (${whereOf(n)}): ask implementsInterface`)
    if (ts.isBinaryExpression(n) && EQUALITY.has(n.operatorToken.kind)) {
      const lit = interfaceLiteral(n.left) ?? interfaceLiteral(n.right)
      if (lit !== null && holds(interfaceLiteral(n.left) !== null ? n.right : n.left)) literalCompare(lit)
    }
    if (ts.isCaseClause(n) && ts.isSwitchStatement(n.parent.parent) && holds(n.parent.parent.expression)) {
      const lit = interfaceLiteral(n.expression)
      if (lit !== null) literalCompare(lit)
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ['includes', 'indexOf', 'startsWith'].includes(n.expression.name.text)) {
      const receiver = n.expression.expression
      const lit = interfaceLiteral(n.arguments[0])
      if (lit !== null && holds(receiver)) literalCompare(lit)
      // The array side: `['request', 'work'].includes(l.target)`.
      const listed = ts.isArrayLiteralExpression(receiver) ? receiver.elements.map(e => interfaceLiteral(e)).find(v => v !== null) : undefined
      if (lit === null && listed && n.arguments[0] && holds(n.arguments[0])) literalCompare(listed)
    }
    const allowKey = `${file}\t${whereOf(n)}`
    if (readsImplements(n) && !isWritten(n) && Object.prototype.hasOwnProperty.call(IMPLEMENTS_READS, allowKey)) readsAllowed.add(allowKey)
    else if (readsImplements(n) && !isWritten(n)) {
      bypasses.push(`${at(n)} reads an implements list (${whereOf(n)}): ask implementsInterface, or add a reviewed copy to IMPLEMENTS_READS`)
    }
    if (ts.isIdentifier(n) && Object.prototype.hasOwnProperty.call(TABLE_READERS, n.text) && !(ts.isVariableDeclaration(n.parent) && n.parent.name === n)
      && !(ts.isImportSpecifier(n.parent) || ts.isExportSpecifier(n.parent))
      && !TABLE_READERS[n.text].includes(`${file}\t${whereOf(n)}`)) {
      bypasses.push(`${at(n)} reads ${n.text} (use interfaceDef / isInterfaceName / interfaceNames)`)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return { sites: [...sites.values()], bypasses, readsAllowed: [...readsAllowed] }
}

/** Every scanned file of the repository. */
export function scanRepositoryInterfaceCode(): InterfaceCodeScan {
  const out: InterfaceCodeScan = { sites: [], bypasses: [], readsAllowed: [] }
  for (const dir of SCANNED_DIRS) {
    for (const abs of sourceFiles(dir)) {
      const file = relative(REPO_ROOT, abs).split('\\').join('/')
      const r = scanInterfaceCode(file, readFileSync(abs, 'utf-8'))
      out.sites.push(...r.sites)
      out.bypasses.push(...r.bypasses)
      out.readsAllowed.push(...r.readsAllowed)
    }
  }
  return out
}
