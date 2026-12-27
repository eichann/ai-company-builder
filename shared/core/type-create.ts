/**
 * Two things a plugin's type may say about making and keeping its records (the first real business, the sales forecast:
 * a plan row anyone could make, and the same deal and month made twice).
 *
 * ```yaml
 * create_who: [role:sales_manager, admin]     # who may make a record of the type (absent: whoever reads it, as before)
 * unique:
 *   deal_month: { fields: [deal, month], say: この案件のこの月の行は、もうあります }
 * ```
 *
 * - `create_who` uses an action's `who` words that mean something before the record exists: `anyone`, `admin`,
 *   `dept_manager` (of the place it is put in), `role:<name>` and `ai` (an AI may make one only when listed, as for an
 *   action). It is judged with the engine's own `mayAct`, the record not made yet (record-engine/create.ts). Who brings
 *   a record in from outside or the server's own services are not people making one: not judged.
 * - `unique`: no two records of the type hold the same values in these fields (1–4 server fields of a kind compared
 *   by value). A combination with an empty field holds no key. Held by the server on every write, in the write's
 *   transaction (adapters/sqlite/record-unique-keys.ts).
 *
 * Pure: the caller gives the values; the store keeps the keys.
 */
import type { FieldDef } from './record-types'
import { isYamlMap, type YamlValue } from './yaml-lite'
import { HIDDEN_FROM_SOME } from './type-rules'

export interface UniqueKey { fields: string[]; say?: string }

/** The who-words `create_who` takes: those of an action's `who` that mean something before the record exists. */
const CREATE_WHO_WORDS: readonly string[] = ['anyone', 'admin', 'dept_manager', 'ai']
/** `role:<name>`, as in an action's `who` (record-types.ts ROLE_REF_RE). */
const ROLE_REF_RE = /^role:[a-z][a-z0-9_]{0,39}$/
/** Kinds whose value is compared as written (no long text, no file, no money rounding question). */
const KEY_KINDS: readonly FieldDef['kind'][] = ['choice', 'number', 'date', 'boolean', 'person', 'record', 'text']
const NAME_RE = /^[a-z][a-z0-9_]{0,39}$/
export const UNIQUE_KEYS_MAX = 5
export const UNIQUE_FIELDS_MAX = 4
export const UNIQUE_SAY_MAX = 200
/** What a refusal says when the type's key has no `say`. */
export const UNIQUE_DEFAULT_SAY = '同じ物がもうあります'

export function parseCreateWho(raw: YamlValue | undefined, err: (m: string) => void): string[] | undefined {
  if (raw === undefined || raw === null) return undefined
  const words = Array.isArray(raw) ? raw : [raw]
  const bad = words.filter(w => typeof w !== 'string' || !(CREATE_WHO_WORDS.includes(w) || ROLE_REF_RE.test(w)))
  if (words.length === 0 || bad.length > 0) {
    err(`create_who は ${CREATE_WHO_WORDS.join('・')}・role:<役割> の並びで書いてください（記録を作る前には決まらない、人の欄や link: は書けません）`)
    return undefined
  }
  return [...new Set(words as string[])]
}

