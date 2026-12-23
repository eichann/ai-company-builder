/**
 * The plugin's 業務の関数 in the demo's page: export.ts puts each function file in as a script of its own (allowed by its
 * hash) that leaves a maker in `__acbFunctions`; each is pure, so the page runs it itself, afresh every time, and the
 * answer is held to the declared output as the kit and the server hold it.
 */
import { computeAnswerProblem, computeInputOf } from '../contract'
import type { RunFunction } from '../fake-bridge'

const copy = (v: unknown): unknown => JSON.parse(JSON.stringify(v))

export const pageFunctions: RunFunction = async (c, input, rows) => {
  const make = c.rule.kind === 'function' ? (globalThis as { __acbFunctions?: Record<string, unknown> }).__acbFunctions?.[c.rule.file] : undefined
  if (typeof make !== 'function') return { ok: false, message: '関数のファイルを動かせません' }
  let answer: unknown
  try {
    const f = make()
    if (typeof f !== 'function') return { ok: false, message: '関数の中でエラーになりました: function compute がありません' }
    answer = copy(f(copy(computeInputOf(c, input)), copy(rows)))
  } catch (e) { return { ok: false, message: `関数の中でエラーになりました: ${e instanceof Error ? e.message : String(e)}` } }
  const problem = computeAnswerProblem(c, answer, new Set(Object.values(rows).flatMap(l => l.map(x => x.id))))
  return problem === null ? { ok: true, answer: answer as Record<string, unknown> } : { ok: false, message: problem }
}
