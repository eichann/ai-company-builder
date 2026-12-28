/**
 * Running acceptance cases (cases.ts) against a test company (world.ts): each case from the company's start
 * (reset before every case but the first), each step through the same routes the app, the screens and the admin
 * use, as the step's person. What a step answered is compared with its `expect`; the first mismatch ends the case.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalJson } from '../contract'
import { APPROVING_APP, type Answer } from './api'
import { parseCase, type AcceptanceCase, type Step } from './cases'
import { fill } from './control'
import { startsBeside } from './fixture'
import type { RealWorld } from './world'

export interface CaseResult {
  case: AcceptanceCase
  pass: boolean
  /** The step that did not go as expected (1-based; 0: before the first), what was expected and what came. */
  failure?: { step: number; expected: Record<string, unknown>; got: Record<string, unknown>; body: string }
}

/** Every case file in the folder (`*.yaml`, name order), each parsed or with its problems. */
export function readCases(dir: string): Array<{ file: string; parsed: ReturnType<typeof parseCase> }> {
  let names: string[] = []
  try { names = readdirSync(dir).filter(n => n.endsWith('.yaml')).sort() } catch { return [] }
  return names.map(n => ({ file: n, parsed: parseCase(n, readFileSync(join(dir, n), 'utf8'), startsBeside(dir)) }))
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const isWrite = (q: { method: string; path: string }) => q.method !== 'GET' && q.method !== 'HEAD' && !q.path.endsWith('/search')

/** Writes the practice outside service received since the company's start (0 in ACB only: there is none). */
export async function writesOut(w: RealWorld): Promise<number> {
  return w.hasOutside ? (await w.sink('GET', '/__fake/requests')).body.requests.filter(isWrite).length : 0
}

/** The values a step's answer is judged on (only those its `expect` names are compared). */
function observed(a: Answer, writes: number, fields: Record<string, unknown> | null): Record<string, unknown> {
  const d = a.data ?? {}
  return {
    status: a.status,
    code: a.body?.code ?? null,
    outcome: d.outcome ?? null,
    state: d.approval?.state ?? d.operation?.state ?? d.record?.state ?? d.state ?? null,
    total: typeof d.total === 'number' ? d.total : null,
    writes,
    // A 業務の関数's answer, compared as one canonical text (key order does not matter).
    answer: d.answer !== undefined ? canonicalJson(d.answer) : null,
    fields,
  }
}

export async function runCase(w: RealWorld, c: AcceptanceCase, manifestVersion: string): Promise<CaseResult> {
  const api = `/api/companies/${w.companyId}`
  /** What a step saved: the approval request, the operation and the record its answer named (each may be absent). */
  const saved = new Map<string, { approval?: string; operation?: string; record?: string }>()
  /** The names a step may use: the sample's records and those this case made and saved. */
  const names = () => ({
    companyId: w.companyId, pluginId: w.pluginId, userIds: w.userIds, outsideIds: w.outsideIds,
    recordIds: { ...w.recordIds, ...Object.fromEntries([...saved].flatMap(([name, s]) => (s.record ? [[name, s.record]] : []))) },
  })
  /**
   * A computation's answer with the test company's ids said as the sample's, so a case may write `deal-1` as it does for
   * `acb-kit compute`, or {record:deal-1}. This way round, since the company's ids are random: a word of an answer that
   * happens to be a sample's id is never taken for one. A record the case made itself is said as {record:<its save>}, not
   * as the bare name, which may be its title too.
   */
  const inSampleIds = (answer: string): string => {
    const { userIds, recordIds } = names()
    const known = [...Object.entries(recordIds).map(([name, id]) => [`{record:${name}}`, id]), ...Object.entries(userIds), ...Object.entries(w.recordIds)]
    const sampleOf = new Map(known.map(([sample, id]) => [id, sample]))
    let text = answer
    for (const [id, sample] of sampleOf) text = text.replaceAll(JSON.stringify(id).slice(1, -1), () => JSON.stringify(sample).slice(1, -1))
    return canonicalJson(JSON.parse(text))
  }
  /** A record's field value a case wants, in the test company's own ids: a stored text that only spells a sample's id is not that person. */
  const inCompanyIds = (want: unknown): unknown => {
    const v = fill(want, names())
    return v !== want || typeof v !== 'string' ? v : (Object.hasOwn(w.userIds, v) ? w.userIds[v] : Object.hasOwn(w.recordIds, v) ? w.recordIds[v] : v)
  }
  const savedId = (name: unknown, kind: 'approval' | 'operation') => {
    const id = saved.get(String(name))?.[kind]
    if (!id) throw new Error(`「${String(name)}」に${kind === 'approval' ? '承認のお願い' : '操作'}は保存されていません`)
    return id
  }
  const refusedBefore = w.refusedOutside().length
  // ACB only: there is no outside service, so nothing was written out (the outside guard below catches any attempt).
  const writesFrom = await writesOut(w)
  const writes = async () => (await writesOut(w)) - writesFrom
  const rec = (id: unknown) => {
    const r = names().recordIds[String(id)]
    if (!r) throw new Error(`記録「${String(id)}」は見本にも、前の手順の save にもありません`)
    return r
  }
  const versionOf = async (as: string, recordId: string) => {
    const r = await w.as(as)('GET', `${api}/records/item/${recordId}`)
    // Someone who cannot read the record sends the version they could not see (the server answers as it would).
    return r.data?.record?.version ?? 0
  }

  /**
   * The named fields of the record an answer holds. The server leaves out a field that has no value yet: it is null here when
   * the record's type has that field, and left out when it has not, so a misspelt name equals nothing, null neither.
   */
  async function fieldsNow(as: string, a: Answer | null, named: string[]): Promise<Record<string, unknown>> {
    const record = a?.data?.record
    if (!isObj(record)) return {}
    const values = isObj(record.fields) ? record.fields : {}
    const types = named.every(k => Object.hasOwn(values, k)) ? [] : (await w.as(as)('GET', `${api}/records/types`)).data?.types ?? []
    const declared = (types as Array<{ definition: { name: string; fields: object } }>).find(t => t.definition.name === record.type)?.definition.fields ?? {}
    return Object.fromEntries(named.flatMap(k => (Object.hasOwn(values, k) ? [[k, values[k]]] : Object.hasOwn(declared, k) ? [[k, null]] : [])))
  }

  async function act(s: Step): Promise<Answer | null> {
    const r = fill(s.raw, names())
    const as = typeof r.as === 'string' ? r.as : 'kit-owner'
    const req = w.as(as)
    switch (s.action) {
      case 'operation': {
        const given = { fields: r.fields ?? {}, ...(isObj(r.input) ? r.input : {}), ...(r.note !== undefined ? { note: r.note } : {}) }
        if (s.raw.record === undefined) return req('POST', `${api}/plugins/${w.pluginId}/create/${String(r.operation)}`, given)
        const id = rec(s.raw.record)
        return req('POST', `${api}/plugins/${w.pluginId}/records/${id}/operations/${String(r.operation)}`, {
          expectedVersion: await versionOf(as, id), ...given,
        })
      }
      case 'act': {
        // A type's own action on the app's route, with the version this person sees (as the app sends it).
        const id = rec(s.raw.record)
        return req('POST', `${api}/records/item/${id}/actions/${String(r.act)}`, {
          expectedVersion: await versionOf(as, id), ...(r.args !== undefined ? { args: r.args } : {}), ...(r.note !== undefined ? { note: r.note } : {}),
        })
      }
      case 'approve': {
        const id = savedId(r.approve, 'approval')
        // The card the approver opens holds the content's hash; what they approve is what they were shown.
        const card = await req('GET', `${api}/approvals/${id}`)
        return req('POST', `${api}/approvals/${id}/approve`, { hash: card.data?.approval?.hash ?? card.data?.hash ?? '', reason: r.reason ?? '受け入れのケースで承認' }, APPROVING_APP)
      }
      case 'approval': return req('GET', `${api}/approvals/${savedId(r.approval, 'approval')}`)
      case 'read': return req('GET', `${api}/records/item/${rec(s.raw.read)}`)
      case 'list':
      case 'count':
        return req('POST', `${api}/records/query`, { type: r[s.action], ...(r.state !== undefined ? { state: Array.isArray(r.state) ? r.state : [r.state] } : {}), ...(s.action === 'count' ? { countOnly: true } : {}) })
      case 'screen': {
        const call = r.screen as { op: string; args?: Record<string, unknown> }
        // A screen step is a person's press on the screen: the app marks such a call (a change of a ui.app 3 screen without
        // the mark is refused NOT_PRESSED). A compute step below is no press: computations need none.
        return req('POST', `${api}/plugin-bridge`, { pluginId: w.pluginId, version: manifestVersion, op: call.op, args: call.args ?? {}, pressed: true })
      }
      case 'reconcile': return req('POST', `${api}/plugins/${w.pluginId}/operations/${savedId(r.reconcile, 'operation')}/reconcile`)
      case 'outside': {
        const o = s.raw.outside as { record: string; set: Record<string, unknown> }
        const id = w.outsideIds[o.record]
        if (!id) throw new Error(`記録「${o.record}」は外にありません`)
        return w.sink('POST', `/__fake/deals/${id}`, { properties: Object.fromEntries(Object.entries(o.set).map(([k, v]) => [k, String(v)])) })
      }
      case 'fault': return w.sink('POST', '/__fake/faults', r.fault)
      case 'sink': return null
      case 'compute': return req('POST', `${api}/plugin-bridge`, { pluginId: w.pluginId, version: manifestVersion, op: 'compute.run', args: { name: r.compute, ...(r.input !== undefined ? { input: r.input } : {}) } })
    }
  }

  for (const [n, s] of c.steps.entries()) {
    let a: Answer | null
    try { a = await act(s) } catch (err) {
      return { case: c, pass: false, failure: { step: n + 1, expected: {}, got: { error: err instanceof Error ? err.message : String(err) }, body: '' } }
    }
    // A request that names no status must succeed (2xx), whatever else its expect says.
    const expected = { ...(a && !(isObj(s.raw.expect) && 'status' in s.raw.expect) ? { status: '2xx' } : {}), ...(isObj(s.raw.expect) ? s.raw.expect : {}) } as Record<string, unknown>
    const got = observed(a ?? { status: 0, data: null, body: null }, 'writes' in expected ? await writes() : 0, isObj(expected.fields) ? await fieldsNow(String(s.raw.as), a, Object.keys(expected.fields)) : null)
    if (typeof got.answer === 'string') got.answer = inSampleIds(got.answer)
    const bad = Object.entries(expected).filter(([k, want]) => {
      const v = got[k]
      if (k === 'status' && want === '2xx') return !(typeof v === 'number' && v >= 200 && v < 300)
      if (k === 'fields') return canonicalJson(v) !== canonicalJson(Object.fromEntries(Object.entries(want as Record<string, unknown>).map(([f, x]) => [f, inCompanyIds(x)])))
      if (k === 'answer') return v !== inSampleIds(canonicalJson(fill(want, names())))
      return Array.isArray(want) ? !want.includes(v) : v !== want
    })
    if (bad.length) {
      return {
        case: c, pass: false,
        failure: { step: n + 1, expected: Object.fromEntries(bad.map(([k]) => [k, expected[k]])), got: Object.fromEntries(bad.map(([k]) => [k, k === 'fields' ? JSON.parse(inSampleIds(canonicalJson(got[k]))) : got[k]])), body: JSON.stringify(a?.body ?? null).slice(0, 300) },
      }
    }
    if (typeof s.raw.save === 'string' && a) {
      const approval = typeof a.data?.approval?.id === 'string' ? a.data.approval.id : undefined
      const operation = typeof a.data?.operation?.id === 'string' ? a.data.operation.id : undefined
      const record = typeof a.data?.record?.id === 'string' ? a.data.record.id : undefined
      // A name holds one thing: a new answer replaces it, except the approval's own answer, which adds its operation.
      const before = saved.get(s.raw.save)
      const same = before?.approval !== undefined && before.approval === approval
      if (approval || operation || record) saved.set(s.raw.save, { ...(same ? before : {}), ...(approval ? { approval } : {}), ...(operation ? { operation } : {}), ...(record ? { record } : {}) })
      else return { case: c, pass: false, failure: { step: n + 1, expected: { save: s.raw.save }, got: { save: '承認のお願いも、操作も、記録も返ってきませんでした' }, body: JSON.stringify(a.body).slice(0, 300) } }
    }
  }
  // Nothing this case did may have tried to leave the machine.
  const outside = w.refusedOutside().slice(refusedBefore)
  if (outside.length) return { case: c, pass: false, failure: { step: c.steps.length, expected: { outside: [] }, got: { outside }, body: '' } }
  return { case: c, pass: true }
}

export async function runCases(w: RealWorld, cases: AcceptanceCase[], manifestVersion: string, onResult: (r: CaseResult) => void = () => {}): Promise<CaseResult[]> {
  const out: CaseResult[] = []
  for (const [i, c] of cases.entries()) {
    // An example holds for the company it was approved in: run in another one, it would say nothing of the worker's words.
    // (Here and not in runCase: a change of version or core runs the same steps in the older version's company on purpose.)
    const elsewhere = c.example !== null && c.start !== w.start
    if (i > 0 && !elsewhere) await w.reset()
    const r: CaseResult = elsewhere
      ? { case: c, pass: false, failure: { step: 0, expected: { start: c.example?.start }, got: { start: 'このテスト会社は、違う見本（か、変わった後の見本）から始まっています' }, body: '' } }
      : await runCase(w, c, manifestVersion)
    out.push(r)
    onResult(r)
  }
  return out
}
