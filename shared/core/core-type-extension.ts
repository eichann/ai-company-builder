/**
 * A company's additions to a core type (owner decision 2026-12-21): kept apart from the core's part and laid over
 * the core's definition each time a type is read, never stored as the one definition in force. So a core update
 * neither drops what the company added nor is kept out by the company's higher version number.
 *
 * Always true of what `composeCoreType` returns:
 * - **the core's part is the core's**: its fields, links, states and actions (who, via, money, approval…), its
 *   interfaces, storage and shown names are taken from the core's definition only, whatever the company's file says;
 * - **a company's action writes only the company's own fields and links** (`actionProblems`): it moves no state, hands
 *   nobody the turn, tells nobody, gives no OK, decides nothing. The engine leaves acceptance alone for it too
 *   (services/record-index.ts `isCompanyAdded`);
 * - a company adds no state: 「保留」 is a choice field of its own.
 * What of a stored file does not fit is left out and named (`unused`), never applied in part.
 *
 * Pure. The core's definitions come from the caller or from `coreTypeOf` (the ones this build ships).
 */
import { CORE_TYPE_FILES, coreTypeDefinitions } from './core-types'
import {
  canonicalTypeJson, compareTypeDefinitions, storedTypeDefinition, whoEntryKnown,
  type ActionDef, type FieldDef, type LinkDef, type TypeChange, type TypeDefinition,
} from './record-types'

/** A name a company adds to a core type begins with this; no core name does, so a later core field never takes its values. */
export const COMPANY_NAME_PREFIX = 'x_'

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k)

let shipped: Map<string, TypeDefinition> | null = null
function freeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) { Object.freeze(v); Object.values(v).forEach(freeze) }
  return v
}

/**
 * The core type this build ships under `name`, read as a stored definition is (the same key order, whether it was
 * composed or stored); undefined for every other type. One frozen copy for every company: nobody can change it.
 */
export function coreTypeOf(name: string): TypeDefinition | undefined {
  if (!own(CORE_TYPE_FILES, name)) return undefined
  shipped ??= new Map(coreTypeDefinitions().map(d => [d.name, freeze(storedTypeDefinition(canonicalTypeJson(d)))]))
  return shipped.get(name)
}

export interface UnusedTypePart {
  part: 'field' | 'link' | 'state' | 'action' | 'option'
  name: string
  /** Why, for the company's admin. */
  reason: string
}

/** What a company adds to a core type, as far as it may. */
export interface CompanyTypePart {
  fields: Record<string, FieldDef>
  links: Record<string, LinkDef>
  actions: Record<string, ActionDef>
}

const differs = (a: unknown, b: unknown): boolean => canonicalTypeJson({ v: a } as never) !== canonicalTypeJson({ v: b } as never)
const isEmpty = (p: CompanyTypePart): boolean => [p.fields, p.links, p.actions].every(o => Object.keys(o).length === 0)

