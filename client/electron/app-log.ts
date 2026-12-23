// これを外すと起きる事故：エラーの本文・ファイルの中身・AI への指示文・非公開フォルダの名前・鍵が、アプリのログに出る（#1278・#1317）
/**
 * The main process's one way to stdout / stderr (2026-12-19, the app's half of #1278; the server's is
 * server/src/lib/error-log.ts). What the main process prints is kept in the member's terminal, crash
 * reports and the support logs members send, so a line holds only:
 * - a tag and a sentence written in the code: both take a string literal (`Fixed<…>`), so
 *   `logWarn('fs', \`refused ${absPath}\`)` does not compile — what changes goes in the fields;
 * - fields whose values are `AppLogSafe`: a number, a boolean, or a string made by a maker below that checked
 *   its shape (an id, a code word, an amount with its unit, an error's name);
 * - for an error, its kind (`name`, an id-shaped `code`, git's exit code / signal) and the code locations of
 *   its stack — never the message: a git error carries its command line and stderr (folder and file paths,
 *   a private folder's name), a provider's error quotes the prompt, a request error the session cookie.
 *
 *   [tag] what failed: Error code=ENOENT exit=128 company=<id>
 *       at …
 *
 * `console` is used nowhere else in client/electron (ESLint `no-restricted-globals`, and
 * shared/guardrails/unguarded-calls.mjs counts it at 0). The tagged loggers sync/, agents/ and features/ are
 * given (`log.warn('Git sync: …')`) are a `SafeLog`: a sentence written in the code and log-safe fields, the
 * error as `logErrorKind(error)` — `log.warn('Git sync: Could not place a private folder', { error: logErrorKind(e) })`.
 * A value written into the sentence (`${scope.path}`) does not compile, and ESLint refuses a template with a hole
 * or a `+` there (client/eslint.config.mjs). Other modules' console-shaped `log` deps default to `appLog`, which
 * prints a string as written and an Error as its kind.
 */

declare const LOG_SAFE: unique symbol
/** A string one of the makers below checked: never free text. (Named apart from the server's `LogSafeText`: a gate's type name is unique in the repository.) */
export type AppLogSafeText = string & { readonly [LOG_SAFE]: true }
/** A value a log line may carry. */
export type AppLogSafe = AppLogSafeText | number | boolean
/** A line's `key=value` fields (null / undefined are left out). */
export type LogFields = Readonly<Record<string, AppLogSafe | null | undefined>>
/**
 * A string literal (or a union of them), never a `string` built at run time — nor a template type with a hole
 * (`\`failed for ${string}\``): a record keyed by such a type has no required key.
 */
export type Fixed<S extends string> = S & (true extends HasHole<S> ? never : unknown)
type HasHole<S extends string> = S extends unknown ? (NoFields extends Record<S, 1> ? true : false) : never
/** No fields (the default). */
export type NoFields = Record<never, never>
/** Fields whose keys are written in the code: `{ [text]: 1 }` does not compile. */
export type Fields<F> = F & (string extends keyof F ? never : unknown)

/** A line with a fixed tag and sentence and log-safe fields: `[tag] what key=value …`. */
export type LogLine = <T extends string, W extends string, F extends LogFields = NoFields>(tag: Fixed<T>, what: Fixed<W>, fields?: Fields<F>) => void

const CODE_SHAPE = /^[A-Za-z0-9_.-]{1,40}$/
// An error's code or signal, a server's answer code: upper case, digits and `_` (ENOENT, ERR_INVALID_ARG_TYPE, SIGTERM,
// NOT_ALLOWED) — a value that came from outside the code and looks like a word or a token (`planted-session-token`) is not one.
const UPPER_CODE_SHAPE = /^[A-Z][A-Z0-9_]{0,59}$/
const MAX_FRAMES = 6
const ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,99}$/
const WORD_SHAPE = /^[A-Za-z][A-Za-z0-9_.-]{0,59}$/
const KEY_SHAPE = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/
// Checked again as it is printed (a value that reached here through `any` has no brand): printable ASCII, no space.
const PRINTED_SHAPE = /^[\x21-\x7e]{1,200}$/
// A stack frame's code location: `at [name ](file:line:col)` — never a line of a message that starts with "at".
const FRAME_SHAPE = /^\s+at (?:[^()]{1,200} \()?(?:node:|file:\/\/|\/|[A-Za-z]:\\)[^()\s]{0,300}:\d+:\d+\)?$/

