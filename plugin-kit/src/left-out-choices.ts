/**
 * An option or a state a newer version adds to a type, and a 業務の関数 that names the ones there were but not the new
 * one: the answer is then given without it, and nothing else says so (a new 確度 fell out of the month's 見込み while
 * the check, the cases and the screens all passed). Read from two versions' packages alone.
 *
 * - `certain`: a table with an input of the field's own name, where a row picked every earlier option, and the new one
 *   can only reach `otherwise` (「どの行にも当たらない時」, which no option reached before).
 * - `ask`: what a program or a looser table means by it cannot be read here. At most one line for each place.
 *
 * Only what was added is looked at: a rule that names some of a type's states and leaves the rest is ordinary.
 */
import { readdirSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { runTable, type PluginCompute, type PluginManifest, type TypeDefinition } from './contract'

export interface VersionTexts { manifest: PluginManifest; types: Record<string, TypeDefinition>; functions: Record<string, string> }
export interface LeftOut { certain: boolean; where: string; message: string }

/** A field with a fixed set of values, or a type's states (`field`: `state`, as a function reads them). */
interface Grown { type: string; field: string; what: string; before: string[]; added: string[]; shown: (v: string) => string }
interface ValueSet { type: string; field: string; values: string[] }

const valueSets = (types: Record<string, TypeDefinition>): ValueSet[] => Object.entries(types).flatMap(([type, t]) => [
  ...Object.entries(t.fields).flatMap(([field, d]) => (d.kind === 'choice' && d.options ? [{ type, field, values: d.options }] : [])),
  { type, field: 'state', values: t.states },
])

function grown(before: Record<string, TypeDefinition>, after: Record<string, TypeDefinition>): Grown[] {
  const now = valueSets(after)
  return valueSets(before).flatMap(b => {
    const a = now.find(x => x.type === b.type && x.field === b.field)
    const added = a?.values.filter(v => !b.values.includes(v)) ?? []
    if (b.values.length === 0 || added.length === 0) return []
    const t = after[b.type]
    const d = b.field === 'state' ? undefined : t.fields[b.field]
    const labels = d ? d.optionLabels : t.stateLabels
    return [{
      type: b.type, field: b.field, before: b.values, added,
      what: d ? `型「${b.type}」の「${d.label}」（${b.field}）の選択肢` : `型「${b.type}」の状態`,
      shown: v => (labels?.[v] ? `「${labels[v]}」（${v}）` : `「${v}」`),
    }]
  })
}
const listed = (g: Grown, values: string[]) => `${g.what} ${values.map(g.shown).join('・')}`

type Table = Extract<PluginCompute['rule'], { kind: 'table' }>
/**
 * Whether a row of the table picks `value` of `input` by its conditions on that input (the core's own comparing).
 * `alone`: only by a row with no condition on another input, so that the value never reaches `otherwise`.
 */
const picked = (rule: Table, input: string, value: string, alone = false): boolean => rule.rows.some(r => {
  const when = r.when.filter(c => c.input === input)
  if (alone && when.length !== r.when.length) return false
  return when.length > 0 && runTable({ kind: 'table', rows: [{ when, then: { hit: true } }], otherwise: { hit: false } }, { [input]: value }).hit === true
})

function inTable(name: string, c: PluginCompute, rule: Table, changes: Grown[], now: ValueSet[]): LeftOut[] {
  return Object.entries(c.input).filter(([, spec]) => spec.kind === 'text').flatMap(([input]) => {
    const written = rule.rows.flatMap(r => r.when.filter(w => w.input === input).flatMap(w => (Array.isArray(w.value) ? w.value : [w.value])))
    if (written.length === 0) return []
    // The input is the caller's: its name, and that all it is compared with are this field's values, say which field it is.
    const own = changes.filter(g => g.field === input && written.every(v => [...g.before, ...g.added].includes(String(v))))
    return own.flatMap(g => {
      const missed = g.added.filter(v => !picked(rule, input, v))
      if (missed.length === 0) return []
      // Another type's field of the same name and values may be the one meant, grown or not.
      const others = now.some(x => x.field === input && x.type !== g.type && written.every(v => x.values.includes(String(v))))
      const everyRow = rule.rows.every(r => r.when.some(w => w.input === input))
      const certain = !others && everyRow && g.before.length > 1 && g.before.every(v => picked(rule, input, v, true))
      const where = `plugin.yaml: compute.${name}`
      return [{ certain, where, message: certain
        ? `表「${c.label}」に、新しく足した${listed(g, missed)} の行がありません。前からの選択肢には全部行があるので、これだけが「どれにも当たらない時」（otherwise）の答えになります。行を足してください`
        : `確かめてください: 表「${c.label}」に、新しく足した${listed(g, missed)} を名指しした行がありません。今の答えのままでよいか、見てください` }]
    })
  })
}

/**
 * The words a program names values by (comments are not read): its quoted texts and the keys of its tables
 * (`{ p10: 10 }`). A member (`PERCENT.p90 = 90`) counts for the new value only: `map.set(…)` is not the state `set`.
 */
function wordsOf(source: string): { names: (value: string) => boolean; mayName: (value: string) => boolean; reads: (field: string) => boolean } {
  const quoted = new Set<string>()
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, m => {
    if (!m.startsWith('/')) quoted.add(m.slice(1, -1))
    return m.startsWith('/') ? ' ' : '""'
  })
  const keys = new Set([...code.matchAll(/[{,]\s*([A-Za-z_]\w*)\s*:/g)].map(m => m[1]))
  const members = new Set([...code.matchAll(/\.\s*([A-Za-z_]\w*)/g)].map(m => m[1]))
  const names = (v: string) => quoted.has(v) || keys.has(v)
  return {
    names,
    mayName: v => names(v) || members.has(v),
    reads: f => quoted.has(f) || new RegExp(`\\b${f}\\b`).test(code),
  }
}

function inFunction(file: string, source: string, uses: PluginCompute[], changes: Grown[]): LeftOut[] {
  const { names, mayName, reads } = wordsOf(source)
  const given = (g: Grown) => uses.some(c => c.reads.includes(g.type) || Object.prototype.hasOwnProperty.call(c.input, g.field))
  const missed = changes.filter(g => given(g) && reads(g.field) && g.before.some(names))
    .map(g => ({ g, left: g.added.filter(v => !mayName(v)) })).filter(x => x.left.length > 0)
  if (missed.length === 0) return []
  return [{ certain: false, where: file, message: `確かめてください: 前からの選択肢や状態の名前は出てきますが、新しく足した ${missed.map(({ g, left }) => listed(g, left)).join('、')} は出てきません。計算から抜けていないか、見本の記録を1件その値にして確かめてください` }]
}

export function leftOutChoices(before: Pick<VersionTexts, 'types'>, after: VersionTexts): LeftOut[] {
  const changes = grown(before.types, after.types)
  const computes = Object.entries(after.manifest.compute ?? {})
  if (changes.length === 0) return []
  const now = valueSets(after.types)
  const files = new Set(computes.flatMap(([, c]) => (c.rule.kind === 'function' ? [c.rule.file] : [])))
  return [
    ...computes.flatMap(([name, c]) => (c.rule.kind === 'table' ? inTable(name, c, c.rule, changes, now) : [])),
    ...[...files].flatMap(file => inFunction(file, after.functions[file] ?? '', computes.map(([, c]) => c).filter(c => c.rule.kind === 'function' && c.rule.file === file), changes)),
  ]
}

const FOLDER_RE = /^([a-z][a-z0-9-]*)@(\d+)\.(\d+)\.(\d+)$/
/** The version just before `dir` among the folders beside it (a plugin repository keeps its versions side by side); null when there is none. */
export function versionBefore(dir: string): string | null {
  const at = resolve(dir)
  const own = FOLDER_RE.exec(basename(at))
  if (!own) return null
  const order = (a: RegExpExecArray, b: RegExpExecArray) => [2, 3, 4].map(i => Number(a[i]) - Number(b[i])).find(d => d !== 0) ?? 0
  const earlier = readdirSync(dirname(at), { withFileTypes: true }).filter(e => e.isDirectory())
    .flatMap(e => { const m = FOLDER_RE.exec(e.name); return m && m[1] === own[1] && order(m, own) < 0 ? [m] : [] }).sort(order)
  return earlier.length > 0 ? join(dirname(at), earlier[earlier.length - 1][0]) : null
}
