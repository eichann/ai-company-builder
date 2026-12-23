// これを外すと起きる事故：エラーの本文（フォルダ名・非公開フォルダの名前・社員が送った中身）が、全社共通のログに出る（#1278）
/**
 * The server's one way to the shared stdout / stderr log (2026-10-31; log-safe values 2026-12-18, #1278).
 *
 * stdout / stderr are shared by every company on the server. A line holds only:
 * - a tag and a sentence written in the code: both parameters take a string literal (`Fixed<…>`), so
 *   `logWarn('x', \`failed for ${folder}\`)` does not compile — what changes goes in the fields;
 * - fields whose values are `LogSafe`: a number, a boolean, or a string made by a maker below that checked its
 *   shape (an id, a code word, an amount with its unit, a route pattern, an error's name). Only this file makes a
 *   `LogSafe` string: a cast into one elsewhere is an ESLint error (shared/guardrails/gates.mjs);
 * - for an error, its kind (`name`, an id-shaped `code`, git's exit code / signal), the request id of the request
 *   it happened in and the code locations of the stack — never the message: a git error carries its command line
 *   and stderr (folder and file paths, a private folder's name, a pre-receive rejection naming paths), and other
 *   errors quote what a member sent.
 *
 *   [tag] what failed: Error code=ENOENT exit=128 request=<id> company=<id>
 *       at …
 *
 * `console` is used nowhere else in server/src (ESLint `no-console`; src/cli prints to the operator's own terminal
 * and is left out). A service that takes a `log` dep takes `SafeLog` (or one `LogLine`) and defaults to this file's
 * (.claude/rules/server.md "Request log").
 */
import { currentRequestId } from './request-context'

declare const LOG_SAFE: unique symbol
/** A string one of the makers below checked: never free text. */
export type LogSafeText = string & { readonly [LOG_SAFE]: true }
/** A value a log line may carry. */
export type LogSafe = LogSafeText | number | boolean
/** A line's `key=value` fields (null / undefined are left out). */
export type LogFields = Readonly<Record<string, LogSafe | null | undefined>>
/**
 * A string literal (or a union of them), never a `string` built at run time — nor a template type with a hole
 * (`\`failed for ${string}\``, what `as const` makes of a template): a record keyed by such a type has no required key.
 */
export type Fixed<S extends string> = S & (true extends HasHole<S> ? never : unknown)
/** `true` for a member of `S` that is `string` or a template with a hole (checked member by member). */
type HasHole<S extends string> = S extends unknown ? (NoFields extends Record<S, 1> ? true : false) : never
/** No fields (the default). */
export type NoFields = Record<never, never>
/** Fields whose keys are written in the code: `{ [text]: 1 }` (keys of any string) does not compile. */
export type Fields<F> = F & (string extends keyof F ? never : unknown)

/** A line with a fixed tag and sentence and log-safe fields: `[tag] what key=value …`. */
export type LogLine = <T extends string, W extends string, F extends LogFields = NoFields>(tag: Fixed<T>, what: Fixed<W>, fields?: Fields<F>) => void
/** What a service that logs takes as its `log` dep (tests pass their own). */
export interface SafeLog {
  info: LogLine
  warn: LogLine
}
/** A line of positional log-safe parts: `[tag] part part key=value …` (the request line, the load line). */
export type LineSink = <T extends string, F extends LogFields = NoFields>(tag: Fixed<T>, head: readonly LogSafe[], fields?: Fields<F>) => void

const CODE_SHAPE = /^[A-Za-z0-9_.-]{1,40}$/
const MAX_FRAMES = 6
const ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,99}$/
const WORD_SHAPE = /^[A-Za-z][A-Za-z0-9_.-]{0,59}$/
const ROUTE_SHAPE = /^\/[\x21-\x7e]{0,200}$/
const KEY_SHAPE = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/
// Checked again as it is printed (a value that reached here through `any` has no brand): printable ASCII, no space.
const PRINTED_SHAPE = /^[\x21-\x7e]{1,200}$/
// A stack frame's code location: `at [name ](file:line:col)` — never a line of a message that starts with "at".
const FRAME_SHAPE = /^\s+at (?:[^()]{1,200} \()?(?:node:|file:\/\/|\/|[A-Za-z]:\\)[^()\s]{0,300}:\d+:\d+\)?$/

const checked = (s: string) => s as LogSafeText
const NO_ROUTE = '(no route)'

/** An id (a uuid, a record id, a version, a timestamp): letters, digits and `_ . : + -`, no space or slash; else `(not-an-id)`. */
export function logId(value: string | null | undefined): LogSafeText {
  if (value === null || value === undefined) return checked('-')
  return checked(ID_SHAPE.test(value) ? value : '(not-an-id)')
}

/** A fixed word of the code (a refusal code, a state, an outcome): starts with a letter, no space; else `(not-a-code)`. */
export function logCode(value: string | null | undefined): LogSafeText {
  if (value === null || value === undefined) return checked('-')
  return checked(WORD_SHAPE.test(value) ? value : '(not-a-code)')
}

