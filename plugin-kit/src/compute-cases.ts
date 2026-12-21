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
import { recordNamesIn, type AcceptanceCase } from './real/cases'

const STATUS: Record<string, number> = { forbidden: 403, 'bad-request': 400, conflict: 409, 'not-found': 404, unavailable: 503 }
/**
 * {record:<id>} / {user:<id>} in a case, read against the sample itself (the ids are the sample's); one the sample
 * does not have is a problem, as on the test company (control.ts `fill`).
 */
function sampleIds(loaded: Loaded, v: unknown, unknown: string[]): unknown {
  if (typeof v === 'string') {
    return v.replace(/\{(record|user):([^}]+)\}/g, (all, kind: string, id: string) => {
      const known = kind === 'user' ? loaded.world.memberOf(id) !== null : loaded.data.records.some(r => r.id === id)
      if (!known) unknown.push(`「${all}」: ${id} は見本にありません`)
      return id
    })
  }
  return Array.isArray(v) ? v.map(x => sampleIds(loaded, x, unknown))
    : isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sampleIds(loaded, x, unknown)])) : v
}
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** `made`: the step names what an earlier step of its case saved; there is none without a server, so it was not run (neither right nor wrong). */
export interface ComputeStepResult { case: string; step: number; pass: boolean; problems: string[]; made?: string[] }

/** Every compute step of `cases`, in order; a step with no `expect` must answer (200). */
export async function runComputeSteps(loaded: Loaded, cases: readonly AcceptanceCase[]): Promise<ComputeStepResult[]> {
  const bridge = createFakeBridge(loaded.world, { runFunction: packageFunctions(loaded.check.pkg.functions) })
  const out: ComputeStepResult[] = []
  for (const c of cases) {
    for (const [n, s] of c.steps.entries()) {
      if (s.action !== 'compute') continue
      // Only what may answer with a record: a name an approval saved is a mistake, told below.
      const saved = new Set(c.steps.slice(0, n).filter(x => ['screen', 'act', 'operation', 'read'].includes(x.action)).map(x => x.raw.save))
      const made = [...new Set(recordNamesIn(s.raw))].filter(id => saved.has(id))
      if (made.length) { out.push({ case: c.file, step: n + 1, pass: false, problems: [], made }); continue }
      const as = String(s.raw.as)
      const problems: string[] = []
      if (loaded.world.memberOf(as) === null) problems.push(`「${as}」は見本の人にいません`)
      else {
        bridge.viewAs(as)
        const args = { name: s.raw.compute, ...(s.raw.input !== undefined ? { input: sampleIds(loaded, s.raw.input, problems) } : {}) }
        const r = await bridge.call('compute.run', args as Record<string, unknown>)
        const got = r.ok
          ? { status: r.value.status, code: null, answer: canonicalJson((r.value.value as { answer: unknown }).answer) }
          : { status: STATUS[r.kind] ?? 500, code: (r.body.code as string | undefined) ?? null, answer: null, error: r.body.error }
        const expect = isObj(s.raw.expect) ? s.raw.expect : {}
        // As the test company's runner reads it (run-cases.ts): no status named = it must answer; '2xx' or a list of statuses.
        const wantStatus = 'status' in expect ? expect.status : '2xx'
        const statusOk = wantStatus === '2xx' ? got.status >= 200 && got.status < 300 : Array.isArray(wantStatus) ? wantStatus.includes(got.status) : wantStatus === got.status
        if (!statusOk) problems.push(`status: ${JSON.stringify(wantStatus)} のはずが ${got.status}${'error' in got ? `（${got.error}）` : ''}`)
        if ('code' in expect && !(Array.isArray(expect.code) ? expect.code.includes(got.code) : expect.code === got.code)) problems.push(`code: ${String(expect.code)} のはずが ${String(got.code)}`)
        if ('answer' in expect && canonicalJson(sampleIds(loaded, expect.answer, problems)) !== got.answer) problems.push(`answer: ${canonicalJson(expect.answer)} のはずが ${String(got.answer)}`)
      }
      out.push({ case: c.file, step: n + 1, pass: problems.length === 0, problems })
    }
  }
  return out
}
