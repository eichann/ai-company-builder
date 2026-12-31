/**
 * Contract 3's part of `plugin.yaml` (plugins.md "Contract 3"): a connector's
 * `calls`, how it is called and what the outside tells, and a business plugin's
 * use of them. Declaration only — nothing here runs yet.
 *
 * ```yaml
 * contract: 3
 * auth: { type: company_key, header: authorization, format: bearer, slots: [read, act] }
 * account_info: { method: GET, path: /account, id_field: account_id, environment_field: environment }
 * actor: { member_header: X-ACB-Actor, email_header: X-ACB-Actor-Email }
 * limits: { per_minute: 60 }
 * errors: { map: { STATE_CHANGED: check_wait } }
 * result: { path: "/operations/{id}", status_field: status, map: { done: applied } }
 * calls:
 *   diagnose:
 *     label: 状態を調べる
 *     kind: read
 *     path: "/people/{id}/diagnosis"
 *     inputs: { id: { kind: id, class: normal } }
 *     returns: { name: { class: personal, keep: summary, outside: true } }
 * events:
 *   recovered: { fields: { person_ref: { class: personal, keep: pointer } } }
 * ```
 *
 * The declaration does not grow into a language (owner rule §8-1): every value
 * is one of a closed list or a plain name; there is no condition, computation
 * or transformation. ACB does not bend for a service, the service conforms
 * (owner, 2026-11-05): `{id}` is a path's only placeholder, as for the fixed
 * calls; an error answer has `code` at its top level; `returns` names fixed fields.
 */
import {
  CALL_ACTORS, CALL_AUTH_FORMATS, CALL_AUTH_SLOTS, CALL_FAILURE_KINDS, CALL_IDEMPOTENCY_STYLES, CALL_INPUT_CHOICES_MAX, CALL_INPUT_CHOICE_LENGTH_MAX, CALL_INPUT_KINDS, CALL_NATURES, CALL_RESULT_STATES,
  CALL_SIGNATURE_SCHEMES, DATA_CLASSES, EVENT_FIELD_KINDS, KEEP_RULES, ROLE_WHO_PREFIX, STANDARD_WEBHOOK_HEADERS,
  WORK_CONTEXT_LIMITS_MAX, WORK_CONTEXT_MAX, WORK_CONTEXT_PARTS, WORK_CONTEXT_SOURCES_MAX, WORK_READ_SOURCE,
  type CallInputKind, type CallUse, type EventUse, type WorkContextSource, type WorkContextUse, type WorkUse, type PluginCall, type PluginCallInput, type PluginCallListing, type PluginCallRequest, type PluginCalling, type PluginCursor,
  type PluginDataField, type PluginEvent, type PluginManifest, type PluginPoll, type PluginReturn,
} from './plugin-declaration'
import { EXTERNAL_NAME_RE, checkPluginPathTemplate, isStr, strList, unknownKeys } from './plugin-declaration-rules'
import { settingDurationMinutes } from './plugin-settings'
import { ONTOLOGY_NAME_RE } from './record-types'
import { STEP_FILE_RE } from './plugin-flow-declaration'
import { METHOD_OVERRIDE_HEADERS } from './upstream-path'
import { isYamlMap, type YamlValue } from './yaml-lite'

type Raw = { [k: string]: YamlValue }
type Err = (m: string) => void

/** Top-level keys only a contract-3 connector may write. */
export const CONNECTOR_V3_KEYS: readonly string[] = ['auth', 'actor', 'limits', 'errors', 'result', 'calls', 'events', 'signature', 'polls']
/** Top-level keys only a contract-3 business plugin may write. */
export const BUSINESS_V3_KEYS: readonly string[] = ['calls', 'events', 'works']

/** A field of an answer: one fixed name, never a path to one. */
export const FIELD_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/
const HEADER_NAME_RE = /^[A-Za-z][A-Za-z0-9-]{0,63}$/
const PER_MINUTE_MAX = 600
const SIGNATURE_MAX_AGE_MINUTES = 60
const POLL_EVERY_MAX_MINUTES = 1440
/** Headers the core's way out owns: a declaration naming one could change where or how a request goes. */
const RESERVED_HEADERS: readonly string[] = [
  'host', 'connection', 'keep-alive', 'content-length', 'content-type', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'cookie', 'set-cookie',
  'proxy-authorization', 'proxy-authenticate', 'proxy-connection', 'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto',
  ...METHOD_OVERRIDE_HEADERS,
]
/** The idempotency style `header` sends this one; no other header may take its place. */
const IDEMPOTENCY_HEADER = 'idempotency-key'

const inList = <T extends string>(v: YamlValue | undefined, list: readonly T[]): v is T => typeof v === 'string' && (list as readonly string[]).includes(v)
const fieldName = (v: YamlValue | undefined): v is string => typeof v === 'string' && FIELD_NAME_RE.test(v)

/** A call's path, by the fixed calls' own rule: `{id}` the only placeholder, at most once. Why not, or null. */
function callPathProblem(path: YamlValue | undefined): string | null {
  return checkPluginPathTemplate(path, typeof path === 'string' && path.includes('{id}') ? 'get' : 'properties_list')
}