/** A number with its unit written in the code: `logAmount(12.345, 'ms', 2)` → `12.35ms`. */
export function logAmount<U extends string>(n: number, unit: Fixed<U>, digits = 0): LogSafeText {
  return checked(`${Number.isFinite(n) ? n.toFixed(digits) : 'NaN'}${/^[A-Za-z%]{0,4}$/.test(unit) ? unit : ''}`)
}

/** A route as the router registered it (`/api/companies/:companyId/files`), never a URL; else `(no route)`. */
export function logRoute(pattern: string | null | undefined): LogSafeText {
  return checked(pattern && ROUTE_SHAPE.test(pattern) && !/[?#]/.test(pattern) ? pattern : NO_ROUTE)
}

/** The error's kind, without its message: name, id-shaped code, exit code, signal. */
export function errorKind(err: unknown): string {
  if (!(err instanceof Error)) return typeof err === 'object' && err !== null ? 'non-Error object' : `non-Error ${typeof err}`
  const parts = [CODE_SHAPE.test(err.name) ? err.name : 'Error']
  const extra = err as Error & { code?: unknown; signal?: unknown; status?: unknown }
  if (typeof extra.code === 'string' && CODE_SHAPE.test(extra.code)) parts.push(`code=${extra.code}`)
  if (typeof extra.code === 'number' && Number.isInteger(extra.code)) parts.push(`exit=${extra.code}`)
  if (typeof extra.signal === 'string' && CODE_SHAPE.test(extra.signal)) parts.push(`signal=${extra.signal}`)
  if (typeof extra.status === 'number' && Number.isInteger(extra.status)) parts.push(`status=${extra.status}`)
  return parts.join(' ')
}

/** An error's name only (`TypeError`), for a field of a warning that does not print the error. */
export function logErrorName(err: unknown): LogSafeText {
  return checked(err instanceof Error && CODE_SHAPE.test(err.name) ? err.name : 'non-Error')
}

/** The stack's code locations (`at …` lines); the first line, which repeats the message, is left out. */
function frames(err: unknown): string[] {
  if (!(err instanceof Error) || typeof err.stack !== 'string') return []
  // The stack starts with "<name>: <message>", and a message may span lines (git's stderr).
  const head = `${err.name}: ${err.message}`
  // A stack that does not start with this message (kept from another one) cannot be told apart from it: none printed.
  if (!err.stack.startsWith(head)) return []
  const rest = err.stack.slice(head.length)
  return rest.split('\n').filter(line => FRAME_SHAPE.test(line)).slice(0, MAX_FRAMES).map(line => `    ${line.trim()}`)
}

/** A string as checked when it was made; anything else (a value that came through `any`) is not printed. */
function shownText(value: unknown): string {
  return typeof value === 'string' && (PRINTED_SHAPE.test(value) || value === NO_ROUTE) ? value : '(unchecked)'
}

/** `key=value` for each field; a key that is not a plain name (`{ [text]: 1 }`) is left out. */
function fieldParts(fields: LogFields = {}): string[] {
  const parts: string[] = []
  for (const [key, value] of Object.entries(fields)) {
    if (value === null || value === undefined || !KEY_SHAPE.test(key)) continue
    const shown = typeof value === 'number' || typeof value === 'boolean' ? String(value)
      : shownText(value)
    parts.push(`${key}=${shown}`)
  }
  return parts
}

/** The text of a positional line (what `logLine` prints; tests compare it). */
export function logLineText<T extends string, F extends LogFields = NoFields>(tag: Fixed<T>, head: readonly LogSafe[], fields?: Fields<F>): string {
  const shown = head.map(v => (typeof v === 'number' || typeof v === 'boolean' ? String(v) : shownText(v)))
  return [`[${tag}]`, ...shown, ...fieldParts(fields)].join(' ')
}

function sentence(tag: string, what: string, fields: LogFields): string {
  const request = currentRequestId()
  return [`[${tag}] ${what}`, ...(request ? [`request=${request}`] : []), ...fieldParts(fields)].join(' ')
}

/** `[tag] what request=<id> key=value …` on stdout. */
export const logInfo: LogLine = (tag, what, fields) => {
  console.log(sentence(tag, what, fields ?? {}))
}

/** `[tag] what request=<id> key=value …` on stderr. */
export const logWarn: LogLine = (tag, what, fields) => {
  console.warn(sentence(tag, what, fields ?? {}))
}

/** `[tag] part part key=value …` on stdout: the request line and the load line. */
export const logLine: LineSink = (tag, head, fields) => {
  console.log(logLineText(tag, head, fields))
}

/** The default `log` of a service. */
export const safeLog: SafeLog = { info: logInfo, warn: logWarn }

/**
 * Print `[tag] what: <kind> request=<id> <fields>` and the stack's locations on stderr.
 * `what` is a sentence written in the code and `fields` log-safe values — never a path, name or anything a member sent.
 */
export function logError<T extends string, W extends string, F extends LogFields = NoFields>(tag: Fixed<T>, what: Fixed<W>, err?: unknown, fields?: Fields<F>): void {
  const request = currentRequestId()
  const parts = [`[${tag}] ${what}:`, err === undefined ? 'no error object' : errorKind(err)]
  if (request) parts.push(`request=${request}`)
  parts.push(...fieldParts(fields ?? {}))
  console.error([parts.join(' '), ...frames(err)].join('\n'))
}
