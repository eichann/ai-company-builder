/**
 * A business plugin's 業務の関数 as a tool of the member's AI: its name, its words, its call and how its answer reads.
 * One copy for the app (electron/records/tools.ts), the ceilings of a step's run (ai-turn-steps/) and the kit's run-step.
 *
 * The answer is the company's rule applied by the server, so the AI is told to ask it rather than work it out. A function
 * that reads records may hand back text of theirs, which may come from outside: such text is marked as in a record
 * (`outsideValue`), its numbers, dates and record ids plain — and marked too when the server does not say it reads none.
 */
import type { PluginAiCompute } from '../../shared/types/plugins'
import { INSTRUCTION_LIKE_WORDS } from '../../shared/core/instruction-like'
import { OUTSIDE_VALUE_NOTE, outsideTextFlags, outsideValue } from '../../shared/core/outside-text'
import { ONTOLOGY_NAME_RE } from '../../shared/core/record-types'
import { RECORD_ID_RE } from '../../shared/core/records'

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

export function computeToolDescription(system: string, c: Pick<PluginAiCompute, 'label' | 'outputs'>): string {
  return `${system}の計算「${c.label}」：会社の決まりで計算した答えを返す（何も書き換えない）。この答えが要る時は、暗算や推測をせず必ずこれを呼び、答えを変えずに使う。断られたら、自分で計算し直さず、答えが出なかったと伝える。答え：${c.outputs.map(o => o.name).join('、')}。\n` +
    'Computes by the company\'s own rule (changes nothing). Always call it instead of working the answer out yourself, use the answer as it is, and when refused say there is no answer.'
}

/** The server's door for it (routes/records-ai-ops.ts). Values left out are empty. */
export function computeRequest(pluginId: string, name: string, input: Record<string, unknown>): { method: 'POST'; path: string; body: unknown } {
  return {
    method: 'POST', path: `/plugins/${encodeURIComponent(pluginId)}/ops/compute.run`,
    body: { name, input: Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) },
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** The server's `{ answer }` as the AI reads it. */
export function computeAnswerForAi(served: unknown, readsRecords: unknown): unknown {
  if (readsRecords === false) return served
  const texts: string[] = []
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string' && v !== '' && !DATE_RE.test(v) && !RECORD_ID_RE.test(v)) { texts.push(v); return outsideValue(v) }
    if (Array.isArray(v)) return v.map(walk)
    return typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v
  }
  const marked = walk(served)
  if (texts.length === 0) return marked
  const flags = outsideTextFlags(texts.join('\n'))
  return {
    outsideNote: OUTSIDE_VALUE_NOTE,
    ...(flags.length > 0 ? { instructionLike: flags.map(l => INSTRUCTION_LIKE_WORDS[l] ?? l) } : {}),
    ...(marked as object),
  }
}

/** A refusal as the AI reads it: what broke inside a function may quote what it read. */
export function computeRefusalForAi(code: string, message: string, readsRecords: unknown): { error: string; code: string; detail?: unknown } {
  if (code === 'COMPUTE_FAILED') {
    return { error: 'この計算は途中で止まり、答えが出ませんでした。業務プラグインを作った人に伝えるよう、メンバーに言ってください。', code, detail: readsRecords === false ? message : outsideValue(message) }
  }
  if (code === 'PLUGIN_BRIDGE_REFUSED' || code === 'NOT_IN_STEP') return { error: 'この計算は、いまは使えません。', code }
  return { error: message, code }
}