function parseDataField(where: string, v: YamlValue, err: Err, eventOnly: boolean): PluginDataField | null {
  if (!isYamlMap(v)) { err(`${where}は { class, keep } の形で書いてください`); return null }
  unknownKeys(`${where}: `, v, eventOnly ? ['class', 'keep', 'outside', 'kind', 'values', 'required'] : ['class', 'keep', 'outside'], err)
  const { class: dataClass, keep } = v
  const outside = v.outside ?? false
  if (!inList(dataClass, DATA_CLASSES)) { err(`${where}の class は ${DATA_CLASSES.join(' / ')} です`); return null }
  if (!inList(keep, KEEP_RULES)) { err(`${where}の keep は ${KEEP_RULES.join(' / ')} です`); return null }
  if (typeof outside !== 'boolean') { err(`${where}の outside は true か false です`); return null }
  if (eventOnly && dataClass !== 'normal' && keep !== 'pointer') { err(`${where}: 外から届く知らせに書けるのは class: normal か keep: pointer の項目だけです（中身は読みに行きます）`); return null }
  const field: PluginDataField = { dataClass, keep, outside }
  if (!eventOnly) return field
  // An event's field may say the shape of its value (webhooks.md "Typed fields"); only what is written is kept.
  if (v.kind !== undefined) {
    if (!inList(v.kind, EVENT_FIELD_KINDS)) { err(`${where}の kind は ${EVENT_FIELD_KINDS.join(' / ')} です`); return null }
    field.kind = v.kind
  }
  if (v.values !== undefined) {
    const values = strList(v.values)
    if (field.kind !== 'code' || !values || values.length === 0 || values.length > 50 || values.some(x => !/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(x))) {
      err(`${where}の values は kind: code の項目に、英小文字・数字の決まった値の一覧で書きます`); return null
    }
    field.values = values
  } else if (field.kind === 'code') { err(`${where}: kind: code には values（決まった値の一覧）が要ります`); return null }
  if (v.required !== undefined) {
    if (typeof v.required !== 'boolean') { err(`${where}の required は true か false です`); return null }
    field.required = v.required
  }
  return field
}

/**
 * `returns`: the allow-list of what is taken from an answer, by fixed names. A
 * field is one plain value; `each: { <field>: … }` is a list of entries with
 * those fixed fields, one level deep. Nothing else is taken, so there is no
 * wildcard and no free-form object.
 */
function parseReturns(where: string, v: YamlValue | undefined, err: Err): Record<string, PluginReturn> {
  const out: Record<string, PluginReturn> = {}
  if (v === undefined) return out
  if (!isYamlMap(v)) { err(`${where}の returns は「項目: { class, keep }」の形で書いてください`); return out }
  for (const [key, field] of Object.entries(v)) {
    const at = `${where}の returns の「${key}」`
    if (!FIELD_NAME_RE.test(key)) { err(`${at}は項目名です（道や * は書けません）`); continue }
    if (!isYamlMap(field) || field.each === undefined) {
      const f = parseDataField(at, field, err, false)
      if (f) out[key] = f
      continue
    }
    unknownKeys(`${at}: `, field, ['each'], err)
    if (!isYamlMap(field.each) || Object.keys(field.each).length === 0) { err(`${at}の each は「項目: { class, keep }」の形で書いてください`); continue }
    const each: Record<string, PluginDataField> = {}
    for (const [name, entry] of Object.entries(field.each)) {
      if (!FIELD_NAME_RE.test(name)) { err(`${at}の each の「${name}」は項目名です`); continue }
      const f = parseDataField(`${at}の each の「${name}」`, entry, err, false)
      if (f) each[name] = f
    }
    out[key] = { each }
  }
  return out
}

/** The plain-named fields an event or a poll carries: only normal ones or pointers. */
function parseEventFields(where: string, v: YamlValue | undefined, err: Err): Record<string, PluginDataField> {
  const out: Record<string, PluginDataField> = {}
  if (v === undefined) return out
  if (!isYamlMap(v)) { err(`${where}の fields は「項目: { class, keep }」の形で書いてください`); return out }
  for (const [key, field] of Object.entries(v)) {
    if (!FIELD_NAME_RE.test(key)) { err(`${where}の fields の「${key}」は項目名です`); continue }
    const f = parseDataField(`${where}の fields の「${key}」`, field, err, true)
    if (f) out[key] = f
  }
  return out
}

/** An input's closed values (`choices`, text only) and range (`min` / `max`, numbers only); null when written wrong. */
function parseInputBounds(at: string, kind: CallInputKind, input: { [k: string]: YamlValue }, err: Err): Pick<PluginCallInput, 'choices' | 'min' | 'max'> | null {
  const out: Pick<PluginCallInput, 'choices' | 'min' | 'max'> = {}
  if (input.choices !== undefined) {
    const list = input.choices
    if (kind !== 'text') { err(`${at}: choices は kind: text の入力だけに書けます`); return null }
    if (!Array.isArray(list) || list.length === 0 || list.length > CALL_INPUT_CHOICES_MAX
      || !list.every(c => isStr(c) && c.length <= CALL_INPUT_CHOICE_LENGTH_MAX) || new Set(list).size !== list.length) {
      err(`${at}の choices は、重ならない文字（${CALL_INPUT_CHOICE_LENGTH_MAX} 文字まで）を 1〜${CALL_INPUT_CHOICES_MAX} 個並べてください`)
      return null
    }
    out.choices = list as string[]
  }
  for (const side of ['min', 'max'] as const) {
    const v = input[side]
    if (v === undefined) continue
    if (kind !== 'number') { err(`${at}: ${side} は kind: number の入力だけに書けます`); return null }
    if (typeof v !== 'number' || !Number.isFinite(v)) { err(`${at}の ${side} は数で書いてください`); return null }
    out[side] = v
  }
  if (out.min !== undefined && out.max !== undefined && out.min > out.max) { err(`${at}: min は max 以下にしてください`); return null }
  return out
}

