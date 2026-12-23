/**
 * The demo's 「外のサービスでの見え方」 window (design 「外での見え方の窓」 12/22, Codex's corrections taken): a record as
 * the connected service would list it, the fields ACB wrote there during the demo marked. One part for every service —
 * the kit names none: the window's title is the connector declaration's own `label`, the field headings the script's
 * (`headings:`, words the FDE took from the service's public help) or the type's labels. No logo, no copy of a screen.
 *
 * What it may show is the mapping's (読み替え表): only fields the mapping reads from the outside. The mark only where an
 * outside write went through in this demo (the practice company's `outsideWritesOf`: a change written there, or written
 * back) — never a type's action, nor an approval only asked; a field whose write waits for an approval says so, unmarked.
 * Values as people read them (a person by name, a choice by its label, money in yen); an id is never shown (「—」).
 *
 * The script declares, at its top, one look per outside object it shows, and a step opens one record's:
 *
 *   outside:
 *     deal:                                     # an object of the mapping
 *       layout: side                            # headings and values side by side (the one layout for now)
 *       fields: [confidence, next_step, amount] # the order; mapped fields only
 *       headings: { confidence: 取引の確度 }       # optional; the service's own words for a field
 *   steps:
 *     - title: 外の側から見る
 *       outside: deal-000001                    # the sample record whose window is shown beside the step
 *
 * Pure: the script reader resolves the looks (`readOutsideLooks`), the demo page draws the rows (`outsideRows`).
 */
import { isYamlMap, parseYamlLite } from '../../../shared/core/yaml-lite'
import type { LedgerValue, TypeDefinition } from '../contract'
import type { Loaded } from '../load'

export const OUTSIDE_LAYOUTS = ['side'] as const
export type OutsideLayout = (typeof OUTSIDE_LAYOUTS)[number]
/** A heading is a few words. */
export const OUTSIDE_HEADING_MAX = 30

/** One outside object's look, resolved against the mapping (what the page gets: no mapping, no people table). */
export interface OutsideLookSpec {
  object: string
  /** The ACB type its records are. */
  type: string
  /** The connector's display name (its declaration's `label`). */
  service: string
  layout: OutsideLayout
  fields: Array<{ field: string; heading: string }>
}

/** One write to the outside service the practice company kept: when, and the values it wrote. */
export interface OutsideWrite { recordId: string; at: string; fields: Record<string, LedgerValue> }

