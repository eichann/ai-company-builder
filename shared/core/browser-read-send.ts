/**
 * A send that reads: some pages ask another address of their own owner for what they show, by POST. The person shows the
 * same screen twice, of two different things; what was the same both times is fixed, and only a number or a date that
 * differed stays free. This is the one copy of that rule: what may be kept (`parseBrowserReadSendRule`, the server), how
 * it is made from the two showings (`learnBrowserReadSend`) and whether a request fits it (`browserReadSendFits`).
 *
 * The rule is a list of what passes. Anything it cannot say exactly is not kept, and a request that differs in any way it
 * does say does not fit. It never says that the send changes nothing at the site: only that it is the shape the person
 * showed. Values are kept as digests, never as they were written. Names no site. Pure: the digest (SHA-256, hex) is given.
 */
import { exactBrowserHost } from './browser-site-parts'
import { METHOD_OVERRIDE_HEADERS, isMethodOverrideKey } from './plugin-browser-declaration'
import { browserPromiseImplicitField } from './browser-run-promise'

export type BrowserReadSendDigest = (text: string) => string

export const BROWSER_READ_SEND_LIMITS = Object.freeze({
  /** A request body, in UTF-8 bytes. */
  body: 16 * 1024,
  /** A kept rule, as JSON. */
  rule: 32 * 1024,
  path: 300,
  /** A token's value, at most. */
  secret: 4096,
  /** Values in one rule (query and body together). */
  values: 200,
  depth: 8,
  /** Kept rules of one member on one site. */
  perSite: 30,
  /** How many such sends one operation of the AI lets through. */
  perOperation: 50,
})
const L = BROWSER_READ_SEND_LIMITS

export type BrowserReadSendDateFormat = 'YYYY-MM-DD' | 'YYYY/MM/DD' | 'YYYY-MM' | 'YYYY/MM'
const DATE_FORMATS: ReadonlyArray<readonly [BrowserReadSendDateFormat, RegExp]> = [
  ['YYYY-MM-DD', /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/],
  ['YYYY/MM/DD', /^\d{4}\/(0[1-9]|1[0-2])\/(0[1-9]|[12]\d|3[01])$/],
  ['YYYY-MM', /^\d{4}-(0[1-9]|1[0-2])$/],
  ['YYYY/MM', /^\d{4}\/(0[1-9]|1[0-2])$/],
]
const dateFormatOf = (v: string): BrowserReadSendDateFormat | null => DATE_FORMATS.find(([, re]) => re.test(v))?.[0] ?? null
const DIGITS_RE = /^\d{1,64}$/

/** The kinds of characters of a token, narrowest first. None holds a space or a line break. */
export type BrowserReadSendChars = 'hex' | 'word' | 'token'
const CHARS: ReadonlyArray<readonly [BrowserReadSendChars, RegExp]> = [
  ['hex', /^[0-9A-Fa-f]+$/],
  ['word', /^[0-9A-Za-z]+$/],
  ['token', /^[0-9A-Za-z._~+/=:%|-]+$/],
]

/** How a value reads: a JSON value as it is; a query or form value as sent, decoded (null: not UTF-8). */
type Read = (v: unknown) => unknown
const asIs: Read = v => v
const formDecoded: Read = v => {
  try { return decodeURIComponent((v as string).replace(/\+/g, ' ')) } catch { return null }
}

/**
 * The names and values of a query or a form body as sent: a name decoded, a value not (fixed values are compared byte for
 * byte). Null: a `%` that starts no byte, a part with no `=`, or a name that is not a plain one.
 */
function sentPairs(text: string): Array<[string, string]> | null {
  if (text === '') return []
  if (/%(?![0-9A-Fa-f]{2})/.test(text)) return null
  const out: Array<[string, string]> = []
  for (const part of text.split('&')) {
    const eq = part.indexOf('=')
    const name = eq < 0 ? null : formDecoded(part.slice(0, eq))
    if (typeof name !== 'string' || !nameOk(name)) return null
    out.push([name, part.slice(eq + 1)])
  }
  return out
}

/** A token's name twice in one list is more than one token. */
const tokenTwice = (names: readonly string[]) => names.some((n, i) => isSecretName(n) && names.indexOf(n) !== i)

/** `s` text, `n` number, `b` true / false, `z` null. */
type ValueType = 's' | 'n' | 'b' | 'z'
export type BrowserReadSendValue =
  | { t: ValueType; is: 'fixed'; d: string }
  | { t: 's' | 'n'; is: 'digits' }
  | { t: 's'; is: 'date'; format: BrowserReadSendDateFormat }
  /** An anti-forgery token the page puts in (the run promise's own list): one text, never compared, of the kind of
   *  characters shown and no longer than `max`. */
  | { t: 's'; is: 'secret'; chars: BrowserReadSendChars; max: number }
