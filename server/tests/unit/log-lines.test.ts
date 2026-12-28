/**
 * What a server log line may never carry, checked over every log call in server/src (tests/helpers/log-calls.ts:
 * `console.*`, `process.stdout|stderr.write`, `logError` and the injected `log` / `print` sinks), so a line added
 * tomorrow is held to it the day it is written — not only the paths a flow test happens to run.
 *
 * stdout / stderr are shared by every company on the server, and an error's text can quote a path, a private
 * folder's name or what a member sent. So:
 *
 * 1. An error is printed only through the safe logger (`logError`, lib/error-log.ts: the kind and code locations,
 *    never the message). Elsewhere a thrown value may be named only as `err.name`, `err instanceof X` or
 *    `errorKind(err)`; no line reads `.message`, `.stack`, `.stderr` or `.stdout` of anything; `console.*` is never
 *    handed on as a value (`.catch(console.error)`).
 * 2. Member-written text — a record's title or summary, a note, an approval's reason, the values or payload a
 *    request carries — is never put on a line. Every log call that names a word of CONTENT_WORDS (`nextTitle`,
 *    `proposedReason`, `ok_note` count) is listed in REVIEWED with what it really holds (a refusal code, a count).
 * 3. A `console.*` / sink line prints text it builds, never a whole value as it is (an object, a list, a variable
 *    that is not a string or number): `console.info('[x]', body)` would print every field of it. Each such argument
 *    today is in WHOLE_VALUES with what it is.
 *
 * Each printed expression is read together with the initializer of every local variable it names (one level), and
 * the reviewed lists count occurrences (`… ×2`): a new line fails until it is looked at, and one that left must leave
 * the list. Operator commands (src/cli) print to the operator's own terminal, not the shared log, and are left out;
 * so is the safe logger itself.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join, relative } from 'path'
import ts from 'typescript'
import {
  SERVER_SRC, at, consoleAsValueIn, errorBindingsAround, identifiersIn, localDeclarationOf, logCallsIn, propertyReadsIn,
  serverSourceFiles, withLocalInitializers, wordsOf, type LogCall,
} from '../helpers/log-calls'

const NOT_THE_SHARED_LOG = (file: string) => file.startsWith('cli/') || file === 'lib/error-log.ts'

/**
 * Modules whose injected `log` has logError's shape `(what, err, fields)`, with where the composition root wires it
 * to `logError` (checked below): their error argument is not printed.
 */
const LOG_ERROR_SHAPED: Record<string, { wiredIn: string; wiring: RegExp }> = {
  'services/outside-works.ts': { wiredIn: 'composition/plugins.ts', wiring: /log: \(what, err, fields\) => logError\('outside-works', what, err, fields\)/ },
}

const sourceFiles = serverSourceFiles().filter(f => !NOT_THE_SHARED_LOG(relative(SERVER_SRC, f)))
const calls: LogCall[] = sourceFiles.flatMap(f => logCallsIn(f, undefined, relative(SERVER_SRC, f) in LOG_ERROR_SHAPED))

/** `key` once, `key ×n` for n > 1: so a second copy of a reviewed line is a new entry. */
function tally(keys: string[]): string[] {
  const n = new Map<string, number>()
  for (const k of keys) n.set(k, (n.get(k) ?? 0) + 1)
  return [...n].map(([k, c]) => (c > 1 ? `${k} ×${c}` : k)).sort()
}

/** Properties of an error that hold its text (git's command line and stderr, a path, what a member sent). */
const ERROR_TEXT = new Set(['message', 'stack', 'stderr', 'stdout'])

/** How a line may name a thrown value without printing its text. */
function namesOnlyTheKind(id: ts.Identifier): boolean {
  const p = id.parent
  if (ts.isPropertyAccessExpression(p) && p.expression === id && p.name.text === 'name') return true
  if (ts.isBinaryExpression(p) && p.left === id && p.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) return true
  if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && (p.expression.text === 'errorKind' || p.expression.text === 'logErrorName')) return true
  return false
}

function rawErrorsIn(list: LogCall[]): string[] {
  const found = new Set<string>()
  for (const c of list) {
    for (const e of c.printed) {
      for (const part of withLocalInitializers(e)) {
        const errors = errorBindingsAround(part)
        for (const id of identifiersIn(part)) if (errors.has(id.text) && !namesOnlyTheKind(id)) found.add(at(c, id.parent))
        for (const r of propertyReadsIn(part)) if (ERROR_TEXT.has(r.name)) found.add(at(c, r.node))
      }
    }
  }
  return [...found].sort()
}

