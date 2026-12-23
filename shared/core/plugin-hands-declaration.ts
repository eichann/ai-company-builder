/**
 * What a business plugin hands to each entrance (design 「業務の操作の口をひとつに」 12/20, rule 1 and 3, PR ②):
 * `hands` in `plugin.yaml` (contract 2, business plugins only).
 *
 * ```yaml
 * hands:
 *   bridge:                                   # the plugin's own screens (the only entrance today)
 *     mentor_resource:
 *       fields: [mentor, hours, cost]         # absent: every field, as before
 *       create:                               # records.create from the screen (only when written)
 *         fields: [mentor, hours]             # what the screen may fill (handed, server, not money)
 *         place: folder                       # company | folder | parent
 *     mentor: {}                              # every field, no create
 * ```
 *
 * - Without `hands`, or without an entrance in it, that entrance gets what it got before: for the bridge, every type
 *   of the plugin with every field the person reads; for `phone` and `mcp` (entrances not built yet), nothing.
 * - With it, only the types listed (each one of the plugin's own), and of each only the fields listed. A field not
 *   handed is never shown, searched, sorted, counted, summed or grouped by (the door, server/src/services/operations).
 *   An action the screen may call (`via: plugin`) on a type whose fields are narrowed uses only handed fields — its
 *   arguments, who may do it, whose turn it hands to —, and so does who may ask for a plugin operation: else whether
 *   it worked, or what it wrote, would tell the screen a field it does not get (checked here, with the package).
 * - `create` declares the one way a screen makes a record of the type: the fields it may fill, where the record goes
 *   (`place`), the state it starts in (`state`, else the type's initial) and the record links it may set (`links`).
 *   A create that needs approval is not declarable yet (refused with the reason): approval requests stay the core's.
 *
 * `handedTypes` is the one reading of it, for the server's door and the kit's checker alike.
 */
import type { ConnectorUse, PluginManifest } from './plugin-declaration'
import { strList, unknownKeys } from './plugin-declaration-rules'
import { isMoneyField, ONTOLOGY_NAME_RE, OK_FIELDS, reaches, type ActionDef, type Call, type TypeDefinition } from './record-types'

/** A person on a plugin's screen: the call a bridge makes. */
const ON_SCREEN: Call = { from: 'plugin', by: 'person' }
import { isYamlMap, type YamlValue } from './yaml-lite'

/** The entrances a plugin may hand to: its screens (`bridge`); the phone page and the official AI (later PRs). */
export const HAND_ENTRANCES = ['bridge', 'phone', 'mcp'] as const
export type HandEntrance = typeof HAND_ENTRANCES[number]
/** Where a record made from a screen goes: the whole company, a folder the screen names, or its parent's place. */
export const CREATE_PLACES = ['company', 'folder', 'parent'] as const
export type CreatePlace = typeof CREATE_PLACES[number]

export interface HandedCreate {
  fields: string[]
  links: string[]
  state: string | null
  place: CreatePlace
}
export interface HandedType {
  /** null: every field of the type. */
  fields: string[] | null
  create: HandedCreate | null
}
export type PluginHands = Partial<Record<HandEntrance, Record<string, HandedType>>>

const MAX_HANDED_FIELDS = 100

function nameList(where: string, v: YamlValue | undefined, err: (m: string) => void): string[] | null {
  const l = strList(v)
  if (!l || !l.every(n => ONTOLOGY_NAME_RE.test(n)) || l.length > MAX_HANDED_FIELDS) { err(`${where}は名前の並びで書いてください（${MAX_HANDED_FIELDS} 個まで）`); return null }
  if (new Set(l).size !== l.length) { err(`${where}に同じ名前が2回書かれています`); return null }
  return l
}