export interface OutsideRow {
  field: string
  heading: string
  value: string
  /** When ACB wrote this field outside in the demo (its last write); null: the demo did not write it. */
  wroteAt: string | null
  /** A write of this field waits for someone's approval (nothing was written outside yet). */
  waiting: boolean
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = <T>(o: Record<string, T> | undefined, k: string): T | undefined => (o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

/** The window's title and the line under it (the same for every service). */
export const outsideTitle = (service: string) => `${service}での見え方（イメージ）`
export const OUTSIDE_NOTE = '色の付いた所が、このデモの中で ACB から書いた所です。作った絵で、本物の画面ではありません。'
export const OUTSIDE_WAITING = '承認を待っています（まだ書いていません）'

/**
 * The script's top `outside:` against the plugin: each look an object of the mapping, its fields ones the mapping reads
 * from the outside. Problems are sentences for the FDE.
 */
export function readOutsideLooks(raw: unknown, loaded: Pick<Loaded, 'world' | 'check' | 'outsideLabel'>, out: string[]): OutsideLookSpec[] {
  if (raw === undefined) return []
  const { manifest } = loaded.world
  if (!manifest.uses || loaded.outsideLabel === null) {
    out.push('outside（外のサービスでの見え方）は、つなぎ先を使うプラグインで、見本データの real.connector に練習用のつなぎ先がある時だけ書けます')
    return []
  }
  const text = loaded.check.pkg.mapping
  if (text === null) { out.push('outside を書くには、読み替え表（mapping.yaml）が要ります'); return [] }
  // Only which fields each object reads from the outside: the rest of the mapping (its people tables, which a company
  // adds to its own copy) is the checker's to judge, not the window's.
  const yaml = parseYamlLite(text)
  if (!yaml.ok || !isYamlMap(yaml.value)) { out.push('読み替え表（mapping.yaml）が読めません（acb-kit check で確かめてください）'); return [] }
  const mappedObjects = Object.fromEntries(Object.entries(yaml.value)
    .filter(([, o]) => isYamlMap(o) && isYamlMap(o.fields))
    .map(([name, o]) => [name, Object.keys((o as { fields: Record<string, unknown> }).fields)]))
  if (!isObj(raw)) { out.push('outside は「外の物の名前: { layout, fields, headings }」の形で書いてください'); return [] }
  const looks: OutsideLookSpec[] = []
  for (const [object, spec] of Object.entries(raw)) {
    const where = `outside の ${object}`
    const mapped = own(mappedObjects, object)
    const type = own(manifest.objects, object)?.recordType ?? null
    if (!mapped || type === null) { out.push(`${where}: 読み替え表に、記録になる外の物「${object}」がありません（${Object.keys(mappedObjects).join('・') || 'ありません'}）`); continue }
    if (!isObj(spec)) { out.push(`${where}: { layout: side, fields: [欄, …] } の形で書いてください`); continue }
    const extra = Object.keys(spec).filter(k => !['layout', 'fields', 'headings'].includes(k))
    if (extra.length) { out.push(`${where}: 「${extra.join('」「')}」は書けません（layout・fields・headings）`); continue }
    const layout = spec.layout ?? 'side'
    if (!(OUTSIDE_LAYOUTS as readonly unknown[]).includes(layout)) { out.push(`${where}: layout は ${OUTSIDE_LAYOUTS.join(' か ')} です`); continue }
    const fields = Array.isArray(spec.fields) && spec.fields.length > 0 && spec.fields.every(f => typeof f === 'string') ? spec.fields as string[] : null
    if (!fields) { out.push(`${where}: fields に、見せる欄の名前を並べてください`); continue }
    const notMapped = fields.filter(f => !mapped.includes(f) || f === 'title')
    if (notMapped.length) { out.push(`${where}: 「${notMapped.join('」「')}」は、読み替え表が外から読んでいない欄です（見せられるのは ${mapped.filter(f => f !== 'title').join('・')}。題名は窓の上に出ます）`); continue }
    const headings = spec.headings ?? {}
    if (!isObj(headings)) { out.push(`${where}: headings は { 欄: そのサービスでの見出し } の形で書いてください`); continue }
    const bad = Object.entries(headings).filter(([f, h]) => !fields.includes(f) || typeof h !== 'string' || h.trim() === '' || h.length > OUTSIDE_HEADING_MAX)
    if (bad.length) { out.push(`${where}: headings の「${bad.map(([f]) => f).join('」「')}」は、fields にある欄の、${OUTSIDE_HEADING_MAX} 文字までの見出しで書いてください`); continue }
    const def = loaded.world.types.get(type)
    looks.push({
      object, type, service: loaded.outsideLabel, layout: layout as OutsideLayout,
      fields: fields.map(field => ({ field, heading: (own(headings, field) as string | undefined)?.trim() ?? def?.fields[field]?.label ?? field })),
    })
  }
  return looks
}

/** A value as people read it in the window: a person by name, a choice by its label, money in yen; never an id. */
export function outsideValue(def: TypeDefinition | undefined, field: string, v: LedgerValue | undefined, nameOf: (id: string) => string | null): string {
  if (v === null || v === undefined || v === '') return '—'
  const f = def?.fields[field]
  if (f?.kind === 'person') return typeof v === 'string' ? nameOf(v) ?? '—' : '—'
  if (f?.kind === 'record') return '—'
  if (f?.kind === 'choice' && typeof v === 'string') return own(f.optionLabels ?? undefined, v) ?? v
  if (typeof v === 'number') return f?.money ? `${v.toLocaleString('ja-JP')}円` : v.toLocaleString('ja-JP')
  if (typeof v === 'boolean') return v ? 'はい' : 'いいえ'
  return v
}

/**
 * The window's rows for one record: a field ACB wrote outside in the demo shows that write's value, marked, with its
 * time; one whose write waits for an approval says so; the others show the value the import read (`imported`: the
 * sample's record as it was, not as ACB changed it since — a change kept in ACB only never reaches the outside).
 */
export function outsideRows(
  look: OutsideLookSpec, imported: { id: string; fields?: Record<string, LedgerValue | undefined> }, writes: readonly OutsideWrite[],
  waiting: ReadonlySet<string>, def: TypeDefinition | undefined, nameOf: (id: string) => string | null,
): OutsideRow[] {
  return look.fields.map(({ field, heading }) => {
    const last = [...writes].reverse().find(w => w.recordId === imported.id && Object.prototype.hasOwnProperty.call(w.fields, field))
    if (last) return { field, heading, value: outsideValue(def, field, last.fields[field], nameOf), wroteAt: last.at, waiting: false }
    if (waiting.has(field)) return { field, heading, value: outsideValue(def, field, imported.fields?.[field], nameOf), wroteAt: null, waiting: true }
    return { field, heading, value: outsideValue(def, field, imported.fields?.[field], nameOf), wroteAt: null, waiting: false }
  })
}