/**
 * Words of names that hold member-written text: a record's title / summary / purpose, a ledger note and the OK note,
 * an approval's reason (and the proposed one, its canonical payload), the values and payload a request or operation
 * carries, a mail's subject and body. A name read anywhere in a printed expression counts (`x.title`, `{ nextTitle }`).
 */
const CONTENT_WORDS = new Set([
  'title', 'titles', 'summary', 'purpose', 'note', 'notes', 'reason', 'reasons', 'why',
  'payload', 'payloads', 'canonical', 'proposed', 'values', 'fields', 'args', 'subject', 'body', 'text', 'content', 'contents',
])
const isContentName = (name: string) => wordsOf(name).some(w => CONTENT_WORDS.has(w))

/**
 * Every log call that names a content word today, with what it actually holds. Key: `file: expression`.
 * None of them is a person's text; each is a fixed code, a count or the server's own words.
 */
const REVIEWED: Record<string, string> = {
  'composition/google.ts: r.body': 'r.body.code, printed only when it matches /^[A-Z_]{1,60}$/ (a refusal code), else r.kind',
  'lib/request-log.ts: fields': 'the request line\'s key=value list, each value id-shaped (describeRequest)',
  'lib/request-log.ts: operationFields': 'the request line\'s db= / git= / ext= timings',
  'routes/agent-stops.ts: opened.reason': 'the push channel\'s refusal code',
  'routes/google-drive.ts: r.body': 'r.body.code, printed only when it matches /^[A-Z_]{1,60}$/ (a refusal code), else r.kind',
  'composition/plugins.ts: fields': 'the outside works\' LogFields handed on to logError (log-safe values by type)',
  'index.ts: broker.reason': 'BrokerStatusReason, a fixed code (not-configured, kek-insecure, …) through logCode',
  'lib/load-log.ts: fields': 'the [load] line\'s numbers with their units (loadParts)',
  'services/broker-key-check.ts: result.reason': 'the upstream client\'s failure code (timeout, …) through logCode',
  'services/broker-relay.ts: result.reason': 'the upstream client\'s failure code (timeout, …) through logCode',
  'services/browser-frames.ts: body': 'the report\'s outcome word (done / refused / not_sent) read from the body, through logCode',
  'services/member-oauth.ts: exchanged.reason': 'the code exchange\'s refusal code, through logCode',
  'services/member-oauth.ts: why': 'a fixed refusal code (other-account, no-refresh-token, …), through logCode',
  'services/plugins/plugin-trust.ts: text': 'only the hours of "runs out in N h", as a number; the note itself is not printed',
  'services/slack-notices.ts: r.reason': 'the DM sender\'s refusal code, through logCode',
  'services/jobs/cloud-runs.ts: claimed.body ×2': 'claimed.body.code, the run core\'s refusal code (an occurrence\'s claim, a work\'s claim), printed through logCode (a code shape only)',
  'services/approvals.ts: r.body': 'String(r.body.code ?? r.kind): the decisions service\'s refusal code, never the approver\'s reason',
  'services/approvals.ts: linked?.body': 'linked.body.code, the refusal code of linking the meeting (VERSION_CONFLICT, …), through logCode',
  'services/works/works.ts: made.reason': 'the service writer\'s refusal code for the checker\'s やること, through logCode',
  'services/works/works.ts: taken.reason': 'the service writer\'s refusal code for taking it back, through logCode',
  'services/approvals.ts: t.reason ×4': 'the service writer\'s refusal code (stale, assignee-cannot-read, …), never the approver\'s reason',
  'services/mail/outbound-mail.ts: away.reason': 'the service writer\'s refusal code for putting a proposal away, through logCode',
  'services/mail/outbound-mail.ts: finished.reason': 'the service writer\'s refusal code for finishing the work a sent mail was made for, through logCode',
  'services/mail/outbound-mail.ts: built.reason': 'approved-content.ts\'s fixed code (file-changed / not-a-mail), only to choose which fixed sentence is logged',
  'services/google-client.ts: googleReason ×2': 'Google\'s error reason, kept only when it matches /^[A-Za-z_]{1,60}$/ (googleReasonOf)',
  'services/google-client.ts: googleReasonOf ×2': 'the function that keeps only an id-shaped reason (above)',
  'services/mail/inbox-triage.ts: moved.reason ×2': 'a refusal code of the record writer',
  'services/mail/inbox-core.ts: r.reason': 'a refusal code of the record writer',
  'services/minutes-review.ts: r.reason': 'a refusal code of the record writer',
  'services/mail/outbound-mail.ts: made.reason': 'a refusal code of the record writer',
  'services/mail/outbound-mail.ts: moved.reason ×4': 'a refusal code of the send state\'s move',
  'services/mail/outbound-mail.ts: reason': 'the key of a count of interrupted sends by their code',
  'services/plugins/plugin-calls.ts: d.reason': 'the stage of a failed call (a fixed word)',
  'services/plugins/plugin-list-read.ts: end.why': 'why a list\'s read stopped: a fixed code of the plugin\'s state, the precheck or the connector (off, key-rejected, server-error, timeout, …), never the outside\'s words; through logCode',
  'services/sheet-copies.ts: f.reason': 'the sheet cells\' failure code (a Google stop reason, an id-shaped Google reason or status-N), through logCode',
  'services/sheet-copies.ts: reason ×2': 'SheetCopyReason, a fixed code (audience-link, tab-gone, …), and a sweep\'s row that was not emptied: a fixed code (keeper-gone, tab-changed, …) or the sheet cells\' failure code; both through logCode',
  'services/mail/reply-schedules.ts: r.reason': 'a refusal code of the record writer',
  'services/mail/reply-schedules.ts: reason': 'CalendarWriteFailure (a fixed code)',
}