/** Why a company's action on a core type is not usable (empty = it is). Only what is listed here may be said of one. */
function actionProblems(a: ActionDef, core: TypeDefinition, added: Pick<CompanyTypePart, 'fields' | 'links'>): string[] {
  const out: string[] = []
  const no = (said: boolean, what: string) => { if (said) out.push(what) }
  no(a.to !== null, '状態は動かせません（to）')
  no(a.handTo !== null, '次に動く人は変えられません（hand_to）')
  no(a.notify.length > 0, '知らせは送れません（notify）')
  no(a.attach.length > 0, 'ファイルは送れません（attach）')
  no(a.decision, '決めたこととしては残せません（decision）')
  no(a.historyLine, '経緯のファイルには書けません（history_line）')
  no(a.approval !== 'none', '承認の決まりは付けられません（approval）')
  no(a.okFrom !== undefined, 'ok_from は書けません')
  no(a.whoFallback !== undefined, 'who_fallback は書けません')
  no(a.aiOnRequest !== undefined, 'ai_on_request は書けません')
  const args = Object.entries(a.args).filter(([n, kind]) => !own(added.fields, n) || added.fields[n].kind !== kind || added.fields[n].source !== 'server' || added.fields[n].money === true)
  no(args.length > 0, `書けるのは会社で足した欄だけです（${args.map(([n]) => n).join('・')}）`)
  const links = (a.links ?? []).filter(n => !own(added.links, n))
  no(links.length > 0, `つなげるのは会社で足したつながりだけです（${links.join('・')}）`)
  const from = (a.from ?? []).filter(s => !core.states.includes(s))
  no(from.length > 0, `本体に無い状態からは始められません（${from.join('・')}）`)
  // Known in the file it was written in, but the definition in force may lack it (a core older or newer than the file).
  const all = { fields: { ...core.fields, ...added.fields }, links: { ...core.links, ...added.links } }
  const who = a.who.filter(w => !whoEntryKnown(w, all))
  no(who.length > 0, `できる人（who）の「${who.join('・')}」がありません`)
  const unless = Object.values(a.whoUnless ?? {}).flatMap(c => Object.entries(c)).filter(([f, option]) => !own(all.fields, f) || !all.fields[f].options?.includes(option))
  no(unless.length > 0, `who_unless の「${unless.map(([f]) => f).join('・')}」がありません`)
  return out
}

/** What `company` (its type file) adds to `core`, and what of it cannot be used. A name of the core's is the core's. */
export function companyTypePart(core: TypeDefinition, company: TypeDefinition): { added: CompanyTypePart; unused: UnusedTypePart[] } {
  const extra = <T>(mine: Record<string, T>, theirs: Record<string, unknown>): Record<string, T> =>
    Object.fromEntries(Object.entries(mine).filter(([n]) => !own(theirs, n)))
  const added: CompanyTypePart = { fields: extra(company.fields, core.fields), links: extra(company.links, core.links), actions: {} }
  const unused: UnusedTypePart[] = company.states.filter(s => !core.states.includes(s)).map(s => ({
    part: 'state', name: s, reason: `状態「${s}」は使えません（本体の型に状態は足せません。会社の選択の欄で持ってください）`,
  }))
  for (const [name, f] of Object.entries(core.fields)) {
    const more = own(company.fields, name) ? (company.fields[name].options ?? []).filter(o => !f.options?.includes(o)) : []
    if (more.length > 0) unused.push({ part: 'option', name, reason: `欄「${name}」の選択肢「${more.join('・')}」は使えません（本体の欄に選択肢は足せません）` })
  }
  for (const [name, a] of Object.entries(extra(company.actions, core.actions))) {
    const problems = actionProblems(a, core, added)
    if (problems.length === 0) added.actions[name] = a
    else unused.push({ part: 'action', name, reason: `操作「${name}」は使えません: ${problems.join('、')}` })
  }
  return { added, unused }
}

/**
 * What the company had added under a name the core has taken since: `before` is the core's definition its file was stored
 * beside. The core's is in force; a definition that is the core's own by now is no clash.
 */
export function takenCompanyParts(core: TypeDefinition, before: TypeDefinition, company: TypeDefinition): UnusedTypePart[] {
  return ([['fields', 'field', '欄'], ['links', 'link', 'つながり'], ['actions', 'action', '操作']] as const).flatMap(([part, kind, word]) =>
    Object.keys(company[part])
      .filter(n => own(core[part], n) && !own(before[part], n) && differs(core[part][n], company[part][n]))
      .map(name => ({ part: kind, name, reason: `${word}「${name}」は本体のものを使っています（会社で足したあとに、本体に同じ名前ができました）。会社の分には「${COMPANY_NAME_PREFIX}」で始まる別の名前を付けてください` })))
}

