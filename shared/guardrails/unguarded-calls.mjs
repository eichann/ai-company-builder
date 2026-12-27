#!/usr/bin/env node
// Old, unguarded ways in, counted — the count only goes down (the design lint's ratchet,
// shared/design-tokens/design-lint.mjs, applied to these):
//
//   node shared/guardrails/unguarded-calls.mjs                # compare the tree with the baseline
//   node shared/guardrails/unguarded-calls.mjs --base <ref>   # CI: also, the baseline has not grown against <ref>'s
//   node shared/guardrails/unguarded-calls.mjs --update       # write the baseline (never higher)
//   node shared/guardrails/unguarded-calls.mjs --list         # print every place counted
//
// What is counted (server/src, and shared/core + shared/types as the server compiles them; tests excluded):
// - `console`: a use of the global console (a call, a destructured method, `console['log']`). Errors
//   and lines go through the safe logger (lib/error-log.ts, #1278: raw errors reached the log twice);
//   the logger itself and the command-line tools (cli/) are not counted. The app's main process
//   (client/electron) is counted the same way, by syntax (a file there that declares its own `console`
//   is not counted): its logger is electron/app-log.ts, not counted.
// - `record-read-boolean`: a use of RecordReader.record / .stub (services/record-access.ts) — called,
//   passed as a callback, destructured or read by `['stub']`: "may this member read this row?"
//   answered true / false, so nothing shows later that the row was checked, or checked at the right
//   unit (#1270 F01: a thread checked, a reply shown). Found through the type checker, so renaming
//   the reader does not hide one.
// - `send-outcome-union`: a type written as a union that spells the send outcome 'not-sent' itself:
//   one more local copy of "what happened to what we sent" (#1279: one copy read 'unknown' as
//   "nothing went out" and Slack posted twice). The one copy, shared/core/send-outcome.ts, is not counted.
// - `send-kind-judged`: a send's failure kind (`SendFailureKind`, a part of it, or a union of its words) compared with
//   'unknown' or 'server-error' (`r.kind === 'unknown'`, `r['kind']`, a copy `const { kind } = r`, a `case
//   'server-error':`, `['unknown', …].includes(r.kind)`): the caller deciding by itself whether a send may have gone
//   out. Ask `mayHaveLeft(sendOutcomeOf(r))` / `provenNotSent(…)` instead (#1279). Found through the type checker.
// - `stored-write-judged`: a plugin write's stored word that only plugin_operations uses ('sent-unknown', 'external-ok')
//   compared (`===`, `case`, `[…].includes`): a caller reading by itself what a stored write says happened. Four did, and
//   one read `pending` as done. Ask `storedWriteOutcome` of send-outcome.ts. What is left asks which step of the
//   operation's own flow it is at (re-check, make again), not whether it was sent. Found by the words alone.
// - `member-by-hand`: an object literal made into a `Member` (services/access.ts) anywhere but access.ts — someone acting
//   in a company, put together by hand with a role nobody checked (#1218: a handler acted on a role it had not read again).
//   A member comes from access.ts (`memberOf` / `member`), which reads the membership; what is left moves there.
//   Found through the type checker (the literal's contextual type), so a renamed variable does not hide one.
// - `utc-day`: the UTC day of a moment, `x.toISOString().slice(0, 10)` (or `.substring` / `.substr`): from midnight to
//   9 a.m. in Japan it is yesterday (#766: today's task showed as past due). A day people see or a day a limit counts
//   is the company's: `companyToday` / `companyDayOf` of shared/core/company-day.ts. Day arithmetic on a day string and a
//   bound nobody sees (Slack's search window) are what is left.
// - `browser-word-pattern`, `browser-word-list`, `browser-tool-arg`: rules of the app in the **middle** of browser work
//   (reading a page, moving, filling: the AI's judgment; CLAUDE.md "Browser automation has three layers"). In every file of
//   client/shared/browser-*.ts, client/electron/features/browser/ and client/electron/browser-request/, but for what
//   browser-middle-not-counted.txt names with its reason (the bottom layer; the app's own notation):
//   a pattern with Japanese words, a currency or a unit in it (a regex, `new RegExp`, `String.raw`, one inside a script run
//   in the page); a list of short Japanese words something is judged by (`includes`, `has`, `some`…); a field the
//   consultation AI fills in to call a browser_* tool (each property of its `z.object`, nested ones too). By syntax: a
//   comment, a prompt and a sentence on screen are none of them. Not seen: one word compared alone (`x === '合計'`,
//   `x.includes('円')`), the keys of an object, a pattern put together from another file's words.
//
// Counts are kept per file and kind in unguarded-calls-baseline.txt. More of a kind than went away
// elsewhere fails; fewer fails too until the baseline is lowered in the same change (so the next
// change cannot quietly use up the room). A rename or a split only moves counts.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compareToBaseline, parseBaseline } from '../design-tokens/design-lint.mjs'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(DIR, '..', '..')
const ts = createRequire(path.join(ROOT, 'server', 'package.json'))('typescript')
export const BASELINE_FILE = path.join(DIR, 'unguarded-calls-baseline.txt')
const BASELINE_PATH = 'shared/guardrails/unguarded-calls-baseline.txt'
const SCRIPT_PATH = 'shared/guardrails/unguarded-calls.mjs'
const SERVER_SRC = path.join(ROOT, 'server', 'src')
const READER_FILE = path.join(SERVER_SRC, 'services', 'record-access.ts')
const NOT_COUNTED_FOR_CONSOLE = [/^server\/src\/lib\/error-log\.ts$/, /^server\/src\/cli\//, /^client\/electron\/app-log\.ts$/]
const CLIENT_ELECTRON = path.join(ROOT, 'client', 'electron')
const SEND_OUTCOME_FILE = 'shared/core/send-outcome.ts'
const ACCESS_FILE = 'server/src/services/access.ts'
const SEND_WORDS_MAY_HAVE_LEFT = new Set(['unknown', 'server-error'])
const STORED_WRITE_WORDS = new Set(['sent-unknown', 'external-ok'])

const NOT_MIDDLE_FILE = path.join(DIR, 'browser-middle-not-counted.txt')
const MIDDLE = /^client\/(shared\/browser-[^/]+|electron\/(features\/browser|browser-request)\/.+)(?<!\.test|\.d)\.ts$/
const MIDDLE_WHY = '「中」（読む・移る・入れる）は AI に任せる：決まりを足さず、AI に読ませて決めさせる。機械で言い切れる事か「下」（照合・許可・ログイン・秘密）の物だけ、理由を1行つけて shared/guardrails/browser-middle-not-counted.txt に書く'

export const KINDS = {
  'console': 'a raw use of console: log through lib/error-log.ts (logError) or the tagged loggers',
  'record-read-boolean': 'RecordReader.record / .stub answers true / false: a new reader of records waits for the checked-row type (第1期), or moves a call instead of adding one',
  'send-outcome-union': "a local copy of the send outcome ('not-sent' | …): use SendFailureKind / SendState of shared/core/send-outcome.ts",
  'send-kind-judged': "a send's failure kind compared with 'unknown' / 'server-error': ask mayHaveLeft / provenNotSent of shared/core/send-outcome.ts",
  'stored-write-judged': "a stored write's word ('sent-unknown' / 'external-ok') compared by hand: ask storedWriteOutcome of shared/core/send-outcome.ts",
  'member-by-hand': 'a Member put together by hand: get it from services/access.ts (memberOf / member), which reads the membership and its role',
  'utc-day': "the UTC day of a moment (toISOString().slice(0, 10)): use companyToday / companyDayOf of shared/core/company-day.ts",
  'browser-word-pattern': `ブラウザ操作の「中」に、日本語・通貨・単位の形の決まり。${MIDDLE_WHY}`,
  'browser-word-list': `ブラウザ操作の「中」に、日本語の語を並べた判定。${MIDDLE_WHY}`,
  'browser-tool-arg': `browser_* の道具に、相談の AI が埋める欄。${MIDDLE_WHY}`,
}

// Real paths: the server reaches shared/ through its `server/shared` link.
const realRoot = fs.realpathSync(ROOT)
const rel = f => {
  let r
  try { r = path.relative(realRoot, fs.realpathSync(f)) } catch { r = path.relative(ROOT, f) /* a file only the test's compiler host has */ }
  return r.split(path.sep).join('/')
}

/** Every counted place in the given program, as { file, kind, line, text }. */
export function findUnguarded(program, { inFile = f => /^(server\/src|shared\/core|shared\/types)\//.test(rel(f)) } = {}) {
  const checker = program.getTypeChecker()
  const readerFile = program.getSourceFile(READER_FILE)
  const out = []
  const readerInterface = readerFile?.statements.find(s => ts.isInterfaceDeclaration(s) && s.name.text === 'RecordReader')
  if (!readerInterface) throw new Error('unguarded calls: RecordReader is no longer in services/record-access.ts — update READER_FILE')
  const isReaderMember = sym => {
    const decl = sym?.declarations?.[0]
    return !!decl && decl.parent === readerInterface
  }
  // Whether an expression (`r.kind`, `x?.kind`, a variable) was declared with a type that names SendFailureKind.
  const namesSendFailure = (typeNode, seen = new Set()) => {
    if (!typeNode) return false
    if (ts.isTypeReferenceNode(typeNode)) {
      let s = checker.getSymbolAtLocation(typeNode.typeName)
      if (s && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s)
      if (s && s.name === 'SendFailureKind' && s.declarations?.some(d => rel(d.getSourceFile().fileName) === SEND_OUTCOME_FILE)) return true
      if (s && s.flags & ts.SymbolFlags.TypeAlias && !seen.has(s)) {
        seen.add(s)
        if (s.declarations?.some(d => namesSendFailure(d.type, seen))) return true
      }
    }
    return typeNode.getChildren().some(c => namesSendFailure(c, seen))
  }
  // A type that is SendFailureKind, a part of it, or a copy of its words: an alias of it, or a union of string words
  // holding 'server-error', or 'unknown' beside another failure word.
  const FAILURE_WORDS = ['not-sent', 'refused', 'rate-limited']
  const isSendFailureType = type => {
    if (!type) return false
    const alias = type.aliasSymbol
    if (alias && alias.name === 'SendFailureKind' && alias.declarations?.some(d => rel(d.getSourceFile().fileName) === SEND_OUTCOME_FILE)) return true
    const parts = type.isUnion() ? type.types : [type]
    const words = new Set(parts.filter(t => t.isStringLiteral()).map(t => t.value))
    return words.has('server-error') || (words.has('unknown') && FAILURE_WORDS.some(w => words.has(w)))
  }
  // Whether an expression holds a send's failure kind — `r.kind`, `r?.kind`, `r['kind']`, a variable it was copied
  // into (`const k = r.kind`, `const { kind } = r`) — read from its declared type (before any narrowing), else its type.
  const declaredAsSendFailure = expr => {
    let e = expr
    while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) e = e.expression
    const target = ts.isPropertyAccessExpression(e) ? e.name : ts.isIdentifier(e) ? e : null
    const sym = target && checker.getSymbolAtLocation(target)
    if (sym?.declarations?.some(d => 'type' in d && d.type && namesSendFailure(d.type))) return true
    if (sym) return isSendFailureType(checker.getTypeOfSymbolAtLocation(sym, target))
    return isSendFailureType(checker.getTypeAtLocation(e))
  }
  // The Member interface of services/access.ts (or a type made of it: `Member | null`, `Pick<Member, …>` is not one).
  const isAccessMember = type => {
    if (!type) return false
    const parts = type.isUnion() ? type.types : [type]
    return parts.some(t => {
      const s = t.aliasSymbol ?? t.getSymbol()
      return !!s && s.name === 'Member' && !!s.declarations?.some(d => rel(d.getSourceFile().fileName) === ACCESS_FILE)
    })
  }
  // `{ companyId, userId, role }` whose type is inferred (handed to a Member later): those three, the role a Role, and
  // nothing a Member does not have (`recordsWithin`: a member narrowed by hand, put in a variable first).
  const memberFields = new Set(program.getSourceFile(path.join(SERVER_SRC, 'services', 'access.ts'))?.statements
    .find(s => ts.isInterfaceDeclaration(s) && s.name.text === 'Member')?.members.map(m => m.name.getText()) ?? [])
  if (!memberFields.has('role')) throw new Error('unguarded calls: Member is no longer in services/access.ts — update ACCESS_FILE')
  const looksLikeMember = node => {
    const type = checker.getTypeAtLocation(node)
    const names = type.getProperties().map(p => p.name)
    if (!['companyId', 'userId', 'role'].every(n => names.includes(n)) || !names.every(n => memberFields.has(n))) return false
    // Written out, or a spread of a member with its role or what it is kept to replaced: a plain copy is no new member.
    if (!node.properties.some(p => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && !['companyId', 'userId'].includes(p.name.getText()))) return false
    const role = type.getProperty('role')
    const t = role && checker.getTypeOfSymbolAtLocation(role, node)
    return !!t && (t.isUnion() ? t.types : [t]).every(x => x.isStringLiteral() && ['owner', 'admin', 'member'].includes(x.value))
  }
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || !inFile(sf.fileName)) continue
    const file = rel(sf.fileName)
    const add = (kind, node) => out.push({ file, kind, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: node.getText(sf).split('\n')[0].slice(0, 120) })
    const consoleCounted = !NOT_COUNTED_FOR_CONSOLE.some(re => re.test(file))
    const sendCounted = file !== SEND_OUTCOME_FILE
    const memberCounted = file !== ACCESS_FILE
    // company-day.ts checks a written day by printing it back in UTC (calendar arithmetic, not a moment's day).
    const dayCounted = file !== 'shared/core/company-day.ts'
    const visit = node => {
      // Every use of the global console (a call, `const { error } = console`, `console['log']`, passing it on).
      if (consoleCounted && ts.isIdentifier(node) && node.text === 'console' && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
        const decl = checker.getSymbolAtLocation(node)?.declarations?.[0]
        if (decl && decl.getSourceFile().isDeclarationFile) add('console', node.parent)
      }
      // Every use of RecordReader.record / .stub, however it is reached: `r.record(x)`, `rows.filter(r.record)`,
      // `r['stub'](x)`, `const { record } = r`.
      if ((ts.isIdentifier(node) || ts.isStringLiteral(node)) && (node.text === 'record' || node.text === 'stub') && !ts.isBindingElement(node.parent) && !ts.isLiteralTypeNode(node.parent)
        && !(node.parent.name === node && node.parent.parent === readerInterface) && isReaderMember(checker.getSymbolAtLocation(node))) {
        add('record-read-boolean', node.parent)
      }
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
        const name = (node.propertyName ?? node.name).getText(sf)
        if ((name === 'record' || name === 'stub') && isReaderMember(checker.getTypeAtLocation(node.parent).getProperty(name))) add('record-read-boolean', node)
      }
      if (sendCounted && ts.isUnionTypeNode(node) && node.types.some(t => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal) && t.literal.text === 'not-sent')) add('send-outcome-union', node)
      // `x.kind === 'unknown'` / `'server-error' !== x.kind` / `case 'unknown':` in a switch on such a kind.
      if (sendCounted && ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(node.operatorToken.kind)) {
        const [word, other] = ts.isStringLiteralLike(node.right) ? [node.right, node.left] : [node.left, node.right]
        if (ts.isStringLiteralLike(word) && SEND_WORDS_MAY_HAVE_LEFT.has(word.text) && declaredAsSendFailure(other)) add('send-kind-judged', node)
      }
      // `['unknown', 'server-error'].includes(r.kind)`
      if (sendCounted && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'includes'
        && ts.isArrayLiteralExpression(node.expression.expression) && node.arguments.length > 0
        && node.expression.expression.elements.some(el => ts.isStringLiteralLike(el) && SEND_WORDS_MAY_HAVE_LEFT.has(el.text))
        && declaredAsSendFailure(node.arguments[0])) add('send-kind-judged', node)
      if (sendCounted && ts.isCaseClause(node) && ts.isStringLiteralLike(node.expression) && SEND_WORDS_MAY_HAVE_LEFT.has(node.expression.text)
        && declaredAsSendFailure(node.parent.parent.expression)) add('send-kind-judged', node)
      // `op.state === 'sent-unknown'`, `case 'external-ok':`, `['sent-unknown', …].includes(op.state)`.
      if (sendCounted && ts.isStringLiteralLike(node) && STORED_WRITE_WORDS.has(node.text)) {
        const p = node.parent
        const compared = ts.isBinaryExpression(p) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(p.operatorToken.kind)
        const included = ts.isArrayLiteralExpression(p) && ts.isPropertyAccessExpression(p.parent) && p.parent.name.text === 'includes'
        if (compared || included || (ts.isCaseClause(p) && p.expression === node)) add('stored-write-judged', p)
      }
      // `{ companyId, userId, role }` made into services/access.ts's Member (a literal, a spread with another role).
      if (memberCounted && ts.isObjectLiteralExpression(node) && (isAccessMember(checker.getContextualType(node)) || looksLikeMember(node))) add('member-by-hand', node)
      // `x.toISOString().slice(0, 10)`: the day in UTC.
      if (dayCounted && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ['slice', 'substring', 'substr'].includes(node.expression.name.text)
        && node.arguments.length === 2 && node.arguments.every((a, i) => ts.isNumericLiteral(a) && Number(a.text) === [0, 10][i])
        && ts.isCallExpression(node.expression.expression) && ts.isPropertyAccessExpression(node.expression.expression.expression)
        && node.expression.expression.expression.name.text === 'toISOString') add('utc-day', node)
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return out
}