export type BrowserReadSendNode = BrowserReadSendValue | { object: Array<[string, BrowserReadSendNode]> } | { array: BrowserReadSendNode[] }
export type BrowserReadSendPairs = Array<[string, BrowserReadSendValue]>
export type BrowserReadSendBody = { kind: 'none' } | { kind: 'form'; fields: BrowserReadSendPairs } | { kind: 'json'; value: BrowserReadSendNode }

export interface BrowserReadSendRule {
  host: string
  /** The path, with `{digits}`, `{YYYY-MM-DD}` or `{YYYY-MM}` for a segment that differed. */
  path: string
  query: BrowserReadSendPairs
  body: BrowserReadSendBody
}

/** A request as seen: `body` '' for none, null for one that cannot be read (a file, a blob). */
export interface BrowserSentRead {
  url: string
  body: string | null
}
export interface BrowserShownRead extends BrowserSentRead {
  contentType: string | undefined
  headers: readonly string[]
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_.[\]-]{0,63}$/
const OVERRIDE_PART_RE = /(^|\[)_method(\]|$)/i
const nameOk = (name: string) => NAME_RE.test(name) && !isMethodOverrideKey(name) && !OVERRIDE_PART_RE.test(name)
/** `_method` is in the promise's list for another reason (a write names it): never free here. */
const isSecretName = (name: string) => !isMethodOverrideKey(name) && browserPromiseImplicitField(name)

const FORM_TYPE = 'application/x-www-form-urlencoded'
const JSON_TYPE = 'application/json'
const baseType = (contentType: string | undefined) => (contentType ?? '').split(';')[0]!.trim().toLowerCase()

interface Parsed {
  host: string
  segments: string[]
  query: Array<[string, string]>
}

function parseAddress(url: string): Parsed | null {
  let u: URL
  try { u = new URL(url) } catch { return null }
  const host = exactBrowserHost(u.hostname)
  if (u.protocol !== 'https:' || u.port !== '' || u.username || u.password || !host) return null
  // An encoded slash, backslash or dot can be read differently by the site than here.
  if (u.pathname.length > L.path || /%(2f|5c|2e)/i.test(u.pathname)) return null
  const query = sentPairs(u.search.slice(1))
  if (!query) return null
  return { host, segments: u.pathname.split('/'), query }
}

const utf8Length = (text: string) => new TextEncoder().encode(text).length

type ParsedBody = { kind: 'none' } | { kind: 'form'; fields: Array<[string, string]> } | { kind: 'json'; value: unknown }

function parseBody(body: string | null, kind: BrowserReadSendBody['kind']): ParsedBody | null {
  if (body === null || utf8Length(body) > L.body) return null
  if (kind === 'none') return body === '' ? { kind } : null
  if (body === '') return null
  if (kind === 'form') {
    const fields = sentPairs(body)
    return fields ? { kind, fields } : null
  }
  let value: unknown
  try {
    value = JSON.parse(body)
    // Written exactly as it reads back: a key twice, or another spelling a site may read differently, is not taken.
    if (JSON.stringify(value) !== body) return null
  } catch { return null }
  return value !== null && typeof value === 'object' ? { kind, value } : null
}

const typeOf = (v: unknown): ValueType | null =>
  v === null ? 'z' : typeof v === 'string' ? 's' : typeof v === 'number' ? 'n' : typeof v === 'boolean' ? 'b' : null

/** Is a number one the digits rule takes: a whole one, not negative. */
const wholeNumber = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

function learnToken(a: unknown, b: unknown): BrowserReadSendValue | null {
  if (typeof a !== 'string' || typeof b !== 'string') return null
  const chars = CHARS.find(([, re]) => re.test(a) && re.test(b))?.[0]
  const longest = Math.max(a.length, b.length)
  return chars && longest <= L.secret ? { t: 's', is: 'secret', chars, max: Math.min(L.secret, longest * 2) } : null
}

