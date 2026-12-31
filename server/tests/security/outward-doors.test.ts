/**
 * What leaves the server's process (a request to another machine, a program started, code built while running) goes
 * through the files listed here and nowhere else. Said as what is allowed: a built-in module, a package or a global
 * this test does not know fails, however it is spelled, until someone lists it with the file that needs it.
 *
 * What it cannot see: what a listed file does with its door (which address it asks, which git arguments it passes).
 */
import { describe, expect, it } from 'vitest'
import { builtinModules } from 'module'
import { readdirSync, readFileSync } from 'fs'
import { join, relative, resolve } from 'path'
import ts from 'typescript'
import { importsIn } from '../../../shared/testing/module-imports'

const SRC = resolve(__dirname, '../../src')

/** Built-in modules that reach neither another machine nor another program. */
const INERT_BUILTINS = ['async_hooks', 'buffer', 'crypto', 'events', 'fs', 'fs/promises', 'os', 'path', 'perf_hooks', 'stream', 'string_decoder', 'timers', 'url', 'util', 'zlib']
/** Packages any file may import (the manual's Markdown readers among them). */
const INERT_PACKAGES = ['better-sqlite3', 'hono', 'zod', 'unified', 'remark-parse', 'remark-gfm', 'remark-rehype', 'rehype-slug', 'rehype-sanitize', 'rehype-stringify']
/** Globals that reach out, or reach a module without importing it. */
const OUTWARD_GLOBALS = new Set(['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'globalThis', 'global', 'eval', 'Function', 'require', 'getBuiltinModule', 'binding'])

/**
 * file → the doors it opens: a module that is not inert (a built-in, or a package), a global, or `computed` for an
 * import whose name is not written.
 */
const OUTWARD_ALLOWED: Record<string, string[]> = {
  'index.ts': ['@hono/node-server'], // the listener (its `node:http` import is a type)
  'env.ts': ['dotenv'],
  'lib/auth.ts': ['better-auth'],
  'lib/address-limit.ts': ['net'], // reads addresses, opens nothing
  'lib/net-ranges.ts': ['net'],
  'lib/git-exec.ts': ['child_process'],
  'lib/push-check/git.ts': ['child_process'],
  'lib/company-files.ts': ['child_process'],
  'lib/git-server/index.ts': ['child_process'],
  'lib/git-server/hook.ts': ['module'],
  'routes/git-http.ts': ['child_process'], // git http-backend
  'adapters/plugin-collect.ts': ['child_process'],
  'adapters/plugin-trust-tools.ts': ['child_process'],
  'adapters/upstream-https.ts': ['https', 'net', 'dns/promises'], // the relay's one way out
  'adapters/upstream-practice.ts': ['http', 'https'],
  'adapters/cloud-runner-http.ts': ['fetch'],
  'adapters/compute-sandbox.ts': ['worker_threads', 'module'],
  'adapters/kms-key-wrapper.ts': ['@aws-sdk/client-kms'],
}

/** The programs the server starts. xargs runs git (below). */
const PROGRAMS = ['git', 'ssh-keygen', 'xargs']
/** The one place a program's name is handed on rather than written: `streamLines(command, …)` and its `start`. */
const FORWARDS = 'lib/push-check/git.ts'

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(dir, e.name)) : /\.[cm]?[jt]sx?$/.test(e.name) ? [join(dir, e.name)] : [])
}

const parse = (source: string) => ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true)

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node)
  ts.forEachChild(node, child => walk(child, visit))
}

/** An identifier that names a member or a key, not the global of that name. */
function isMemberName(node: ts.Identifier): boolean {
  const p = node.parent
  if (ts.isPropertyAccessExpression(p) && p.name === node) return node.text !== 'getBuiltinModule' && node.text !== 'binding'
  if ((ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p)
    || ts.isMethodSignature(p) || ts.isBindingElement(p)) && (p as { name?: ts.Node }).name === node) return true
  // `binding` and `getBuiltinModule` are doors only as `process.x`; a variable of that name is not one.
  return node.text === 'binding' || node.text === 'getBuiltinModule'
}

