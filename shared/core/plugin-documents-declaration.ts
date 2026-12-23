/**
 * A business plugin's documents (`documents` in `plugin.yaml`, contract 2; design 「資料を作る」 12/24): a page of the
 * package filled from one record — a quote, an order form — with the amounts computed by the plugin's own 業務の関数.
 *
 * ```yaml
 * documents:
 *   quote:
 *     label: 見積書
 *     type: deal                       # the record it is made from: one of the plugin's own types
 *     template: ui/quote.html
 *     compute: quote_total             # the plugin's 業務の関数, on
 *     input: { plan: plan, seats: seats }  # its input: the record's field
 * ```
 *
 * The page says where each value goes, on an element with nothing in it, the mark last:
 * - `<span class="to" data-acb-value="field.customer_name"></span>` — a field of the record;
 * - `<td data-acb-value="answer.total"></td>` — a value of the function's answer;
 * - `<template data-acb-each="answer.lines"><tr><td data-acb-value="item.name"></td></tr></template>` — once per item
 *   of a list of the answer.
 *
 * Nothing else can be put in: a caller names the record and the document, never a value (door: `compute.document`).
 * Values go in as text only, no script of the page runs, nothing is loaded from outside, and a document with an empty place is not made.
 */
import type { PluginCompute } from './plugin-compute-declaration'
import { isStr, unknownKeys } from './plugin-declaration-rules'
import { ONTOLOGY_NAME_RE, type FieldDef, type FieldKind, type TypeDefinition } from './record-types'
import { isYamlMap, type YamlValue } from './yaml-lite'

export interface PluginDocument {
  label: string
  type: string
  /** A page under `ui/`. */
  template: string
  compute: string
  /** The function's input → the field of the record it comes from. */
  input: Record<string, string>
}

export const DOCUMENT_LIMITS = { documents: 10, label: 40 } as const
const TEMPLATE_RE = /^ui\/[A-Za-z0-9_/-]+\.html$/

