/**
 * A business plugin's sheets (design 「係数表のセルを書く op」 12/22 §9): `sheets` in `plugin.yaml` (contract 2,
 * business plugins only) — which fields of which type the core copies into **ACB's own tab** of a company's
 * spreadsheet, so a person's sheet can refer to it.
 *
 * ```yaml
 * sheets:
 *   forecast:                      # the sheet's name inside the plugin
 *     label: 係数表
 *     type: deal                   # one of the plugin's own types
 *     fields: [confidence, amount] # server fields: short text, number, date or choice
 * ```
 *
 * - The plugin declares the shape only. Which file and which tab is the company's, chosen and approved by an admin.
 * - A cell holds only the record's **current value** of a declared field (a choice in its shown word): no value is ever
 *   taken from a caller.
 * - Each row is one record, found by the record's own id (never an outside id: it can change or be reused). The row
 *   is `[record id, title, …fields in the declared order]`; the header row is written by the core.
 *
 * `sheetColumns` is the one reading of a row's shape, for the server and its tests alike.
 */
import type { FieldDef, FieldKind, TypeDefinition } from './record-types'
import { ONTOLOGY_NAME_RE } from './record-types'
import { isStr, strList, unknownKeys } from './plugin-declaration-rules'
import { isYamlMap, type YamlValue } from './yaml-lite'

export interface PluginSheet {
  label: string
  type: string
  fields: string[]
}

export const SHEET_LIMITS = { sheets: 5, fields: 20, label: 40 } as const

/** The field kinds a cell can hold as one plain value. */
export const SHEET_FIELD_KINDS: readonly FieldKind[] = ['text', 'number', 'date', 'choice']

/** The two columns every row starts with (the core's, before the declared fields). */
export const SHEET_KEY_HEADER = 'ACB の番号'
export const SHEET_TITLE_HEADER = '名前'
/** What whoever edits ACB's own tab by hand is warned of (the file's own dialog shows it): the one wording the relay lets through. */
export const SHEET_TAB_WARNING = 'ACB が書く欄です。手で直すと、ACB の記録とずれます。直すときは ACB の記録を直してください。'

export function parseSheets(v: YamlValue | undefined, err: (m: string) => void): Record<string, PluginSheet> | undefined {
  if (v === undefined) return undefined
  if (!isYamlMap(v)) { err('sheets は「表の名前: { label, type, fields }」の形で書いてください'); return undefined }
  if (Object.keys(v).length > SHEET_LIMITS.sheets) err(`sheets は ${SHEET_LIMITS.sheets} 個までです`)
  const out: Record<string, PluginSheet> = {}
  for (const [name, s] of Object.entries(v)) {
    const where = `表「${name}」`
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`表の名前「${name}」は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(s)) { err(`${where}は { label, type, fields } の形で書いてください`); continue }
    unknownKeys(`${where}: `, s, ['label', 'type', 'fields'], err, {
      columns: '列の場所は書けません。ACB の写しのタブの列は ACB が決めます（係数表はそのタブを参照します）',
      row_key: '行は記録の番号で探します。外の道具の番号は変わることがあるため使いません',
      auto: 'AI の自動の回が写すかどうかは、表の宣言では決めません',
      values: '表に書くのは記録の今の値だけです。値は書けません',
    })
    if (!isStr(s.label) || (s.label as string).length > SHEET_LIMITS.label) err(`${where}の label（画面に出す名前、${SHEET_LIMITS.label}文字まで）を書いてください`)
    if (typeof s.type !== 'string' || !ONTOLOGY_NAME_RE.test(s.type)) err(`${where}の type は型の名前です`)
    const fields = strList(s.fields)
    if (!fields || fields.length === 0 || fields.length > SHEET_LIMITS.fields) err(`${where}の fields は欄の名前の並び（1〜${SHEET_LIMITS.fields} 個）です`)
    else if (new Set(fields).size !== fields.length) err(`${where}の fields に同じ欄が2回書かれています`)
    if (isStr(s.label) && typeof s.type === 'string' && fields) out[name] = { label: s.label as string, type: s.type, fields }
  }
  return out
}

/** A declared sheet against the plugin's own types: the type is one of them, and each field a plain server field of it. */
export function sheetsProblems(sheets: Readonly<Record<string, PluginSheet>> | undefined, owned: Readonly<Record<string, TypeDefinition>>): string[] {
  const errors: string[] = []
  for (const [name, s] of Object.entries(sheets ?? {})) {
    const def = Object.prototype.hasOwnProperty.call(owned, s.type) ? owned[s.type] : undefined
    if (!def) { errors.push(`表「${name}」の type「${s.type}」は、このプラグインの型ではありません`); continue }
    for (const f of s.fields) {
      const field = Object.prototype.hasOwnProperty.call(def.fields, f) ? def.fields[f] : undefined
      if (!field) errors.push(`表「${name}」の欄「${f}」は、型「${s.type}」の欄ではありません`)
      else if (field.source !== 'server') errors.push(`表「${name}」の欄「${f}」: 写せるのはサーバーにある欄（source: server）だけです`)
      else if (!SHEET_FIELD_KINDS.includes(field.kind)) errors.push(`表「${name}」の欄「${f}」: 写せるのは ${SHEET_FIELD_KINDS.join(' / ')} の欄だけです`)
    }
  }
  return errors
}

/** The header row of ACB's own tab for a sheet: the key, the title, then each field's label (declared order). */
export function sheetColumns(sheet: PluginSheet, def: TypeDefinition): string[] {
  return [SHEET_KEY_HEADER, SHEET_TITLE_HEADER, ...sheet.fields.map(f => def.fields[f]?.label ?? f)]
}

/**
 * One cell from a record's stored field value: a number stays a number, anything else is text, whole (never cut: a
 * cell is the value or is not written). Cells are sent as typed values (never as something typed in), so a text
 * starting with `=` is never read as a formula. Absent → an empty text (the value was removed). A choice is written in
 * the word people see (`option_labels`; 「高」, never `high`): the company's own tables look it up by that word. A choice
 * without one is written as it is.
 */
export type SheetCell = { number: number } | { text: string }
/** The longest text one cell holds (the spreadsheet's own limit): a longer value is not copied. */
export const SHEET_TEXT_MAX = 50000
export function sheetCell(v: unknown, field?: Pick<FieldDef, 'optionLabels'>): SheetCell {
  const labels = field?.optionLabels
  if (labels && typeof v === 'string' && Object.prototype.hasOwnProperty.call(labels, v)) return { text: labels[v] }
  if (typeof v === 'number' && Number.isFinite(v)) return { number: v }
  if (v === null || v === undefined || typeof v === 'number') return { text: '' }
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return { text: s }
}

/**
 * What an admin's approval of a destination is bound to: the type and each field's name, label and kind in order.
 * A plugin version that changes any of them lapses the approval (the tab would mean something else).
 */
export function sheetShape(sheet: PluginSheet, def: TypeDefinition): string {
  return JSON.stringify({ type: sheet.type, fields: sheet.fields.map(f => [f, def.fields[f]?.label ?? null, def.fields[f]?.kind ?? null]) })
}
