/**
 * A business plugin's 業務の関数 (`compute` in `plugin.yaml`, contract 2; owner 12/19–21, ticket 「業務のプログラムを
 * サーバーで動かす」): a fixed rule that turns values into an answer, the same wherever it is called — the plugin's
 * screen, the consultation AI, an outside AI — through the operations door's `compute` kind (`compute.run`).
 *
 * ```yaml
 * compute:
 *   discount_approval:                          # a table: no program, read the same by the kit and the server
 *     label: 値引きの承認の要否
 *     input:
 *       discount_rate: { kind: number, label: 値引き率（%） }
 *     output:
 *       needs_approval: { kind: boolean }
 *       approver: { kind: text }
 *     table:
 *       rows:                                   # the first row whose every condition holds answers
 *         - when: { discount_rate: { gt: 15 } }
 *           then: { needs_approval: true, approver: 部長 }
 *       otherwise: { needs_approval: false, approver: "" }
 *   mentor_candidates:                          # a pure function, for what a table cannot say
 *     label: メンターの候補
 *     input:
 *       skill: { kind: text }
 *     reads: [mentor_resource]                  # records of these types the caller reads now, as handed to them
 *     output:
 *       candidates: { kind: list, of: { mentor: record, score: number, reason: text } }
 *     function: functions/mentor-candidates.js
 * ```
 *
 * - **A table first** (owner rule §8-1 still holds: no expressions, loops or templating — a row is a list of
 *   comparisons of one input with one written value, all of which must hold, and the first such row answers;
 *   `otherwise` answers when none does, so every input has an answer).
 * - **A function** (`functions/<name>.js`) for what a table cannot say: a plain script defining
 *   `function compute(input, rows) { … }` that returns the answer. Pure: no other file, no network, no clock, no
 *   random (a date it needs comes in `input`). The kit and the demo run it to show the answer; the server runs the
 *   same file again in its sandbox when the answer is confirmed. The words checked here (`functionSourceProblems`)
 *   tell the author early; the sandbox, not this check, is what holds.
 * - **What it reads**: only the caller's values (`input`, each of a declared kind) and, for a function, the records of
 *   `reads` that the caller reads now, with only the fields handed to their entrance (door rule 1). A function never
 *   calls the door itself: a person or an AI chains calls, a program does not.
 * - The answer has exactly the declared `output` (checked on every run, `computeAnswerProblem`); a `record` in a list
 *   is the id of one of the records it was given.
 *
 * The one copy of these rules, for the server's door, the kit's checker, fake bridge and demo alike.
 */
import { isCalendarDate } from './business-days'
import { isStr, unknownKeys } from './plugin-declaration-rules'
import { ONTOLOGY_NAME_RE } from './record-types'
import { isYamlMap, type YamlValue } from './yaml-lite'

/** The kinds of a value going in or coming out (a date is `YYYY-MM-DD`). */
export const COMPUTE_VALUE_KINDS = ['number', 'text', 'boolean', 'date'] as const
export type ComputeValueKind = typeof COMPUTE_VALUE_KINDS[number]
/** An output may also be a list (a function's only) of items with named values; `record` is a record id it was given. */
export const COMPUTE_ITEM_KINDS = [...COMPUTE_VALUE_KINDS, 'record'] as const
export type ComputeItemKind = typeof COMPUTE_ITEM_KINDS[number]
/** How a table compares an input with the value written. */
export const COMPUTE_COMPARISONS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in'] as const
export type ComputeComparison = typeof COMPUTE_COMPARISONS[number]

export type ComputeScalar = number | string | boolean | null
export type ComputeInput = Record<string, ComputeScalar>
export interface ComputeRow { id: string; title: string; state: string | null; fields: Record<string, unknown> }
export type ComputeRows = Record<string, ComputeRow[]>

