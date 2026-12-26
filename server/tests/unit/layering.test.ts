/**
 * The server's layers depend inward only:
 *
 *   routes (HTTP) → services (rules, authorization) → ports (interfaces)
 *                                                       ↑
 *                          adapters (SQLite, git, clock) ┘   wired in src/composition.ts (+ composition/*.ts)
 *
 * - ports/ import nothing but each other and shared/core (types).
 * - services/ import ports, other services, shared/core and the pure lib
 *   helpers listed below — never a database, Hono, git, the file system or
 *   an adapter.
 * - adapters/ are imported only by the composition root, operator commands
 *   in cli/ (each its own root) and tests.
 * - lib/ holds helpers and git / file-system infrastructure, not storage: it
 *   does not import the database (src/db, better-sqlite3), except the modules
 *   in LIB_WITH_DATABASE, each with its reason.
 * - routes/ run no SQL and do not touch the database connection.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'
import ts from 'typescript'

const SRC = resolve(__dirname, '../../src')

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return tsFiles(p)
    return p.endsWith('.ts') ? [p] : []
  })
}

function importsOf(file: string): string[] {
  const source = readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
  return [...source.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/g)].map(m => m[1])
}

/** The import resolved against src/ (e.g. 'lib/auth', 'ports/companies'), or the bare package name. */
function target(file: string, spec: string): string {
  if (!spec.startsWith('.')) return spec
  return relative(SRC, resolve(join(file, '..'), spec))
}

/** Pure lib modules a service may use (no I/O, no database). */
const PURE_LIB = new Set(['lib/client-version', 'lib/write-loss', 'lib/overview', 'lib/push-rejections',
  // sha256 of fixed content (node crypto, no I/O): the one hashing helper (approvals.md).
  'lib/content-hash',
  // An outside answer's body read up to a limit (the stream it is given; no I/O of its own).
  'lib/read-limited',
  // A received mail's bytes → text (charset labels, inheritance, detection): bytes in, text out.
  'lib/mail-charset',
  // Not pure (prints to stderr, reads the request id), but the one allowed way to log an error:
  // it never prints the error's text (paths, private-folder names), which a service's own
  // console.error would (.claude/rules/server.md "Request log"). No database, git or files.
  'lib/error-log', 'lib/mail-message',
  // The operator's line about records sharing a unique key (ids and counts only), through lib/error-log alone.
  'lib/unique-key-overlaps',
  // The one line a 業務の関数's runs wait in (timers only): the door's reading and the sandbox adapter share it.
  'lib/compute-line'])

/**
 * Packages a service folder may use, with the reason. services/operations/: each business operation writes its
 * arguments in zod, the same the routes parse with (no own words for argument shapes; pure, no I/O), so the released
 * contract is written from them (shared/types/operations-contract.json).
 */
const PACKAGES_IN = { 'services/operations/': ['zod'] } as const

/**
 * lib/ modules that still reach the database, with the reason. A module
 * leaves this list when its storage moves behind a port (adapters/sqlite).
 */
const LIB_WITH_DATABASE: Record<string, string> = {
  'lib/auth.ts': 'Better Auth owns auth.sqlite: its one connection (authDb) is built with Better Auth here, and every route\'s sign-in check (getUserFromRequest) lives next to it',
}

/**
 * The adapters db/index.ts runs while it migrates the schema at startup, on the
 * connection it is migrating, before any service exists — each with what it does.
 * Exactly these (a new one fails, and one no longer imported must leave the list).
 */
const DB_INDEX_ADAPTERS: Record<string, string> = {
  'adapters/sqlite/permission-store': 'seedPermissionScopes: the scope store seeds every company\'s scopes',
  'adapters/sqlite/record-contents': 'migrateCompanyContents: rows written before the content store move into it (records.md "The content store")',
  'adapters/sqlite/records': 'the per-company record migrations (core interface links, outside times, まとまり parts, task and decision versions)',
}