function parseCreate(where: string, v: YamlValue, err: (m: string) => void): HandedCreate | null {
  if (!isYamlMap(v)) { err(`${where}は { place, fields?, state?, links? } の形で書いてください`); return null }
  unknownKeys(`${where}: `, v, ['fields', 'place', 'state', 'links'], err, {
    approval: '承認が要る作成は、まだ書けません。つなぎ先の作る操作なら operations の via: [plugin] で承認をお願いできます',
    who: '作れる人は、その記録を置く場所に書ける人です（本体が決めます）',
  })
  const fields = v.fields === undefined ? [] : nameList(`${where}の fields `, v.fields, err)
  const links = v.links === undefined ? [] : nameList(`${where}の links `, v.links, err)
  if (typeof v.place !== 'string' || !(CREATE_PLACES as readonly string[]).includes(v.place)) {
    err(`${where}の place は ${CREATE_PLACES.join(' / ')} です（会社全体・画面が選ぶ部署・つながる親と同じ場所）`)
    return null
  }
  let state: string | null = null
  if (v.state !== undefined && v.state !== null) {
    if (typeof v.state !== 'string' || !ONTOLOGY_NAME_RE.test(v.state)) { err(`${where}の state は状態の名前です`); return null }
    state = v.state
  }
  return fields && links ? { fields, links, state, place: v.place as CreatePlace } : null
}

/** Parse `hands` (contract 2, business plugin). The types and fields named are checked with the package (`handsProblems`). */
export function parseHands(v: YamlValue | undefined, types: readonly string[], err: (m: string) => void): PluginHands | undefined {
  if (v === undefined) return undefined
  if (!isYamlMap(v)) { err(`hands は「入口（${HAND_ENTRANCES.join(' / ')}）: { 型: { fields?, create? } }」の形で書いてください`); return undefined }
  unknownKeys('hands: ', v, HAND_ENTRANCES, err)
  const hands: PluginHands = {}
  for (const entrance of HAND_ENTRANCES) {
    const raw = v[entrance]
    if (raw === undefined) continue
    if (!isYamlMap(raw)) { err(`hands の ${entrance} は「型: { fields?, create? }」の形で書いてください`); continue }
    const handed: Record<string, HandedType> = {}
    for (const [type, t] of Object.entries(raw)) {
      const where = `hands の ${entrance} の型「${type}」`
      // Only the plugin's own types: another business's needs its own declaration on both sides (design rule 3).
      if (!types.includes(type)) { err(`${where}は、このプラグインの types にありません（渡せるのは自分の型だけです）`); continue }
      if (t !== null && !isYamlMap(t)) { err(`${where}は { fields?, create? } の形で書いてください（全部の欄なら {}）`); continue }
      const m = t ?? {}
      unknownKeys(`${where}: `, m, ['fields', 'create'], err)
      const fields = m.fields === undefined ? null : nameList(`${where}の fields `, m.fields, err)
      let create: HandedCreate | null = null
      if (m.create !== undefined) {
        if (entrance !== 'bridge') err(`${where}の create は bridge（プラグインの画面）だけに書けます`)
        else create = parseCreate(`${where}の create`, m.create, err)
      }
      handed[type] = { fields, create }
    }
    hands[entrance] = handed
  }
  return hands
}

/** The fields of `def` an action reads or writes: its arguments, who may do it, whose turn it hands to, an OK's fields. */
function fieldsOfAction(def: TypeDefinition, a: ActionDef): string[] {
  const isField = (n: string) => Object.prototype.hasOwnProperty.call(def.fields, n)
  return [...new Set([
    ...Object.keys(a.args), ...(a.handTo !== null ? [a.handTo] : []), ...a.who, ...(a.okFrom ?? []), ...(a.aiOnRequest ?? []),
    ...Object.entries(a.whoUnless ?? {}).flatMap(([f, when]) => [f, ...Object.keys(when)]),
    ...(a.okFrom && a.okFrom.length > 0 ? [OK_FIELDS.by, OK_FIELDS.note] : []),
  ])].filter(isField)
}

