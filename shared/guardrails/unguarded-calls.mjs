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
//   the logger itself and the command-line tools (cli/) are not counted.
// - `record-read-boolean`: a use of RecordReader.record / .stub (services/record-access.ts) — called,
//   passed as a callback, destructured or read by `['stub']`: "may this member read this row?"
//   answered true / false, so nothing shows later that the row was checked, or checked at the right
//   unit (#1270 F01: a thread checked, a reply shown). Found through the type checker, so renaming
//   the reader does not hide one.
// - `send-outcome-union`: a type written as a union that spells the send outcome 'not-sent' itself:
//   one more local copy of "what happened to what we sent" (#1279: one copy read 'unknown' as
//   "nothing went out" and Slack posted twice).
//
// Counts are kept per file and kind in unguarded-calls-baseline.txt. More of a kind than went away
// elsewhere fails; fewer fails too until the baseline is lowered in the same change (so the next
// change cannot quietly use up the room). A rename or a split only moves counts.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { compareToBaseline, parseBaseline } from '../design-tokens/design-lint.mjs'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(DIR, '..', '..')
const ts = createRequire(path.join(ROOT, 'server', 'package.json'))('typescript')
export const BASELINE_FILE = path.join(DIR, 'unguarded-calls-baseline.txt')
const BASELINE_PATH = 'shared/guardrails/unguarded-calls-baseline.txt'
const SCRIPT_PATH = 'shared/guardrails/unguarded-calls.mjs'
const SERVER_SRC = path.join(ROOT, 'server', 'src')
const READER_FILE = path.join(SERVER_SRC, 'services', 'record-access.ts')
const NOT_COUNTED_FOR_CONSOLE = [/^server\/src\/lib\/error-log\.ts$/, /^server\/src\/cli\//]

export const KINDS = {
  'console': 'a raw use of console: log through lib/error-log.ts (logError) or the tagged loggers',
  'record-read-boolean': 'RecordReader.record / .stub answers true / false: a new reader of records waits for the checked-row type (第1期), or moves a call instead of adding one',
  'send-outcome-union': "a local copy of the send outcome ('not-sent' | …): use the existing outcome type of the sender",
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
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || !inFile(sf.fileName)) continue
    const file = rel(sf.fileName)
    const add = (kind, node) => out.push({ file, kind, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: node.getText(sf).split('\n')[0].slice(0, 120) })
    const consoleCounted = !NOT_COUNTED_FOR_CONSOLE.some(re => re.test(file))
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
      if (ts.isUnionTypeNode(node) && node.types.some(t => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal) && t.literal.text === 'not-sent')) add('send-outcome-union', node)
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return out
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

export function formatBaseline(counts) {
  const header = [
    '# Unguarded ways in (shared/guardrails/unguarded-calls.mjs): counts per file and kind. They only go down:',
    '# remove a call, then run `node shared/guardrails/unguarded-calls.mjs --update` and commit the lower counts.',
    '# Never raise a count to get a change through.',
  ]
  const lines = Object.keys(counts).sort().map(f => [f, ...Object.keys(counts[f]).sort().map(k => `${k}=${counts[f][k]}`)].join(' '))
  return [...header, ...lines].join('\n') + '\n'
}

function main(argv) {
  const found = findUnguarded(serverProgram())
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
    if (baseText !== undefined && countingChanged) console.log('unguarded calls: the counting changed since the base; the baseline may follow it')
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
    fs.writeFileSync(BASELINE_FILE, formatBaseline(current))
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

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) process.exit(main(process.argv.slice(2)))