export interface ComputeInputSpec { kind: ComputeValueKind; label: string | null }
export type ComputeOutputSpec = { kind: ComputeValueKind } | { kind: 'list'; of: Record<string, ComputeItemKind> }
export interface ComputeCondition { input: string; op: ComputeComparison; value: ComputeScalar | ComputeScalar[] }
export interface ComputeTableRow { when: ComputeCondition[]; then: Record<string, ComputeScalar> }
export type ComputeRule =
  | { kind: 'table'; rows: ComputeTableRow[]; otherwise: Record<string, ComputeScalar> }
  | { kind: 'function'; file: string }
export interface PluginCompute {
  label: string
  input: Record<string, ComputeInputSpec>
  /** The types whose readable records a function is given (none for a table). */
  reads: string[]
  output: Record<string, ComputeOutputSpec>
  rule: ComputeRule
}

/** How much one 業務の関数 may hold and take (the server's sandbox enforces the run-time ones again). */
export const COMPUTE_LIMITS = {
  computes: 30,
  inputs: 30,
  outputs: 30,
  tableRows: 200,
  inList: 100,
  reads: 3,
  /** A function file's size (UTF-8 bytes). */
  functionBytes: 64 * 1024,
  /** One text going in. */
  textChars: 2000,
  /** An answer, as JSON (UTF-8 bytes): small enough to ride back on a confirmation within the bridge's 64,000 characters. */
  answerBytes: 32 * 1024,
  /** Items in a list of the answer. */
  listItems: 500,
  /** Records of one `reads` type given to a function (more: the call is refused, never a part). */
  rowsPerType: 1000,
  /** A function's run, in milliseconds (the sandbox stops it). */
  runMs: 1000,
} as const

/** `functions/<file>.js`: one level, plain names. */
export const FUNCTION_FILE_RE = /^functions\/[a-z0-9][a-z0-9_-]{0,63}\.js$/

const own = <T>(o: Readonly<Record<string, T>>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)
const isScalar = (v: unknown): v is ComputeScalar => v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))

/** Whether `v` is a value of `kind` (null: empty, any kind). */
export function isComputeValue(kind: ComputeValueKind, v: unknown): boolean {
  if (v === null) return true
  switch (kind) {
    case 'number': return typeof v === 'number' && Number.isFinite(v)
    case 'text': return typeof v === 'string' && v.length <= COMPUTE_LIMITS.textChars
    case 'boolean': return typeof v === 'boolean'
    case 'date': return isCalendarDate(v)
  }
}

const KIND_WORDS: Record<ComputeItemKind | 'list', string> = { number: '数', text: '文字', boolean: 'はい／いいえ（true / false）', date: '日付（2026-12-21 の形）', record: '記録の id', list: '並び' }

// ── reading the declaration ─────────────────────────────────────────────────────────────────────

