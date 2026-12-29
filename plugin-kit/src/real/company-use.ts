/**
 * What a company's people have and are in the middle of, on a test company: read, made and compared the same way
 * whatever is about to change under them — the plugin's version (upgrade.ts) or the core's (core-test.ts).
 */
import { APPROVING_APP } from './api'
import type { AcceptanceCase, Step } from './cases'
import { runCase } from './run-cases'
import type { RealWorld } from './world'

/** How a run says what it saw, line by line. */
export type Mark = 'ok' | 'bad' | 'note' | 'head'
export type Say = (mark: Mark, text: string) => void

/** Says each check and remembers whether one failed. */
export function reporter(say: Say) {
  let good = true
  return {
    good: () => good,
    check(name: string, problems: string[]) {
      if (problems.length) good = false
      say(problems.length ? 'bad' : 'ok', [name, ...problems.slice(0, 20).map(p => `    ${p}`), ...(problems.length > 20 ? [`    ほか ${problems.length - 20} 件`] : [])].join('\n'))
    },
  }
}

/** What the company's people have, as readable name → value: compared before and after a version change. */
export type Facts = Map<string, string>

export async function factsOf(w: RealWorld, types: string[], roles: string[]): Promise<Facts> {
  const facts: Facts = new Map()
  const api = `/api/companies/${w.companyId}`
  const owner = w.as('kit-owner')
  const read = async (path: string) => {
    const r = await owner('GET', `${api}${path}`)
    if (r.status !== 200) throw new Error(`${path} を読めません（HTTP ${r.status}）`)
    return r.data
  }
  const plugin = (await read(`/plugins/${w.pluginId}`)).plugin.install
  facts.set('プラグインのオン・オフ', JSON.stringify(plugin.enabled))
  facts.set('動かない理由', JSON.stringify(plugin.problem))
  facts.set('会社の読み替え表の版', JSON.stringify(plugin.mappingVersion))
  const audience = await read(`/plugins/${w.pluginId}/audience`)
  facts.set('「見られる人」の設定', JSON.stringify([audience.chosen, audience.subjects]))
  const held: Array<{ name: string; userIds: string[] }> = (await read(`/plugins/${w.pluginId}/roles`)).roles
  for (const role of roles) facts.set(`役割「${role}」の人`, JSON.stringify(held.find(r => r.name === role)?.userIds ?? null))

  const sampleId = new Map(Object.entries(w.recordIds).map(([sample, id]) => [id, sample]))
  for (const person of Object.keys(w.userIds)) {
    for (const type of types) {
      const r = await w.as(person)('POST', `${api}/records/query`, { type, limit: 200 })
      const records: Array<Record<string, unknown> & { id: string; fields: Record<string, unknown> }> = r.data?.records ?? []
      if (r.status !== 200 || r.data.total !== records.length) throw new Error(`${person} の ${type} の一覧を全部は読めません（HTTP ${r.status}、${records.length}/${r.data?.total ?? '?'} 件）`)
      facts.set(`${person} に見える ${type}`, JSON.stringify(records.map(x => sampleId.get(x.id) ?? x.id).sort()))
      for (const rec of records) {
        const name = sampleId.get(rec.id) ?? rec.id
        // The values once per record, as its first reader sees them.
        if (facts.has(`${name} の状態`)) continue
        facts.set(`${name} の状態`, JSON.stringify(rec.state))
        facts.set(`${name} の件名`, JSON.stringify(rec.title))
        facts.set(`${name} の変更の回数`, JSON.stringify(rec.version))
        facts.set(`${name} の最後に変わった日時`, JSON.stringify(rec.updatedAt))
        // An empty field reads as absent: a field the new version adds (empty) is no change of the record.
        for (const [field, v] of Object.entries(rec.fields)) if (v !== null) facts.set(`${name} の欄「${field}」`, JSON.stringify(v))
        const detail = await w.as(person)('GET', `${api}/records/item/${rec.id}`)
        if (detail.status !== 200) throw new Error(`${person} が ${name} を開けません（HTTP ${detail.status}）`)
        // A record by its id (its own values are above); a file of the company folder, Drive or a PC as the server says it.
        const links = detail.data.links as Array<{ record?: { id: string } }>
        facts.set(`${name} のつながり`, JSON.stringify(links.map(l => JSON.stringify({ ...l, record: l.record?.id })).sort()))
      }
    }
  }
  return facts
}

export function changes(before: Facts, after: Facts): string[] {
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter(k => before.get(k) !== after.get(k))
    .map(k => `${k}: ${before.get(k) ?? 'なし'} → ${after.get(k) ?? 'なし'}`)
}

/** A request made by one of the cases' asking steps, and the people who may approve it. */
export interface Request { step: Step; id: string; may: string[] }

/** The ids of every request waiting for approval, whoever asked. */
export async function pendingIds(w: RealWorld): Promise<Set<string>> {
  const ids = new Set<string>()
  for (const person of Object.keys(w.userIds)) {
    const r = await w.as(person)('GET', `/api/companies/${w.companyId}/approvals?scope=mine&state=pending`)
    if (r.status !== 200) throw new Error(`承認待ちの一覧を読めません（HTTP ${r.status}）`)
    for (const a of r.data.approvals as Array<{ id: string }>) ids.add(a.id)
  }
  return ids
}