function contentNamesIn(list: LogCall[]): string[] {
  const keys: string[] = []
  for (const c of list) {
    const inCall = new Set<string>()
    for (const e of c.printed) {
      for (const part of withLocalInitializers(e)) {
        for (const id of identifiersIn(part)) if (isContentName(id.text)) inCall.add(at(c, id))
        for (const r of propertyReadsIn(part)) if (isContentName(r.name)) inCall.add(at(c, r.node))
      }
    }
    keys.push(...inCall)
  }
  return tally(keys)
}

/** A parameter or variable declared as text or a number (`(message: string) => console.log(message)`). */
function declaredScalar(id: ts.Identifier): boolean {
  const scalar = (t: ts.TypeNode | undefined) => !!t && /^(string|number|boolean)(\s*\|\s*(string|number|boolean|null|undefined))*$/.test(t.getText())
  const local = localDeclarationOf(id)
  if (local) {
    const init = local.initializer
    return scalar(local.type) || !!init && (ts.isStringLiteralLike(init) || ts.isTemplateExpression(init) || ts.isNumericLiteral(init))
  }
  for (let p: ts.Node | undefined = id.parent; p; p = p.parent) {
    if (ts.isFunctionLike(p)) {
      const param = p.parameters.find(x => ts.isIdentifier(x.name) && x.name.text === id.text)
      if (param) return scalar(param.type)
    }
  }
  return false
}

/** Arguments a `console.*` / sink line prints as a whole value: a variable not declared text, an object, a list. */
function wholeValuesIn(list: LogCall[]): string[] {
  const keys: string[] = []
  for (const c of list) {
    // The safe logger and the sinks typed after it take LogSafe fields (lib/error-log.ts): only a raw write prints a value whole.
    if (!/^(console\.|process\.std(out|err)\.write)/.test(c.text)) continue
    for (const e of c.printed) {
      const whole = (ts.isIdentifier(e) && !declaredScalar(e)) || ts.isObjectLiteralExpression(e) || ts.isArrayLiteralExpression(e)
      if (whole) keys.push(at(c, e))
    }
  }
  return tally(keys)
}

/** What each `console.*` / sink argument printed as a whole is, today. */
const WHOLE_VALUES: Record<string, string> = {
  'lib/push-check/entry.ts: gates': 'the push checker\'s fixed refusal line (hookErrorLine), written back to the pusher',
}

