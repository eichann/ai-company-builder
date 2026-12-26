// これを外すと起きる事故：本人には読めても、プラグインが渡すと宣言していない欄が、画面への答え（一覧・詳細・変更の前後）にそのまま出る。設計「業務の操作の口をひとつに」の決まり1（#1347）
/**
 * What a read operation hands back (design 「業務の操作の口をひとつに」 rule 1, PR ②): a record built **new** from the
 * fields the plugin hands to this entrance (`hands`, shared/core/plugin-hands-declaration.ts) — never the record the
 * core read, with fields taken away. `Handed` values are made only here (shared/guardrails/gates/handed.mjs: a cast
 * into one elsewhere is a lint error), so an operation's tools cannot answer with a core row by forgetting a step.
 *
 * The record's own facts (id, type, title, summary, state, version, the notices) are handed with it, as on every
 * screen that lists the record; only `fields` is narrowed. Without a narrowing (`null`: the bridge without `hands`)
 * every field is copied, so a plugin that declares nothing reads what it read before.
 */
import type { RecordFieldValue, RecordLinkView, RecordSummary } from '../../../shared/types/records'

declare const handedMark: unique symbol
/** A record built from the handed fields only (made by `handedRecord` alone). */
export type HandedRecord = RecordSummary & { readonly [handedMark]: true }

/** The handed fields of a type: a set, or null for every field. */
export type HandedFields = ReadonlySet<string> | null

export interface HandedQueryResult { total: number; records: HandedRecord[]; more?: true }
export interface HandedLink { name: string; direction: RecordLinkView['direction']; record: HandedRecord; fixed?: true; origin?: true }
export interface HandedDetail { record: HandedRecord; links: HandedLink[] }

/**
 * Every key of a record, and whether it is copied as it is (`true`) — `fields` is narrowed below, `tellNow` stays here. A key added to
 * `RecordSummary` fails to compile here until it is decided whether a screen may get it.
 */
const COPIED: { readonly [K in keyof RecordSummary]-?: K extends 'fields' | 'tellNow' ? false : true } = {
  id: true, type: true, typeVersion: true, title: true, summary: true, path: true, state: true, fields: false, version: true, updatedAt: true,
  fromOldConnection: true, notice: true, exceptionNotice: true, proposalNotice: true, personal: true, membersOnly: true, reduced: true,
  reducedNotice: true, actingFor: true, waitOver: true, waitCameBack: true,
  // For the app's own Mac notifications alone (notice-marks.ts).
  tellNow: false,
}

/** Whether a field of the record may be handed (by name). */
export const isHanded = (fields: HandedFields, name: string): boolean => fields === null || fields.has(name)

/** The record as handed: its own facts, and of its fields only the handed ones. */
export function handedRecord(r: RecordSummary, fields: HandedFields): HandedRecord {
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(COPIED) as Array<keyof RecordSummary>) {
    if (COPIED[k] && Object.prototype.hasOwnProperty.call(r, k) && r[k] !== undefined) out[k] = r[k]
  }
  const handed: Record<string, RecordFieldValue> = {}
  for (const [name, value] of Object.entries(r.fields ?? {})) if (isHanded(fields, name)) handed[name] = value
  out.fields = handed
  return out as unknown as HandedRecord
}

/** A record link as handed: its name, side and marks, and the linked record built from its handed fields. */
export function handedLink(l: RecordLinkView & { record: RecordSummary }, fields: HandedFields): HandedLink {
  return { name: l.name, direction: l.direction, record: handedRecord(l.record, fields), ...(l.fixed ? { fixed: true as const } : {}), ...(l.origin ? { origin: true as const } : {}) }
}
