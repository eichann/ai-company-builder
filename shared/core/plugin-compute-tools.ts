/**
 * A business plugin's 業務の関数 as a tool of the member's AI: its name, its words, its call and how its answer reads.
 * One copy for the app (client/electron/records/tools.ts), the ceilings of a step's run (client/shared/ai-turn-steps/) and the kit's run-step.
 *
 * The answer is the company's rule applied by the server, so the AI is told to ask it rather than work it out. A function
 * that reads records may hand back text of theirs, which may come from outside: such text is marked as in a record
 * (`outsideValue`), its numbers, dates and record ids plain by the declared kind — and marked too when the server does not say it reads none.
 *
 * A value left out would still get an answer (a table's `otherwise`), so the AI passes every input, an unknown one as null,
 * and the answer names those. Where nobody is there the server does not answer at all (`COMPUTE_INPUT_EMPTY`, compute-tools.ts).
 */
import { INSTRUCTION_LIKE_WORDS } from './instruction-like'
import { OUTSIDE_VALUE_NOTE, outsideTextFlags, outsideValue } from './outside-text'
import { ONTOLOGY_NAME_RE } from './record-types'

/** `-` is in no operation's, action's or step's name: a computation's tool is never taken for one of them, nor they for it. */
const PREFIX = 'calc-'

/** The tool's name; null when it is longer than an agent takes (64): there is no such tool, and the kit's check says so first. */
export function computeToolName(pluginId: string, name: string): string | null {
  const tool = `${pluginId}__${PREFIX}${name}`
  return tool.length <= 64 ? tool : null
}

/** The 業務の関数 a tool name of `pluginId` asks; null: it is not one. */
export function computeOfTool(tool: string, pluginId: string): string | null {
  const start = `${pluginId}__${PREFIX}`
  const name = tool.startsWith(start) ? tool.slice(start.length) : ''
  return ONTOLOGY_NAME_RE.test(name) ? name : null
}

/** What the AI is told of a 業務の関数: its values going in and its answer (shared/types/plugins.ts `PluginAiCompute`). */
export interface AiCompute {
  label: string
  inputs: ReadonlyArray<{ name: string; label: string | null }>
  outputs: ReadonlyArray<{ name: string; kind: string; of?: Readonly<Record<string, string>>; label?: string }>
  /** Anything but false (the server did not say): its text is marked. */
  readsRecords: unknown
}

export function computeToolDescription(system: string, c: Pick<AiCompute, 'label' | 'outputs'>): string {
  return `${system}の計算「${c.label}」：会社の決まりで計算した答えを返す（何も書き換えない）。この答えが要る時は、暗算や推測をせず必ずこれを呼び、答えを変えずに使う。入れる値は全部渡す。分からない値は、推測で埋めずに null（空）と渡す。断られたら、断りの next のとおりにし、自分で計算し直さない。答え：${c.outputs.map(o => (o.label === undefined ? o.name : `${o.name}（${o.label}）`)).join('、')}。\n` +
    'Computes by the company\'s own rule (changes nothing). Always call it instead of working the answer out yourself, and use the answer as it is. Pass every input; one you do not know is null, never a guess. When refused, do what `next` says; never work it out yourself.'
}

/** What an input the AI must always pass says of itself: left out, a rule would answer as if it were known. */
export const computeInputNote = (i: { name: string; label: string | null }): string => `${i.label ?? i.name}（分からなければ null）`

/** The inputs that are empty in `input`, by the name a person knows them by. A declaration has no word for one that may be empty. */
export function emptyComputeInputs(inputs: AiCompute['inputs'], input: Readonly<Record<string, unknown>>): string[] {
  return inputs.filter(i => { const v = input[i.name]; return v === undefined || v === null || (typeof v === 'string' && v.trim() === '') }).map(i => i.label ?? i.name)
}

/** The server's door for it (routes/records-ai-ops.ts). Empty values go as they are (null). */
export function computeRequest(pluginId: string, name: string, input: Record<string, unknown>): { method: 'POST'; path: string; body: unknown } {
  return {
    method: 'POST', path: `/plugins/${encodeURIComponent(pluginId)}/ops/compute.run`,
    body: { name, input: Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) },
  }
}

const EMPTY_NOTE = '空のまま計算した値があります。足りない値をメンバーに聞いてください。この答えを、会社の決まりの答えとして言い切らないでください。'

