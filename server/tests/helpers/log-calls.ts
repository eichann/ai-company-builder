/**
 * Every place the server writes a log line, read from the source with the TypeScript compiler, for the tests that
 * keep a line free of what it must never carry (tests/unit/log-lines.test.ts).
 *
 * A **log call** prints to the shared stdout / stderr: `console.<anything>(…)`, `process.stdout.write` /
 * `process.stderr.write`, the safe logger `logError(tag, what, err, fields)` and the injected sinks a module prints
 * through (`log(…)`, `deps.log(…)`, `options.log(…)`, `print(…)`). Its **printed** expressions are its arguments,
 * except `logError`'s error argument (the safe logger prints only the error's kind and code locations).
 *
 * An **error binding** is a name that holds a thrown or rejected value: a `catch (x)` clause, the parameter of a
 * callback handed to `.catch(…)`, the second callback of `.then(…, x => …)`, an `.on('error', x => …)` /
 * `.once('error', …)` listener and `onError((x, …) => …)`.
 */
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'
import ts from 'typescript'

export const SERVER_SRC = resolve(__dirname, '../../src')

export function serverSourceFiles(dir = SERVER_SRC): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return serverSourceFiles(p)
    return p.endsWith('.ts') ? [p] : []
  })
}

export interface LogCall {
  /** src-relative path. */
  file: string
  /** The call as written, whitespace collapsed. */
  text: string
  /** The printed expressions. */
  printed: ts.Expression[]
  sf: ts.SourceFile
}

const SINK_NAMES = new Set(['log', 'print'])
/** lib/error-log.ts's own printers. */
const SAFE_LOGGER = new Set(['logError', 'logInfo', 'logWarn', 'logLine'])

function calleeName(e: ts.Expression): string | null {
  if (ts.isIdentifier(e)) return e.text
  if (ts.isPropertyAccessExpression(e)) return e.name.text
  return null
}

function isLogCall(call: ts.CallExpression): boolean {
  const c = call.expression
  if (ts.isPropertyAccessExpression(c)) {
    const obj = c.expression
    if (ts.isIdentifier(obj) && obj.text === 'console') return true
    if (ts.isPropertyAccessExpression(obj) && ts.isIdentifier(obj.expression) && obj.expression.text === 'process'
      && (obj.name.text === 'stdout' || obj.name.text === 'stderr') && c.name.text === 'write') return true
    // log.warn(…), deps.log.info(…), (deps.log ?? safeLog).warn(…): an injected SafeLog
    if ((c.name.text === 'warn' || c.name.text === 'info') && calleeName(ts.isParenthesizedExpression(obj) ? (ts.isBinaryExpression(obj.expression) ? obj.expression.left : obj.expression) : obj) === 'log') return true
    // deps.log(…), options.log(…) — not Math.log
    return SINK_NAMES.has(c.name.text) && !(ts.isIdentifier(obj) && obj.text === 'Math')
  }
  if (ts.isIdentifier(c)) return SAFE_LOGGER.has(c.text) || SINK_NAMES.has(c.text)
  return false
}

/** Names a file defines as its own function (`function log…`, `const log = (…) => …`): a local wrapper, whose body is scanned instead. */
function localFunctions(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>()
  const visit = (n: ts.Node) => {
    if (ts.isFunctionDeclaration(n) && n.name) names.add(n.name.text)
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer
      && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) names.add(n.name.text)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return names
}

/**
 * @param logErrorShaped the module's injected `log` sink has logError's shape `(what, err, fields)` and is wired to
 *   `logError` (its error argument is then not printed, as with `logError` itself).
 */
