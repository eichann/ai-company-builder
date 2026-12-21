/**
 * `acb-kit upgrade-test <old version> <new version>`: a company that uses the old version is moved to the new one
 * and back, on the core's real server, and what its people had must still be there.
 *
 * 1. The packages alone (upgrade-compare.ts): something removed, or a required argument added, stops here and names it.
 * 2. The cases that pass on the old version are the old ways of working; each must pass after the change, and again
 *    after going back. (One that does not pass on the old version is the new version's own: said.)
 * 3. With requests waiting for approval — the ones the cases make — the records (state, fields, links, version), who
 *    sees them, the role holders and the company's settings are the same before and after. How many waiting requests
 *    must be asked again is said before the change, then checked: approving one sends nothing, asking again works, and
 *    the same people may approve.
 * 4. Records the new version made (its own cases, each passing on it) stay as they were when the company goes back.
 *
 * Judged only on what the server answers and what reached the practice outside service.
 */
import { resolve } from 'node:path'
import { checkFolder, type CheckResult } from '../checker'
import { compareVersions } from '../upgrade-compare'
import type { AcceptanceCase, Step } from './cases'
import { runCase, writesOut } from './run-cases'
import { startRealWorld, type RealWorld } from './world'

export type Mark = 'ok' | 'bad' | 'note' | 'head'
export interface UpgradeOptions {
  beforeDir: string
  afterDir: string
  /** The old version's sample company (the new version's records are made from the cases). */
  fixturePath: string
  cases: AcceptanceCase[]
  say: (mark: Mark, text: string) => void
}