/** The doors one source opens. */
function doorsOf(source: string): string[] {
  const found = new Set<string>()
  for (const { spec, typeOnly } of importsIn(source)) {
    if (typeOnly || spec.startsWith('.')) continue
    if (spec === '(computed)') { found.add('computed'); continue }
    const name = spec.replace(/^node:/, '')
    if (builtinModules.includes(name)) { if (!INERT_BUILTINS.includes(name)) found.add(name) }
    else if (!INERT_PACKAGES.includes(name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/'))) found.add(name)
  }
  walk(parse(source), node => {
    if (!ts.isIdentifier(node) || !OUTWARD_GLOBALS.has(node.text) || isMemberName(node)) return
    // `require('x')` is read as an import above; any other use of the name hands the loader on.
    if (node.text === 'require' && ts.isCallExpression(node.parent) && node.parent.expression === node) return
    // `Function` as a type annotates, it builds nothing.
    if (node.text === 'Function' && ts.isTypeReferenceNode(node.parent)) return
    found.add(node.text)
  })
  return [...found].sort()
}

/** Every way a source starts a program that is not one of ours, written plainly (no shell). */
function looseStarts(source: string, file: string): string[] {
  const sync = file === 'lib/git-server/index.ts' ? ['execFileSync'] : [] // startup only (no-exec-sync.test.ts)
  const allowed = new Set(['execFile', 'spawn', 'ChildProcess', ...sync])
  const out: string[] = []
  const tree = parse(source)
  const starters = new Set<string>()
  walk(tree, node => {
    if (!ts.isImportDeclaration(node) || !/^(node:)?child_process$/.test((node.moduleSpecifier as ts.StringLiteral).text)) return
    const named = node.importClause?.namedBindings
    if (node.importClause?.name || !named || !ts.isNamedImports(named)) return out.push('child_process imported whole')
    for (const e of named.elements) {
      const imported = (e.propertyName ?? e.name).text
      if (!allowed.has(imported)) out.push(`imports ${imported}`)
      else if (imported !== 'ChildProcess') starters.add(e.name.text)
    }
  })
  if (file === FORWARDS) starters.add('streamLines')
  if (starters.size === 0) return out
  // `const execFileAsync = promisify(execFile)` starts programs too.
  walk(tree, node => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText() === 'promisify'
      && node.initializer.arguments[0] && starters.has(node.initializer.arguments[0].getText())) starters.add(node.name.getText())
  })
  walk(tree, node => {
    if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && node.name.getText().replace(/['"]/g, '') === 'shell') out.push('a shell option')
    if (!ts.isIdentifier(node) || !starters.has(node.text)) return
    const p = node.parent
    if (ts.isImportSpecifier(p) || (ts.isVariableDeclaration(p) && p.name === node) || (ts.isFunctionDeclaration(p) && p.name === node)) return
    if (ts.isCallExpression(p) && p.arguments[0] === node && p.expression.getText() === 'promisify') return
    if (!ts.isCallExpression(p) || p.expression !== node) return out.push(`${node.text} handed on without being called`)
    const [program, args] = p.arguments
    if (program && file === FORWARDS && program.getText() === 'command') return
    if (!program || !ts.isStringLiteral(program) || !PROGRAMS.includes(program.text)) return out.push(`starts ${program?.getText()}`)
    if (program.text === 'xargs' && !(args && ts.isArrayLiteralExpression(args) && args.elements[1]?.getText() === "'git'")) out.push('xargs running something other than git')
  })
  return out
}

const sources = files(SRC).map(f => ({ file: relative(SRC, f), source: readFileSync(f, 'utf8') }))

describe('what leaves the server goes through listed files only', () => {
  it('requests, programs and built code: exactly the listed doors, in the listed files', () => {
    const found = Object.fromEntries(sources.map(s => [s.file, doorsOf(s.source)] as const).filter(([, doors]) => doors.length > 0))
    // A new door: send through an existing adapter behind its port. A door that left: take it off the list.
    expect(found).toEqual(Object.fromEntries(Object.entries(OUTWARD_ALLOWED).map(([file, doors]) => [file, [...doors].sort()])))
  })

  it('a program is one of ours, its name written, with no shell', () => {
    expect(sources.flatMap(s => looseStarts(s.source, s.file).map(problem => `${s.file}: ${problem}`))).toEqual([])
  })

  it('the reading catches a direct request and a command built from text (self-test)', () => {
    for (const [code, door] of [
      ["await fetch('https://example.com', { headers })", 'fetch'],
      ['const send = globalThis.fetch', 'globalThis'],
      ["import axios from 'axios'", 'axios'],
      ["import { connect } from 'node:tls'", 'tls'],
      ["await import('https')", 'https'],
      ['await import(name)', 'computed'],
      ["process.getBuiltinModule('child_process')", 'getBuiltinModule'],
      ['new Function(body)', 'Function'],
      ['const load = require', 'require'],
    ]) expect(doorsOf(code), code).toContain(door)
    for (const code of [
      "import { exec } from 'child_process'\nconst run = promisify(exec)\nawait run(`git log -- \"${path}\"`)",
      "import * as cp from 'node:child_process'",
      "import { spawn } from 'child_process'\nspawn(`git log ${path}`, [], { shell: true })",
      "import { spawn } from 'child_process'\nspawn('sh', ['-c', line])",
      "import { execFile } from 'child_process'\nconst run = execFile\nrun('sh')",
    ]) expect(looseStarts(code, 'services/x.ts'), code).not.toEqual([])
  })
})