describe('server log lines', () => {
  it('a logError-shaped sink is wired to logError', () => {
    for (const [file, { wiredIn, wiring }] of Object.entries(LOG_ERROR_SHAPED)) {
      expect(readFileSync(join(SERVER_SRC, wiredIn), 'utf8'), `${file}'s log must be logError`).toMatch(wiring)
    }
  })

  it('finds the log calls (self-test)', () => {
    expect(calls.length).toBeGreaterThan(100)
    expect(calls.filter(c => c.text.startsWith('logError(')).length).toBeGreaterThan(50)
  })

  it('エラーは安全なロガー (logError) だけで出す: どのログ行もエラーの本文 (message / stack / stderr) を出さない', () => {
    expect(rawErrorsIn(calls), 'print the error with logError(tag, fixed sentence, err, ids): its text can hold paths and private folder names').toEqual([])
    expect(sourceFiles.flatMap(f => consoleAsValueIn(f)), 'console.* handed on prints the whole error: use logError').toEqual([])
  })

  it('人が書いた中身 (件名・承認の理由・値・ペイロード) はログに出さない: 中身の名前を読むログ行は確かめた一覧のものだけ', () => {
    const found = contentNamesIn(calls)
    expect(found.filter(k => !(k in REVIEWED)), 'a log line names a title, reason, note, values or payload: print an id or a fixed code instead (or, when it really is a code, list it in REVIEWED with what it holds)').toEqual([])
    expect(Object.keys(REVIEWED).filter(k => !found.includes(k)), 'a reviewed entry is gone or changed: remove it from REVIEWED').toEqual([])
  })

  it('ログ行は値をまるごと出さない: 文字列でない変数・オブジェクトを出すのは確かめた一覧のものだけ', () => {
    const found = wholeValuesIn(calls)
    expect(found.filter(k => !(k in WHOLE_VALUES)), 'a log line prints a whole value (every field of it): build the line from ids and fixed words').toEqual([])
    expect(Object.keys(WHOLE_VALUES).filter(k => !found.includes(k)), 'a listed entry is gone or changed: remove it from WHOLE_VALUES').toEqual([])
  })

  it('the scan sees what it must refuse (self-test)', () => {
    const sample = (code: string) => logCallsIn(`${SERVER_SRC}/services/__sample__.ts`, code)
    expect(rawErrorsIn(sample('try { x() } catch (err) { console.error("[x] failed", err) }'))).toHaveLength(1)
    expect(rawErrorsIn(sample('p.catch(e => console.warn(`[x] ${e}`))'))).toHaveLength(1)
    expect(rawErrorsIn(sample('p.then(ok, e => deps.log(String(e)))'))).toHaveLength(1)
    expect(rawErrorsIn(sample('s.on("error", e => process.stderr.write(`${e}`))'))).toHaveLength(1)
    expect(rawErrorsIn(sample('try { x() } catch (e) { logError("x", e.message, e) }'))).toHaveLength(1)
    expect(rawErrorsIn(sample('const r = f(); console.log(r.stack)'))).toHaveLength(1)
    expect(rawErrorsIn(sample('try { x() } catch (error) { const detail = error instanceof Error ? error.message : String(error); log(`[x] ${detail}`) }'))).toEqual(['services/__sample__.ts: String(error)', 'services/__sample__.ts: error.message'])
    expect(rawErrorsIn(sample('try { x() } catch (err) { logError("x", "failed", err); console.warn(`[x] ${err instanceof Error ? err.name : "error"}`) }'))).toEqual([])
    expect(consoleAsValueIn(`${SERVER_SRC}/services/__sample__.ts`, 'p.catch(console.error)')).toHaveLength(1)
    expect(contentNamesIn(sample('logError("approvals", "failed", undefined, { reason: input.reason })'))).toHaveLength(1)
    expect(contentNamesIn(sample('console.log(`[records] ${record.title}`)'))).toHaveLength(1)
    expect(contentNamesIn(sample('const { payload } = a; log({ payload })'))).toHaveLength(1)
    expect(contentNamesIn(sample('console.info("[tasks]", { nextTitle })'))).toHaveLength(1)
    expect(contentNamesIn(sample('logError("a", "x", undefined, { company: m.companyId, canonical })'))).toHaveLength(1)
    expect(contentNamesIn(sample('logError("x", "failed", err, { company: m.companyId })'))).toEqual([])
    expect(contentNamesIn(sample('logError("x", "a", undefined, { reason: r.reason }); logError("x", "b", undefined, { reason: r.reason })'))).toEqual(['services/__sample__.ts: r.reason ×2'])
    // A local wrapper is not a sink (its own body is scanned); an injected one is.
    expect(contentNamesIn(sample('const log = (r) => console.warn(r.code); log(write({ note: text }))'))).toEqual([])
    expect(contentNamesIn(sample('const log = deps.log; log(`${row.title}`)'))).toHaveLength(1)
    expect(wholeValuesIn(sample('function f(b) { console.info("[create]", b) }'))).toHaveLength(1)
    expect(wholeValuesIn(sample('console.log({ id })'))).toHaveLength(1)
    expect(wholeValuesIn(sample('const log = options.log ?? ((message: string) => console.log(message))'))).toEqual([])
    expect(wholeValuesIn(sample('const line = `[x] ${id}`; console.log(line)'))).toEqual([])
  })
})