/** The server's `{ answer }` to `input` as the AI reads it. */
export function computeAnswerForAi(served: unknown, c: Pick<AiCompute, 'inputs' | 'outputs' | 'readsRecords'>, input: Readonly<Record<string, unknown>>): unknown {
  const empty = emptyComputeInputs(c.inputs, input)
  const said = empty.length > 0 ? { emptyInputs: empty, emptyNote: EMPTY_NOTE } : {}
  if (c.readsRecords === false) return { ...said, ...(served as object) }
  const texts: string[] = []
  // By the declared kind, never by the look of a value: the server held a `date` and a `record` to what they are.
  const mark = (v: unknown, kind: string | undefined): unknown => {
    if (typeof v === 'string' && v !== '' && kind !== 'date' && kind !== 'record') { texts.push(v); return outsideValue(v) }
    if (Array.isArray(v)) return v.map(x => mark(x, undefined))
    return typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mark(x, undefined)])) : v
  }
  const answer = Object.fromEntries(Object.entries((served as { answer: Record<string, unknown> }).answer).map(([name, v]) => {
    const o = c.outputs.find(x => x.name === name)
    if (!Array.isArray(v) || !o?.of) return [name, mark(v, o?.kind)]
    const of = new Map(Object.entries(o.of))
    return [name, v.map(item => Object.fromEntries(Object.entries(item as object).map(([k, x]) => [k, mark(x, of.get(k))])))]
  }))
  if (texts.length === 0) return { ...said, answer }
  const flags = outsideTextFlags(texts.join('\n'))
  return { ...said, outsideNote: OUTSIDE_VALUE_NOTE, ...(flags.length > 0 ? { instructionLike: flags.map(l => INSTRUCTION_LIKE_WORDS[l] ?? l) } : {}), answer }
}

const NO_ANSWER = 'やり直さず、答えが出なかったと伝えてください。自分で計算し直さないでください。'
const A_LITTLE_LATER = '少し待ってから、同じ計算をもう一度呼んでください（やり直しは2回まで）。それでも断られたら、答えが出なかったと伝えてください。自分で計算し直さないでください。'
/** What to do about a refusal, by its code; any other: there is no answer. */
const NEXT: ReadonlyMap<string, string> = new Map([
  ['COMPUTE_BUSY', A_LITTLE_LATER],
  ['COMPUTE_CHANGED', A_LITTLE_LATER],
  ['COMPUTE_INPUT', '入れる値を直して、もう一度呼んでください。分からない値は、推測で埋めずに null で渡してください。'],
  ['COMPUTE_INPUT_EMPTY', '推測で埋めないでください。記録から値が分かれば、入れてもう一度呼んでください。分からなければ、何が足りないかを書き残し、この答えが要る所は進めないでください。'],
])

/** The same when the answer was on its way into a record (`computed`): nothing was written, and the AI never writes the answer itself instead. */
export function computeIntoRefusalForAi(code: string, message: string): { error: string; code: string; next: string } {
  const again = code === 'COMPUTE_CHANGED' || code === 'COMPUTE_BUSY'
  return {
    error: code === 'COMPUTE_CHANGED' ? '計算の答えが、前に計算した時と変わっていました。' : code === 'COMPUTE_FAILED' ? 'この計算は途中で止まり、答えが出ませんでした。' : message, code,
    next: `記録には何も残していません。${again ? '少し待ってからもう一度計算し、新しい番号で呼び直してください（やり直しは2回まで）。それでも断られたら、' : ''}答えを自分で書かずに、入れられなかったことをメンバーに伝えてください。`,
  }
}

/** A refusal as the AI reads it, with what to do `next`: what broke inside a function may quote what it read. */
export function computeRefusalForAi(code: string, message: string, readsRecords: unknown): { error: string; code: string; next: string; detail?: unknown } {
  const next = NEXT.get(code) ?? NO_ANSWER
  if (code === 'COMPUTE_FAILED') {
    return { error: 'この計算は途中で止まり、答えが出ませんでした。業務プラグインを作った人に伝えるよう、メンバーに言ってください。', code, next, detail: readsRecords === false ? message : outsideValue(message) }
  }
  if (code === 'PLUGIN_BRIDGE_REFUSED' || code === 'NOT_IN_STEP') return { error: 'この計算は、いまは使えません。', code, next }
  return { error: message, code, next }
}
