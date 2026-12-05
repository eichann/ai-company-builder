/**
 * The reads around an outside work (design memo 「外から届いた仕事に相手を固定した読む道具」 第3版, owner-approved
 * 2026-12-05; `outside-works.md` "Reads around a work"): how a declaration's `whose` / `context` must fit the connector
 * (`workContextProblems`, asked by `combineUse`), and the pure rules the server and an FDE's tests share — whose work it
 * is (`workWhose`), which ids an answer adds (`workContextIds`), whether an id may be read (`contextIdSeen`), and
 * whether an answer is the person's (`ownerMatches`).
 *
 * What the core guarantees is narrow on purpose (memo §1-3): the AI and outside text cannot widen whom a read reaches
 * beyond the values of the fields the declaration names. Whether `whose` holds only a confirmed person and `owner` the
 * true owner is the FDE's and the outside system's promise — the core cannot see it.
 */
import { EXTERNAL_ID_RE, WORK_CONTEXT_LIMITS_MAX, WORK_READ_SOURCE, type PluginCall, type PluginCallRequest, type PluginDataField, type PluginReturn, type WorkContextSource, type WorkContextUse, type WorkUse } from './plugin-declaration'

type Entry = { readonly [field: string]: unknown }

const own = <T>(map: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined

/** A field that may name a person or hold an id handed on: a plain pointer, never sensitive, never outside text. */
const idField = (f: PluginReturn | PluginDataField | undefined): f is PluginDataField =>
  f !== undefined && !('each' in f) && f.keep === 'pointer' && f.dataClass !== 'sensitive' && !f.outside

/** The source's field in `returns`, if it is one an id may come from. */
function sourceField(returns: Record<string, PluginReturn>, s: WorkContextSource): PluginDataField | null {
  if (s.list === null) { const f = own(returns, s.field); return idField(f) ? f : null }
  const list = own(returns, s.list)
  if (!list || !('each' in list)) return null
  const f = own(list.each, s.field)
  return idField(f) ? f : null
}

/** Every field of a request's answer, a list's entries' too. */
const allReturns = (returns: Record<string, PluginReturn>): PluginDataField[] =>
  Object.values(returns).flatMap(r => 'each' in r ? Object.values(r.each) : [r])

/** The source as written in `id_from`, for messages and for the stored rows (`<list>.<field>` or `<field>`). */
export const sourceKey = (s: Pick<WorkContextSource, 'list' | 'field'>): string => s.list === null ? s.field : `${s.list}.${s.field}`

/**
 * Why a kind of work's `whose` and `context` do not fit the business plugin's calls (memo §4), each problem a member-
 * readable line; none: []. `calls`: the calls the business plugin uses (combined, with its `who`); `works`: all its
 * kinds of work (a work's own read or write is never a read around one).
 */
export function workContextProblems(where: string, work: WorkUse, calls: Readonly<Record<string, PluginCall>>, works: Readonly<Record<string, WorkUse>>): string[] {
  const problems: string[] = []
  const read = own(calls, work.read)
  if (work.whose !== undefined) {
    if (!read || read.kind !== 'read' || !idField(own(read.returns, work.whose))) {
      problems.push(`${where}の whose「${work.whose}」は、仕事の read が返す一番上の番号の項目（keep: pointer、sensitive でも outside でもない）です`)
    }
  }
  const workCalls = new Set(Object.values(works).flatMap(w => [w.read, w.write]))
  for (const [name, c] of Object.entries(work.context ?? {})) {
    const at = `${where}の context「${name}」`
    const call = own(calls, c.call)
    if (!call) { problems.push(`${at}の call「${c.call}」は、この業務が calls で使う呼び出しではありません`); continue }
    if (workCalls.has(c.call)) { problems.push(`${at}: 仕事の read / write の呼び出しは書けません`); continue }
    if (call.kind !== 'read' && call.kind !== 'document') { problems.push(`${at}: 書けるのは読む呼び出し（read か document）だけです`); continue }
    problems.push(...(c.kind === 'free' ? freeProblems(at, c, call) : personProblems(at, c, call, read, work, calls)))
  }
  return problems
}

/** A read about the person (`id: whose` / `id_from`): a plain `read` whose only required input is the `{id}` the server fills, naming its owner. */
function personProblems(at: string, c: Exclude<WorkContextUse, { kind: 'free' }>, call: PluginCall, read: PluginCall | undefined, work: WorkUse, calls: Readonly<Record<string, PluginCall>>): string[] {
  // Only `read`: a document's page builds its `cite` link from the raw answer, outside the sensitive rule (memo §4-2).
  if (call.kind !== 'read') return [`${at}: 本人につながる読みは read の呼び出しだけです（document は書けません）`]
  const problems: string[] = []
  if (!call.path.includes('{id}') || !own(call.inputs, 'id')) problems.push(`${at}: 本人につながる読みは、道に {id} のある呼び出しです`)
  // `send_whose`: the one other input the server fills, always with the work's person (an id input, never the AI's).
  const send = c.sendWhose
  if (send !== undefined && own(call.inputs, send)?.kind !== 'id') {
    problems.push(`${at}の send_whose「${send}」は、この呼び出しの番号の入力（kind: id）の名前です`)
  }
  const serverFills = (n: string) => n === 'id' || n === send
  const others = Object.entries(call.inputs).filter(([n, i]) => !serverFills(n) && i.required).map(([n]) => n)
  if (others.length > 0) problems.push(`${at}: サーバーが入れるのは {id}${send ? ` と ${send}` : ''} だけなので、ほかの必須の入力（${others.join(', ')}）のある呼び出しは書けません`)
  // An optional id input could name someone else if anything ever filled it: the server sends `{id}` (and the person in `send_whose`) alone.
  const ids = Object.entries(call.inputs).filter(([n, i]) => !serverFills(n) && i.kind === 'id').map(([n]) => n)
  if (ids.length > 0) problems.push(`${at}: 本人につながる読みに、{id} のほかの番号の入力（${ids.join(', ')}）のある呼び出しは書けません（本人の番号を入れるなら send_whose に書きます）`)
  if (!idField(own(call.returns, c.owner))) problems.push(`${at}の owner「${c.owner}」は、答えの一番上の番号の項目（keep: pointer、sensitive でも outside でもない）です`)
  if (c.kind === 'from') {
    for (const s of c.idFrom) {
      const from = s.from === WORK_READ_SOURCE ? read : own(calls, own(work.context, s.from)?.call ?? '')
      const ok = from !== undefined && from.kind === 'read' && sourceField(from.returns, s) !== null
      if (!ok) problems.push(`${at}の id_from「${s.from}.${sourceKey(s)}」は、その答えの番号の項目（keep: pointer、sensitive でも outside でもない）です`)
    }
  }
  return problems
}

/**
 * A read about nobody (a manual): no person's id can go in — a `read` without `{id}` or any id input, a document's part
 * whose only id is a page's own — nothing personal or sensitive in or out, and the AI already among the call's `who`
 * (the work's widening of `who`, owner decision D2, is for a person's reads only).
 */
function freeProblems(at: string, c: Extract<WorkContextUse, { kind: 'free' }>, call: PluginCall): string[] {
  let request: PluginCallRequest | null
  if (call.kind === 'read') {
    if (c.part !== null) return [`${at}: part は document の呼び出しだけに書けます`]
    if (call.path.includes('{id}')) return [`${at}: 道に {id} のある呼び出しは、本人につながる読み（id: whose か id_from と owner）として書きます`]
    request = call
  } else if (call.kind === 'document') {
    if (c.part === null) return [`${at}: document の呼び出しには part（page / list / search）を書いてください`]
    request = call[c.part]
    if (!request) return [`${at}: この呼び出しに ${c.part} はありません`]
  } else return [`${at}: 書けるのは読む呼び出しだけです`]
  const problems: string[] = []
  const ids = Object.entries(request.inputs).filter(([n, i]) => i.kind === 'id' && !(c.part === 'page' && n === 'id')).map(([n]) => n)
  if (ids.length > 0) problems.push(`${at}: 番号の入力（${ids.join(', ')}）のある呼び出しは、相手のいない読み物にできません`)
  if (Object.values(request.inputs).some(i => i.dataClass !== 'normal')) problems.push(`${at}: personal / sensitive の入力を受ける呼び出しは、相手のいない読み物にできません`)
  if (allReturns(request.returns).some(f => f.dataClass !== 'normal')) problems.push(`${at}: personal / sensitive の項目を返す呼び出しは、相手のいない読み物にできません`)
  if (!call.who.includes('ai')) problems.push(`${at}: 相手のいない読み物は、calls の who に ai がある呼び出しだけです`)
  return problems
}

/** The reads and characters one work may use: its declared `limits`, else the core's maxima. */
export const workContextLimits = (work: Pick<WorkUse, 'limits'>): { reads: number; chars: number } =>
  work.limits ? { ...work.limits } : { ...WORK_CONTEXT_LIMITS_MAX }

/** A plain id at `field` of an answer as kept (`keepDeclared`): outside text is wrapped there, so it never counts. */
const plainId = (entry: Entry | null, field: string): string | null => {
  const v = entry ? own(entry, field) : undefined
  return typeof v === 'string' && EXTERNAL_ID_RE.test(v) ? v : null
}

/** Whose work it is, from the work's read answer (as kept): the plain id in its `whose` field, else none. */
export const workWhose = (work: Pick<WorkUse, 'whose'>, readData: Entry | null): string | null =>
  work.whose === undefined ? null : plainId(readData, work.whose)

/** Whether an answer of a person's read is the person's: its `owner` field holds exactly `whose`. A subject-less read never is. */
export function ownerMatches(use: WorkContextUse, data: Entry | null, whose: string | null): boolean {
  if (use.kind === 'free' || whose === null) return false
  return plainId(data, use.owner) === whose
}

/** An id a later `from` read may take: seen in `field` (`sourceKey`) of `source`'s answer. */
export interface WorkContextId { source: string; field: string; value: string }

/**
 * The ids an answer adds for the work's `from` reads (memo §5-3): only fields some `id_from` names for this `source`,
 * only plain ids, each once. Nothing without a person; nothing from a read answer naming another person or a `whose`
 * read whose answer is not the person's;
 * nothing from a `from` or subject-less read (one hop).
 */
export function workContextIds(work: Pick<WorkUse, 'context' | 'whose'>, source: string, data: Entry | null, whose: string | null): WorkContextId[] {
  if (whose === null || data === null) return []
  // The work's read: only an answer that still names the same person (a changed person adds nothing under the old one).
  if (source === WORK_READ_SOURCE && workWhose(work, data) !== whose) return []
  if (source !== WORK_READ_SOURCE) {
    const use = own(work.context, source)
    if (!use || use.kind !== 'whose' || !ownerMatches(use, data, whose)) return []
  }
  const seen = new Map<string, WorkContextId>()
  for (const use of Object.values(work.context ?? {})) {
    if (use.kind !== 'from') continue
    for (const s of use.idFrom) {
      if (s.from !== source) continue
      const field = sourceKey(s)
      const values = s.list === null ? [plainId(data, s.field)] : listIds(own(data, s.list), s.field)
      for (const value of values) if (value !== null) seen.set(`${field}\u0000${value}`, { source, field, value })
    }
  }
  return [...seen.values()]
}

const listIds = (list: unknown, field: string): Array<string | null> =>
  Array.isArray(list) ? list.map(e => typeof e === 'object' && e !== null && !Array.isArray(e) ? plainId(e as Entry, field) : null) : []

/**
 * Whether the AI's `id` may be read through the `from` read `name`: it was seen in one of the sources that very read's
 * `id_from` names (ids remembered for another read's sources do not count). The caller passes only the rows of the
 * work's current generation and person.
 */
export function contextIdSeen(work: Pick<WorkUse, 'context'>, name: string, id: string, seen: readonly WorkContextId[]): boolean {
  const use = own(work.context, name)
  if (!use || use.kind !== 'from' || !EXTERNAL_ID_RE.test(id)) return false
  return seen.some(r => r.value === id && use.idFrom.some(s => s.from === r.source && sourceKey(s) === r.field))
}