function parseInputs(where: string, v: YamlValue | undefined, err: Err): Record<string, PluginCallInput> {
  const out: Record<string, PluginCallInput> = {}
  if (v === undefined) return out
  if (!isYamlMap(v)) { err(`${where}の inputs は「名前: { kind, class }」の形で書いてください`); return out }
  for (const [name, input] of Object.entries(v)) {
    const at = `${where}の入力「${name}」`
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`${at}: 名前は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(input)) { err(`${at}は { kind, class } の形で書いてください`); continue }
    unknownKeys(`${at}: `, input, ['kind', 'class', 'required', 'label', 'choices', 'min', 'max'], err)
    const required = input.required ?? true
    if (!inList(input.kind, CALL_INPUT_KINDS)) { err(`${at}の kind は ${CALL_INPUT_KINDS.join(' / ')} です`); continue }
    if (!inList(input.class, DATA_CLASSES)) { err(`${at}の class は ${DATA_CLASSES.join(' / ')} です`); continue }
    if (typeof required !== 'boolean') { err(`${at}の required は true か false です`); continue }
    if (input.label !== undefined && !isStr(input.label)) { err(`${at}の label は文字で書いてください`); continue }
    const bounds = parseInputBounds(at, input.kind, input, err)
    if (!bounds) continue
    out[name] = { kind: input.kind, dataClass: input.class, required, label: isStr(input.label) ? input.label : null, ...bounds }
  }
  return out
}

/**
 * `path`, `inputs`, `returns`. `{id}` is filled by the required input `id`, of kind
 * `id`: a plain outside id (the connector's `EXTERNAL_ID_RE`: no `:` or `/`).
 * Personal data never goes in a URL: what travels in one is `class: normal` —
 * `id`, and with `inputsIn: 'query'` (a GET) every input.
 */
function parseRequest(where: string, v: Raw, inputsIn: 'query' | 'body', err: Err): PluginCallRequest | null {
  const problem = callPathProblem(v.path)
  if (problem) { err(`${where}: ${problem}`); return null }
  const inputs = parseInputs(where, v.inputs, err)
  const id = Object.prototype.hasOwnProperty.call(inputs, 'id') ? inputs.id : undefined
  if ((v.path as string).includes('{id}') ? !id || id.kind !== 'id' || !id.required : id !== undefined) err(`${where}: 入力 id は、道の {id} を埋める kind: id の必須の入力です`)
  for (const [name, input] of Object.entries(inputs)) {
    if ((name === 'id' || inputsIn === 'query') && input.dataClass !== 'normal') err(`${where}の入力「${name}」: URL に載る入力は class: normal だけです（個人の情報は URL に載せません）`)
  }
  return { path: v.path as string, inputs, returns: parseReturns(where, v.returns, err) }
}

function parseCursor(where: string, v: YamlValue | undefined, err: Err): PluginCursor | null {
  if (!isYamlMap(v)) { err(`${where}の cursor は { param, next } の形で書いてください`); return null }
  unknownKeys(`${where}の cursor: `, v, ['param', 'next'], err)
  if (!fieldName(v.param) || !fieldName(v.next)) { err(`${where}の cursor の param / next は項目名です`); return null }
  return { param: v.param, next: v.next }
}

/** A list (GET, inputs in the query) or a search (POST, inputs in the body). */
function parseListing(where: string, v: YamlValue | undefined, inputsIn: 'query' | 'body', err: Err, ownKeys: readonly string[] = []): PluginCallListing | null {
  if (v === undefined) return null
  if (!isYamlMap(v)) { err(`${where}は { path, inputs, returns } の形で書いてください`); return null }
  unknownKeys(`${where}: `, v, [...ownKeys, 'path', 'inputs', 'returns', 'items', 'cursor'], err)
  const request = parseRequest(where, v, inputsIn, err)
  if (!request) return null
  if (Object.keys(request.returns).length === 0) err(`${where}に returns（受け取る項目）を書いてください`)
  if (v.items !== undefined && !fieldName(v.items)) err(`${where}の items は項目名です`)
  return { ...request, items: fieldName(v.items) ? v.items : null, cursor: v.cursor === undefined ? null : parseCursor(where, v.cursor, err) }
}

function parseCall(name: string, raw: YamlValue, err: Err): PluginCall | null {
  const where = `呼び出し「${name}」`
  if (!ONTOLOGY_NAME_RE.test(name)) { err(`${where}: 名前は英小文字・数字・_ で書いてください`); return null }
  if (!isYamlMap(raw)) { err(`${where}は { … } の形で書いてください`); return null }
  if (!isStr(raw.label)) err(`${where}に label を書いてください`)
  const base = { label: isStr(raw.label) ? raw.label : name, who: [], decision: false }
  if (raw.kind === 'read') {
    unknownKeys(`${where}: `, raw, ['label', 'kind', 'path', 'inputs', 'returns'], err)
    const request = parseRequest(where, raw, 'query', err)
    if (!request) return null
    if (Object.keys(request.returns).length === 0) err(`${where}に returns（受け取る項目）を書いてください`)
    return { ...base, kind: 'read', ...request }
  }
  if (raw.kind === 'search') {
    const listing = parseListing(where, raw, 'body', err, ['label', 'kind'])
    return listing && { ...base, kind: 'search', ...listing }
  }
  if (raw.kind === 'act') {
    unknownKeys(`${where}: `, raw, ['label', 'kind', 'nature', 'path', 'inputs', 'returns', 'idempotency', 'undo'], err)
    const request = parseRequest(where, raw, 'body', err)
    if (!inList(raw.nature, CALL_NATURES)) { err(`${where}の nature は ${CALL_NATURES.join(' / ')} です`); return null }
    if ((raw.undo ?? 'none') !== 'none') { err(`${where}の undo は none だけです（呼び出しを取り消す道はありません）`); return null }
    const idem = raw.idempotency
    if (!isYamlMap(idem)) { err(`${where}に idempotency（同じ呼び出しが二重にならない仕組み）を書いてください`); return null }
    unknownKeys(`${where}の idempotency: `, idem, ['style'], err)
    if (!inList(idem.style, CALL_IDEMPOTENCY_STYLES)) { err(`${where}の idempotency の style は ${CALL_IDEMPOTENCY_STYLES.join(' / ')} です`); return null }
    return request && { ...base, kind: 'act', ...request, nature: raw.nature, idempotency: { style: idem.style }, undo: 'none' }
  }
  if (raw.kind === 'document') {
    unknownKeys(`${where}: `, raw, ['label', 'kind', 'page', 'list', 'search', 'cite'], err)
    const rawPage = raw.page
    if (!isYamlMap(rawPage)) { err(`${where}に page（1ページを読む道）を書いてください`); return null }
    unknownKeys(`${where}の page: `, rawPage, ['path', 'inputs', 'returns'], err)
    const page = parseRequest(`${where}の page`, rawPage, 'query', err)
    if (page && Object.keys(page.returns).length === 0) err(`${where}の page に returns（受け取る項目）を書いてください`)
    const list = parseListing(`${where}の list`, raw.list, 'query', err)
    const search = parseListing(`${where}の search`, raw.search, 'body', err)
    if (raw.cite !== undefined && (!fieldName(raw.cite) || !page || !Object.prototype.hasOwnProperty.call(page.returns, raw.cite))) err(`${where}の cite は page の returns にある項目名です`)
    return page && { ...base, kind: 'document', page, list, search, cite: fieldName(raw.cite) ? raw.cite : null }
  }
  err(`${where}の kind は read / search / act / document です`)
  return null
}

/** Why a declared header cannot be used, or null. `taken`: names already used for something else. */
function headerProblem(v: YamlValue | undefined, taken: readonly string[]): string | null {
  if (typeof v !== 'string' || !HEADER_NAME_RE.test(v)) return 'ヘッダーの名前で書いてください'
  const key = v.toLowerCase()
  if (RESERVED_HEADERS.includes(key)) return `「${v}」は本体が決めるヘッダーです`
  if (taken.includes(key)) return `「${v}」はほかの役目に使われています`
  return null
}

function parseAuth(v: YamlValue | undefined, err: Err): PluginCalling['auth'] {
  if (v === undefined) return null
  if (!isYamlMap(v)) { err('auth は { type, header, format, slots } の形で書いてください'); return null }
  unknownKeys('auth: ', v, ['type', 'header', 'format', 'slots'], err)
  if (v.type !== 'company_key') { err('auth の type は company_key です（鍵は「API キー」の金庫に入れます）'); return null }
  const problem = headerProblem(v.header, [IDEMPOTENCY_HEADER])
  if (problem) { err(`auth の header: ${problem}`); return null }
  if (!inList(v.format, CALL_AUTH_FORMATS)) { err(`auth の format は ${CALL_AUTH_FORMATS.join(' / ')} です`); return null }
  const slots = strList(v.slots)
  if (!slots || slots.length === 0 || new Set(slots).size !== slots.length || !slots.every(s => inList(s, CALL_AUTH_SLOTS))) { err(`auth の slots は ${CALL_AUTH_SLOTS.join(' / ')} の並びです（重ねずに 1 つ以上）`); return null }
  return { type: 'company_key', header: v.header as string, format: v.format, slots: slots as Array<typeof CALL_AUTH_SLOTS[number]> }
}

/** Who acted, on every call: the member's id (`ACTOR_SYSTEM` on a run with no member); an address only if the service wants one. */
function parseActor(v: YamlValue | undefined, taken: string[], err: Err): PluginCalling['actor'] {
  if (v === undefined) return null
  if (!isYamlMap(v)) { err('actor は { member_header, email_header } の形で書いてください'); return null }
  unknownKeys('actor: ', v, ['member_header', 'email_header'], err)
  const member = headerProblem(v.member_header, taken)
  if (member) { err(`actor の member_header: ${member}`); return null }
  taken.push((v.member_header as string).toLowerCase())
  if (v.email_header === undefined) return { memberHeader: v.member_header as string, emailHeader: null }
  const email = headerProblem(v.email_header, taken)
  if (email) { err(`actor の email_header: ${email}`); return null }
  taken.push((v.email_header as string).toLowerCase())
  return { memberHeader: v.member_header as string, emailHeader: v.email_header as string }
}

function parseLimits(v: YamlValue | undefined, err: Err): PluginCalling['limits'] {
  if (v === undefined) return null
  if (!isYamlMap(v)) { err('limits は { per_minute } の形で書いてください'); return null }
  unknownKeys('limits: ', v, ['per_minute'], err)
  const n = v.per_minute
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > PER_MINUTE_MAX) { err(`limits の per_minute は 1〜${PER_MINUTE_MAX} の整数です`); return null }
  return { perMinute: n }
}

/** `map: { <outside word>: <one of targets> }`: a table, never a rule. */
function parseWordMap<T extends string>(where: string, v: YamlValue | undefined, targets: readonly T[], err: Err): Record<string, T> | null {
  if (!isYamlMap(v) || Object.keys(v).length === 0) { err(`${where}は「外の言葉: ${targets.join(' / ')}」の形で書いてください`); return null }
  const out: Record<string, T> = {}
  for (const [word, target] of Object.entries(v)) {
    if (!EXTERNAL_NAME_RE.test(word)) err(`${where}の「${word}」は外の言葉（英数字）で書いてください`)
    else if (!inList(target, targets)) err(`${where}の「${word}」は ${targets.join(' / ')} のどれかです`)
    else out[word] = target
  }
  return out
}

/** An error answer has one shape: `code` at the top level of its body. Only the table of codes is declared. */
function parseErrors(v: YamlValue | undefined, err: Err): PluginCalling['errors'] {
  if (v === undefined) return null
  if (!isYamlMap(v)) { err('errors は { map } の形で書いてください'); return null }
  unknownKeys('errors: ', v, ['map'], err, { field: 'エラーの答えの形は1つです（本文の一番上の code）。field は書きません' })
  const map = parseWordMap('errors の map', v.map, CALL_FAILURE_KINDS, err)
  return map && { map }
}

function parseResult(v: YamlValue | undefined, err: Err): PluginCalling['result'] {
  if (v === undefined) return null
  if (!isYamlMap(v)) { err('result は { path, status_field, map } の形で書いてください'); return null }
  unknownKeys('result: ', v, ['path', 'status_field', 'map'], err)
  const problem = checkPluginPathTemplate(v.path, 'get')
  if (problem) { err(`result: ${problem}`); return null }
  if (!fieldName(v.status_field)) { err('result の status_field は項目名です'); return null }
  const map = parseWordMap('result の map', v.map, CALL_RESULT_STATES, err)
  return map && { path: v.path as string, statusField: v.status_field, map }
}

function parseSignature(v: YamlValue | undefined, taken: string[], err: Err): PluginCalling['signature'] {
  if (v === undefined) return null
  if (!isYamlMap(v)) { err('signature は { scheme, header, timestamp_header, max_age } の形で書いてください'); return null }
  unknownKeys('signature: ', v, ['scheme', 'header', 'timestamp_header', 'max_age'], err)
  if (!inList(v.scheme, CALL_SIGNATURE_SCHEMES)) { err(`signature の scheme は ${CALL_SIGNATURE_SCHEMES.join(' / ')} です`); return null }
  if (v.scheme === 'standard_webhooks') {
    // The standard fixes its headers: a declaration writes only the window.
    if (v.header !== undefined || v.timestamp_header !== undefined) { err('signature: standard_webhooks のヘッダーは決まっています（webhook-id / webhook-timestamp / webhook-signature）。header と timestamp_header は書きません'); return null }
    const minutes = settingDurationMinutes(v.max_age)
    if (minutes === null || minutes > SIGNATURE_MAX_AGE_MINUTES) { err(`signature の max_age は 5m のような時間です（${SIGNATURE_MAX_AGE_MINUTES} 分まで）`); return null }
    return { scheme: v.scheme, header: STANDARD_WEBHOOK_HEADERS.signature, timestampHeader: STANDARD_WEBHOOK_HEADERS.timestamp, maxAge: v.max_age as string }
  }
  const header = headerProblem(v.header, taken)
  if (header) { err(`signature の header: ${header}`); return null }
  const timestamp = headerProblem(v.timestamp_header, [...taken, (v.header as string).toLowerCase()])
  if (timestamp) { err(`signature の timestamp_header: ${timestamp}`); return null }
  const age = settingDurationMinutes(v.max_age)
  if (age === null || age > SIGNATURE_MAX_AGE_MINUTES) { err(`signature の max_age は 5m のような時間です（${SIGNATURE_MAX_AGE_MINUTES} 分まで）`); return null }
  return { scheme: v.scheme, header: v.header as string, timestampHeader: v.timestamp_header as string, maxAge: v.max_age as string }
}

function parseEvents(v: YamlValue | undefined, err: Err): Record<string, PluginEvent> {
  const out: Record<string, PluginEvent> = {}
  if (v === undefined) return out
  if (!isYamlMap(v)) { err('events は「知らせの名前: { fields }」の形で書いてください'); return out }
  for (const [name, e] of Object.entries(v)) {
    const where = `知らせ「${name}」`
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`${where}: 名前は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(e)) { err(`${where}は { fields } の形で書いてください`); continue }
    unknownKeys(`${where}: `, e, ['fields'], err)
    out[name] = { fields: parseEventFields(where, e.fields, err), use: null }
  }
  return out
}