function learnValue(name: string, a: unknown, b: unknown, digest: BrowserReadSendDigest, read: Read = asIs): BrowserReadSendValue | null {
  const t = typeOf(a)
  if (t === null || typeOf(b) !== t) return null
  // A token is never fixed, the same both times or not: it changes with the login.
  if (isSecretName(name)) return learnToken(read(a), read(b))
  if (a === b) return { t, is: 'fixed', d: digest(JSON.stringify(a)) }
  if (t === 'n') return wholeNumber(a) && wholeNumber(b) ? { t, is: 'digits' } : null
  if (t !== 's') return null
  const [one, two] = [read(a), read(b)]
  if (typeof one !== 'string' || typeof two !== 'string') return null
  if (DIGITS_RE.test(one) && DIGITS_RE.test(two)) return { t, is: 'digits' }
  const format = dateFormatOf(one)
  return format !== null && dateFormatOf(two) === format ? { t, is: 'date', format } : null
}

function fitsValue(rule: BrowserReadSendValue, value: unknown, digest: BrowserReadSendDigest, read: Read = asIs): boolean {
  if (typeOf(value) !== rule.t) return false
  if (rule.is === 'fixed') return digest(JSON.stringify(value)) === rule.d
  if (rule.t === 'n') return wholeNumber(value)
  const text = read(value)
  if (typeof text !== 'string') return false
  switch (rule.is) {
    case 'secret': return text.length <= rule.max && CHARS.some(([kind, re]) => kind === rule.chars && re.test(text))
    case 'digits': return DIGITS_RE.test(text)
    case 'date': return dateFormatOf(text) === rule.format
  }
}

function learnPairs(a: Array<[string, string]>, b: Array<[string, string]>, digest: BrowserReadSendDigest): BrowserReadSendPairs | null {
  if (a.length !== b.length) return null
  const out: BrowserReadSendPairs = []
  for (const [i, [name, first]] of a.entries()) {
    const [other, second] = b[i]!
    const value = other === name ? learnValue(name, first, second, digest, formDecoded) : null
    if (!value) return null
    out.push([name, value])
  }
  return out
}
const fitsPairs = (rule: BrowserReadSendPairs, sent: Array<[string, string]>, digest: BrowserReadSendDigest) =>
  rule.length === sent.length && rule.every(([name, value], i) => sent[i]![0] === name && fitsValue(value, sent[i]![1], digest, formDecoded))

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function learnNode(name: string, a: unknown, b: unknown, digest: BrowserReadSendDigest, depth: number): BrowserReadSendNode | null {
  if (depth > L.depth) return null
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length > L.values) return null
    const array: BrowserReadSendNode[] = []
    for (const [i, item] of a.entries()) {
      const node = learnNode(name, item, b[i], digest, depth + 1)
      if (!node) return null
      array.push(node)
    }
    return { array }
  }
  if (isRecord(a) || isRecord(b)) {
    if (!isRecord(a) || !isRecord(b)) return null
    const keys = Object.keys(a).sort()
    if (keys.length > L.values || JSON.stringify(keys) !== JSON.stringify(Object.keys(b).sort())) return null
    const object: Array<[string, BrowserReadSendNode]> = []
    for (const key of keys) {
      const node = nameOk(key) ? learnNode(key, a[key], b[key], digest, depth + 1) : null
      if (!node) return null
      object.push([key, node])
    }
    return { object }
  }
  return learnValue(name, a, b, digest)
}

function fitsNode(rule: BrowserReadSendNode, value: unknown, digest: BrowserReadSendDigest): boolean {
  if ('array' in rule) return Array.isArray(value) && value.length === rule.array.length && rule.array.every((node, i) => fitsNode(node, value[i], digest))
  if ('object' in rule) {
    return isRecord(value) && Object.keys(value).length === rule.object.length
      && rule.object.every(([key, node]) => Object.prototype.hasOwnProperty.call(value, key) && fitsNode(node, value[key], digest))
  }
  return fitsValue(rule, value, digest)
}

function countValues(node: BrowserReadSendNode): number {
  if ('array' in node) return node.array.reduce((n, child) => n + countValues(child), 0)
  if ('object' in node) return node.object.reduce((n, [, child]) => n + countValues(child), 0)
  return 1
}
const valueCount = (rule: BrowserReadSendRule) =>
  rule.query.length + (rule.body.kind === 'form' ? rule.body.fields.length : rule.body.kind === 'json' ? countValues(rule.body.value) : 0)

const SEGMENT_TOKENS: ReadonlyArray<readonly [string, (v: string) => boolean]> = [
  ['{digits}', v => DIGITS_RE.test(v)],
  ['{YYYY-MM-DD}', v => dateFormatOf(v) === 'YYYY-MM-DD'],
  ['{YYYY-MM}', v => dateFormatOf(v) === 'YYYY-MM'],
]
const segmentFits = (rule: string, sent: string) => {
  const token = SEGMENT_TOKENS.find(([name]) => name === rule)
  return token ? token[1](sent) : rule === sent
}