function parseInputs(where: string, v: YamlValue | undefined, err: (m: string) => void): Record<string, ComputeInputSpec> {
  const out: Record<string, ComputeInputSpec> = {}
  if (v === undefined || v === null) return out
  if (!isYamlMap(v)) { err(`${where}の input は「名前: { kind: ${COMPUTE_VALUE_KINDS.join(' / ')} }」の形で書いてください`); return out }
  if (Object.keys(v).length > COMPUTE_LIMITS.inputs) err(`${where}の input は ${COMPUTE_LIMITS.inputs} 個までです`)
  for (const [name, spec] of Object.entries(v)) {
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`${where}の input の名前「${name}」は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(spec)) { err(`${where}の input「${name}」は { kind: … } の形で書いてください`); continue }
    unknownKeys(`${where}の input「${name}」: `, spec, ['kind', 'label'], err, { default: '決まった値は表に書きます。input は呼ぶ人が渡す値だけです' })
    if (typeof spec.kind !== 'string' || !(COMPUTE_VALUE_KINDS as readonly string[]).includes(spec.kind)) {
      err(`${where}の input「${name}」の kind は ${COMPUTE_VALUE_KINDS.join(' / ')} のどれかです`)
      continue
    }
    if (spec.label !== undefined && !isStr(spec.label)) err(`${where}の input「${name}」の label は文字で書いてください`)
    out[name] = { kind: spec.kind as ComputeValueKind, label: isStr(spec.label) ? spec.label : null }
  }
  return out
}

function parseOutputs(where: string, v: YamlValue | undefined, err: (m: string) => void): Record<string, ComputeOutputSpec> {
  const out: Record<string, ComputeOutputSpec> = {}
  if (!isYamlMap(v) || Object.keys(v).length === 0) { err(`${where}の output（答えの名前と種類）を書いてください。例: { needs_approval: { kind: boolean } }`); return out }
  if (Object.keys(v).length > COMPUTE_LIMITS.outputs) err(`${where}の output は ${COMPUTE_LIMITS.outputs} 個までです`)
  for (const [name, spec] of Object.entries(v)) {
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`${where}の output の名前「${name}」は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(spec)) { err(`${where}の output「${name}」は { kind: … } の形で書いてください`); continue }
    unknownKeys(`${where}の output「${name}」: `, spec, ['kind', 'of', 'label'], err)
    if (spec.kind === 'list') {
      if (!isYamlMap(spec.of) || Object.keys(spec.of).length === 0) { err(`${where}の output「${name}」は並びです。of に1つ分の中身（名前: 種類）を書いてください。例: { mentor: record, score: number }`); continue }
      const of: Record<string, ComputeItemKind> = {}
      for (const [k, kind] of Object.entries(spec.of)) {
        if (!ONTOLOGY_NAME_RE.test(k)) err(`${where}の output「${name}」の of の名前「${k}」は英小文字・数字・_ で書いてください`)
        else if (typeof kind !== 'string' || !(COMPUTE_ITEM_KINDS as readonly string[]).includes(kind)) err(`${where}の output「${name}」の of の「${k}」は ${COMPUTE_ITEM_KINDS.join(' / ')} のどれかです`)
        else of[k] = kind as ComputeItemKind
      }
      out[name] = { kind: 'list', of }
      continue
    }
    if (typeof spec.kind !== 'string' || !(COMPUTE_VALUE_KINDS as readonly string[]).includes(spec.kind)) {
      err(`${where}の output「${name}」の kind は ${[...COMPUTE_VALUE_KINDS, 'list'].join(' / ')} のどれかです`)
      continue
    }
    if (spec.of !== undefined) err(`${where}の output「${name}」: of は kind: list の時だけ書けます`)
    out[name] = { kind: spec.kind as ComputeValueKind }
  }
  return out
}

function parseCondition(where: string, input: string, v: YamlValue, err: (m: string) => void): ComputeCondition[] {
  if (!isYamlMap(v)) {
    if (isScalar(v)) return [{ input, op: 'eq', value: v }]
    err(`${where}の「${input}」は値か { gt: 15 } のような比べ方で書いてください`)
    return []
  }
  const ops = Object.keys(v)
  // Several comparisons of one input all hold (a range: { gt: 10, lte: 15 }).
  if (ops.length === 0 || !ops.every(o => (COMPUTE_COMPARISONS as readonly string[]).includes(o))) {
    err(`${where}の「${input}」の比べ方は ${COMPUTE_COMPARISONS.join(' / ')} です（範囲なら { gt: 10, lte: 15 } のように並べます）`)
    return []
  }
  const out: ComputeCondition[] = []
  for (const op of ops as ComputeComparison[]) {
    const value = v[op]
    if (op === 'in') {
      if (!Array.isArray(value) || value.length === 0 || value.length > COMPUTE_LIMITS.inList || !value.every(isScalar)) err(`${where}の「${input}」の in は値の並び（1〜${COMPUTE_LIMITS.inList} 個）です`)
      else out.push({ input, op, value: value as ComputeScalar[] })
    } else if (!isScalar(value)) err(`${where}の「${input}」の ${op} は1つの値です`)
    else out.push({ input, op, value })
  }
  return out
}

function parseThen(where: string, v: YamlValue | undefined, err: (m: string) => void): Record<string, ComputeScalar> | null {
  if (!isYamlMap(v)) { err(`${where}は「答えの名前: 値」の形で書いてください`); return null }
  const out: Record<string, ComputeScalar> = {}
  for (const [k, x] of Object.entries(v)) {
    if (!isScalar(x)) { err(`${where}の「${k}」は1つの値です（表の答えに並びは書けません。並びの答えは関数で）`); continue }
    out[k] = x
  }
  return out
}