const own = <T>(o: Readonly<Record<string, T>>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

export function parseDocuments(v: YamlValue | undefined, err: (m: string) => void): Record<string, PluginDocument> | undefined {
  if (v === undefined) return undefined
  if (!isYamlMap(v)) { err('documents は「資料の名前: { label, type, template, compute, input }」の形で書いてください'); return undefined }
  if (Object.keys(v).length > DOCUMENT_LIMITS.documents) err(`documents は ${DOCUMENT_LIMITS.documents} 個までです`)
  const out: Record<string, PluginDocument> = {}
  for (const [name, d] of Object.entries(v)) {
    const where = `資料「${name}」`
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`資料の名前「${name}」は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(d)) { err(`${where}は { label, type, template, compute, input } の形で書いてください`); continue }
    unknownKeys(`${where}: `, d, ['label', 'type', 'template', 'compute', 'input'], err, {
      values: '値は書けません。資料に入るのは、記録の欄と業務の関数の答えだけです',
    })
    const { label, type, template, compute } = d
    if (!isStr(label) || (label as string).length > DOCUMENT_LIMITS.label) { err(`${where}の label（画面に出す名前、${DOCUMENT_LIMITS.label}文字まで）を書いてください`); continue }
    if (typeof type !== 'string' || !ONTOLOGY_NAME_RE.test(type)) { err(`${where}の type は型の名前です`); continue }
    if (typeof template !== 'string' || !TEMPLATE_RE.test(template)) { err(`${where}の template は ui/ の中の .html です（例: ui/quote.html）`); continue }
    if (typeof compute !== 'string' || !ONTOLOGY_NAME_RE.test(compute)) { err(`${where}の compute は業務の関数の名前です`); continue }
    const input = d.input ?? {}
    if (!isYamlMap(input) || !Object.values(input).every(f => typeof f === 'string')) { err(`${where}の input は「関数の input の名前: 記録の欄の名前」です`); continue }
    out[name] = { label: label as string, type, template, compute, input: input as Record<string, string> }
  }
  return out
}

// ── the page ────────────────────────────────────────────────────────────────────────────────────

/** An element with nothing in it, its mark last. */
const VALUE_RE = /<(span|p|div|td|th|li|dd|h[1-6]|strong|b)((?:\s+[a-z-]+="[^"<>]*")*)\s+data-acb-value="([a-z]+)\.([a-z][a-z0-9_]*)"><\/\1>/g
const EACH_RE = /<template data-acb-each="answer\.([a-z][a-z0-9_]*)">([\s\S]*?)<\/template>/g
/** What would run, load another page or read the marks as its own text. */
const NOT_ALLOWED_RE = /<(script|iframe|object|embed|base|link|form|textarea|noscript|xmp|plaintext)\b|http-equiv/i
/** Where a mark would be text of the page itself, not a place on it. */
const NO_MARKS_RE = /<!--[\s\S]*?-->|<(style|title)\b[\s\S]*?<\/\1\s*>/gi
/** How a page starts, exactly: so the line below lands in its real head, before anything the page holds. */
const START_RE = /^<!doctype html>\s*<html(?: lang="[A-Za-z-]+")?>\s*<head>/i
/** Put at the start of the page's head: whatever the page or a value holds, nothing in it runs and nothing is loaded from outside, wherever the file is opened. */
const PAGE_RULES = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`
/** What a page would load from elsewhere (left out by the line above): a picture, a style or a font that is not `data:`. A link to press is none. */
const LOADS_RE = /(?<![\w-])(?:src|srcset|poster|background)\s*=(?!["'\s]*data:)|url\((?!["'\s]*(?:data:|#))|@import\b/i

/** The field kinds a page can show as the words a person reads. */
const SHOWN_FIELD_KINDS: readonly FieldKind[] = ['text', 'long_text', 'number', 'date', 'choice']
/** The field kinds each kind of input takes. */
const INPUT_FROM: Readonly<Record<string, readonly FieldKind[]>> = { number: ['number'], text: ['text', 'long_text', 'choice'], date: ['date'], boolean: ['boolean'] }
const SHOWN_ANSWER_KINDS = ['number', 'text', 'date']

/** What is wrong with one document against the package it is in ([] = fine). `handed`: the fields the screen is handed (null: all). */
function documentProblems(where: string, d: PluginDocument, def: TypeDefinition, handed: readonly string[] | null, c: PluginCompute, page: string): string[] {
  const errors: string[] = []
  const field = (name: string, kinds: readonly FieldKind[], use: string) => {
    const f = own(def.fields, name)
    if (!f || f.source !== 'server') errors.push(`${where}の${use}「${name}」は、型「${d.type}」のサーバーにある欄ではありません`)
    else if (handed !== null && !handed.includes(name)) errors.push(`${where}の${use}「${name}」は、画面に渡していない欄です（hands の bridge に足してください）`)
    else if (!kinds.includes(f.kind)) errors.push(`${where}の${use}「${name}」に使えるのは ${kinds.join(' / ')} の欄です`)
  }
  for (const [name, from] of Object.entries(d.input)) {
    const spec = own(c.input, name)
    if (!spec) errors.push(`${where}の input「${name}」は、業務の関数「${d.compute}」の input にありません`)
    else field(from, INPUT_FROM[spec.kind], '欄')
  }
  for (const name of Object.keys(c.input)) if (!own(d.input, name)) errors.push(`${where}の input に「${name}」（業務の関数「${d.compute}」の input）の欄を書いてください`)

  if (!START_RE.test(page)) errors.push(`${where}の ${d.template} は、<!doctype html><html lang="ja"><head> で始めてください（その前に何も書けません）`)
  const bad = NOT_ALLOWED_RE.exec(page)
  if (bad) errors.push(`${where}の ${d.template} に ${bad[0]} は使えません（プログラムやほかのページは入れられません）`)
  if (LOADS_RE.test(page)) errors.push(`${where}の ${d.template} は、ほかのファイルや外のアドレスを読み込めません（画像とフォントは data: で中に入れ、見た目は <style> に書いてください）`)
  const marks = (text: string, item: Readonly<Record<string, string>> | null): string => text.replace(VALUE_RE, (_all, _tag, _attrs, from: string, name: string) => {
    if (from === 'field') field(name, SHOWN_FIELD_KINDS, '欄')
    else {
      const kind = from === 'answer' ? own(c.output, name)?.kind : from === 'item' && item ? own(item, name) : undefined
      if (kind === undefined || !SHOWN_ANSWER_KINDS.includes(kind)) errors.push(`${where}の ${d.template} の「${from}.${name}」は、業務の関数「${d.compute}」の答えの ${SHOWN_ANSWER_KINDS.join(' / ')} ではありません`)
    }
    return ''
  })
  const rest = marks(page.replace(EACH_RE, (_all, name: string, row: string) => {
    const list = own(c.output, name)
    if (list?.kind !== 'list') { errors.push(`${where}の ${d.template} の「answer.${name}」は、業務の関数「${d.compute}」の答えの並びではありません`); return '' }
    return marks(row, list.of)
  }), null)
  if (rest.includes('data-acb-')) errors.push(`${where}の ${d.template} の印の書き方が違います。中身のない要素の最後に書いてください（例: <td data-acb-value="answer.total"></td>）`)
  if ([...page.matchAll(NO_MARKS_RE)].some(m => m[0].includes('data-acb-'))) errors.push(`${where}の ${d.template} の印は、<title>・<style>・コメントの中には書けません`)
  return errors
}

/** The documents against the package: `pages` is the text of the package's `ui/*.html`; `handed`, the types and fields the screen is handed. */
export function documentsProblems(
  documents: Readonly<Record<string, PluginDocument>> | undefined, bridge: number | null, owned: Readonly<Record<string, TypeDefinition>>,
  handed: ReadonlyMap<string, { fields: readonly string[] | null }>, compute: Readonly<Record<string, PluginCompute>>, pages: Readonly<Record<string, string>>,
): string[] {
  if (documents === undefined) return []
  const errors = bridge === null || bridge < 4 ? ['資料（documents）を使う包みは、ui の bridge を 4 にしてください'] : []
  for (const [name, d] of Object.entries(documents)) {
    const where = `資料「${name}」`
    const def = own(owned, d.type)
    const c = own(compute, d.compute)
    const page = own(pages, d.template)
    const hand = handed.get(d.type)
    if (!def || !hand) { errors.push(`${where}の type「${d.type}」は、画面に渡しているこのプラグインの型ではありません`); continue }
    if (!c) { errors.push(`${where}の compute「${d.compute}」がありません`); continue }
    if (page === undefined) { errors.push(`${where}の template「${d.template}」がありません`); continue }
    errors.push(...documentProblems(where, d, def, hand.fields, c, page))
  }
  return errors
}

// ── filling it ──────────────────────────────────────────────────────────────────────────────────

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})/

/** A value as the words on the page: 1,234,000 / 2027年1月9日 / a choice's label. */
function words(v: unknown, kind: string, field?: FieldDef): string {
  if (typeof v === 'number') return v.toLocaleString('ja-JP', { maximumFractionDigits: 10 })
  const text = String(v)
  const day = kind === 'date' ? DAY_RE.exec(text) : null
  if (day) return `${Number(day[1])}年${Number(day[2])}月${Number(day[3])}日`
  return own(field?.optionLabels ?? {}, text) ?? text
}

const isEmpty = (v: unknown) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '')
/** The refusal's words: what the person fills in, by the names they see. */
export const documentEmptyText = (label: string, names: readonly string[]): string => `${names.map(n => `「${n}」`).join('')}が空なので、${label}を作れません。入れてから、もう一度押してください。`

/** The function's input from the record's fields, or the labels of those that are empty (a price is never computed on a gap). */
export function documentInput(d: PluginDocument, def: TypeDefinition, fields: Readonly<Record<string, unknown>>): { input: Record<string, unknown> } | { empty: string[] } {
  const empty = Object.values(d.input).filter(f => isEmpty(own(fields, f)))
  if (empty.length > 0) return { empty: [...new Set(empty.map(f => own(def.fields, f)?.label ?? f))] }
  return { input: Object.fromEntries(Object.entries(d.input).map(([name, f]) => [name, fields[f]])) }
}

/** The page with every place filled, or the names of the places with no value. `page` is one `documentsProblems` passed. */
export function fillDocument(page: string, def: TypeDefinition, c: PluginCompute, fields: Readonly<Record<string, unknown>>, answer: Readonly<Record<string, unknown>>): { html: string } | { empty: string[] } {
  const empty = new Set<string>()
  const put = (text: string, item: Readonly<Record<string, unknown>>, kinds: Readonly<Record<string, string>>) => text.replace(VALUE_RE, (_all, tag: string, attrs: string, from: string, name: string) => {
    const field = from === 'field' ? own(def.fields, name) : undefined
    const v = own(from === 'field' ? fields : from === 'answer' ? answer : item, name)
    // An answer's empty text is the function's own word (a line without a note); a field's is a gap to fill.
    if (from === 'field' ? isEmpty(v) : v === null || v === undefined) { empty.add(field?.label ?? name); return '' }
    const kind = field?.kind ?? (from === 'answer' ? own(c.output, name)?.kind : own(kinds, name)) ?? 'text'
    return `<${tag}${attrs}>${words(v, kind, field).replace(/[&<>"']/g, ch => ESCAPES[ch])}</${tag}>`
  })
  // Split first: a value put in a row is never read as a mark of the page.
  const html = page.split(EACH_RE).map((part, i, parts) => {
    if (i % 3 === 0) return put(part, {}, {})
    if (i % 3 === 1) return ''
    const list = parts[i - 1]
    const spec = own(c.output, list)
    const items = own(answer, list)
    if (spec?.kind !== 'list' || !Array.isArray(items) || items.length === 0) { empty.add(list); return '' }
    return items.map(item => put(part, item as Record<string, unknown>, spec.of)).join('')
  }).join('')
  return empty.size > 0 ? { empty: [...empty] } : { html: html.replace(START_RE, start => start + PAGE_RULES) }
}
