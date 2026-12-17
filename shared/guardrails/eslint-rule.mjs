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
// The written type is read without type information; the `any` and `!` cases need it (typed lint:
// parserOptions.projectService). Option: `{ types: { <type name>: <gate file from the repository root> } }`.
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
    const contextual = node => { const t = tsNode(node); return t && checker.getContextualType(t) }
    const report = (node, found, how) => {
      for (const name of found) context.report({ node, messageId: 'cast', data: { name, gate: types[name], how } })
    }
    const isAny = node => !!(typeOf(node).flags & ANY)

    function assertion(node) {
      const written = guardedNamesOfAnnotation(node.typeAnnotation, names)
      if (written.size) return report(node, written, 'as')
      if (!typed) return
      const asserted = typeOf(node)
      // `x as any` / `x as unknown as …` handed where a guarded type is expected.
      if (asserted.flags & ANY) report(node, guardedNamesOfType(contextual(node), names), 'as any')
    }
    // An `any` value (JSON.parse, an untyped library) landing where a guarded type is expected.
    function anyInto(valueNode, target) {
      if (!typed || !valueNode || valueNode.type === 'TSAsExpression' || valueNode.type === 'TSTypeAssertion') return
      if (!isAny(valueNode)) return
      report(valueNode, guardedNamesOfType(target ?? contextual(valueNode), names), 'an any value')
    }
    return {
      TSAsExpression: assertion,
      TSTypeAssertion: assertion,
      TSNonNullExpression(node) {
        if (typed) report(node, guardedNamesOfType(typeOf(node), names), '!')
      },
      VariableDeclarator(node) {
        if (node.init && node.id.typeAnnotation) {
          const written = guardedNamesOfAnnotation(node.id.typeAnnotation, names)
          if (written.size && typed && isAny(node.init) && node.init.type !== 'TSAsExpression') report(node.init, written, 'an any value')
        }
      },
      'CallExpression > .arguments': node => anyInto(node),
      'NewExpression > .arguments': node => anyInto(node),
      'ReturnStatement > .argument': node => anyInto(node),
      'AssignmentExpression > .right': node => anyInto(node),
      'Property > .value': node => anyInto(node),
    }
  },
}

export default { meta: { name: 'acb-guardrails' }, rules: { 'no-cast-into-guarded-type': noCastIntoGuardedType } }