export function logCallsIn(file: string, text = readFileSync(file, 'utf8'), logErrorShaped = false): LogCall[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const local = localFunctions(sf)
  const out: LogCall[] = []
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && isLogCall(n) && !(ts.isIdentifier(n.expression) && local.has(n.expression.text))) {
      const name = calleeName(n.expression)
      const errorAt = name === 'logError' ? 2 : (logErrorShaped && name === 'log') ? 1 : -1
      out.push({
        file: relative(SERVER_SRC, file),
        text: n.getText(sf).replace(/\s+/g, ' '),
        printed: n.arguments.filter((_, i) => i !== errorAt),
        sf,
      })
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/** Names bound to a thrown / rejected value around `node` (its enclosing catch blocks and error callbacks). */
export function errorBindingsAround(node: ts.Node): Set<string> {
  const names = new Set<string>()
  const firstParam = (fn: ts.SignatureDeclaration) => {
    const p = fn.parameters[0]
    if (p && ts.isIdentifier(p.name)) names.add(p.name.text)
  }
  for (let p: ts.Node | undefined = node.parent; p; p = p.parent) {
    if (ts.isCatchClause(p) && p.variableDeclaration && ts.isIdentifier(p.variableDeclaration.name)) names.add(p.variableDeclaration.name.text)
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && p.parent && ts.isCallExpression(p.parent)) {
      const call = p.parent
      const method = calleeName(call.expression)
      const index = call.arguments.indexOf(p)
      if ((method === 'catch' || method === 'onError') && index === 0) firstParam(p)
      if (method === 'then' && index === 1) firstParam(p)
      const event = call.arguments[0]
      if ((method === 'on' || method === 'once') && index === 1 && event && ts.isStringLiteralLike(event) && event.text === 'error') firstParam(p)
    }
  }
  return names
}

/** Every identifier read inside `e` (not a property name, not an object-literal key; shorthand `{ x }` counts as `x`). */
export function identifiersIn(e: ts.Node): ts.Identifier[] {
  const out: ts.Identifier[] = []
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n)) {
      const p = n.parent
      const isName = (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n)
      if (!isName) out.push(n)
      return
    }
    ts.forEachChild(n, visit)
  }
  visit(e)
  return out
}

/** Every `x.name` / `x?.name` / `x['name']` inside `e`. */
export function propertyReadsIn(e: ts.Node): Array<{ name: string; node: ts.Node }> {
  const out: Array<{ name: string; node: ts.Node }> = []
  const visit = (n: ts.Node) => {
    if (ts.isPropertyAccessExpression(n)) out.push({ name: n.name.text, node: n })
    if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression)) out.push({ name: n.argumentExpression.text, node: n })
    ts.forEachChild(n, visit)
  }
  visit(e)
  return out
}

/** `file: expression` for a node inside a log call (the stable key of a reviewed entry). */
export const at = (c: LogCall, n: ts.Node) => `${c.file}: ${n.getText(c.sf).replace(/\s+/g, ' ')}`

/** The nearest `const x = …` / `let x = …` of the same name declared before `id` in a block around it. */
export function localDeclarationOf(id: ts.Identifier): ts.VariableDeclaration | null {
  let best: ts.VariableDeclaration | null = null
  for (let scope: ts.Node | undefined = id.parent; scope && !best; scope = scope.parent) {
    if (!(ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isCaseClause(scope))) continue
    const visit = (n: ts.Node) => {
      if (ts.isFunctionLike(n) || ts.isBlock(n)) return
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === id.text && n.getStart() < id.getStart()) best = n
      ts.forEachChild(n, visit)
    }
    ts.forEachChild(scope, visit)
  }
  return best
}

/**
 * What a printed expression is made of: itself, plus the initializer of each local variable it names (one level:
 * `const detail = err.message; log(detail)` is read as printing `err.message`).
 */
export function withLocalInitializers(e: ts.Expression): ts.Node[] {
  const out: ts.Node[] = [e]
  for (const id of identifiersIn(e)) {
    // Only a variable printed as it is (`${detail}`), not one read through (`r.reason` reads one field of r).
    const p = id.parent
    if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === id) continue
    const init = localDeclarationOf(id)?.initializer
    if (init && !ts.isArrowFunction(init) && !ts.isFunctionExpression(init)) out.push(init)
  }
  return out
}

/** A name's words (`nextTitle` → next, title; `ok_note` → ok, note). */
export const wordsOf = (name: string): string[] =>
  name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_]+/).map(w => w.toLowerCase()).filter(Boolean)

/** `console.error` handed on as a value (`.catch(console.error)`): it prints whatever it is given. */
export function consoleAsValueIn(file: string, text = readFileSync(file, 'utf8')): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const visit = (n: ts.Node) => {
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'console'
      && !(ts.isCallExpression(n.parent) && n.parent.expression === n)) out.push(`${relative(SERVER_SRC, file)}: ${n.parent.getText(sf).replace(/\s+/g, ' ')}`)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}