function kindShown(shown: BrowserShownRead): BrowserReadSendBody['kind'] | null {
  if (shown.body === '') return 'none'
  const type = baseType(shown.contentType)
  return type === FORM_TYPE ? 'form' : type === JSON_TYPE ? 'json' : null
}

const hasOverride = (headers: readonly string[]) => headers.some(h => METHOD_OVERRIDE_HEADERS.includes(h.toLowerCase()))

/**
 * The rule of one destination from its send in each of the two showings, or null: another destination or shape, a value
 * that differed and is neither all digits nor a date of one format, or anything this cannot say exactly.
 */
export function learnBrowserReadSend(first: BrowserShownRead, second: BrowserShownRead, digest: BrowserReadSendDigest): BrowserReadSendRule | null {
  if (hasOverride(first.headers) || hasOverride(second.headers)) return null
  const a = parseAddress(first.url)
  const b = parseAddress(second.url)
  const kind = kindShown(first)
  if (!a || !b || a.host !== b.host || a.segments.length !== b.segments.length || !kind || kindShown(second) !== kind) return null
  const segments: string[] = []
  for (const [i, segment] of a.segments.entries()) {
    const other = b.segments[i]!
    if (segment === other) { segments.push(segment); continue }
    const token = SEGMENT_TOKENS.find(([, fits]) => fits(segment) && fits(other))
    if (!token) return null
    segments.push(token[0])
  }
  const query = learnPairs(a.query, b.query, digest)
  const one = parseBody(first.body, kind)
  const two = parseBody(second.body, kind)
  if (!query || !one || !two) return null
  let body: BrowserReadSendBody | null = { kind: 'none' }
  if (one.kind === 'form' && two.kind === 'form') {
    const fields = learnPairs(one.fields, two.fields, digest)
    body = fields ? { kind: 'form', fields } : null
  } else if (one.kind === 'json' && two.kind === 'json') {
    const value = learnNode('', one.value, two.value, digest, 0)
    body = value ? { kind: 'json', value } : null
  }
  if (!body) return null
  const rule: BrowserReadSendRule = { host: a.host, path: segments.join('/'), query, body }
  // Only what the server would keep: the strict reader is the one place that refuses a token as a list or twice.
  return parseBrowserReadSendRule(rule)
}

/** Whether a POST is exactly the shape kept: its host, path, query and body. The headers are `browserReadSendHeadersFit`'s. */
export function browserReadSendFits(rule: BrowserReadSendRule, sent: BrowserSentRead, digest: BrowserReadSendDigest): boolean {
  const at = parseAddress(sent.url)
  if (!at || at.host !== rule.host) return false
  const segments = rule.path.split('/')
  if (segments.length !== at.segments.length || !segments.every((s, i) => segmentFits(s, at.segments[i]!))) return false
  const body = parseBody(sent.body, rule.body.kind)
  if (!body || !fitsPairs(rule.query, at.query, digest)) return false
  if (rule.body.kind === 'form') return body.kind === 'form' && fitsPairs(rule.body.fields, body.fields, digest)
  if (rule.body.kind === 'json') return body.kind === 'json' && fitsNode(rule.body.value, body.value, digest)
  return body.kind === 'none'
}

/** The headers' half, asked where the headers are known: no method override, and the body called what it was shown as. */
export function browserReadSendHeadersFit(rule: BrowserReadSendRule, headers: Readonly<Record<string, string>>): boolean {
  if (hasOverride(Object.keys(headers))) return false
  if (rule.body.kind === 'none') return true
  const types = Object.entries(headers).filter(([k]) => k.toLowerCase() === 'content-type')
  return types.length === 1 && baseType(types[0]![1]) === (rule.body.kind === 'form' ? FORM_TYPE : JSON_TYPE)
}

const onlyKeys = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(v, k))
const DIGEST_RE = /^[0-9a-f]{64}$/