export function parseUniqueKeys(raw: YamlValue | undefined, fields: Record<string, FieldDef>, err: (m: string) => void): Record<string, UniqueKey> | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!isYamlMap(raw) || Object.keys(raw).length === 0) { err('unique は「名前: { fields: [欄], say: 言葉 }」の形で、1つは書いてください（無いなら unique ごと書きません）'); return undefined }
  if (Object.keys(raw).length > UNIQUE_KEYS_MAX) err(`unique は ${UNIQUE_KEYS_MAX} 個までです`)
  const out: Record<string, UniqueKey> = {}
  for (const [name, v] of Object.entries(raw)) {
    const where = `unique の「${name}」`
    if (!NAME_RE.test(name)) { err(`${where}: 名前は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(v) || Object.keys(v).some(k => !['fields', 'say'].includes(k))) { err(`${where}は { fields: [欄], say: 言葉 } の形で書いてください`); continue }
    const list = Array.isArray(v.fields) ? v.fields : null
    if (!list || list.length === 0 || list.length > UNIQUE_FIELDS_MAX || !list.every(f => typeof f === 'string')) { err(`${where}: fields は欄の名前を 1〜${UNIQUE_FIELDS_MAX} 個並べてください`); continue }
    const names = [...new Set(list as string[])]
    const wrong = names.filter(f => {
      const d = Object.prototype.hasOwnProperty.call(fields, f) ? fields[f] : undefined
      return !d || d.source !== 'server' || !KEY_KINDS.includes(d.kind)
    })
    if (wrong.length > 0) { err(`${where}: 「${wrong.join('」「')}」は使えません（この型の server の欄で、${KEY_KINDS.join('・')} の物だけ）`); continue }
    // As a rule may not (type-rules.ts): a refusal of a duplicate would tell someone who cannot read where it came from.
    const hidden = names.filter(f => HIDDEN_FROM_SOME.includes(f))
    if (hidden.length > 0) { err(`${where}: 「${hidden.join('」「')}」は使えません（元の記録を読める人にだけ見せる欄です）`); continue }
    if (v.say !== undefined && (typeof v.say !== 'string' || v.say.trim() === '' || v.say.length > UNIQUE_SAY_MAX)) { err(`${where}: say は ${UNIQUE_SAY_MAX} 文字までの言葉で書いてください`); continue }
    out[name] = { fields: names, ...(typeof v.say === 'string' ? { say: v.say } : {}) }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** A key a record holds: the key's name, and its values in a stable form (the store compares the whole string). */
export interface HeldKey { name: string; value: string }

const empty = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '')

/** The keys a record with these values holds (none for a combination with an empty field). */
export function uniqueKeysOf(unique: Readonly<Record<string, UniqueKey>> | undefined, values: Readonly<Record<string, unknown>>): HeldKey[] {
  if (!unique) return []
  return Object.entries(unique).flatMap(([name, k]) => {
    const vs = k.fields.map(f => values[f])
    // Text as people read it: the same letters with spaces around or another Unicode form are the same thing.
    return vs.some(empty) ? [] : [{ name, value: JSON.stringify(vs.map(v => (typeof v === 'string' ? v.trim().normalize('NFC') : v))) }]
  })
}

/** The code of a write refused because another record already holds the values of one of its type's `unique` keys. */
export const DUPLICATE_RECORD = 'DUPLICATE_RECORD'
/** What a business screen is told when a key it refused on has a field the screen is not handed. */
export const UNIQUE_NOT_SHOWN = 'この画面に出ていない欄も合わせて、同じ物がもうあります。ACB でこの仕事を開いて確かめてください。'

/**
 * A duplicate refusal as a business screen may see it (`shows`: the fields handed to it; null: every field). The one
 * already there is never named to a screen (ACB's own screens and the AI are told it when they read it, not through
 * here); a key with a field the screen is not handed is told by one fixed line, without its name, its fields or its
 * words (which could say what the hidden field holds).
 */
export function shownUniqueOnly<B extends Record<string, unknown>>(body: B, shows: ((field: string) => boolean) | null): B | { error: string; code: string } {
  if (body.code !== DUPLICATE_RECORD) return body
  const fields = Array.isArray(body.fields) ? body.fields as unknown[] : []
  if (fields.length === 0 || !fields.every(f => typeof f === 'string' && (shows === null || shows(f)))) return { error: UNIQUE_NOT_SHOWN, code: DUPLICATE_RECORD }
  const { existing: _existing, ...rest } = body
  void _existing
  return rest as B
}

/** `create_who`: the one asking is not among who may make a record of the type (a person, or the AI). */
export const CREATE_NOT_ALLOWED = {
  code: 'CREATE_NOT_ALLOWED',
  person: 'この記録を作れるのは決まった人だけです。作れる人に頼んでください。',
  ai: 'この記録は AI では作れません。作れる人に頼んでください。',
} as const