function packageOf(dir: string) {
  const c: CheckResult = checkFolder(dir)
  const errors = c.findings.filter(f => f.severity === 'error')
  if (!c.manifest || errors.length) throw new Error([`${dir}: 包みに直すところがあります（acb-kit check）:`, ...errors.map(f => `- ${f.where}: ${f.message}`)].join('\n'))
  return { manifest: c.manifest, types: c.types }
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
interface Request { step: Step; id: string; may: string[] }

/** The ids of every request waiting for approval, whoever asked. */
async function pendingIds(w: RealWorld): Promise<Set<string>> {
  const ids = new Set<string>()
  for (const person of Object.keys(w.userIds)) {
    const r = await w.as(person)('GET', `/api/companies/${w.companyId}/approvals?scope=mine&state=pending`)
    if (r.status !== 200) throw new Error(`承認待ちの一覧を読めません（HTTP ${r.status}）`)
    for (const a of r.data.approvals as Array<{ id: string }>) ids.add(a.id)
  }
  return ids
}

async function approversOf(w: RealWorld, id: string): Promise<string[]> {
  const may: string[] = []
  for (const person of Object.keys(w.userIds)) {
    const card = await w.as(person)('GET', `/api/companies/${w.companyId}/approvals/${id}`)
    if (card.data?.approval?.viewerMayApprove) may.push(person)
  }
  return may
}

async function approve(w: RealWorld, id: string, person: string): Promise<{ status: number; code: string | null }> {
  const path = `/api/companies/${w.companyId}/approvals/${id}`
  const card = await w.as(person)('GET', path)
  const r = await w.as(person)('POST', `${path}/approve`, { hash: card.data?.approval?.hash ?? '', reason: '版の入れ替えの確かめ（キット）' })
  return { status: r.status, code: r.body?.code ?? null }
}

const nameOf = (s: Step) => `${String(s.raw.operation)}（${String(s.raw.record)}）`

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

/** Runs the whole check; true when nothing of the old version's use was lost. */
export async function upgradeTest(o: UpgradeOptions): Promise<boolean> {
  const { say } = o
  let good = true
  const check = (name: string, problems: string[]) => {
    if (problems.length) good = false
    say(problems.length ? 'bad' : 'ok', [name, ...problems.slice(0, 20).map(p => `    ${p}`), ...(problems.length > 20 ? [`    ほか ${problems.length - 20} 件`] : [])].join('\n'))
  }

  const before = packageOf(o.beforeDir)
  const after = packageOf(o.afterDir)
  if (before.manifest.id !== after.manifest.id) throw new Error(`別のプラグインです（${before.manifest.id} と ${after.manifest.id}）`)
  const [v1, v2] = [before.manifest.version, after.manifest.version]
  const later = v1.split('.').map(Number).map((n, i) => Number(v2.split('.')[i]) - n).find(d => d !== 0) ?? 0
  if (later <= 0) throw new Error(`新しい版（${v2}）は前の版（${v1}）より大きい番号にしてください（前の版、新しい版の順に渡します）`)

  say('head', `宣言を比べる（${v1} → ${v2}）`)
  const compared = compareVersions(before, after)
  check('前からの操作・引数・欄・状態が、新しい版にもそのままある', compared.breaking)
  for (const n of compared.notes) say('note', `わざとか確かめる: ${n}`)
  // The server would refuse the change, or people would be refused after it: nothing more to learn from a company.
  if (!good) return false

  const w = await startRealWorld({ pluginDir: o.beforeDir, otherVersionDirs: [resolve(o.afterDir)], fixturePath: o.fixturePath })
  try {
    const change = async (to: string) => {
      const r = await w.as('kit-owner')('PUT', `/api/companies/${w.companyId}/plugins/${w.pluginId}`, { version: to, keyId: null })
      if (r.status !== 200) throw new Error(`${to} に入れ替えられません: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 600)}`)
    }
    const failureOf = async (c: AcceptanceCase, version: string) => {
      const r = await runCase(w, c, version)
      return r.failure ? `${c.file} 手順 ${r.failure.step}: 期待 ${JSON.stringify(r.failure.expected)} / 実際 ${JSON.stringify(r.failure.got)} ${r.failure.body}` : null
    }

    say('head', `前の版（${v1}）で使う`)
    const old: AcceptanceCase[] = []
    const newOnly: AcceptanceCase[] = []
    for (const c of o.cases) {
      const failure = await failureOf(c, v1)
      if (failure) { newOnly.push(c); say('note', `${v1} では通らないケース（新しい版のケースとして扱います）: ${failure}`) } else old.push(c)
      await w.reset()
    }
    // Without one way of working that held before, "still works" would be said of nothing.
    check(`${v1} で通るケース ${old.length} 件（前からのやり方）`, old.length ? [] : ['1件もありません。前の版で通るケースを acceptance に書いてください'])

    const asking = askingSteps(old)
    /** One request, as its case makes it; a text when it was refused. */
    const ask = async (step: Step, version: string): Promise<Request | string> => {
      const known = await pendingIds(w)
      const failure = await failureOf({ file: nameOf(step), name: '承認のお願い', kind: 'example', steps: [step], approved: [], fingerprint: '', approval: 'proposed' }, version)
      if (failure) return failure
      const id = [...await pendingIds(w)].find(x => !known.has(x))
      return id ? { step, id, may: await approversOf(w, id) } : `${nameOf(step)}: 新しい承認待ちができていません`
    }
    const askAll = async (): Promise<Request[]> => {
      const made: Request[] = []
      for (const s of asking) {
        const r = await ask(s, v1)
        // It needed an earlier step of its case: left out here (the case itself runs whole on both versions).
        if (typeof r === 'string') say('note', `承認待ちとして作れないので数えていません: ${r}`)
        else made.push(r)
      }
      return made
    }
    const oldTypes = Object.keys(before.types)
    const roles = Object.keys(before.manifest.roles)

    const requests = await askAll()
    const start = await factsOf(w, oldTypes, roles)
    if (requests.length) say('note', `先に知らせること: 入れ替えると、承認待ち ${requests.length} 件（この見本の会社で）は全部お願いし直しになります。使っている会社では、入れ替える前に承認待ちを片付けてください`)
    else say('note', '承認待ちは確かめていません（承認をお願いする手順が、前の版で通るケースにありません）')

    say('head', `新しい版（${v2}）にする`)
    const writes = await writesOut(w)
    await change(v2)
    /** The requests that are no longer waiting: a version change itself decides none. */
    const goneOf = async (made: Request[]) => {
      const still = await pendingIds(w)
      return made.filter(m => !still.has(m.id)).map(m => `${nameOf(m.step)}: 承認待ちがなくなりました`)
    }
    if (requests.length) check(`承認待ち ${requests.length} 件が、入れ替えても残っている`, await goneOf(requests))
    check('記録の状態・欄・つながり、見られる人、役割、会社の設定が変わらない', changes(start, await factsOf(w, oldTypes, roles)))
    if (requests.length) {
      const wrong: string[] = []
      for (const { step, id, may } of requests) {
        if (!may.length) { wrong.push(`${nameOf(step)}: 承認できる人がいません`); continue }
        const r = await approve(w, id, may[0])
        if (r.status !== 409 || r.code !== 'APPROVAL_STALE') wrong.push(`${nameOf(step)}: お願いし直しになるはずが HTTP ${r.status} ${r.code ?? ''}`)
      }
      if (await writesOut(w) !== writes) wrong.push('外へ書き込みが出ました')
      check(`前からの承認待ち ${requests.length} 件は、承認しても外に出ずお願いし直しになる`, wrong)

      const again: string[] = []
      for (const { step, may } of requests) {
        const made = await ask(step, v2)
        if (typeof made === 'string') { again.push(made); continue }
        if (JSON.stringify(made.may) !== JSON.stringify(may)) again.push(`${nameOf(step)}: 承認できる人が変わりました（前 ${may.join('、')} / 今 ${made.may.join('、') || 'だれもいない'}）`)
        const r = made.may[0] ? await approve(w, made.id, made.may[0]) : { status: 0, code: '承認できる人がいません' }
        if (r.status !== 200) again.push(`${nameOf(step)}: お願いし直しても承認できません（HTTP ${r.status} ${r.code ?? ''}）`)
      }
      check('お願いし直せば、前と同じ人が承認できる', again)
    }
    const oldWays = async (version: string, prepare: () => Promise<void>) => {
      const lost: string[] = []
      for (const c of old) {
        await w.reset()
        await prepare()
        const f = await failureOf(c, version)
        if (f) lost.push(f)
      }
      return lost
    }
    check(`前からのやり方（ケース ${old.length} 件）が ${v2} でも通る`, await oldWays(v2, () => change(v2)))

    say('head', `前の版（${v1}）に戻す`)
    const allTypes = Object.keys(after.types)
    /** Go back, and what the company had just before must be there. */
    const goBack = async () => {
      const used = await factsOf(w, allTypes, roles)
      await change(v1)
      return changes(used, await factsOf(w, allTypes, roles))
    }
    await w.reset()
    const requestsBack = await askAll()
    await change(v2)
    check('記録・見られる人・役割・会社の設定が、戻しても変わらない', await goBack())
    if (requestsBack.length) {
      const moved = await goneOf(requestsBack)
      for (const { step, id, may } of moved.length ? [] : requestsBack) {
        const now = await approversOf(w, id)
        if (JSON.stringify(now) !== JSON.stringify(may)) moved.push(`${nameOf(step)}: 前 ${may.join('、')} / 今 ${now.join('、') || 'だれもいない'}`)
      }
      check('入れ替える前からの承認待ちが残り、承認できる人も戻して同じ', moved)
    }
    // The new version's own cases make its records, each in a fresh company; one that fails made none to speak of.
    for (const c of newOnly) {
      await w.reset()
      await change(v2)
      const failure = await failureOf(c, v2)
      check(`${c.file} を ${v2} で行ったあとの記録が、戻しても変わらない`, failure ? [`${v2} でも通らないケースです: ${failure}`] : await goBack())
    }
    check(`前からのやり方（ケース ${old.length} 件）が、戻したあとの ${v1} でも通る`, await oldWays(v1, async () => { await change(v2); await change(v1) }))
    say('note', '戻しても型の定義は新しい版のままです（本体の決まり）。だから、前からの操作に引数を足すと、戻しても直りません')
  } finally { await w.close() }
  const outside = w.refusedOutside()
  check('この PC の外へつなごうとしていない', outside)
  return good
}