function parseValue(name: string, v: unknown): BrowserReadSendValue | null {
  if (!isRecord(v)) return null
  const t = v.t
  if (v.is === 'fixed') {
    return onlyKeys(v, ['t', 'is', 'd']) && (t === 's' || t === 'n' || t === 'b' || t === 'z') && typeof v.d === 'string' && DIGEST_RE.test(v.d) ? { t, is: 'fixed', d: v.d } : null
  }
  if (v.is === 'digits') return onlyKeys(v, ['t', 'is']) && (t === 's' || t === 'n') ? { t, is: 'digits' } : null
  if (v.is === 'date') {
    const format = DATE_FORMATS.find(([f]) => f === v.format)?.[0]
    return onlyKeys(v, ['t', 'is', 'format']) && t === 's' && format ? { t, is: 'date', format } : null
  }
  // Free of any comparison only under a token's own name.
  if (v.is !== 'secret' || !onlyKeys(v, ['t', 'is', 'chars', 'max']) || t !== 's' || !isSecretName(name)) return null
  const chars = CHARS.find(([kind]) => kind === v.chars)?.[0]
  return chars && typeof v.max === 'number' && Number.isInteger(v.max) && v.max >= 1 && v.max <= L.secret ? { t, is: 'secret', chars, max: v.max } : null
}

function parsePairs(input: unknown): BrowserReadSendPairs | null {
  if (!Array.isArray(input) || input.length > L.values || tokenTwice(input.map(p => String(Array.isArray(p) ? p[0] : '')))) return null
  const out: BrowserReadSendPairs = []
  for (const pair of input) {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || !nameOk(pair[0])) return null
    const value = parseValue(pair[0], pair[1])
    // A query or a form carries text only.
    if (!value || value.t !== 's') return null
    out.push([pair[0], value])
  }
  return out
}

function parseNode(name: string, input: unknown, depth: number): BrowserReadSendNode | null {
  if (depth > L.depth || !isRecord(input)) return null
  if (isSecretName(name) && ('array' in input || 'object' in input)) return null
  if ('array' in input) {
    if (!onlyKeys(input, ['array']) || !Array.isArray(input.array) || input.array.length > L.values) return null
    const array = input.array.map(item => parseNode(name, item, depth + 1))
    return array.every(n => n !== null) ? { array: array as BrowserReadSendNode[] } : null
  }
  if ('object' in input) {
    if (!onlyKeys(input, ['object']) || !Array.isArray(input.object) || input.object.length > L.values) return null
    const object: Array<[string, BrowserReadSendNode]> = []
    for (const pair of input.object) {
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || !nameOk(pair[0]) || object.some(([k]) => k === pair[0])) return null
      const node = parseNode(pair[0], pair[1], depth + 1)
      if (!node) return null
      object.push([pair[0], node])
    }
    return { object }
  }
  return parseValue(name, input)
}

function parseKeptBody(input: unknown): BrowserReadSendBody | null {
  if (!isRecord(input)) return null
  if (input.kind === 'none') return onlyKeys(input, ['kind']) ? { kind: 'none' } : null
  if (input.kind === 'form') {
    const fields = onlyKeys(input, ['kind', 'fields']) ? parsePairs(input.fields) : null
    return fields ? { kind: 'form', fields } : null
  }
  const value = input.kind === 'json' && onlyKeys(input, ['kind', 'value']) ? parseNode('', input.value, 0) : null
  return value && ('array' in value || 'object' in value) ? { kind: 'json', value } : null
}

function pathOk(path: unknown, host: string): path is string {
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > L.path) return false
  // A free segment's token is not an address's own text: each is checked as a number here.
  const plain = path.split('/').map(s => (SEGMENT_TOKENS.some(([t]) => t === s) ? '0' : s)).join('/')
  const at = parseAddress(`https://${host}${plain}`)
  return !!at && at.query.length === 0 && at.segments.join('/') === plain
}

/** A rule as it may be kept: strict (every key known, every name plain, a free value only of the kinds above). */
export function parseBrowserReadSendRule(input: unknown): BrowserReadSendRule | null {
  if (!isRecord(input) || !onlyKeys(input, ['host', 'path', 'query', 'body'])) return null
  const host = exactBrowserHost(input.host)
  if (!host || !pathOk(input.path, host)) return null
  const query = parsePairs(input.query)
  const body = parseKeptBody(input.body)
  if (!query || !body) return null
  const rule: BrowserReadSendRule = { host, path: input.path, query, body }
  return valueCount(rule) <= L.values && utf8Length(JSON.stringify(rule)) <= L.rule ? rule : null
}

/** The names a rule's sends carry, for the person's list (never a value: none is kept). */
export function browserReadSendNames(rule: BrowserReadSendRule): string[] {
  const names = new Set(rule.query.map(([name]) => name))
  const walk = (node: BrowserReadSendNode) => {
    if ('array' in node) node.array.forEach(walk)
    else if ('object' in node) for (const [key, child] of node.object) { names.add(key); walk(child) }
  }
  if (rule.body.kind === 'form') for (const [name] of rule.body.fields) names.add(name)
  else if (rule.body.kind === 'json') walk(rule.body.value)
  return [...names]
}