/** The definition in force of a core type: the core's, plus what the company added (`company`: its newest type file, or null). */
export function composeCoreType(core: TypeDefinition, company: TypeDefinition | null): { definition: TypeDefinition; extended: boolean; unused: UnusedTypePart[] } {
  if (!company) return { definition: core, extended: false, unused: [] }
  const { added, unused } = companyTypePart(core, company)
  if (isEmpty(added)) return { definition: core, extended: false, unused }
  return {
    definition: { ...core, fields: { ...core.fields, ...added.fields }, links: { ...core.links, ...added.links }, actions: { ...core.actions, ...added.actions } },
    extended: true, unused,
  }
}

/** The company's part alone, as a definition: what two versions of its file are compared by, and which names it retired. */
export function companyPartAsType(core: TypeDefinition, company: TypeDefinition): TypeDefinition {
  return { name: core.name, label: core.label, version: company.version, implements: [], storage: core.storage, states: [], initial: null, final: [], ...companyTypePart(core, company).added }
}

/** How the company's own part differs between two versions of its file (`prev` null: it had none). The core's part never counts. */
export function compareCompanyParts(core: TypeDefinition, prev: TypeDefinition | null, next: TypeDefinition): TypeChange {
  return compareTypeDefinitions(companyPartAsType(core, prev ?? { ...core, version: 0 }), companyPartAsType(core, next))
}

/**
 * Why a type file arriving for a core type is refused as a whole: something it adds cannot be used, or a new name lacks
 * the prefix. A name the company's file in force (`prev`) already had keeps its spelling.
 */
export function companyFileProblems(core: TypeDefinition, prev: TypeDefinition | null, next: TypeDefinition): string[] {
  const { added, unused } = companyTypePart(core, next)
  const had = prev ? companyTypePart(core, prev).added : { fields: {}, links: {}, actions: {} }
  const out = unused.map(u => u.reason)
  for (const [part, word] of [['fields', '欄'], ['links', 'つながり'], ['actions', '操作']] as const) {
    for (const n of Object.keys(added[part])) {
      if (!n.startsWith(COMPANY_NAME_PREFIX) && !own(had[part], n)) out.push(`${word}「${n}」: 本体の型に足す名前は「${COMPANY_NAME_PREFIX}」で始めてください（例: ${COMPANY_NAME_PREFIX}${n}）`)
    }
  }
  return out
}

/** Where a company's file says something else of the core's own part (an older copy, or an edit): the core's is used. */
export function coreDifferences(core: TypeDefinition, company: TypeDefinition): string[] {
  const out: string[] = []
  for (const [part, word] of [['fields', '欄'], ['links', 'つながり'], ['actions', '操作']] as const) {
    for (const n of Object.keys(core[part])) if (differs(core[part][n], own(company[part], n) ? company[part][n] : null)) out.push(`${word}「${n}」`)
  }
  const rest = ({ fields: _f, links: _l, actions: _a, version: _v, states, ...other }: TypeDefinition) => ({ ...other, states: states.filter(s => core.states.includes(s)) })
  if (differs(rest(core), rest(company))) out.push('名前・状態などの決まり')
  return out
}

/** A stored version of a type, as the server keeps it (server/src/ports/records.ts `RecordTypeRow`). */
type StoredRow = { version: number; source: string; definition: string; createdAt: string }

/** What the company's newest file for a core type (`rows`: that type's stored versions) holds and `core` does not let be in force. */
export function unusedCompanyParts(core: TypeDefinition, rows: readonly StoredRow[]): UnusedTypePart[] {
  const newest = (source: string, until?: string) => rows
    .filter(r => r.source === source && (until === undefined || r.createdAt <= until)).reduce<StoredRow | undefined>((a, r) => (!a || r.version > a.version ? r : a), undefined)
  const file = newest('file')
  if (!file) return []
  const company = storedTypeDefinition(file.definition)
  const before = newest('core', file.createdAt)
  return [...composeCoreType(core, company).unused, ...(before ? takenCompanyParts(core, storedTypeDefinition(before.definition), company) : [])]
}