/** Uses of the global console in one file's text, by syntax (the app's main process: no type checker needed). */
export function consoleUsesIn(fileName, text, file = rel(fileName)) {
  if (NOT_COUNTED_FOR_CONSOLE.some(re => re.test(file))) return []
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const out = []
  let declaresOwn = false
  const visit = node => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isFunctionDeclaration(node) || ts.isImportSpecifier(node) || ts.isImportClause(node) || ts.isNamespaceImport(node))
      && node.name && ts.isIdentifier(node.name) && node.name.text === 'console') declaresOwn = true
    if (ts.isIdentifier(node) && node.text === 'console' && !(('name' in node.parent) && node.parent.name === node && !ts.isShorthandPropertyAssignment(node.parent))) {
      out.push({ file, kind: 'console', line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: node.parent.getText(sf).split('\n')[0].slice(0, 120) })
    }
    // `globalThis.console` / `global.console` / `window.console`
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'console' && ts.isIdentifier(node.expression) && ['globalThis', 'global', 'window'].includes(node.expression.text)) {
      out.push({ file, kind: 'console', line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: node.getText(sf).slice(0, 120) })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return declaresOwn ? [] : out
}

const WORDS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3300-\u33ff¥￥€£￡₩％‰℃]|\\p\{(?:Script|sc|Script_Extensions|scx)=(?:Han|Hira|Kana|Hiragana|Katakana)/u
const PATTERN_SIGNS = /\\[dDsSwWbBpP]|\(\?[:=!<]/
const WORD_MAX = 12
const JUDGES = new Set(['includes', 'has', 'some', 'every', 'indexOf', 'find', 'findIndex', 'filter', 'test'])
const unescaped = s => s.replace(/\\u(?:\{([0-9a-f]+)\}|([0-9a-f]{4}))/gi, (_, a, b) => String.fromCodePoint(parseInt(a ?? b, 16)))
const holdsWords = s => WORDS.test(unescaped(s))

/** The rules in the middle of browser work in one file's text, by syntax, as { file, place, kind, line, text }. */
export function browserMiddleIn(file, text) {
  const out = []
  const scan = (source, lineOffset, outerPlace) => {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const nameOf = n => (n && (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) ? n.text : undefined)
    // The top-level declaration a node stands in: how browser-middle-not-counted.txt names a place.
    const placeOf = node => {
      if (outerPlace) return outerPlace
      let n = node
      while (n.parent && !ts.isSourceFile(n.parent)) n = n.parent
      return nameOf(n.name) ?? (ts.isVariableStatement(n) ? n.declarationList.declarations.find(d => d.pos <= node.pos && node.end <= d.end)?.name.getText(sf) : undefined) ?? '(top)'
    }
    const add = (kind, node, place = placeOf(node)) => out.push({ file, place, kind, line: lineOffset + sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: node.getText(sf).split('\n')[0].slice(0, 120) })
    const consts = new Map() // a name → all it is declared with in the file, for `new RegExp(NAME)` and `z.object(NAME)`
    const judged = new Set() // the names something is judged by: `NAME.includes(x)`, `new Set(NAME)`, `for (const w of NAME)`
    const lists = []
    // What stands around a value and changes nothing of it: `as const`, `satisfies`, brackets, `Object.freeze(…)`, `new Set(…)`.
    const wraps = n => ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)
    const holds = n => wraps(n) || ((ts.isCallExpression(n) || ts.isNewExpression(n)) && /^(?:Object\.freeze|Set)$/.test(n.expression.getText(sf)))
    const bare = n => (wraps(n) ? bare(n.expression) : n)
    const calledName = n => (ts.isPropertyAccessExpression(bare(n)) ? bare(n).name.text : bare(n).getText(sf))
    const literalText = n => (ts.isTemplateExpression(n) ? n.head.rawText + n.templateSpans.map(s => s.literal.rawText).join(' ') : ts.isNoSubstitutionTemplateLiteral(n) ? n.rawText : n.text)
    const isText = n => ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)
    const partsHoldWords = (node, seen = new Set()) => {
      if (isText(node) && holdsWords(literalText(node))) return true
      // `L.code`, `{ code: 32 }`: a field's name, never the file's own `code`.
      if (ts.isIdentifier(node) && node.parent.name === node && !ts.isShorthandPropertyAssignment(node.parent)) return false
      if (ts.isIdentifier(node) && consts.has(node.text) && !seen.has(node.text)) { seen.add(node.text); return consts.get(node.text).some(d => partsHoldWords(d, seen)) }
      return !!ts.forEachChild(node, c => partsHoldWords(c, seen) || undefined)
    }
    const collect = node => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) consts.set(node.name.text, [...(consts.get(node.name.text) ?? []), node.initializer])
      if (ts.isPropertyAccessExpression(node) && JUDGES.has(node.name.text)) judged.add(calledName(node.expression))
      if (ts.isNewExpression(node) && node.expression.getText(sf) === 'Set' && node.arguments?.[0]) judged.add(calledName(node.arguments[0]))
      if (ts.isForOfStatement(node)) judged.add(calledName(node.expression))
      ts.forEachChild(node, collect)
    }
    collect(sf)
    const visit = (node, inPattern) => {
      let within = inPattern
      const found = () => { if (!within) add('browser-word-pattern', node); within = true }
      if (ts.isRegularExpressionLiteral(node) && holdsWords(node.text)) found()
      if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && node.expression.getText(sf) === 'RegExp' && node.arguments?.[0] && partsHoldWords(node.arguments[0])) found()
      if (isText(node)) {
        const words = literalText(node)
        // A script run in the page is a program of its own.
        if (ts.isTemplateLiteral(node) && /^\s*\((?:async )?\([^)]*\) *=>/.test(words)) {
          const program = ts.isTemplateExpression(node) ? node.head.text + node.templateSpans.map(s => '0' + s.literal.text).join('') : node.text
          scan(program, lineOffset + sf.getLineAndCharacterOfPosition(node.getStart(sf)).line, placeOf(node))
        } else if (holdsWords(words) && PATTERN_SIGNS.test(words)) found()
      }
      if (ts.isArrayLiteralExpression(node) && node.elements.length > 0 && node.elements.every(e => ts.isStringLiteralLike(e) && e.text.length <= WORD_MAX) && node.elements.some(e => WORDS.test(e.text))) lists.push(node)
      if (/^client\/electron\/browser-request\//.test(file) && ts.isCallExpression(node) && /^(?:z\.(?:object|strictObject|looseObject)|.*\.(?:extend|safeExtend))$/s.test(node.expression.getText(sf)) && node.arguments[0]) {
        const given = bare(node.arguments[0])
        const shapes = (ts.isIdentifier(given) ? consts.get(given.text) ?? [] : [given]).map(bare).filter(ts.isObjectLiteralExpression)
        for (const p of shapes.flatMap(o => o.properties)) {
          const names = [p.name?.getText(sf) ?? '…']
          for (let n = node; n.parent; n = n.parent) if (ts.isPropertyAssignment(n.parent)) names.unshift(n.parent.name.getText(sf))
          add('browser-tool-arg', p, [placeOf(node), ...names].join('.'))
        }
      }
      ts.forEachChild(node, c => visit(c, within))
    }
    visit(sf, false)
    for (const list of lists) {
      let n = list
      while (holds(n.parent)) n = n.parent
      const p = n.parent
      const byName = (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) && judged.has(nameOf(p.name))
      if (byName || (ts.isPropertyAccessExpression(p) && JUDGES.has(p.name.text)) || ts.isForOfStatement(p)) add('browser-word-list', list)
    }
  }
  scan(text, 0)
  return out
}

