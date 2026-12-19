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
const NEVER = 131072 // ts.TypeFlags.Never: `x as never` fits anywhere, as `as any` does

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
      // `x as any` / `x as never` / `x as unknown as …` handed where a guarded type is expected.
      if (asserted.flags & (ANY | NEVER)) report(node, guardedNamesOfType(contextual(node), names), asserted.flags & ANY ? 'as any' : 'as never')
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

// ESLint rule `guardrails/exhaustive-switch-on-guarded-type` (owner, 2026-12-18): a switch over a
// guarded type — its value is one (`switch (status)`), or is read from one (`switch (outcome.kind)`) —
// names every member of the union in a `case`. A `default:` does not count: when the gate file adds a
// member (a new outcome of a send, a new kind of reader), every switch over it must say what to do
// instead of quietly falling into the default. Other switches keep `default` (the typed
// `switch-exhaustiveness-check` with considerDefaultExhaustiveForUnions). Typed lint only; a value
// that is not a finite union (a string, a number) is left alone. Same option as above; it applies in
// the gate file too.
const UNIT = 128 | 256 | 512 | 1024 | 2048 | 8192 | 32768 | 65536 // ts.TypeFlags: literals, enum members, unique symbol, undefined, null

export const exhaustiveSwitchOnGuardedType = {
  meta: {
    type: 'problem',
    docs: { description: 'A switch over a guarded type names every member in a case; a default does not count.' },
    schema: noCastIntoGuardedType.meta.schema,
    messages: {
      missing: 'This switch reads {{name}} (a checked value of {{gate}}): name every case — a default does not count. Missing: {{missing}}.',
    },
  },
  create(context) {
    const types = context.options[0]?.types ?? {}
    const names = new Set(Object.keys(types))
    const services = context.sourceCode.parserServices
    if (names.size === 0 || !services?.program || !services.esTreeNodeToTSNodeMap) return {}
    const checker = services.program.getTypeChecker()
    const tsNode = node => services.esTreeNodeToTSNodeMap.get(node)
    const typeOf = node => checker.getTypeAtLocation(tsNode(node))
    const membersOf = type => (type.isUnion() ? type.types : [type])
    // The guarded names of a value: its type, and the type written where it is declared (an optional
    // `last?: Guarded` or a narrowed variable loses the alias name in the type alone).
    const guardedOf = (node, found) => {
      for (const n of guardedNamesOfType(typeOf(node), names)) found.add(n)
      const t = tsNode(node)
      const s = t && checker.getSymbolAtLocation(t.name ?? t)
      for (const d of s?.declarations ?? []) if (d.type) guardedNamesOfTsTypeNode(d.type, checker, names, found)
    }
    return {
      SwitchStatement(node) {
        // The guarded types the switched value is, or is read from (`a.b.kind`: a.b, then a).
        const found = new Set()
        const unwrap = x => (x.type === 'ChainExpression' || x.type === 'TSNonNullExpression' ? unwrap(x.expression) : x)
        for (let e = unwrap(node.discriminant); ; e = unwrap(e.object)) {
          guardedOf(e, found)
          if (e.type !== 'MemberExpression') break
        }
        if (!found.size) return
        const members = membersOf(typeOf(node.discriminant))
        if (!members.every(t => t.flags & UNIT)) return
        const listed = new Set(node.cases.filter(c => c.test).flatMap(c => membersOf(typeOf(c.test)).map(t => checker.typeToString(t))))
        const missing = members.map(t => checker.typeToString(t)).filter(k => !listed.has(k))
        if (!missing.length) return
        const name = [...found][0]
        context.report({ node: node.discriminant, messageId: 'missing', data: { name, gate: types[name], missing: missing.join(', ') } })
      },
    }
  },
}

export default {
  meta: { name: 'acb-guardrails' },
  rules: { 'no-cast-into-guarded-type': noCastIntoGuardedType, 'exhaustive-switch-on-guarded-type': exhaustiveSwitchOnGuardedType },
}
