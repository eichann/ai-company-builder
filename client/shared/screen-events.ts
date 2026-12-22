/**
 * The consultation's AI and the plugin screen on view (係 C2; run-event contract version 2, #1386): the AI puts a mark
 * on the screen's fields (`consult_show` with the core's shape `acb_marks`); the screen reads it with `consult.events`.
 * Never the question or the answer, never a value, never free text: a mark is a record id, field names and one of three
 * fixed kinds. Pure: main decides a mark (`markFor`), the renderer and the bridge read what travels.
 */
import { ONTOLOGY_NAME_RE } from '../../shared/core/record-types'
import { isObj, isRecordId } from '../../shared/types/plugin-bridge-args'

/** The reply's transient data part (main → renderer): never stored in the transcript. */
export const SCREEN_EVENT_PART_TYPE = 'data-screen-event'
/** The core's own shape of a `consult_show` (a plugin's shapes are its own names; this one is ACB's). */
export const MARKS_SHAPE = 'acb_marks'
export const SCREEN_MARKS = ['look', 'check', 'changed'] as const
export type ScreenMarkKind = typeof SCREEN_MARKS[number]
export const SCREEN_MARK_MAX_FIELDS = 20

export interface ScreenMark { recordId: string; fields: string[]; mark: ScreenMarkKind }
/** What travels from main to the renderer, and (with `seq`) to the screen. */
export interface ScreenEvent { kind: 'consult_show'; consultId: string; shape: typeof MARKS_SHAPE; data: ScreenMark }

const CONSULT_ID_RE = /^consult-[a-z0-9-]{8,64}$/
const isNames = (v: unknown, max: number): v is string[] =>
  Array.isArray(v) && v.length <= max && v.every(f => typeof f === 'string' && ONTOLOGY_NAME_RE.test(f))

/** The AI's input to the mark tool, exactly. */
export function readMarkInput(v: unknown): ScreenMark | null {
  if (!isObj(v) || Object.keys(v).some(k => !['recordId', 'fields', 'mark'].includes(k))) return null
  if (!isRecordId(v.recordId) || !isNames(v.fields, SCREEN_MARK_MAX_FIELDS) || !(SCREEN_MARKS as readonly unknown[]).includes(v.mark)) return null
  return { recordId: v.recordId, fields: [...new Set(v.fields)], mark: v.mark as ScreenMarkKind }
}

/** A streamed part's data, exactly (the renderer trusts nothing of the stream's shape). */
export function readScreenEvent(v: unknown): ScreenEvent | null {
  if (!isObj(v) || v.kind !== 'consult_show' || v.shape !== MARKS_SHAPE || typeof v.consultId !== 'string' || !CONSULT_ID_RE.test(v.consultId)) return null
  if (Object.keys(v).some(k => !['kind', 'consultId', 'shape', 'data'].includes(k))) return null
  const data = readMarkInput(v.data)
  return data ? { kind: 'consult_show', consultId: v.consultId, shape: MARKS_SHAPE, data } : null
}

/** A record's field names as one reader reads it now; null: not readable. */
export type FieldsRead = (recordId: string) => Promise<{ fields: readonly string[] } | null>

/**
 * A mark the AI asked for, as it may reach the screen; or why not (told to the AI). The record must be one the screen
 * said it shows or has selected, read now by the member AND by the screen's plugin (the server's answer to the plugin,
 * so the screen learns nothing it could not read itself); the fields must be in both reads.
 */
export async function markFor(input: unknown, said: { recordId: string | null; selected: readonly string[] }, member: FieldsRead, plugin: FieldsRead): Promise<{ ok: true; mark: ScreenMark } | { ok: false; why: string }> {
  const m = readMarkInput(input)
  if (!m) return { ok: false, why: '入力が正しくありません。recordId・fields（欄の名前）・mark（look / check / changed）だけを渡してください。' }
  if (m.recordId !== said.recordId && !said.selected.includes(m.recordId)) return { ok: false, why: '画面が見せている記録・選んでいる記録にだけ、印を出せます。' }
  const [mine, theirs] = await Promise.all([member(m.recordId).catch(() => null), plugin(m.recordId).catch(() => null)])
  if (!mine || !theirs) return { ok: false, why: 'この記録には、いま印を出せません。' }
  const both = new Set(mine.fields.filter(f => theirs.fields.includes(f)))
  const fields = m.fields.filter(f => both.has(f))
  if (fields.length !== m.fields.length) return { ok: false, why: '画面に出ていない欄には、印を出せません。画面の欄の名前で渡してください。' }
  return { ok: true, mark: { ...m, fields } }
}

/** `consult.events`' arguments, exactly. */
export function readConsultEventsArgs(v: unknown): { after: number; version: number } | null {
  if (!isObj(v) || Object.keys(v).some(k => k !== 'after' && k !== 'version')) return null
  const { after, version } = v
  return Number.isSafeInteger(after) && (after as number) >= 0 && Number.isSafeInteger(version) && (version as number) >= 1 ? { after: after as number, version: version as number } : null
}

/** The field names of a record answer (`{ record: { id, fields } }`) for this id; null: not that record, or no answer. */
export function fieldsOfRecordAnswer(answer: unknown, recordId: string): { fields: string[] } | null {
  const record = isObj(answer) && isObj(answer.record) ? answer.record : null
  if (!record || record.id !== recordId || !isObj(record.fields)) return null
  return { fields: Object.keys(record.fields) }
}