function parsePolls(v: YamlValue | undefined, err: Err): Record<string, PluginPoll> {
  const out: Record<string, PluginPoll> = {}
  if (v === undefined) return out
  if (!isYamlMap(v)) { err('polls は「名前: { path, cursor, items, every }」の形で書いてください'); return out }
  for (const [name, p] of Object.entries(v)) {
    const where = `見に行く道「${name}」`
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`${where}: 名前は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(p)) { err(`${where}は { path, cursor, items, every } の形で書いてください`); continue }
    unknownKeys(`${where}: `, p, ['path', 'cursor', 'items', 'every', 'type_field', 'fields'], err)
    const problem = checkPluginPathTemplate(p.path, 'properties_list')
    if (problem) { err(`${where}: ${problem}`); continue }
    const cursor = parseCursor(where, p.cursor, err)
    if (!fieldName(p.items)) err(`${where}の items は項目名です`)
    if (p.type_field !== undefined && !fieldName(p.type_field)) err(`${where}の type_field は項目名です`)
    const every = settingDurationMinutes(p.every)
    if (every === null || every > POLL_EVERY_MAX_MINUTES) err(`${where}の every は 5m のような時間です（1 日まで）`)
    const fields = parseEventFields(where, p.fields, err)
    if (cursor && fieldName(p.items) && every !== null) out[name] = { path: p.path as string, cursor, items: p.items, typeField: fieldName(p.type_field) ? p.type_field : null, every: p.every as string, fields }
  }
  return out
}

/** A contract-3 connector's part; absent keys leave the manifest as a contract-2 connector's. */
export function parseConnectorV3(raw: Raw, err: Err): Pick<PluginManifest, 'calling' | 'calls' | 'events' | 'polls'> {
  const auth = parseAuth(raw.auth, err)
  // The key's own header, and the one idempotency sends, can never carry anything else.
  const taken = ['authorization', IDEMPOTENCY_HEADER, ...(auth ? [auth.header.toLowerCase()] : [])]
  const actor = parseActor(raw.actor, taken, err)
  const signature = parseSignature(raw.signature, taken, err)
  const calling: PluginCalling = { auth, actor, limits: parseLimits(raw.limits, err), errors: parseErrors(raw.errors, err), result: parseResult(raw.result, err), signature }
  const calls: Record<string, PluginCall> = {}
  if (raw.calls !== undefined && !isYamlMap(raw.calls)) err('calls は「名前: { kind, … }」の形で書いてください')
  else for (const [name, c] of Object.entries(raw.calls ?? {})) {
    const call = parseCall(name, c, err)
    if (call) calls[name] = call
  }
  const events = parseEvents(raw.events, err)
  const polls = parsePolls(raw.polls, err)
  if (raw.calls !== undefined || raw.polls !== undefined) {
    if (!raw.auth) err('calls / polls を書いたら auth（鍵の渡し方）を書いてください')
    if (!raw.actor) err('calls / polls を書いたら actor（誰の操作かを伝えるヘッダー）を書いてください')
  }
  return {
    ...(Object.values(calling).some(v => v !== null) ? { calling } : {}),
    ...(Object.keys(calls).length > 0 ? { calls } : {}),
    ...(Object.keys(events).length > 0 ? { events } : {}),
    ...(Object.keys(polls).length > 0 ? { polls } : {}),
  }
}

/**
 * A call's `who`. Narrower than an operation's on purpose: a call has no record,
 * so no person field and no `viewer` (which the engine reads as `anyone`), and
 * at least one person: with no record, `mayAct` lets `[ai]` alone pass for any member's AI.
 */
function callWhoProblem(where: string, who: string[] | null): string | null {
  const allowed = `role:<名前> / ${CALL_ACTORS.join(' / ')}`
  if (!who || who.length === 0) return `${where}の who は ${allowed} で書いてください`
  for (const w of who) {
    const role = w.startsWith(ROLE_WHO_PREFIX) && ONTOLOGY_NAME_RE.test(w.slice(ROLE_WHO_PREFIX.length))
    if (!role && !inList(w, CALL_ACTORS)) return `${where}の who「${w}」は書けません（書けるのは ${allowed} です）`
  }
  if (who.every(w => w === 'ai')) return `${where}の who には人（role:<名前> か admin）も書いてください（ai だけだと、どのメンバーの AI でも動かせてしまいます）`
  return null
}

/** A business plugin's `calls`: which of the connector's calls it uses and who may. Checked against the connector by `combineUse`. */
export function parseCallUses(v: YamlValue | undefined, err: Err): Record<string, CallUse> {
  const out: Record<string, CallUse> = {}
  if (v === undefined) return out
  if (!isYamlMap(v)) { err('calls は「つなぎ先の呼び出し: { who, … }」の形で書いてください'); return out }
  for (const [name, use] of Object.entries(v)) {
    const where = `呼び出し「${name}」`
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`${where}: 名前は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(use)) { err(`${where}は { who, … } の形で書いてください`); continue }
    unknownKeys(`${where}: `, use, ['who', 'decision'], err)
    const who = strList(use.who)
    const problem = callWhoProblem(where, who)
    if (problem) { err(problem); continue }
    const decision = use.decision ?? false
    if (typeof decision !== 'boolean') { err(`${where}の decision は true か false です`); continue }
    out[name] = { who: who as string[], decision }
  }
  return out
}