export async function approversOf(w: RealWorld, id: string): Promise<string[]> {
  const may: string[] = []
  for (const person of Object.keys(w.userIds)) {
    const card = await w.as(person)('GET', `/api/companies/${w.companyId}/approvals/${id}`)
    if (card.data?.approval?.viewerMayApprove) may.push(person)
  }
  return may
}

export async function approve(w: RealWorld, id: string, person: string): Promise<{ status: number; code: string | null }> {
  const path = `/api/companies/${w.companyId}/approvals/${id}`
  const card = await w.as(person)('GET', path)
  const r = await w.as(person)('POST', `${path}/approve`, { hash: card.data?.approval?.hash ?? '', reason: '版の入れ替えの確かめ（キット）' }, APPROVING_APP)
  return { status: r.status, code: r.body?.code ?? null }
}

export const nameOf = (s: Step) => `${String(s.raw.operation)}（${String(s.raw.record ?? '新しい記録')}）`

/** The cases' steps that ask for an approval, one per record and operation (a second one would only replace the first). */
export function askingSteps(cases: AcceptanceCase[]): Step[] {
  const seen = new Map<string, Step>()
  for (const s of cases.flatMap(c => c.steps)) {
    const expect = (s.raw.expect ?? {}) as Record<string, unknown>
    if (s.action !== 'operation' || (expect.status !== 202 && expect.outcome !== 'approval-requested')) continue
    const key = `${String(s.raw.record)}\u0000${String(s.raw.operation)}`
    if (!seen.has(key)) seen.set(key, s)
  }
  return [...seen.values()]
}

/** Why the case does not hold on this version; null when it does. */
export async function failureOf(w: RealWorld, c: AcceptanceCase, version: string): Promise<string | null> {
  const r = await runCase(w, c, version)
  return r.failure ? `${c.file} 手順 ${r.failure.step}: 期待 ${JSON.stringify(r.failure.expected)} / 実際 ${JSON.stringify(r.failure.got)} ${r.failure.body}` : null
}

/** One request, as its case makes it; a text when it was refused. */
export async function ask(w: RealWorld, step: Step, version: string): Promise<Request | string> {
  const known = await pendingIds(w)
  const failure = await failureOf(w, { file: nameOf(step), name: '承認のお願い', kind: 'example', steps: [step], approved: [], example: null, start: null, fingerprint: '', approval: 'proposed' }, version)
  if (failure) return failure
  const id = [...await pendingIds(w)].find(x => !known.has(x))
  return id ? { step, id, may: await approversOf(w, id) } : `${nameOf(step)}: 新しい承認待ちができていません`
}

/** The cases' requests, waiting for approval. One that needed an earlier step of its case is said and left out (the case itself runs whole elsewhere). */
export async function askAll(w: RealWorld, cases: AcceptanceCase[], version: string, say: Say): Promise<Request[]> {
  const made: Request[] = []
  for (const s of askingSteps(cases)) {
    const r = await ask(w, s, version)
    if (typeof r === 'string') say('note', `承認待ちとして作れないので数えていません: ${r}`)
    else made.push(r)
  }
  return made
}

/** The requests that are no longer waiting: a version change itself decides none. */
export async function goneOf(w: RealWorld, made: Request[]): Promise<string[]> {
  const still = await pendingIds(w)
  return made.filter(m => !still.has(m.id)).map(m => `${nameOf(m.step)}: 承認待ちがなくなりました`)
}

/** The requests other people may approve now than when they were made. */
export async function otherApprovers(w: RealWorld, made: Request[]): Promise<string[]> {
  const out: string[] = []
  for (const { step, id, may } of made) {
    const now = await approversOf(w, id)
    if (JSON.stringify(now) !== JSON.stringify(may)) out.push(`${nameOf(step)}: 前 ${may.join('、')} / 今 ${now.join('、') || 'だれもいない'}`)
  }
  return out
}

/** The cases that hold now: the ways of working a change must keep. The others are said, with why. */
export async function holding(w: RealWorld, cases: AcceptanceCase[], version: string, why: string, say: Say): Promise<{ old: AcceptanceCase[]; rest: AcceptanceCase[] }> {
  const out: { old: AcceptanceCase[]; rest: AcceptanceCase[] } = { old: [], rest: [] }
  for (const c of cases) {
    const failure = await failureOf(w, c, version)
    if (failure) { out.rest.push(c); say('note', `${why}: ${failure}`) } else out.old.push(c)
    await w.reset()
  }
  return out
}

/** The cases that no longer hold, each in the company as it started with `prepare` done. */
export async function lostWays(w: RealWorld, cases: AcceptanceCase[], version: string, prepare: () => Promise<void>): Promise<string[]> {
  const lost: string[] = []
  for (const c of cases) {
    await w.reset()
    await prepare()
    const f = await failureOf(w, c, version)
    if (f) lost.push(f)
  }
  return lost
}
