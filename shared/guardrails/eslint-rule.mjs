// ESLint rule `guardrails/no-cast-into-guarded-type` (the list and why: shared/guardrails/gates.mjs).
//
// A guarded type says "this value went through the check". Code outside the type's gate file may
// receive one and pass it on, but may not produce one by telling the compiler to trust it:
//
//   row as Readable<Row>            <Readable<Row>>row          row as unknown as Readable<Row>
//   send(body as any)               // where send expects a guarded type
//   const r: Readable<Row> = JSON.parse(text)                  // an `any` value into a guarded type
//   maybe!                          // when that yields a guarded type
//
//   type Local = Readable<Row>; row as Local                  // a local alias or a renamed import
//   const parse = (s: string): Readable<Row> => JSON.parse(s) // an arrow's body, an array element, …
//
// Without type information only the written name is read; aliases, `any` and `!` need it (typed
// lint: parserOptions.projectService, which the app turns on once a guarded type exists). Option: `{ types: { <type name>: <gate file from the repository root> } }`.
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const ANY = 1 // ts.TypeFlags.Any

/** Guarded names a type mentions (a union, an intersection, an alias or an interface), searched a few levels deep. */
function guardedNamesOfType(type, names, depth = 0, found = new Set()) {
  if (!type || depth > 4) return found
  for (const n of [type.aliasSymbol?.escapedName, type.getSymbol?.()?.escapedName]) if (n && names.has(n)) found.add(n)
  for (const t of type.types ?? []) guardedNamesOfType(t, names, depth + 1, found)
  return found
}

const SYMBOL_ALIAS = 2097152 // ts.SymbolFlags.Alias (an import)
const SYMBOL_TYPE_ALIAS = 524288 // ts.SymbolFlags.TypeAlias

/** Guarded names a written type reaches, following local type aliases and renamed imports (typed). */
function guardedNamesOfTsTypeNode(node, checker, names, found = new Set(), seen = new Set()) {
  if (!node) return found
  if (node.typeName) {
    let s = checker.getSymbolAtLocation(node.typeName)
    if (s && s.flags & SYMBOL_ALIAS) s = checker.getAliasedSymbol(s)
    if (s && names.has(s.escapedName)) found.add(s.escapedName)
    if (s && s.flags & SYMBOL_TYPE_ALIAS && !seen.has(s)) {
      seen.add(s)
      for (const d of s.declarations ?? []) guardedNamesOfTsTypeNode(d.type, checker, names, found, seen)
    }
  }
  for (const c of node.getChildren()) guardedNamesOfTsTypeNode(c, checker, names, found, seen)
  return found
}

/** Guarded names written in a type annotation (`Readable<Row>`, `A | Readable<B>`, `ns.Readable`). */
function guardedNamesOfAnnotation(node, names, found = new Set()) {
  if (!node || typeof node !== 'object') return found
  if (node.type === 'TSTypeReference') {
    const n = node.typeName.type === 'Identifier' ? node.typeName.name : node.typeName.right?.name
    if (n && names.has(n)) found.add(n)
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === 'parent' || k === 'loc' || k === 'range') continue
    if (Array.isArray(v)) for (const x of v) guardedNamesOfAnnotation(x, names, found)
    else if (v && typeof v === 'object' && typeof v.type === 'string') guardedNamesOfAnnotation(v, names, found)
  }
  return found
}

export const noCastIntoGuardedType = {
  meta: {
    type: 'problem',
    docs: { description: 'Only a guarded type\'s gate file may make one; elsewhere no cast (as, <T>, any, !) may produce it.' },
    schema: [{ type: 'object', properties: { types: { type: 'object', additionalProperties: { type: 'string' } } }, additionalProperties: false }],
    messages: {
      cast: '{{name}} is a checked value: only {{gate}} may make one. Get it from that file\'s check instead of casting ({{how}}).',
    },
  },
  create(context) {
    const types = context.options[0]?.types ?? {}
    const here = path.relative(ROOT, context.filename).split(path.sep).join('/')
    const names = new Set(Object.keys(types).filter(n => types[n] !== here))
    if (names.size === 0) return {}
    const services = context.sourceCode.parserServices
    const typed = !!services?.program && !!services.esTreeNodeToTSNodeMap
    const checker = typed ? services.program.getTypeChecker() : undefined
    const tsNode = node => services.esTreeNodeToTSNodeMap.get(node)
    const typeOf = node => checker.getTypeAtLocation(tsNode(node))
    const contextual = node => {
      try { const t = tsNode(node); return t && checker.getContextualType(t) } catch { return undefined }
    }
    const reported = new Set()
    const report = (node, found, how) => {
      if (!found.size) return
      reported.add(node)
      for (const name of found) context.report({ node, messageId: 'cast', data: { name, gate: types[name], how } })
    }
    const insideReported = node => { for (let p = node.parent; p; p = p.parent) if (reported.has(p)) return true; return false }
    const isAny = node => !!(typeOf(node).flags & ANY)

    function assertion(node) {
      if (insideReported(node)) return
      // What is written (`as Readable<Row>`), through local aliases and renamed imports when typed …
      const found = typed ? guardedNamesOfTsTypeNode(tsNode(node.typeAnnotation), checker, names) : guardedNamesOfAnnotation(node.typeAnnotation, names)
      if (!typed) return report(node, found, 'as')
      // … and what it comes to (`as Parameters<typeof send>[0]`).
      const asserted = typeOf(node)
      for (const n of guardedNamesOfType(asserted, names)) found.add(n)
      if (found.size) return report(node, found, 'as')
      // `x as any` / `x as unknown as …` handed where a guarded type is expected.
      if (asserted.flags & ANY) report(node, guardedNamesOfType(contextual(node), names), 'as any')
    }
    // An `any` value (JSON.parse, an untyped library) landing where a guarded type is expected:
    // an argument, a return, an arrow's body, an array element, a variable's or a property's value.
    function anyInto(node) {
      if (!typed || insideReported(node)) return
      const up = node.parent?.type
      if (up === 'TSAsExpression' || up === 'TSTypeAssertion' || up === 'TSNonNullExpression') return
      if (!isAny(node)) return
      report(node, guardedNamesOfType(contextual(node), names), 'an any value')
    }
    return {
      TSAsExpression: assertion,
      TSTypeAssertion: assertion,
      TSNonNullExpression(node) {
        if (typed && !insideReported(node)) report(node, guardedNamesOfType(typeOf(node), names), '!')
      },
      'CallExpression, NewExpression, MemberExpression, Identifier, AwaitExpression, ChainExpression': anyInto,
    }
  },
}

export default { meta: { name: 'acb-guardrails' }, rules: { 'no-cast-into-guarded-type': noCastIntoGuardedType } }
