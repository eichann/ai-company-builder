/**
 * Running a 業務の関数 (plugin-compute-declaration.ts): a table here, a function through an injected engine — the one
 * copy of how a run goes for the server's door (the answer it confirms) and the kit (the answer it previews), so the
 * two can only differ by the engine, and they inject the same one (QuickJS in WebAssembly, pinned: the server's
 * adapters/compute-sandbox.ts and the kit's src/compute-engine.ts).
 *
 * The engine (`ComputeEngine`, the port) evaluates one script with no host function at all — no file, no network, no
 * timer, no module loader — under a time, memory and stack limit, and answers the script's last value as text. The
 * script is built here: the plugin's function file wrapped so its own names stay inside, the clock and random taken
 * away (an answer depends on its values only), the values given as JSON text and the answer handed back as JSON text.
 * What comes back is held to the declared output (`computeAnswerProblem`): a function cannot answer more, or name a
 * record it was not given.
 */
import {
  COMPUTE_LIMITS, computeAnswerProblem, computeInputOf, runTable,
  type ComputeInput, type ComputeRows, type PluginCompute,
} from './plugin-compute-declaration'

export interface ComputeEngineLimits { ms: number; memoryBytes: number; stackBytes: number }
export type ComputeEngineResult = { ok: true; text: string } | { ok: false; reason: 'timeout' | 'memory' | 'error'; message: string }
/** The port: one script, no host functions, these limits; the completion value as text (a string value as it is). */
export type ComputeEngine = (script: string, limits: ComputeEngineLimits) => Promise<ComputeEngineResult>

export const COMPUTE_ENGINE_LIMITS: ComputeEngineLimits = { ms: COMPUTE_LIMITS.runMs, memoryBytes: 32 * 1024 * 1024, stackBytes: 512 * 1024 }

/** The function file as one expression that is the file's `compute` (its other names stay inside). */
export function functionExpression(source: string): string {
  return `(function () {\n"use strict";\n${source}\n;return typeof compute === "function" ? compute : undefined\n})()`
}

/** The whole script an engine runs: no clock or random, the function, its values in and its answer out as JSON text. */
export function computeScript(source: string, input: ComputeInput, rows: ComputeRows): string {
  return [
    '"use strict";',
    // An answer depends on its values only: the clock and random are not there (the checker tells the author first).
    'delete globalThis.Date; delete Math.random; delete globalThis.WeakRef; delete globalThis.FinalizationRegistry;',
    `const __acbCompute = ${functionExpression(source)};`,
    'if (typeof __acbCompute !== "function") throw new Error("function compute がありません");',
    `JSON.stringify(__acbCompute(JSON.parse(${JSON.stringify(JSON.stringify(input))}), JSON.parse(${JSON.stringify(JSON.stringify(rows))})))`,
  ].join('\n')
}

export type ComputeRun = { ok: true; answer: Record<string, unknown> } | { ok: false; message: string }

const MESSAGE_MAX = 300
const failed = (message: string): ComputeRun => ({ ok: false, message: message.length > MESSAGE_MAX ? `${message.slice(0, MESSAGE_MAX)}…` : message })

/**
 * The answer of `c` on `input` and, for a function, `rows` (the records of its `reads` the caller reads now, as handed)
 * with the function file's text `source`, run by `engine`. A message (for the author, in Japanese) when it cannot.
 */
export async function runCompute(
  c: PluginCompute, input: Record<string, unknown> | undefined, rows: ComputeRows, source: string | null, engine: ComputeEngine | null,
): Promise<ComputeRun> {
  const values = computeInputOf(c, input)
  if (c.rule.kind === 'table') return { ok: true, answer: runTable(c.rule, values) }
  if (source === null || engine === null) return failed('関数のファイルを動かせません')
  const r = await engine(computeScript(source, values, rows), COMPUTE_ENGINE_LIMITS)
  if (!r.ok) {
    return failed(r.reason === 'timeout' ? `関数が ${COMPUTE_ENGINE_LIMITS.ms} ミリ秒で終わりませんでした（繰り返しが終わらないか、計算が多すぎます）`
      : r.reason === 'memory' ? '関数が使える大きさを超えました（並びや文字を作りすぎています）'
        : `関数の中でエラーになりました: ${r.message}`)
  }
  let answer: unknown
  try { answer = JSON.parse(r.text) } catch { return failed('関数の答えが「名前: 値」の形ではありません（return { … } で返します）') }
  const rowIds = new Set(Object.values(rows).flatMap(list => list.map(x => x.id)))
  const problem = computeAnswerProblem(c, answer, rowIds)
  return problem !== null ? failed(problem) : { ok: true, answer: answer as Record<string, unknown> }
}