// The one place the app makes an AppLogSafeText (shared/guardrails/gates/app-log.mjs: a cast anywhere else is refused).
const checked = (s: string) => s as AppLogSafeText

/** An id (a uuid, a session id, a version, a timestamp): letters, digits and `_ . : + -`, no space or slash; else `(not-an-id)`. */
export function logId(value: string | null | undefined): AppLogSafeText {
  if (value === null || value === undefined) return checked('-')
  return checked(ID_SHAPE.test(value) ? value : '(not-an-id)')
}

/** A fixed word of the code (a refusal code, a state, a provider, a tool's name): starts with a letter, no space; else `(not-a-code)`. */
export function logCode(value: string | null | undefined): AppLogSafeText {
  if (value === null || value === undefined) return checked('-')
  return checked(WORD_SHAPE.test(value) ? value : '(not-a-code)')
}

/** A code a server answered (`NOT_ALLOWED`, `INSIGHTS_OFF`): upper case, digits and `_` only; else `(not-a-code)`. */
export function logAnswerCode(value: string | null | undefined): AppLogSafeText {
  if (value === null || value === undefined) return checked('-')
  return checked(UPPER_CODE_SHAPE.test(value) ? value : '(not-a-code)')
}

/** A number with its unit written in the code: `logAmount(12.345, 'ms', 2)` → `12.35ms`. */
export function logAmount<U extends string>(n: number, unit: Fixed<U>, digits = 0): AppLogSafeText {
  return checked(`${Number.isFinite(n) ? n.toFixed(digits) : 'NaN'}${/^[A-Za-z%]{0,4}$/.test(unit) ? unit : ''}`)
}

/**
 * A label written in the code (an operation's name handed to a shared failure path: `'watch choices'`, `'/approve'`):
 * a literal only, like a sentence (`Fixed`); spaces become `_`.
 */
export function logLabel<S extends string>(label: Fixed<S>): AppLogSafeText {
  const shown = (label as string).replace(/\s+/g, '_')
  return checked(shown === '' ? '-' : PRINTED_SHAPE.test(shown) ? shown : '(not-a-label)')
}

/** An error's name only (`TypeError`), for a field of a line that does not print the error. */
export function logErrorName(err: unknown): AppLogSafeText {
  return checked(err instanceof Error && CODE_SHAPE.test(err.name) ? err.name : 'non-Error')
}

/** The error's kind as one field value (`Error,code=ENOENT,exit=128`), never its message: what a SafeLog line carries for an error. */
export function logErrorKind(err: unknown): AppLogSafeText {
  return checked(errorKind(err).replace(/ /g, ','))
}

/** The error's kind, without its message: name, id-shaped code, exit code, signal. */
export function errorKind(err: unknown): string {
  if (!(err instanceof Error)) return err === null || err === undefined ? 'no error' : `non-Error ${typeof err}`
  const e = err as Error & { code?: unknown; exitCode?: unknown; signal?: unknown }
  const parts = [CODE_SHAPE.test(e.name) ? e.name : 'Error']
  if (typeof e.code === 'string' && UPPER_CODE_SHAPE.test(e.code)) parts.push(`code=${e.code}`)
  else if (typeof e.code === 'number') parts.push(`code=${e.code}`)
  if (typeof e.exitCode === 'number') parts.push(`exit=${e.exitCode}`)
  if (typeof e.signal === 'string' && UPPER_CODE_SHAPE.test(e.signal)) parts.push(`signal=${e.signal}`)
  return parts.join(' ')
}

/** The stack's code locations (`at …` lines); the first line, which repeats the message, is left out. */
function frames(err: unknown): string[] {
  if (!(err instanceof Error) || typeof err.stack !== 'string') return []
  const head = `${err.name}: ${err.message}`
  // A stack that does not start with this message (kept from another one) cannot be told apart from it: none printed.
  if (!err.stack.startsWith(head)) return []
  return err.stack.slice(head.length).split('\n').filter(line => FRAME_SHAPE.test(line)).slice(0, MAX_FRAMES).map(line => `    ${line.trim()}`)
}

function shownText(value: unknown): string {
  return typeof value === 'string' && PRINTED_SHAPE.test(value) ? value : '(unchecked)'
}

/** `key=value` for each field; a key that is not a plain name is left out. */
function fieldParts(fields: LogFields = {}): string[] {
  const parts: string[] = []
  for (const [key, value] of Object.entries(fields)) {
    if (value === null || value === undefined || !KEY_SHAPE.test(key)) continue
    parts.push(`${key}=${typeof value === 'number' || typeof value === 'boolean' ? String(value) : shownText(value)}`)
  }
  return parts
}

