/**
 * What each business operation answers, field by field, read off its code: the type its `run` answers with (the tools'
 * own types, which the services they call are checked against), expanded into a small JSON Schema — the names, which are
 * always there, and what kind of value each is. A type's name alone would stay the same when a field goes.
 *
 * Not told apart: the values of a set of words (a new state or reason is still a string). A `true` that is never
 * `false` is kept (`only`): readers tell two forms of an answer apart by it.
 */
import ts from 'typescript'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'

const SERVER = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

export type AnswerShape =
  | Record<string, never> // anything
  | { type: 'string' | 'number' | 'boolean' | 'null'; only?: boolean }
  | { type: 'array'; items: AnswerShape }
  | { type: 'object'; properties?: Record<string, AnswerShape>; required?: string[]; additionalProperties?: AnswerShape }
  | { anyOf: AnswerShape[] }
  | { again: string } // a type inside itself

const F = ts.TypeFlags
const PRIMITIVES: ReadonlyArray<readonly [ts.TypeFlags, 'string' | 'number' | 'boolean' | 'null']> = [
  [F.StringLike, 'string'], [F.NumberLike, 'number'], [F.BooleanLike, 'boolean'], [F.Null, 'null'],
]

function expand(checker: ts.TypeChecker, type: ts.Type, inside: readonly ts.Type[]): AnswerShape {
  if (type.flags & (F.Any | F.Unknown)) return {}
  if (type.isUnion()) {
    const parts = type.types.filter(t => !(t.flags & (F.Undefined | F.Void))).map(t => expand(checker, t, inside))
    // `true | false` is any boolean.
    const either = [true, false].every(b => parts.some(p => 'only' in p && p.only === b))
    const kinds: AnswerShape[] = either ? [{ type: 'boolean' }, ...parts.filter(p => !('only' in p))] : parts
    const one = [...new Map(kinds.map(p => [JSON.stringify(p), p])).entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, p]) => p)
    return one.length === 1 ? one[0] : { anyOf: one }
  }
  // A marked string (`string & { … }`) is a string.
  for (const t of type.isIntersection() ? type.types : [type]) {
    const primitive = PRIMITIVES.find(([flag]) => t.flags & flag)
    if (primitive) return { type: primitive[1], ...(t.flags & F.BooleanLiteral ? { only: checker.typeToString(t) === 'true' } : {}) }
  }
  if (inside.includes(type)) return { again: checker.typeToString(type) }
  const within = [...inside, type]
  if (checker.isArrayType(type) || checker.isTupleType(type)) {
    const items = checker.getIndexTypeOfType(type, ts.IndexKind.Number)
    if (!items) return { type: 'array', items: {} }
    // (Nothing at a place of a list is `null` in JSON.)
    const holes = items.flags & F.Undefined || (items.isUnion() && items.types.some(t => t.flags & F.Undefined))
    const item = expand(checker, items, within)
    return { type: 'array', items: holes ? { anyOf: [{ type: 'null' }, ...('anyOf' in item ? item.anyOf : [item])] } : item }
  }
  if (!(type.flags & (F.Object | F.Intersection))) throw new Error(`an answer holds what JSON does not carry: ${checker.typeToString(type)}`)
  const properties: Record<string, AnswerShape> = {}
  const required: string[] = []
  // (A mark in the types only — a unique symbol's key — is not in the answer.)
  for (const p of checker.getPropertiesOfType(type).filter(s => !s.name.startsWith('__@')).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const t = checker.getTypeOfSymbol(p)
    properties[p.name] = expand(checker, t, within)
    const maybeAbsent = p.flags & ts.SymbolFlags.Optional || t.flags & F.Undefined || (t.isUnion() && t.types.some(x => x.flags & F.Undefined))
    if (!maybeAbsent) required.push(p.name)
  }
  const other = checker.getIndexTypeOfType(type, ts.IndexKind.String) ?? checker.getIndexTypeOfType(type, ts.IndexKind.Number)
  return {
    type: 'object', ...(Object.keys(properties).length > 0 ? { properties, required } : {}),
    ...(other ? { additionalProperties: expand(checker, other, within) } : {}),
  }
}

/** Operation name → its answer (`value` of the `Outcome` its `run` gives when ok). `names`: every listed operation. */
export function answerShapes(names: readonly string[]): Record<string, AnswerShape> {
  const configFile = resolve(SERVER, 'tsconfig.json')
  const { options } = ts.parseJsonConfigFileContent(ts.readConfigFile(configFile, ts.sys.readFile).config, ts.sys, SERVER)
  const fileOf = (name: string) => resolve(SERVER, `src/services/operations/${name.replace(/\./g, '-')}.ts`)
  const program = ts.createProgram(names.map(fileOf), { ...options, noEmit: true })
  const checker = program.getTypeChecker()
  return Object.fromEntries(names.map(name => {
    const source = program.getSourceFile(fileOf(name))
    const module = source && checker.getSymbolAtLocation(source)
    const op = module && checker.getExportsOfModule(module).find(s => s.name === 'default')
    const run = op && checker.getTypeOfSymbol(op).getProperty('run')
    const answered = run && checker.getTypeOfSymbol(run).getCallSignatures()[0]?.getReturnType()
    const outcome = answered && checker.getAwaitedType(answered)
    const values = (outcome?.isUnion() ? outcome.types : outcome ? [outcome] : []).flatMap(t => {
      const okay = t.getProperty('ok')
      const value = t.getProperty('value')
      return okay && value && checker.typeToString(checker.getTypeOfSymbol(okay)) === 'true' ? [checker.getTypeOfSymbol(value)] : []
    })
    if (values.length !== 1) throw new Error(`${name}: what it answers cannot be read off its run`)
    return [name, expand(checker, values[0], [])]
  }))
}