/** `path | reason` / `path#place | reason` of browser-middle-not-counted.txt, by what it names. */
export function notMiddle(text = fs.readFileSync(NOT_MIDDLE_FILE, 'utf8')) {
  const named = new Map()
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue
    const [what, reason] = line.split(' | ')
    if (!reason?.trim()) throw new Error(`browser-middle-not-counted.txt: 理由がありません：${line}`)
    named.set(what.trim(), reason.trim())
  }
  return named
}

/** Every rule in the middle of browser work, `all`: those browser-middle-not-counted.txt names too. */
export function findBrowserMiddle({ all = false } = {}) {
  const left = all ? new Map() : notMiddle()
  const files = ['client/shared', 'client/electron/features/browser', 'client/electron/browser-request']
    .flatMap(d => fs.readdirSync(path.join(ROOT, d), { recursive: d !== 'client/shared' }).map(f => `${d}/${f.split(path.sep).join('/')}`))
    .filter(f => MIDDLE.test(f)).sort()
  return files.filter(f => !left.has(f)).flatMap(f => browserMiddleIn(f, fs.readFileSync(path.join(ROOT, f), 'utf8'))).filter(x => !left.has(`${x.file}#${x.place}`))
}

/** The app's main-process files (client/electron, tests excluded). */
function clientElectronFiles(dir = CLIENT_ELECTRON) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : clientElectronFiles(p)
    return /\.tsx?$/.test(e.name) && !/\.(test|d)\.tsx?$/.test(e.name) ? [p] : []
  })
}