/** The text of `[tag] what key=value …` (what logInfo / logWarn print; tests compare it). */
export function logLineText(tag: string, what: string, fields: LogFields = {}): string {
  return [`[${tag}] ${what}`, ...fieldParts(fields)].join(' ')
}

/** `[tag] what key=value …` on stdout. */
export const logInfo: LogLine = (tag, what, fields) => {
  console.log(logLineText(tag, what, fields ?? {}))
}

/** `[tag] what key=value …` on stderr. */
export const logWarn: LogLine = (tag, what, fields) => {
  console.warn(logLineText(tag, what, fields ?? {}))
}

/**
 * `[tag] what: <kind> key=value …` and the stack's locations on stderr.
 * `what` is a sentence written in the code and `fields` log-safe values — never a path, a name, a prompt or a token.
 */
export function logError<T extends string, W extends string, F extends LogFields = NoFields>(tag: Fixed<T>, what: Fixed<W>, err?: unknown, fields?: Fields<F>): void {
  const parts = [`[${tag}] ${what}:`, err === undefined ? 'no error object' : errorKind(err), ...fieldParts(fields ?? {})]
  console.error([parts.join(' '), ...frames(err)].join('\n'))
}

/** One argument of a console-shaped call, as `appLog` prints it. */
function shownArgument(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || value === null || value === undefined) return String(value)
  // An error's message carries what it was about (a path, a private folder's name, a prompt): its kind only.
  if (value instanceof Error) return errorKind(value)
  if (Array.isArray(value)) return `(${value.length} items)`
  if (typeof value === 'object') {
    // Numbers and booleans of a plain object (timings, flags); its text is left out (a word-shaped string may be a token).
    return `{ ${Object.entries(value as Record<string, unknown>).map(([k, v]) =>
      `${KEY_SHAPE.test(k) ? k : '?'}=${typeof v === 'number' || typeof v === 'boolean' ? String(v) : '(…)'}`).join(' ')} }`
  }
  return `(${typeof value})`
}

/** What a console-shaped `log` dep can be given: `Pick<Console, 'log' | 'info' | 'warn' | 'error' | 'debug'>`. */
export interface AppLog {
  log(...data: unknown[]): void
  info(...data: unknown[]): void
  warn(...data: unknown[]): void
  error(...data: unknown[]): void
  debug(...data: unknown[]): void
}

const line = (args: unknown[]) => args.map(shownArgument).join(' ')

/**
 * The default of a console-shaped `log` dep (the tagged loggers: `log.warn('Git sync: …', error)`). The caller's
 * sentence is printed as written; an Error argument as its kind, an object as its numbers and booleans.
 */
export const appLog: AppLog = {
  log: (...args) => console.log(line(args)),
  info: (...args) => console.log(line(args)),
  warn: (...args) => console.warn(line(args)),
  error: (...args) => console.error(line(args)),
  debug: (...args) => console.debug(line(args)),
}

/** A sentence written in the code and log-safe fields: `log.warn('Git sync: Fetch failed', { error: logErrorKind(e) })`. */
export type SafeLogLine = <W extends string, F extends LogFields = NoFields>(what: Fixed<W>, fields?: Fields<F>) => void

/**
 * The tagged loggers of sync/, agents/ and features/ (`log.warn('Git sync: …')`): console-shaped, but a line is a
 * fixed sentence and log-safe fields only — a path, a folder's name, a file's contents, a prompt, an AI commit
 * message or a token has no way in (an error goes in as `logErrorKind(error)`).
 */
export interface SafeLog {
  log: SafeLogLine
  info: SafeLogLine
  warn: SafeLogLine
  error: SafeLogLine
  debug: SafeLogLine
}

/** The text of `what key=value …` (what safeLog prints; tests compare it). */
export function safeLogText(what: string, fields: LogFields = {}): string {
  return [what, ...fieldParts(fields)].join(' ')
}

/** The SafeLog the app gives (main.ts, the feature wires) and the default of a module's `log` dep. */
export const safeLog: SafeLog = {
  log: (what, fields) => console.log(safeLogText(what, fields ?? {})),
  info: (what, fields) => console.log(safeLogText(what, fields ?? {})),
  warn: (what, fields) => console.warn(safeLogText(what, fields ?? {})),
  error: (what, fields) => console.error(safeLogText(what, fields ?? {})),
  debug: (what, fields) => console.debug(safeLogText(what, fields ?? {})),
}