describe('server layering', () => {
  it('ports import only other ports and shared/core types', () => {
    for (const file of tsFiles(join(SRC, 'ports'))) {
      for (const spec of importsOf(file)) {
        expect(target(file, spec), `${relative(SRC, file)}: ${spec}`).toMatch(/^ports\/|^\.\.\/shared\/core\//)
      }
    }
  })

  it('services import only ports, services, shared/core and pure lib helpers', () => {
    const files = tsFiles(join(SRC, 'services'))
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      for (const spec of importsOf(file)) {
        const t = target(file, spec)
        const allowed = t.startsWith('ports/') || t.startsWith('services/') || t.startsWith('../shared/') || PURE_LIB.has(t)
          || Object.entries(PACKAGES_IN).some(([dir, pkgs]) => relative(SRC, file).startsWith(dir) && (pkgs as readonly string[]).includes(t))
        expect(allowed, `${relative(SRC, file)}: ${spec}`).toBe(true)
      }
    }
  })

  it('only the composition root imports adapters', () => {
    for (const file of tsFiles(SRC)) {
      const rel = relative(SRC, file)
      // composition/*.ts: the lanes' and features' parts of the composition root (server.md "Lane markers").
      // cli/: operator commands run on their own (e.g. generate-broker-kek.ts), each its own composition root.
      // db/index.ts: only the adapters in DB_INDEX_ADAPTERS (next test).
      if (rel === 'composition.ts' || /^composition\/[^/]+\.ts$/.test(rel) || rel === 'db/index.ts' || rel.startsWith('adapters/') || rel.startsWith('cli/')) continue
      for (const spec of importsOf(file)) {
        expect(target(file, spec), `${rel}: ${spec}`).not.toMatch(/^adapters\//)
      }
    }
  })

  it('db/index.ts imports only the adapters its startup migrations run (listed with the reason)', () => {
    const file = join(SRC, 'db', 'index.ts')
    const imported = [...new Set(importsOf(file).map(spec => target(file, spec)).filter(t => /^adapters\//.test(t)))].sort()
    expect(imported, 'db/index.ts imports another adapter: run it from the composition root, or list it in DB_INDEX_ADAPTERS with the reason')
      .toEqual(Object.keys(DB_INDEX_ADAPTERS).sort())
  })

  // An area's tables are defined in its own schema file (structure scan 2026-12-18 §1): the meetings' tables sat in the
  // company map's (db/schema/records.ts), so their owner was hard to see. Table prefix → the one file that creates them.
  it('an area\'s tables are created only in its own schema file', () => {
    const AREA_SCHEMA: Record<string, string> = { meeting_: 'db/schema/meetings.ts' }
    let seen = 0
    for (const file of tsFiles(SRC)) {
      const rel = relative(SRC, file)
      for (const m of readFileSync(file, 'utf8').matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)) {
        for (const [prefix, owner] of Object.entries(AREA_SCHEMA)) {
          if (!m[1].startsWith(prefix)) continue
          seen++
          expect(rel, `${m[1]} is created in ${rel}: define it in ${owner}`).toBe(owner)
        }
      }
    }
    expect(seen, 'the check finds the tables (self-test)').toBeGreaterThan(3)
  })

  // Test-only code (the fake HubSpot and Google in tests/fakes/, fixtures, helpers) is not in the production
  // image (server/Dockerfile copies src/ and shared/ only): src importing it would break the image
  // or, worse, ship a fake upstream.
  it('nothing in src/ imports from tests/', () => {
    for (const file of tsFiles(SRC)) {
      for (const spec of importsOf(file)) {
        expect(target(file, spec), `${relative(SRC, file)}: ${spec}`).not.toMatch(/^\.\.\/tests(\/|$)/)
      }
    }
  })

  // The same image holds server/ alone, its shared/ the link server/shared → ../shared copied in: a value import that
  // climbs out of server/ to the repository's shared/ ('../../shared/…' from src/) runs here and fails only in the image
  // (#1745's composition.ts, 12/24). A type-only import is erased at build, so it may.
  it('a value import from src/ stays inside server/ (shared/ through server/shared)', () => {
    const out: string[] = []
    for (const file of tsFiles(SRC)) {
      for (const spec of valueImportsOf(readFileSync(file, 'utf8'))) {
        if (spec.startsWith('.') && target(file, spec).startsWith('../../')) out.push(`${relative(SRC, file)}: ${spec}`)
      }
    }
    expect(out, 'import shared/ through server/shared (one ../ fewer)').toEqual([])
  })

  // Operator commands (cli/) are composition roots of their own: nothing the server runs reaches them, so a command's
  // unguarded handle (the migration writer's, server.md "Layers") never ends up in a request. And one business type's
  // conversion (cli/type-migrations/) is reached only through the migration command.
  it('only cli/ imports cli/, and only cli/type-migration.ts imports a conversion', () => {
    for (const file of tsFiles(SRC)) {
      const rel = relative(SRC, file)
      for (const spec of importsOf(file)) {
        const t = target(file, spec)
        if (!rel.startsWith('cli/')) expect(t, `${rel}: ${spec}`).not.toMatch(/^cli\//)
        if (t.startsWith('cli/type-migrations/') && !rel.startsWith('cli/type-migrations/')) expect(rel, `${rel}: ${spec}`).toBe('cli/type-migration.ts')
      }
    }
  })

  // Who may read a record, and how one is written, know nothing of the business plugins that use them (records.md
  // "Audiences", owner decision 2026-12-11): a plugin's service hands the core an audience, never the reverse.
  it('record access and the record engine import no plugin service', () => {
    const files = [join(SRC, 'services', 'record-access.ts'), join(SRC, 'services', 'record-engine.ts'), ...tsFiles(join(SRC, 'services', 'record-engine'))]
    expect(files.length).toBeGreaterThan(5)
    for (const file of files) {
      for (const spec of importsOf(file)) {
        expect(target(file, spec), `${relative(SRC, file)}: ${spec}`).not.toMatch(/^services\/(.*\/)?plugin|^ports\/plugin/)
      }
    }
  })

  it('lib/ does not import the database (except the listed modules)', () => {
    const seen: string[] = []
    for (const file of tsFiles(join(SRC, 'lib'))) {
      const rel = relative(SRC, file)
      const touchesDb = importsOf(file).some(spec => /^db(\/|$)|^better-sqlite3$/.test(target(file, spec)))
      if (!touchesDb) continue
      seen.push(rel)
      expect(LIB_WITH_DATABASE, `${rel} imports the database: put its storage behind a port (adapters/sqlite)`).toHaveProperty([rel])
    }
    expect(seen.sort(), 'a listed module no longer imports the database: remove it from LIB_WITH_DATABASE')
      .toEqual(Object.keys(LIB_WITH_DATABASE).sort())
  })

  // Every route, git-http.ts included: its push snapshot and private-folder
  // lookups go through services (access, scopes) like everything else.
  const ROUTES_WITHOUT_SQL = readdirSync(join(SRC, 'routes')).filter(f => f.endsWith('.ts'))

  for (const name of ROUTES_WITHOUT_SQL) {
    it(`routes/${name} runs no SQL and does not touch the database connection`, () => {
      const file = join(SRC, 'routes', name)
      const source = readFileSync(file, 'utf8')
      expect(source).not.toMatch(/\.prepare\(|\.exec\(|\.transaction\(/)
      for (const spec of importsOf(file)) {
        expect(target(file, spec), `${name}: ${spec}`).not.toMatch(/^db(\/|$)|^adapters\/|^better-sqlite3$/)
      }
    })
  }
})

// ---- Folder-level import cycles ----

/** Imports that name a value (static, side-effect, dynamic); `import type` and all-`type` lists are erased at build. */
function valueImportsOf(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
  const typeOnly = (clause: string) => /^\s*type\s/.test(clause)
    || (/^\s*\{[^}]*\}\s*$/.test(clause) && clause.replace(/[{}]/g, '').split(',').map(n => n.trim()).filter(Boolean).every(n => /^type\s/.test(n)))
  return [
    ...[...code.matchAll(/(?:^|\n)\s*(?:import|export)\b([^'"]*?)from\s+['"]([^'"]+)['"]/g)].filter(m => !typeOnly(m[1])).map(m => m[2]),
    ...[...code.matchAll(/(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g)].map(m => m[1]),
    ...[...code.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map(m => m[1]),
  ]
}

/**
 * The folder a src/ file counts under: its first folder (services, adapters, …).
 * A file directly in src/ is its own unit; composition.ts and composition/ are
 * one (the composition root and its lane parts).
 */
const folderOf = (srcPath: string) => srcPath.replace(/\.ts$/, '').split('/')[0]

/** Strongly connected groups of more than one node (Tarjan), each sorted, as 'a ⇄ b ⇄ c'. */
function cyclesIn(edges: Array<[from: string, to: string]>): string[] {
  const next = new Map<string, Set<string>>()
  for (const [a, b] of edges) if (a !== b) next.set(a, (next.get(a) ?? new Set()).add(b))
  let counter = 0
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const stack: string[] = []
  const onStack = new Set<string>()
  const out: string[] = []
  const visit = (v: string) => {
    index.set(v, counter); low.set(v, counter); counter++
    stack.push(v); onStack.add(v)
    for (const w of next.get(v) ?? []) {
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)) }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!))
    }
    if (low.get(v) !== index.get(v)) return
    const group: string[] = []
    let w: string
    do { w = stack.pop()!; onStack.delete(w); group.push(w) } while (w !== v)
    if (group.length > 1) out.push(group.sort().join(' ⇄ '))
  }
  for (const v of next.keys()) if (!index.has(v)) visit(v)
  return out.sort()
}

/**
 * Folder-level cycles that exist today (2026-11-09 assessment): why, and how to
 * untangle it later. No new cycle may appear (a folder joining a listed one is a
 * new cycle too); when one disappears, remove it, so the list only gets shorter.
 */
const KNOWN_FOLDER_CYCLES: Record<string, string> = {}

/** Value imports between src/ files, as [importing file, imported file] (both src-relative, with extension). */
function fileEdges(): Array<[from: string, to: string]> {
  const files = tsFiles(SRC)
  const inTree = new Set(files.map(f => relative(SRC, f)))
  const resolveFile = (t: string) => [`${t}.ts`, `${t}/index.ts`, t].find(c => inTree.has(c))
  const edges: Array<[string, string]> = []
  for (const file of files) {
    for (const spec of valueImportsOf(readFileSync(file, 'utf8'))) {
      if (!spec.startsWith('.')) continue
      const to = resolveFile(target(file, spec))
      if (to) edges.push([relative(SRC, file), to])
    }
  }
  return edges
}

describe('folder-level import cycles', () => {
  it('no new cycle between src/ folders (listed ones only shrink)', () => {
    const edges = fileEdges().map(([a, b]) => [folderOf(a), folderOf(b)] as [string, string])
    expect(edges.length, 'the check sees the imports (self-test)').toBeGreaterThan(500)
    const cycles = cyclesIn(edges)
    expect(cycles.filter(c => !(c in KNOWN_FOLDER_CYCLES)),
      'a folder now imports, directly or through others, a folder that imports it: point the dependency one way (routes → services → ports ← adapters)')
      .toEqual([])
    expect(Object.keys(KNOWN_FOLDER_CYCLES).filter(c => !cycles.includes(c)),
      'a listed cycle is gone or changed: remove it from KNOWN_FOLDER_CYCLES')
      .toEqual([])
  })

  // The folder check cannot see a cycle inside one folder (services/ is one unit). There is none
  // today: the last one, record-engine.ts → record-engine/create.ts → plugin-operation-checks.ts
  // → record-engine.ts, was untangled by moving the step gate's refusal to services/not-in-step.ts
  // (2026-11-11). A cycle means a module can be read half-initialised at startup, depending on
  // which file is imported first; point the dependency one way instead of listing one here.
  it('no import cycle between src/ files (value imports)', () => {
    const edges = fileEdges()
    expect(edges.length, 'the check sees the imports (self-test)').toBeGreaterThan(500)
    expect(cyclesIn(edges),
      'these files import each other, directly or through others: inject the function, or move the shared piece to a module both may import')
      .toEqual([])
  })

  it('finds cycles through several folders and skips type-only imports (self-test)', () => {
    expect(cyclesIn([['a', 'b'], ['b', 'c'], ['c', 'a'], ['c', 'd'], ['e', 'f'], ['f', 'e']])).toEqual(['a ⇄ b ⇄ c', 'e ⇄ f'])
    expect(cyclesIn([['a', 'b'], ['b', 'c'], ['a', 'c']])).toEqual([])
    expect(valueImportsOf("import type { A } from './a'\nimport { type B } from './b'\nimport { type C, d } from './c'\nconst e = await import('./e')"))
      .toEqual(['./c', './e'])
    expect(folderOf('adapters/sqlite/records.ts')).toBe('adapters')
    expect(folderOf('composition.ts')).toBe('composition')
  })
})

// ---- Areas: one way in (structure scan 2026-12-18 §1) ----
//
// An area's tables are read and written by that area's adapter; another area asks through the owner's port, wired by
// the handle source (adapters/sqlite/company-data.ts). Otherwise a change to the owner's tables silently breaks the
// other area, which no test of the owner would notice.

/** A src/ file's code without comments (what the checks below read). */
const codeOf = (file: string) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')

/**
 * SQLite adapters that import another one (other than the handle source, which wires them all), each with its
 * reason. A new one fails: inject the owner's port in company-data.ts instead.
 */
const ADAPTER_TO_ADAPTER: Record<string, string> = {
  'adapters/sqlite/records.ts → adapters/sqlite/record-contents': 'the records area\'s own content store',
  'adapters/sqlite/records.ts → adapters/sqlite/record-unique-keys': 'the records area\'s own unique keys, written with the values (writeState)',
  'adapters/sqlite/records.ts → adapters/sqlite/record-ledger-write': 'the records area\'s own ledger writer',
  'adapters/sqlite/records.ts → adapters/sqlite/skill-uses': 'the skills a consultation used, stamped on the AI\'s ledger row in the same statement (skillUsesJson)',
  'adapters/sqlite/google-drive.ts → adapters/sqlite/skill-uses': 'the skills a consultation used, stamped on the AI\'s Drive put in the same statement (skillUsesJson)',
  'adapters/sqlite/company-archive.ts → adapters/sqlite/record-ledger-write': 'a restored company\'s ledger counter is put above every stored number (restoreLedgerSequence)',
  'adapters/sqlite/scopes.ts → adapters/sqlite/permission-store': 'the permissions area\'s own rule store',
}

/** Tables only their owner's adapters name (the schema in db/ excepted): table → owning adapter files. */
const AREA_TABLES: Record<string, RegExp> = {
  // The jobs' event scan reads the ledger through RecordLedgerReader (ports/records.ts).
  record_ledger: /^adapters\/sqlite\/(records|record-[a-z-]+)\.ts$/,
  record_ledger_seq: /^adapters\/sqlite\/(records|record-[a-z-]+)\.ts$/,
}

describe('areas: one way in', () => {
  it('a SQLite adapter reaches another only through the handle source (listed exceptions with the reason)', () => {
    const found: string[] = []
    for (const file of tsFiles(join(SRC, 'adapters', 'sqlite'))) {
      const rel = relative(SRC, file)
      if (rel === 'adapters/sqlite/company-data.ts') continue
      for (const spec of importsOf(file)) {
        const t = target(file, spec)
        if (t.startsWith('adapters/sqlite/')) found.push(`${rel} → ${t}`)
      }
    }
    expect(found.sort(), 'an adapter imports another adapter: inject the owner\'s port from company-data.ts, or list it with the reason')
      .toEqual(Object.keys(ADAPTER_TO_ADAPTER).sort())
  })

  it('an area\'s tables are named only by its own adapters', () => {
    const files = tsFiles(SRC).map(f => relative(SRC, f)).filter(rel => !rel.startsWith('db/'))
    let seen = 0
    for (const rel of files) {
      const code = codeOf(join(SRC, rel))
      for (const [table, owner] of Object.entries(AREA_TABLES)) {
        if (!new RegExp(`\\b${table}\\b`).test(code)) continue
        seen++
        expect(rel, `${rel} names ${table}: ask its owner's port instead`).toMatch(owner)
      }
    }
    expect(seen, 'the check finds the owners themselves (self-test)').toBeGreaterThan(1)
  })
})

// ---- The composition root stays small ----
//
// composition.ts was the file every parallel change met in (223 changes in 30 days, 2026-12-26). A service is wired in its
// area's part, composition/<area>.ts; the root calls the parts in order. What it still wires itself is listed here and
// only leaves the list, so a new service or adapter has no place in it.

/** The values a file takes from other modules (types are erased): module (from src/, or the package) → names. */
function valuesTakenIn(file: string, source: string): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const take = (spec: string, names: string[]) => {
    if (names.length > 0) out.set(target(file, spec), [...(out.get(target(file, spec)) ?? []), ...names])
  }
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const nameOf = (e: ts.ImportSpecifier | ts.ExportSpecifier) => (e.propertyName ?? e.name).text
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const c = n.importClause
      if (!c) take(n.moduleSpecifier.text, ['(side effect)'])
      else if (!c.isTypeOnly) {
        const b = c.namedBindings
        take(n.moduleSpecifier.text, [
          ...(c.name ? ['default'] : []),
          ...(b === undefined ? [] : ts.isNamespaceImport(b) ? ['*'] : b.elements.filter(e => !e.isTypeOnly).map(nameOf)),
        ])
      }
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier) && !n.isTypeOnly) {
      take(n.moduleSpecifier.text, n.exportClause && ts.isNamedExports(n.exportClause)
        ? n.exportClause.elements.filter(e => !e.isTypeOnly).map(e => `export ${nameOf(e)}`) : ['export *'])
    } else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference) && ts.isStringLiteral(n.moduleReference.expression)) {
      take(n.moduleReference.expression.text, ['*'])
    } else if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === 'require'))) {
      const a = n.arguments[0]
      // A module named by anything but a plain string cannot be checked.
      take(a && ts.isStringLiteralLike(a) ? a.text : '(not a plain name)', ['*'])
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/** The services and adapters taken, as 'module#name', sorted. */
const wiredIn = (file: string, source: string) => [...valuesTakenIn(file, source)]
  .filter(([m]) => /^(services|adapters)\/|^\(not a plain name\)$/.test(m)).flatMap(([m, names]) => names.map(n => `${m}#${n}`)).sort()

/** Exports of a part that are a service's or an adapter's own value under this or another name (the root would then wire it itself). */
function passedOn(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const taken = new Set<string>()
  const out = wiredIn(file, source).filter(n => n.includes('#export '))
  for (const s of sf.statements) {
    if (!ts.isImportDeclaration(s) || !ts.isStringLiteral(s.moduleSpecifier) || s.importClause?.isTypeOnly) continue
    if (!/^(services|adapters)\//.test(target(file, s.moduleSpecifier.text))) continue
    if (s.importClause?.name) taken.add(s.importClause.name.text)
    const b = s.importClause?.namedBindings
    if (b) for (const n of ts.isNamespaceImport(b) ? [b.name] : b.elements.filter(e => !e.isTypeOnly).map(e => e.name)) taken.add(n.text)
  }
  const bare = (e: ts.Expression | undefined): boolean => e !== undefined && (ts.isIdentifier(e) ? taken.has(e.text)
    : ts.isPropertyAccessExpression(e) || ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e) ? bare(e.expression) : false)
  for (const s of sf.statements) {
    if (ts.isExportDeclaration(s) && !s.moduleSpecifier && !s.isTypeOnly && s.exportClause && ts.isNamedExports(s.exportClause)) {
      out.push(...s.exportClause.elements.map(e => (e.propertyName ?? e.name).text).filter(n => taken.has(n)))
    } else if (ts.isExportAssignment(s) && bare(s.expression)) out.push('default')
    else if (ts.isVariableStatement(s) && s.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
      out.push(...s.declarationList.declarations.filter(d => bare(d.initializer)).map(d => d.name.getText(sf)))
    }
  }
  return out
}

/** What composition.ts still wires itself, by module. Only shrinks: move an area's into composition/<area>.ts and take it off. */
const STILL_WIRED_IN_THE_ROOT: Record<string, string> = {
  'adapters/accounts': 'betterAuthAccountDirectory betterAuthAccountIdByEmail',
  'adapters/cloud-runner-http': 'httpCloudRunner',
  'adapters/company-files': 'companyFileViews runnerCompanyFiles',
  'adapters/crm-hubspot': 'hubspotWire',
  'adapters/disk-space': 'statfsDiskSpace',
  'adapters/git-repo-store': 'localRepoStore',
  'adapters/holding-blobs': 'diskHoldingBlobStore',
  'adapters/plugin-shelf': 'diskPluginShelf',
  'adapters/record-files': 'gitBlobAt gitRecordFileSource gitRecordFileWriter',
  'adapters/sqlite/agent-browser': 'sqliteAgentBrowserRepository',
  'adapters/sqlite/agent-events': 'sqliteAgentEventRepository sqliteAgentEventSettingsRepository',
  'adapters/sqlite/agent-sandbox': 'sqliteAgentSandboxRepository',
  'adapters/sqlite/agent-stops': 'sqliteAgentStopRepository',
  'adapters/sqlite/client-activity': 'sqliteClientActivityRepository',
  'adapters/sqlite/cloud-deliveries': 'sqliteCloudDeliveries',
  'adapters/sqlite/companies': 'sqliteCompanyRepository',
  'adapters/sqlite/company-data': 'sqliteCompanyData',
  'adapters/sqlite/compute-confirmations': 'sqliteComputeConfirmations',
  'adapters/sqlite/holding': 'sqliteHoldingTicketLookup',
  'adapters/sqlite/invitations': 'sqliteInvitationTokens',
  'adapters/sqlite/job-run-steps': 'sqliteJobRunSteps',
  'adapters/sqlite/key-broker': 'sqliteBrokerTokenRepository sqliteKeyBrokerRepository',
  'adapters/sqlite/member-runners': 'sqliteMemberRunners',
  'adapters/sqlite/memberships': 'sqliteMembershipRepository',
  'adapters/sqlite/push-rejections': 'sqlitePushRejectionRepository',
  'adapters/sqlite/record-contents': 'sqliteRecordContentEraser',
  'adapters/sqlite/timing': 'timeSqliteCalls',
  'adapters/sqlite/transactions': 'sqliteTransactions',
  'adapters/sqlite/works': 'sqliteWorks',
  'adapters/system': 'processCompanyLock randomIds sha256TokenDigest systemClock',
  'adapters/upstream-https': 'httpsUpstream',
  'adapters/upstream-practice': 'practiceUpstream',
  'adapters/upstream-timed': 'timedUpstream',
  'services/absences': 'createAbsenceService',
  'services/access': 'createAccessPolicy',
  'services/admin-home': 'createAdminHomeService',
  'services/affiliation': 'createAffiliationService',
  'services/agent-events': 'createAgentEventService',
  'services/agent-policy': 'createAgentPolicyService',
  'services/agent-sandbox': 'createAgentSandboxService',
  'services/agent-stops': 'createAgentStopService',
  'services/ai-runs': 'createAiRunService',
  'services/approval-access': 'concernedReadingOf createApprovalAccess',
  'services/approval-batches': 'createApprovalBatches',
  'services/approvals': 'createApprovalService',
  'services/broker-key-check': 'createBrokerKeyCheck',
  'services/broker-relay': 'createBrokerRelay',
  'services/broker-tokens': 'createBrokerTokenService',
  'services/bundle-kinds': 'createBundleKinds',
  'services/client-activity': 'createClientActivityService',
  'services/closed-type-gate': 'closedTypeGatedCompanyData',
  'services/companies': 'createCompanyService',
  'services/company-creation-policy': 'parseCompanyCreationPolicy',
  'services/company-folder': 'createCompanyFolders',
  'services/company-scopes': 'createCompanyScopeService',
  'services/decide-list': 'createDecideListService',
  'services/decisions': 'createDecisionService',
  'services/departments': 'createDepartmentService',
  'services/features': 'createFeatureService',
  'services/fixed-payloads': 'createFixedPayloads',
  'services/google-calendar': 'googleCalendarWritable',
  'services/google-relay': 'googleRelayOffered',
  'services/groups': 'createGroupService',
  'services/holding-review': 'createHoldingReviewService',
  'services/holding-tickets': 'createHoldingTicketService',
  'services/insights': 'createInsightService',
  'services/invitations': 'createInvitationService',
  'services/job-runs': 'createJobRuns',
  'services/job-set-watch': 'setDeclinedNotice',
  'services/jobs/cloud-dispatch': 'createCloudDispatch nightAfterQuota',
  'services/jobs/cloud-handover': 'companyCloudLimits createCloudHandover',
  'services/jobs/cloud-runner-connection': 'createCloudRunnerConnection',
  'services/jobs/cloud-runs': 'createCloudRuns',
  'services/key-broker': 'createKeyBrokerService',
  'services/mail': 'createMailVisibilityService',
  'services/meeting-outputs': 'createMeetingOutputService',
  'services/minutes-review': 'createMinutesReview',
  'services/notifications': 'companyNow createNotificationService',
  'services/ok-waivers': 'createOkWaiverService',
  'services/outside-polls': 'createOutsidePolls',
  'services/outside-work-counts': 'createOutsideWorkCounts',
  'services/outside-works': 'createOutsideWorks',
  'services/own-ai-makes': 'createOwnAiMakes workOfRun',
  'services/own-broker-keys': 'createOwnBrokerKeyService',
  'services/people-names': 'createPeopleNames',
  'services/permission-editor': 'createPermissionEditorService',
  'services/permission-views': 'createPermissionViewService',
  'services/plugins': 'createPluginAudienceService createPluginCalls createPluginConnector createPluginImportService createPluginMappingCheckService createPluginMoneyBatches createPluginOperationService createPluginService createPluginShelf createPluginUse createPluginUsersService parsePluginRunStep',
  'services/prepared-press': 'createPreparedPress',
  'services/private-folders': 'createPrivateFolderService',
  'services/private-holding': 'createPrivateHoldingService',
  'services/push-channel': 'createPushChannel',
  'services/push-limits': 'createPushLimits',
  'services/push-rejections': 'createPushRejectionRecorder',
  'services/record-ai-tokens': 'createRecordAiTokenService',
  'services/record-engine': 'createExternalRecordWriter createRecordEngine createServiceRecordWriter',
  'services/record-find': 'createRecordFind',
  'services/record-index': 'createRecordIndexer',
  'services/record-signal': 'createRecordSignal',
  'services/record-switch-notices': 'createRecordSwitchNotices',
  'services/record-switch-work': 'createRecordSwitchWork',
  'services/record-switches': 'createRecordSwitches',
  'services/record-use': 'createRecordUse',
  'services/records': 'createRecordService',
  'services/restore-pause': 'createRestorePause',
  'services/run-questions': 'createRunQuestions',
  'services/run-subjects': 'createRecordRunSubjects runSubjectsByKind',
  'services/second-opinion-setting': 'createSecondOpinionSettingService',
  'services/security-alerts': 'createSecurityAlertService',
  'services/server-clock': 'createServerClock',
  'services/sheet-copies': 'createSheetCopyReach createSheetCopyService',
  'services/skill-uses': 'createSkillUseService',
  'services/slack-client': 'slackFeaturesOf',
  'services/source-slots': 'createSourceSlots',
  'services/task-acceptance': 'createTaskAcceptance',
  'services/task-settings': 'createTaskSettingsService',
  'services/tomari-counts': 'createTomariCountService',
  'services/type-retirement': 'createTypeRetirement recordedMigrationRuns',
  'services/viewers': 'createViewersService',
  'services/work-switches': 'createWorkSwitches',
  'services/works': 'createWorkService',
}

describe('the composition root only puts the parts together', () => {
  const root = join(SRC, 'composition.ts')
  const parts = tsFiles(join(SRC, 'composition'))

  it('a service or an adapter is wired in composition/<area>.ts, not in composition.ts (what it still wires only shrinks)', () => {
    const listed = Object.entries(STILL_WIRED_IN_THE_ROOT).flatMap(([m, names]) => names.split(' ').map(n => `${m}#${n}`))
    const now = wiredIn(root, readFileSync(root, 'utf8'))
    expect(now.filter(n => !listed.includes(n)), 'composition.ts takes a new service or adapter: wire it in its area\'s composition/<area>.ts and return it from there')
      .toEqual([])
    expect(listed.filter(n => !now.includes(n)), 'composition.ts no longer takes it: remove it from STILL_WIRED_IN_THE_ROOT').toEqual([])
  })

  it('composition.ts takes values only from the parts and the layers it may wire (no new file in between)', () => {
    const from = [...valuesTakenIn(root, readFileSync(root, 'utf8')).keys()]
    expect(from.filter(m => !/^(db$|lib\/|composition\/|services\/|adapters\/|\.\.\/shared\/|crypto$)/.test(m))).toEqual([])
  })

  it('a part hands back what it wired, never a service\'s or an adapter\'s own function', () => {
    expect(parts.length).toBeGreaterThan(5)
    for (const f of parts) expect(passedOn(f, readFileSync(f, 'utf8')), relative(SRC, f)).toEqual([])
  })

  it('the checks see every other way to write it (self-test)', () => {
    const taken = (code: string) => wiredIn(root, code)
    expect(taken("import { createA, type B } from './services/a'")).toEqual(['services/a#createA'])
    expect(taken("import { createA as other } from './services/a'")).toEqual(['services/a#createA'])
    expect(taken("import * as a from './services/a'")).toEqual(['services/a#*'])
    expect(taken("import a from './adapters/a'")).toEqual(['adapters/a#default'])
    expect(taken("const { createA } = await import('./services/a')")).toEqual(['services/a#*'])
    expect(taken('const a = await import(`./services/${name}`)')).toEqual(['(not a plain name)#*'])
    expect(taken("const a = require('./services/a')")).toEqual(['services/a#*'])
    expect(taken("import a = require('./services/a')")).toEqual(['services/a#*'])
    expect(taken("export { createA } from './services/a'")).toEqual(['services/a#export createA'])
    expect(taken("import type { createA } from './services/a'")).toEqual([])
    const part = join(SRC, 'composition/sample.ts')
    const IMPORT = "import { createA } from '../services/a'\n"
    for (const code of ["export { createA } from '../services/a'", "export * from '../services/a'", `${IMPORT}export { createA as makeA }`,
      `${IMPORT}export const makeA = createA`, `${IMPORT}export const makeA = createA as unknown`, `${IMPORT}export default createA`]) {
      expect(passedOn(part, code), code).toHaveLength(1)
    }
    expect(passedOn(part, `${IMPORT}export function wireA() { return createA({}) }`)).toEqual([])
  })
})