/** A business plugin's `events`: which of the connector's events it reacts to. Checked by `validatePluginPackage` (type, field, action) and `combineUse` (the event). */
export function parseEventUses(v: YamlValue | undefined, err: Err): Record<string, EventUse> {
  const out: Record<string, EventUse> = {}
  if (v === undefined) return out
  if (!isYamlMap(v)) { err('events は「つなぎ先の知らせ: { type, match, action }」の形で書いてください'); return out }
  for (const [name, use] of Object.entries(v)) {
    const where = `知らせ「${name}」`
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`${where}: 名前は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(use)) { err(`${where}は { type, match, action } の形で書いてください`); continue }
    unknownKeys(`${where}: `, use, ['type', 'match', 'action'], err)
    const { type, match, action } = use
    if (typeof type !== 'string' || typeof match !== 'string' || typeof action !== 'string' || ![type, match, action].every(n => ONTOLOGY_NAME_RE.test(n))) {
      err(`${where}の type / match / action は名前で書いてください`)
      continue
    }
    out[name] = { type, match, action }
  }
  return out
}

/** An error code a work's `stale` names: the top-level `code` of the write's refusal. */
const WORK_CODE_RE = /^[A-Za-z0-9_.-]{1,64}$/

/** A business plugin's `works` (`WorkUse`): names only, checked against the connector by `combineUse`. */
export function parseWorkUses(v: YamlValue | undefined, err: Err): Record<string, WorkUse> {
  const out: Record<string, WorkUse> = {}
  if (v === undefined) return out
  if (!isYamlMap(v)) { err('works は「仕事の名前: { label, subject, read, version, write, version_input, stale }」の形で書いてください'); return out }
  for (const [name, w] of Object.entries(v)) {
    const where = `仕事「${name}」`
    if (!ONTOLOGY_NAME_RE.test(name)) { err(`${where}: 名前は英小文字・数字・_ で書いてください`); continue }
    if (!isYamlMap(w)) { err(`${where}は { label, subject, read, version, write, version_input, stale } の形で書いてください`); continue }
    unknownKeys(`${where}: `, w, ['label', 'subject', 'read', 'version', 'write', 'version_input', 'stale', 'start_on', 'procedure', 'whose', 'context', 'limits'], err)
    if (!isStr(w.label) || w.label.length > 60 || /[\n\r]/.test(w.label)) { err(`${where}の label は1行の言葉（60文字まで）です`); continue }
    const names = { subject: w.subject, read: w.read, version: w.version, write: w.write, version_input: w.version_input }
    const bad = Object.entries(names).filter(([k, n]) => typeof n !== 'string' || !(k === 'read' || k === 'write' ? ONTOLOGY_NAME_RE : FIELD_NAME_RE).test(n))
    if (bad.length > 0) { err(`${where}の ${bad.map(([k]) => k).join(' / ')} は名前で書いてください`); continue }
    if (!isYamlMap(w.stale)) { err(`${where}の stale は { regenerate: [コード], stop: [コード] } の形で書いてください`); continue }
    unknownKeys(`${where}の stale: `, w.stale, ['regenerate', 'stop'], err)
    const regenerate = w.stale.regenerate === undefined ? [] : strList(w.stale.regenerate)
    const stop = w.stale.stop === undefined ? [] : strList(w.stale.stop)
    if (!regenerate || !stop || [...regenerate, ...stop].some(c => !WORK_CODE_RE.test(c)) || new Set([...regenerate, ...stop]).size !== regenerate.length + stop.length) {
      err(`${where}の stale の regenerate / stop は、書き込みが断られたときのコードの一覧です（重ねない）`); continue
    }
    const startOn = w.start_on === undefined ? [] : strList(w.start_on)
    if (!startOn || startOn.some(e => !ONTOLOGY_NAME_RE.test(e)) || new Set(startOn).size !== startOn.length) { err(`${where}の start_on は、つなぎ先の知らせの名前の一覧です`); continue }
    if (w.procedure !== undefined && (typeof w.procedure !== 'string' || !STEP_FILE_RE.test(w.procedure))) {
      err(`${where}の procedure は、包みの中の steps/<名前>.md です`); continue
    }
    const around = parseWorkAround(where, w, err)
    if (!around) continue
    out[name] = {
      label: w.label as string, subject: w.subject as string, read: w.read as string, version: w.version as string,
      write: w.write as string, versionInput: w.version_input as string, stale: { regenerate, stop }, startOn,
      ...(typeof w.procedure === 'string' ? { procedure: w.procedure } : {}),
      ...around,
    }
  }
  return out
}

/** Context names that would read as something else: the work's own read (a source) and its person. */
const WORK_CONTEXT_RESERVED: readonly string[] = [WORK_READ_SOURCE, 'whose']

/**
 * A kind of work's `whose`, `context` and `limits` (memo 「外から届いた仕事に相手を固定した読む道具」 §3–§4), by names
 * and numbers only; `combineUse` checks them against the connector (`plugin-work-context.ts`). Null when written wrong.
 * What is settled here: which of the three kinds each read is, that a person's read names its `owner` and the work
 * names `whose`, that `id_from` takes one hop (the work's read or a `whose` read, never a `from` or subject-less one),
 * and that `limits` stay within the core's maxima.
 */
function parseWorkAround(where: string, w: Raw, err: Err): Pick<WorkUse, 'whose' | 'context' | 'limits'> | null {
  const out: Pick<WorkUse, 'whose' | 'context' | 'limits'> = {}
  if (w.whose !== undefined) {
    if (!fieldName(w.whose)) { err(`${where}の whose は、仕事の read が返す項目名です`); return null }
    out.whose = w.whose
  }
  if (w.limits !== undefined) {
    const limits = parseWorkLimits(where, w.limits, err)
    if (!limits) return null
    out.limits = limits
  }
  if (w.context === undefined) return out
  const raw = w.context
  if (!isYamlMap(raw) || Object.keys(raw).length === 0) { err(`${where}の context は「名前: { label, call, … }」の形で書いてください`); return null }
  const entries = Object.entries(raw)
  if (entries.length > WORK_CONTEXT_MAX) { err(`${where}の context は ${WORK_CONTEXT_MAX} 個までです`); return null }
  // A source of ids is a `whose` read of this work: the one-hop rule needs to know which names are, whatever the order.
  const whoseNames = new Set(entries.filter(([, c]) => isYamlMap(c) && c.id === 'whose' && c.id_from === undefined).map(([n]) => n))
  const context: Record<string, WorkContextUse> = {}
  for (const [name, c] of entries) {
    const at = `${where}の context「${name}」`
    if (!ONTOLOGY_NAME_RE.test(name) || WORK_CONTEXT_RESERVED.includes(name)) { err(`${at}: 名前は英小文字で始まる英小文字・数字・_ です（${WORK_CONTEXT_RESERVED.join(' / ')} は使えません）`); return null }
    if (!isYamlMap(c)) { err(`${at}は { label, call, … } の形で書いてください`); return null }
    unknownKeys(`${at}: `, c, ['label', 'call', 'part', 'id', 'id_from', 'owner', 'send_whose'], err)
    if (!isStr(c.label) || c.label.length > 60 || /[\n\r]/.test(c.label)) { err(`${at}の label は1行の言葉（60文字まで）です`); return null }
    if (typeof c.call !== 'string' || !ONTOLOGY_NAME_RE.test(c.call)) { err(`${at}の call は、この業務が使う呼び出しの名前です`); return null }
    const base = { label: c.label as string, call: c.call }
    if (c.id !== undefined && c.id_from !== undefined) { err(`${at}: id と id_from は一緒に書けません`); return null }
    if (c.id === undefined && c.id_from === undefined) {
      // About nobody: no person's id, so no owner to compare.
      if (c.owner !== undefined) { err(`${at}: owner は、本人につながる読み（id: whose か id_from）だけに書きます`); return null }
      if (c.send_whose !== undefined) { err(`${at}: send_whose は、本人につながる読み（id: whose か id_from）だけに書きます`); return null }
      const part = c.part === undefined ? null : inList(c.part, WORK_CONTEXT_PARTS) ? c.part : undefined
      if (part === undefined) { err(`${at}の part は ${WORK_CONTEXT_PARTS.join(' / ')} です`); return null }
      context[name] = { kind: 'free', ...base, part }
      continue
    }
    // A person's read: the server fills `{id}`, so it is a plain read with nothing else to choose.
    if (c.part !== undefined) { err(`${at}: 本人につながる読みに part は書けません（read の呼び出しだけです）`); return null }
    if (!fieldName(c.owner)) { err(`${at}に owner（答えのどの項目がその答えの持ち主か）を書いてください`); return null }
    if (out.whose === undefined) { err(`${at}: 本人につながる読みには、仕事の whose（だれのことか）が要ります`); return null }
    // The person's id sent once more in another input, for the outside's own owner check; `{id}` is already the server's.
    if (c.send_whose !== undefined && (!fieldName(c.send_whose) || c.send_whose === 'id')) {
      err(`${at}の send_whose は、本人の番号をサーバーが入れる、{id} のほかの入力の名前です`); return null
    }
    const person = { ...base, owner: c.owner, ...(c.send_whose !== undefined ? { sendWhose: c.send_whose as string } : {}) }
    if (c.id !== undefined) {
      if (c.id !== 'whose') { err(`${at}の id は whose だけです（本人の番号はサーバーが入れます）`); return null }
      context[name] = { kind: 'whose', ...person }
      continue
    }
    const list = strList(c.id_from)
    if (!list || list.length === 0 || list.length > WORK_CONTEXT_SOURCES_MAX || new Set(list).size !== list.length) {
      err(`${at}の id_from は「read.項目」か「本人そのものを読む名前.項目」の一覧です（重ねずに ${WORK_CONTEXT_SOURCES_MAX} 個まで）`); return null
    }
    const idFrom: WorkContextSource[] = []
    for (const s of list) {
      const source = parseWorkContextSource(s, whoseNames)
      if (!source) {
        err(`${at}の id_from「${s}」: 出どころは、仕事の read（read.項目）か、id: whose の読み（名前.項目）の項目だけです（1段ずつ。並びの中は 名前.並び.項目）`)
        return null
      }
      idFrom.push(source)
    }
    context[name] = { kind: 'from', ...person, idFrom }
  }
  out.context = context
  return out
}

/** `<from>.<field>` or `<from>.<list>.<field>`, `<from>` being the work's read or one of its `whose` reads; null otherwise. */
function parseWorkContextSource(s: string, whoseNames: ReadonlySet<string>): WorkContextSource | null {
  const parts = s.split('.')
  if (parts.length < 2 || parts.length > 3 || !parts.every(p => FIELD_NAME_RE.test(p))) return null
  const [from, ...rest] = parts
  if (from !== WORK_READ_SOURCE && !whoseNames.has(from)) return null
  return rest.length === 2 ? { from, list: rest[0], field: rest[1] } : { from, list: null, field: rest[0] }
}

/** `limits: { reads, chars }`: whole numbers from 1 to the core's maxima; one left out is the maximum. Above it: refused, never clamped. */
function parseWorkLimits(where: string, v: YamlValue, err: Err): { reads: number; chars: number } | null {
  if (!isYamlMap(v)) { err(`${where}の limits は { reads, chars } の形で書いてください`); return null }
  unknownKeys(`${where}の limits: `, v, ['reads', 'chars'], err)
  const out: { reads: number; chars: number } = { ...WORK_CONTEXT_LIMITS_MAX }
  for (const k of ['reads', 'chars'] as const) {
    const n = v[k]
    if (n === undefined) continue
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > WORK_CONTEXT_LIMITS_MAX[k]) {
      err(`${where}の limits の ${k} は 1〜${WORK_CONTEXT_LIMITS_MAX[k]} の整数です（本体の最大を超えられません）`); return null
    }
    out[k] = n
  }
  return out
}
