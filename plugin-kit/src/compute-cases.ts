/**
 * `acb-kit compute`: the acceptance cases' 業務の関数 steps (`compute: 名前`) run as function tests — no server, the
 * sample company in memory, each step as its person's screen asks it through the fake bridge (the same gate, the
 * same rows, the same QuickJS engine the server confirms with). The same steps run against the real server in
 * `acb-kit test`.
 */
import { canonicalJson } from './contract'
import { packageFunctions } from './compute-engine'
import { createFakeBridge } from './fake-bridge'
import type { Loaded } from './load'
import type { AcceptanceCase } from './real/cases'

const STATUS: Record<string, number> = { forbidden: 403, 'bad-request': 400, conflict: 409, 'not-found': 404, unavailable: 503 }
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

export interface ComputeStepResult { case: string; step: number; pass: boolean; problems: string[] }

/** Every compute step of `cases`, in order; a step with no `expect` must answer (200). */
export async function runComputeSteps(loaded: Loaded, cases: readonly AcceptanceCase[]): Promise<ComputeStepResult[]> {
  const bridge = createFakeBridge(loaded.world, { runFunction: packageFunctions(loaded.check.pkg.functions) })
  const out: ComputeStepResult[] = []
  for (const c of cases) {
    for (const [n, s] of c.steps.entries()) {
      if (s.action !== 'compute') continue
      const as = String(s.raw.as)
      const problems: string[] = []
      if (loaded.world.memberOf(as) === null) problems.push(`「${as}」は見本の人にいません`)
      else {
        bridge.viewAs(as)
        const args = { name: s.raw.compute, ...(s.raw.input !== undefined ? { input: s.raw.input } : {}) }
        const r = await bridge.call('compute.run', args as Record<string, unknown>)
        const got = r.ok
          ? { status: r.value.status, code: null, answer: canonicalJson((r.value.value as { answer: unknown }).answer) }
          : { status: STATUS[r.kind] ?? 500, code: (r.body.code as string | undefined) ?? null, answer: null, error: r.body.error }
        const expect = isObj(s.raw.expect) ? s.raw.expect : {}
        if (!('status' in expect) && !('code' in expect) && got.status !== 200) problems.push(`答えられませんでした（${got.code ?? got.status}）: ${'error' in got ? got.error : ''}`)
        if ('status' in expect && expect.status !== got.status) problems.push(`status: ${String(expect.status)} のはずが ${got.status}`)
        if ('code' in expect && expect.code !== got.code) problems.push(`code: ${String(expect.code)} のはずが ${String(got.code)}`)
        if ('answer' in expect && canonicalJson(expect.answer) !== got.answer) problems.push(`answer: ${canonicalJson(expect.answer)} のはずが ${String(got.answer)}`)
      }
      out.push({ case: c.file, step: n + 1, pass: problems.length === 0, problems })
    }
  }
  return out
}