function parseTable(where: string, v: YamlValue, err: (m: string) => void): ComputeRule | null {
  if (!isYamlMap(v)) { err(`${where}の table は { rows: [...], otherwise: {...} } の形で書いてください`); return null }
  unknownKeys(`${where}の table: `, v, ['rows', 'otherwise'], err, { default: '当たる行が無い時の答えは otherwise に書きます', else: '当たる行が無い時の答えは otherwise に書きます' })
  const rows: ComputeTableRow[] = []
  if (!Array.isArray(v.rows)) err(`${where}の table の rows（上から順に確かめる行の並び）を書いてください`)
  else {
    if (v.rows.length > COMPUTE_LIMITS.tableRows) err(`${where}の table の rows は ${COMPUTE_LIMITS.tableRows} 行までです`)
    v.rows.forEach((r, i) => {
      const at = `${where}の table の ${i + 1} 行目`
      if (!isYamlMap(r)) { err(`${at}は { when: {...}, then: {...} } の形で書いてください`); return }
      unknownKeys(`${at}: `, r, ['when', 'then', 'note'], err)
      if (!isYamlMap(r.when) || Object.keys(r.when).length === 0) { err(`${at}の when（当てはまる条件）を書いてください。どれにも当たらない時の答えは otherwise に書きます`); return }
      const when: ComputeCondition[] = []
      for (const [input, c] of Object.entries(r.when)) {
        when.push(...parseCondition(`${at}の when `, input, c, err))
      }
      const then = parseThen(`${at}の then`, r.then, err)
      if (then) rows.push({ when, then })
    })
  }
  const otherwise = parseThen(`${where}の table の otherwise（どの行にも当たらない時の答え）`, v.otherwise, err)
  return otherwise ? { kind: 'table', rows, otherwise } : null
}