/** What `hands` names that the plugin's type files do not have, or may not be filled by a create. */
export function handsProblems(hands: PluginHands | undefined, owned: Readonly<Record<string, TypeDefinition>>, uses: ConnectorUse | null = null): string[] {
  const errors: string[] = []
  for (const [entrance, handed] of Object.entries(hands ?? {})) {
    for (const [type, h] of Object.entries(handed ?? {})) {
      const def = Object.prototype.hasOwnProperty.call(owned, type) ? owned[type] : undefined
      if (!def) continue
      const where = `hands の ${entrance} の型「${type}」`
      for (const f of h.fields ?? []) if (!Object.prototype.hasOwnProperty.call(def.fields, f)) errors.push(`${where}の fields: 欄「${f}」は型にありません`)
      if (entrance === 'bridge' && h.fields !== null) {
        const handed = new Set(h.fields)
        for (const [aname, a] of Object.entries(def.actions)) {
          if (!reaches(a, ON_SCREEN)) continue
          for (const f of fieldsOfAction(def, a)) if (!handed.has(f)) errors.push(`${where}: 画面から使う操作「${aname}」は、渡していない欄「${f}」を使います（fields に足すか、操作の via から plugin を外してください）`)
        }
        // An operation only ever writes a record of a type the connector's objects become (`uses.objects`), so only
        // those types must hand its `who` field: a plugin's reports and notes are not asked to.
        const written = new Set(Object.values(uses?.objects ?? {}).map(o => o.recordType))
        for (const [opname, op] of Object.entries(uses?.operations ?? {})) {
          if (!reaches(op, ON_SCREEN) || !written.has(type)) continue
          for (const w of op.who) {
            if (Object.prototype.hasOwnProperty.call(def.fields, w) && !handed.has(w)) errors.push(`${where}: 画面から承認をお願いする操作「${opname}」の who「${w}」を渡していません`)
          }
        }
      }
      const c = h.create
      if (!c) continue
      for (const f of c.fields) {
        if (!Object.prototype.hasOwnProperty.call(def.fields, f) || def.fields[f].source !== 'server') errors.push(`${where}の create の fields: 「${f}」は型のサーバーの欄ではありません`)
        else if (isMoneyField(def, f)) errors.push(`${where}の create の fields: 「${f}」はお金の欄です。承認のお願いを通してだけ書けます`)
        else if (def.fields[f].onCreate) errors.push(`${where}の create の fields: 「${f}」は作る時に入れられない欄です（型の on_create: refuse）`)
        else if (h.fields !== null && !h.fields.includes(f)) errors.push(`${where}の create の fields: 「${f}」は渡す欄（fields）にありません`)
      }
      for (const l of c.links) {
        const link = Object.prototype.hasOwnProperty.call(def.links, l) ? def.links[l] : undefined
        if (!link || link.target === 'file' || link.targetIsInterface) errors.push(`${where}の create の links: 「${l}」は型の記録へのつながりではありません`)
        else if (!Object.prototype.hasOwnProperty.call(handed ?? {}, link.target)) errors.push(`${where}の create の links: 「${l}」のつながる先の型「${link.target}」を渡していません`)
      }
      if (c.state !== null && c.state !== def.initial && !(def.createStates ?? []).includes(c.state)) errors.push(`${where}の create の state: 「${c.state}」は作る時に始められる状態ではありません`)
      if (c.place === 'parent') {
        if (!def.placeFollows) errors.push(`${where}の create の place: parent は、親に従う型（place_follows）だけです`)
        else if (!c.links.includes(def.placeFollows)) errors.push(`${where}の create の place: parent には links に「${def.placeFollows}」が要ります`)
      }
    }
  }
  return errors
}

/**
 * The one reading of `hands` for an entrance (the server's door and the kit's checker): each type handed, with the
 * fields handed (null: every field) and its create. Without `hands`, or without the entrance in it: the bridge gets
 * every type of the plugin with every field (as before `hands`), any other entrance nothing.
 */
export function handedTypes(manifest: Pick<PluginManifest, 'types' | 'hands'>, entrance: HandEntrance): ReadonlyMap<string, HandedType> {
  const declared = manifest.hands?.[entrance]
  if (declared === undefined) {
    return new Map(entrance === 'bridge' ? manifest.types.map(t => [t, { fields: null, create: null }]) : [])
  }
  return new Map(Object.entries(declared).filter(([t]) => manifest.types.includes(t)))
}
