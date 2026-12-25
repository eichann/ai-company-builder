/**
 * What a source file imports, and its code without comments, read by the TypeScript parser: the one reader of the
 * module-boundary tests
 * (`client/tests/architecture-boundaries.test.ts`, `admin/tests/folder-cycles.test.ts`,
 * `server/tests/unit/runtime-imports.test.ts`).
 *
 * They used to read imports with regular expressions, after cutting comments out with another one. A `/*` that opens
 * no comment (`// Caddy routes /api/* to …`, `'refs/heads/*'`) cut everything up to the next end of one, the imports
 * included: on 2026-12-25 the imports of four files of the app and the admin console were not seen, or only in part.
 * Node only, for tests.
 */
import fs from 'node:fs'
import ts from 'typescript'

export interface ModuleImport {
  /** The specifier as written; `(computed)` when it is not a plain string. */
  spec: string
  /** Erased when the code is built: `import type`, a list of only `type` names, `import('x').T` in a type. */
  typeOnly: boolean
  /** Loaded by a call while the code runs: `import(…)` or `require(…)`. */
  runtime: boolean
  /** `import './x'`: names nothing, only runs the module. */
  sideEffect: boolean
}

const parse = (source: string, fileName: string) =>
  ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, /x$/.test(fileName) ? ts.ScriptKind.TSX : ts.ScriptKind.TS)

/** A list that names one value is not type-only; `import {} from` and `import 'x'` run the module. */
function onlyTypes(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(node)) {
    if (node.isTypeOnly) return true
    const names = node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : []
    return names.length > 0 && names.every(n => n.isTypeOnly)
  }
  const clause = node.importClause
  if (!clause) return false
  if (clause.isTypeOnly) return true
  const names = clause.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : []
  return !clause.name && names.length > 0 && names.every(n => n.isTypeOnly)
}

/** Every module a source imports, re-exports or loads while it runs, in the order written. */
export function importsIn(source: string, fileName = 'source.ts'): ModuleImport[] {
  const found: ModuleImport[] = []
  const add = (from: ts.Node | undefined, typeOnly: boolean, { runtime = false, sideEffect = false } = {}) =>
    found.push({ spec: from && ts.isStringLiteralLike(from) ? from.text : '(computed)', typeOnly, runtime, sideEffect })
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) add(node.moduleSpecifier, onlyTypes(node), { sideEffect: !node.importClause })
    else if (ts.isExportDeclaration(node) && node.moduleSpecifier) add(node.moduleSpecifier, onlyTypes(node))
    else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression, node.isTypeOnly)
    else if (ts.isImportTypeNode(node)) add(ts.isLiteralTypeNode(node.argument) ? node.argument.literal : undefined, true)
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) add(node.arguments[0], false, { runtime: true })
    ts.forEachChild(node, visit)
  }
  visit(parse(source, fileName))
  return found
}

const read = new Map<string, ModuleImport[]>()

/** `importsIn` of a file on disk, parsed once per test run. */
export function importsOfFile(file: string): ModuleImport[] {
  let imports = read.get(file)
  if (!imports) read.set(file, imports = importsIn(fs.readFileSync(file, 'utf8'), file))
  return imports
}

/** The source with its comments cut out, line breaks kept (so a line number stays right). */
export function withoutComments(source: string, fileName = 'source.ts'): string {
  const comments = new Map<number, number>()
  const file = parse(source, fileName)
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.JsxText) return // text on the screen: `https://…` there is no comment
    const parts = node.getChildren(file).filter(c => !ts.isJSDoc(c)) // a doc comment is a comment, not a part
    if (parts.length > 0) return parts.forEach(visit)
    // Before a token: the comments on the previous token's line, then those on lines of their own.
    for (const c of [...ts.getTrailingCommentRanges(source, node.pos) ?? [], ...ts.getLeadingCommentRanges(source, node.pos) ?? []]) comments.set(c.pos, c.end)
  }
  visit(file)
  let code = ''
  let at = 0
  for (const [from, to] of [...comments].sort(([a], [b]) => a - b)) {
    code += source.slice(at, from) + source.slice(from, to).replace(/[^\n]/g, '')
    at = to
  }
  return code + source.slice(at)
}