/** Parse `compute` (contract 2, business plugin). The types `reads` names and the function files are checked with the package. */
export function parseCompute(v: YamlValue | undefined, err: (m: string) => void): Record<string, PluginCompute> | undefined {
  if (v === undefined) return undefined
  if (!isYamlMap(v)) { err('compute は「関数の名前: { label, input, output, table か function }」の形で書いてください'); return undefined }
  if (Object.keys(v).length > COMPUTE_LIMITS.computes) err(`compute は ${COMPUTE_LIMITS.computes} 個までです`)
  const out: Record<string, PluginCompute> = {}
  for (const [name, c] of Object.entries(v)) {
    const where = `業務の関数「${name}」`
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`業務の関数の名前「${name}」は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(c)) { err(`${where}は { label, input, output, table か function } の形で書いてください`); continue }
    unknownKeys(`${where}: `, c, ['label', 'description', 'input', 'output', 'reads', 'table', 'function'], err, {
      fetch: '業務の関数は外とつながりません。外の値が要るなら、呼ぶ人が読んで input で渡します',
      calls: '業務の関数は他の操作を呼びません。続けて呼ぶのは人か AI です',
      settings: '会社ごとの設定はまだ読めません。しきい値は表に書いてください',
    })
    if (!isStr(c.label)) err(`${where}の label（画面に出す名前）を書いてください`)
    const input = parseInputs(where, c.input, err)
    const output = parseOutputs(where, c.output, err)
    let reads: string[] = []
    if (c.reads !== undefined) {
      if (!Array.isArray(c.reads) || !c.reads.every(t => typeof t === 'string' && ONTOLOGY_NAME_RE.test(t)) || c.reads.length > COMPUTE_LIMITS.reads) {
        err(`${where}の reads は型の名前の並び（${COMPUTE_LIMITS.reads} 個まで）です`)
      } else if (new Set(c.reads).size !== c.reads.length) err(`${where}の reads に同じ型が2回書かれています`)
      else reads = c.reads as string[]
    }
    let rule: ComputeRule | null = null
    if ((c.table === undefined) === (c.function === undefined)) err(`${where}には table（表）か function（関数のファイル）のどちらか1つを書いてください`)
    else if (c.table !== undefined) {
      if (reads.length > 0) err(`${where}: 表は記録を読みません（reads は関数だけに書けます）。表は input の値だけで答えます`)
      rule = parseTable(where, c.table, err)
    } else if (typeof c.function !== 'string' || !FUNCTION_FILE_RE.test(c.function)) {
      err(`${where}の function は functions/<名前>.js です（英小文字・数字・_ -）`)
    } else rule = { kind: 'function', file: c.function }
    if (rule) out[name] = { label: isStr(c.label) ? c.label : name, input, reads, output, rule }
  }
  return out
}

// ── checks with the package ─────────────────────────────────────────────────────────────────────

/**
 * What a table writes that does not fit: a condition on an input that is not declared or does not compare that way,
 * an answer that is not exactly the declared output; for a function, an output it cannot give in a table form.
 */
function tableProblems(where: string, c: PluginCompute, rule: Extract<ComputeRule, { kind: 'table' }>): string[] {
  const errors: string[] = []
  const lists = Object.entries(c.output).filter(([, o]) => o.kind === 'list').map(([n]) => n)
  if (lists.length > 0) errors.push(`${where}: 表の答えに並び（${lists.join('・')}）は出せません。並びを出すなら function にしてください`)
  const checkThen = (at: string, then: Record<string, ComputeScalar>) => {
    for (const [k, o] of Object.entries(c.output)) {
      if (o.kind === 'list') continue
      if (!Object.prototype.hasOwnProperty.call(then, k)) errors.push(`${at}に答え「${k}」がありません（どの行も output を全部書きます）`)
      else if (!isComputeValue(o.kind, then[k])) errors.push(`${at}の「${k}」は${KIND_WORDS[o.kind]}で書いてください`)
    }
    for (const k of Object.keys(then)) if (!own(c.output, k)) errors.push(`${at}の「${k}」は output にない答えです`)
    if (new TextEncoder().encode(JSON.stringify(then)).length > COMPUTE_LIMITS.answerBytes) errors.push(`${at}の答えが大きすぎます（${COMPUTE_LIMITS.answerBytes / 1024} KB まで）`)
  }
  rule.rows.forEach((r, i) => {
    const at = `${where}の table の ${i + 1} 行目`
    for (const cond of r.when) {
      const spec = own(c.input, cond.input)
      if (!spec) { errors.push(`${at}の when の「${cond.input}」は input にありません（input に書いた名前だけで比べます）`); continue }
      const values = Array.isArray(cond.value) ? cond.value : [cond.value]
      if (!values.every(x => x !== null && isComputeValue(spec.kind, x))) errors.push(`${at}の when の「${cond.input}」は${KIND_WORDS[spec.kind]}と比べます`)
      if ((spec.kind === 'boolean' || spec.kind === 'text') && ['gt', 'gte', 'lt', 'lte'].includes(cond.op)) errors.push(`${at}の when の「${cond.input}」: ${KIND_WORDS[spec.kind]}は大きい・小さいで比べられません（eq / ne / in を使います）`)
    }
    checkThen(`${at}の then `, r.then)
  })
  checkThen(`${where}の table の otherwise `, rule.otherwise)
  return errors
}

/**
 * Word-level checks of a function file (the sandbox enforces the same at run time; this tells the author first).
 * Strings and comments are left out before looking, so a reason text may say anything.
 */
export function functionSourceProblems(file: string, text: string): string[] {
  const errors: string[] = []
  if (new TextEncoder().encode(text).length > COMPUTE_LIMITS.functionBytes) errors.push(`${file}: 関数のファイルは ${COMPUTE_LIMITS.functionBytes / 1024} KB までです`)
  // One left-to-right pass, so a comment marker inside a string (or a quote inside a comment) is read as what it is.
  const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g,
    m => (m.startsWith('/') ? ' ' : '""'))
  if (!/(^|\n)\s*function\s+compute\s*\(/.test(code)) errors.push(`${file}: function compute(input, rows) { … } を書いてください（答えを return します）`)
  const words: Array<[RegExp, string]> = [
    [/(^|[^.\w$])(import|export)\b/, '他のファイルを読み込めません（import / export は使えません。1つのファイルに書きます）'],
    [/(^|[^.\w$])require\s*\(/, '他のファイルを読み込めません（require は使えません）'],
    [/(^|[^.\w$])(fetch|XMLHttpRequest|WebSocket|EventSource|navigator)\b/, '外とつながれません。外の値が要るなら、呼ぶ人が読んで input で渡します'],
    [/(^|[^.\w$])(Date|performance)\b/, '時刻は使えません。日付が要るなら input（kind: date）で受け取ります'],
    [/\bMath\s*\.\s*random\b/, '乱数は使えません。同じ値からはいつも同じ答えを返します'],
    // (`proces[s]`: the word itself is a Node global shared/core never names, tests/unit/core-purity.test.ts.)
    [/(^|[^.\w$])(eval|Function|globalThis|window|self|proces[s]|global)\b/, '使えない言葉です（業務の関数は渡された値だけを使います）'],
    [/(^|[^.\w$])(setTimeout|setInterval|queueMicrotask|Promise|async|await)\b/, '待つ処理は使えません。すぐに答えを返します'],
  ]
  for (const [re, why] of words) {
    const m = re.exec(code)
    if (m) errors.push(`${file}: 「${m[2] ?? m[0].replace(/[^\w.]/g, '')}」: ${why}`)
  }
  return errors
}

/**
 * The `compute` checks that need the package: a function's file is in `functions/` and `functions/` holds exactly the
 * files named; `reads` names the plugin's own types, handed to its screens when it narrows them; a table fits its
 * input and output.
 */
export function computeProblems(
  compute: Readonly<Record<string, PluginCompute>> | undefined,
  bridge: number | null,
  types: readonly string[],
  bridgeTypes: ReadonlySet<string> | null,
  functionFiles: Readonly<Record<string, string>>,
): string[] {
  const errors: string[] = []
  const named = new Set<string>()
  // Only an app that speaks bridge 3 reads `compute` and `functions/` (an older one leaves the whole package out): a
  // package that has them says so, and so is shown only by such apps.
  if (compute !== undefined && (bridge === null || bridge < 3)) errors.push('業務の関数（compute）を使う包みは、ui の bridge を 3 にしてください（読めない古いアプリには出さないためです）')
  for (const [name, c] of Object.entries(compute ?? {})) {
    const where = `業務の関数「${name}」`
    for (const t of c.reads) {
      if (!types.includes(t)) errors.push(`${where}の reads「${t}」は、このプラグインの types にありません（読めるのは自分の型だけです）`)
      else if (bridgeTypes !== null && !bridgeTypes.has(t)) errors.push(`${where}の reads「${t}」は、画面に渡していない型です（hands の bridge に足してください）`)
    }
    if (c.rule.kind === 'table') errors.push(...tableProblems(where, c, c.rule))
    else {
      named.add(c.rule.file)
      const text = own(functionFiles, c.rule.file)
      if (text === undefined) errors.push(`${where}の function「${c.rule.file}」がありません`)
      else errors.push(...functionSourceProblems(c.rule.file, text))
    }
  }
  for (const f of Object.keys(functionFiles)) {
    if (!FUNCTION_FILE_RE.test(f)) errors.push(`${f}: functions/ に置けるのは <名前>.js だけです`)
    else if (!named.has(f)) errors.push(`${f}: compute のどの関数からも使われていません（使わないなら消してください）`)
  }
  return errors
}

// ── running ─────────────────────────────────────────────────────────────────────────────────────

/**
 * What is wrong with the caller's values for `c` (null: fine). Every declared input may be given (absent = empty);
 * none other may.
 */
export function computeInputProblem(c: Pick<PluginCompute, 'input'>, input: unknown): string | null {
  if (input === undefined) return null
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return 'input は「名前: 値」の形で渡してください'
  for (const [k, v] of Object.entries(input)) {
    const spec = own(c.input, k)
    if (!spec) return `「${k}」はこの関数の input にありません`
    if (!isComputeValue(spec.kind, v)) return `「${k}」は${KIND_WORDS[spec.kind]}で渡してください`
  }
  return null
}

/** The caller's values with every declared input present (absent = null), in the declaration's order. */
export function computeInputOf(c: Pick<PluginCompute, 'input'>, input: Record<string, unknown> | undefined): ComputeInput {
  return Object.fromEntries(Object.keys(c.input).map(k => {
    const v = input !== undefined ? own(input, k) : undefined
    return [k, v === undefined ? null : (v as ComputeScalar)]
  }))
}

function holds(cond: ComputeCondition, v: ComputeScalar): boolean {
  // An empty input matches no comparison (not even `ne`): a row for 「空なら」 is the table's otherwise.
  if (v === null) return false
  const w = cond.value
  switch (cond.op) {
    case 'eq': return v === w
    case 'ne': return v !== w
    case 'in': return Array.isArray(w) && w.includes(v)
    default: {
      if (Array.isArray(w) || w === null || typeof w !== typeof v || typeof v === 'boolean') return false
      const a = v as number | string
      const b = w as number | string
      return cond.op === 'gt' ? a > b : cond.op === 'gte' ? a >= b : cond.op === 'lt' ? a < b : a <= b
    }
  }
}

/** A table's answer: the first row whose every condition holds, else `otherwise` (a copy: the caller may keep it). */
export function runTable(rule: Extract<ComputeRule, { kind: 'table' }>, input: ComputeInput): Record<string, ComputeScalar> {
  const row = rule.rows.find(r => r.when.every(cond => holds(cond, own(input, cond.input) ?? null)))
  return { ...(row ? row.then : rule.otherwise) }
}

/**
 * What is wrong with an answer (null: fine): exactly the declared output, each of its kind; a list's items exactly the
 * declared values, a `record` one of the records given (`rowIds`); no bigger than the limit.
 */
export function computeAnswerProblem(c: Pick<PluginCompute, 'output'>, answer: unknown, rowIds: ReadonlySet<string>): string | null {
  if (answer === null || typeof answer !== 'object' || Array.isArray(answer)) return '答えは「名前: 値」の形で返してください'
  let size: number
  try { size = new TextEncoder().encode(JSON.stringify(answer)).length } catch { return '答えに使えない値があります' }
  if (size > COMPUTE_LIMITS.answerBytes) return `答えが大きすぎます（${COMPUTE_LIMITS.answerBytes / 1024} KB まで）`
  const a = answer as Record<string, unknown>
  for (const k of Object.keys(a)) if (!own(c.output, k)) return `答えの「${k}」は output にありません`
  for (const [k, o] of Object.entries(c.output)) {
    if (!Object.prototype.hasOwnProperty.call(a, k)) return `答えに「${k}」がありません`
    const v = a[k]
    if (o.kind !== 'list') { if (!isComputeValue(o.kind, v)) return `答えの「${k}」は${KIND_WORDS[o.kind]}です`; continue }
    if (!Array.isArray(v)) return `答えの「${k}」は並びです`
    if (v.length > COMPUTE_LIMITS.listItems) return `答えの「${k}」は ${COMPUTE_LIMITS.listItems} 個までです`
    for (const [i, item] of v.entries()) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) return `答えの「${k}」の ${i + 1} 個目は「名前: 値」の形です`
      const it = item as Record<string, unknown>
      for (const ik of Object.keys(it)) if (!own(o.of, ik)) return `答えの「${k}」の ${i + 1} 個目の「${ik}」は of にありません`
      for (const [ik, kind] of Object.entries(o.of)) {
        if (!Object.prototype.hasOwnProperty.call(it, ik)) return `答えの「${k}」の ${i + 1} 個目に「${ik}」がありません`
        const x = it[ik]
        if (kind === 'record' ? !(typeof x === 'string' && rowIds.has(x)) : !isComputeValue(kind, x)) {
          return kind === 'record' ? `答えの「${k}」の ${i + 1} 個目の「${ik}」は、渡された記録の id ではありません` : `答えの「${k}」の ${i + 1} 個目の「${ik}」は${KIND_WORDS[kind]}です`
        }
      }
    }
  }
  return null
}