/** Every counted use of console in client/electron. */
export function findClientConsole() {
  return clientElectronFiles().flatMap(f => consoleUsesIn(f, fs.readFileSync(f, 'utf8')))
}

/** The server's program (its tsconfig: src/ and what it imports). */
export function serverProgram() {
  const configPath = path.join(ROOT, 'server', 'tsconfig.json')
  const config = ts.getParsedCommandLineOfConfigFile(configPath, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: d => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n')) } })
  return ts.createProgram({ rootNames: config.fileNames, options: { ...config.options, noEmit: true } })
}

export function countsOf(found) {
  const counts = {}
  for (const { file, kind } of found) ((counts[file] ??= {})[kind] = (counts[file]?.[kind] ?? 0) + 1)
  return counts
}

/** The baseline's exception note (checked by rule-map.mjs): kept as it is when the counts are rewritten. */
export const noteOf = text => text.split('\n').find(l => l.startsWith('# 理由:'))

export function formatBaseline(counts, note) {
  const header = [
    '# Unguarded ways in (shared/guardrails/unguarded-calls.mjs): counts per file and kind. They only go down:',
    '# remove a call, then run `node shared/guardrails/unguarded-calls.mjs --update` and commit the lower counts.',
    '# Never raise a count to get a change through.',
    ...(note ? [note] : []),
  ]
  const lines = Object.keys(counts).sort().map(f => [f, ...Object.keys(counts[f]).sort().map(k => `${k}=${counts[f][k]}`)].join(' '))
  return [...header, ...lines].join('\n') + '\n'
}

/**
 * The base commit's own counting, run on this tree: what the rules already there count now (4原則の点検 2回目 #9). When
 * this script changed, a raised baseline may be the new counting's; but no rule the base already had may count more
 * than the base's baseline let it — else a new rule's change would carry an old rule's new calls past the ratchet.
 * The base's script runs from a copy beside this one (its paths resolve the same), removed after.
 */
export async function countsByBaseScript(scriptText) {
  const copy = path.join(DIR, `.unguarded-calls-base-${process.pid}.mjs`)
  fs.writeFileSync(copy, scriptText)
  try {
    const old = await import(pathToFileURL(copy).href)
    return old.countsOf([...old.findUnguarded(old.serverProgram()), ...(old.findClientConsole ? old.findClientConsole() : []), ...(old.findBrowserMiddle ? old.findBrowserMiddle() : [])])
  } finally {
    fs.rmSync(copy, { force: true })
  }
}

async function main(argv) {
  const found = [...findUnguarded(serverProgram()), ...findClientConsole(), ...findBrowserMiddle()]
  if (argv[0] === '--list') {
    for (const x of found) console.log(`${x.file}:${x.line}: ${x.kind}: ${x.text}`)
    return 0
  }
  const current = countsOf(found)
  const hasBaseline = fs.existsSync(BASELINE_FILE)
  const baseline = hasBaseline ? parseBaseline(fs.readFileSync(BASELINE_FILE, 'utf8')) : {}
  let failed = false
  const base = argv.includes('--base') ? argv[argv.indexOf('--base') + 1] : undefined
  if (base) {
    let baseText
    try {
      baseText = execFileSync('git', ['show', `${base}:${BASELINE_PATH}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    } catch { /* the base has no baseline yet */ }
    // A change to what is counted may count more: then a raised baseline is that change's, visible in its review.
    let countingChanged = false
    try {
      execFileSync('git', ['diff', '--quiet', base, '--', SCRIPT_PATH], { cwd: ROOT, stdio: 'ignore' })
    } catch { countingChanged = true }
    if (baseText !== undefined && countingChanged) {
      console.log('unguarded calls: the counting changed since the base; the baseline may follow it for what the new counting finds')
      let byBase
      try {
        byBase = await countsByBaseScript(execFileSync('git', ['show', `${base}:${SCRIPT_PATH}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))
      } catch (e) {
        failed = true
        console.error(`::error file=${SCRIPT_PATH}::unguarded calls: the base's counting could not be run on this tree (${e instanceof Error ? e.message.split('\n')[0] : 'unknown'}): nothing was compared for the rules the base had`)
      }
      if (byBase) {
        for (const g of compareToBaseline(byBase, parseBaseline(baseText)).grown) {
          failed = true
          console.error(`::error file=${g.file}::unguarded calls: ${g.rule} ${g.before} → ${g.now} by the base's own counting — new calls, not the new counting's. Remove them.`)
        }
      }
    }
    if (baseText !== undefined && !countingChanged) {
      for (const g of compareToBaseline(baseline, parseBaseline(baseText)).grown) {
        failed = true
        console.error(`::error file=${BASELINE_PATH}::unguarded calls: the baseline was raised for ${g.file} ${g.rule} (${g.before} → ${g.now}). It only goes down.`)
      }
    }
  }
  const { grown, moved, shrunk } = compareToBaseline(current, baseline)
  if (argv.includes('--update')) {
    if (hasBaseline && grown.length) {
      for (const g of grown) console.error(`grew: ${g.file} ${g.rule} ${g.before} → ${g.now}`)
      console.error('The counts only go down: remove the new calls (`--list` shows where).')
      return 1
    }
    fs.writeFileSync(BASELINE_FILE, formatBaseline(current, hasBaseline ? noteOf(fs.readFileSync(BASELINE_FILE, 'utf8')) : undefined))
    console.log(`unguarded calls: baseline written (${found.length} in ${Object.keys(current).length} files)`)
    return 0
  }
  for (const g of grown) {
    console.error(`::error file=${g.file}::unguarded calls: ${g.rule} ${g.before} → ${g.now} (${KINDS[g.rule]}). Run node shared/guardrails/unguarded-calls.mjs --list`)
  }
  for (const s of [...shrunk, ...moved]) {
    console.error(`::error file=${s.file}::unguarded calls: ${s.rule} ${s.before} → ${s.now}, not what the baseline records. Lower it: node shared/guardrails/unguarded-calls.mjs --update`)
  }
  if (!grown.length && !shrunk.length && !moved.length) {
    const totals = {}
    for (const x of found) totals[x.kind] = (totals[x.kind] ?? 0) + 1
    console.log(`unguarded calls: as in the baseline (${Object.entries(totals).map(([k, n]) => `${k} ${n}`).join(', ')})`)
  }
  return failed || grown.length || shrunk.length || moved.length ? 1 : 0
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) process.exit(await main(process.argv.slice(2)))
