/**
 * The engine's entry for outside systems (`createExternalRecordWriter`, services/record-engine/external-writer.ts)
 * writes a record's state and ledger with no member's permission check of its own: the connector plugin's services
 * decide who may cause a write. So it is handed to those services only — never to anything a route, a screen or the
 * AI reaches — and it never writes a file (imported records are server-only, `path` null).
 *
 * Read from the code (comments left out), over the whole server: who names the writer, where the composition root
 * hands it, where the services holding it hand their dependencies on, and what the writer itself is given.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'

const SRC = resolve(__dirname, '../../src')

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return tsFiles(p)
    return p.endsWith('.ts') ? [p] : []
  })
}

/** The file's code without comments (a comment naming the writer hands nothing). */
function code(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

const rel = (file: string) => relative(SRC, file).split('\\').join('/')

/**
 * The files that may name the writer, each with its reason. Anything else that names it — a route, an AI tool's
 * handler, another service, a composition part — could hand it on to what members or the AI reach.
 */
const MAY_NAME_THE_WRITER = [
  // The one place it is made, and handed to the plugin import and operation services.
  'composition/plugins.ts',
  // The engine's one entry point re-exports it; the writer itself.
  'services/record-engine.ts',
  'services/record-engine/external-writer.ts',
  // The connector plugin's import (P5) and operations (P6): they decide who may cause a write.
  'services/plugins/plugin-import.ts',
  'services/plugins/plugin-operation-common.ts',
  'services/plugins/plugin-operation-sending.ts',
]

/** The one part of the composition root that makes it. */
const MADE_IN = 'composition/plugins.ts'

/** The services the composition root may hand the writer to. */
const HANDED_TO = ['createPluginImportService', 'createPluginOperationService']

/** The files whose dependencies hold the writer: whatever they pass their `deps` to also holds it. */
const HOLDERS = /^services\/(plugins\/)?(plugin-import|plugin-operations|plugin-operation-[a-z-]+)\.ts$/

/** The name of the call whose argument list holds `index` (the nearest unclosed `(` before it), or null at top level. */
function enclosingCall(source: string, index: number): string | null {
  let depth = 0
  for (let i = index - 1; i >= 0; i--) {
    const c = source[i]
    if (c === ')' || c === '}' || c === ']') depth++
    else if (c === '{' || c === '[') { if (depth === 0) continue; depth-- }
    else if (c === '(') {
      if (depth === 0) return /([A-Za-z_$][\w$]*)\s*$/.exec(source.slice(0, i))?.[1] ?? null
      depth--
    }
  }
  return null
}

/** Where `name` is used after its declaration, each with the call whose arguments hold it. */
function handedTo(source: string, name: string): Array<string | null> {
  const declaration = new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=`).exec(source)
  if (!declaration) return []
  const after = declaration.index + declaration[0].length
  return [...source.matchAll(new RegExp(`\\b${name}\\b`, 'g'))]
    .filter(m => m.index! >= after)
    .map(m => enclosingCall(source, m.index!))
}

/** Calls a holder passes its whole `deps` to (`f(deps)`, `f({ ...deps, … })`). */
function depsPassedTo(source: string): string[] {
  return [...source.matchAll(/([A-Za-z_$][\w$]*)\s*\(\s*(?:\{\s*\.\.\.deps\b|deps\s*[,)])/g)].map(m => m[1])
}

describe('the outside-systems record writer is handed to the connector plugin services only', () => {
  const files = tsFiles(SRC).map(f => ({ path: rel(f), source: code(f) }))

  it('no file but the plugins\' part of the composition root, the engine and the plugin import and operation services names it', () => {
    expect(files.length).toBeGreaterThan(300)
    const naming = files
      .filter(f => /\b(?:createExternalRecordWriter|ExternalRecordWriter)\b|record-engine\/external-writer['"]|\.\/external-writer['"]/.test(f.source))
      .map(f => f.path)
      .sort()
    expect(naming, 'a new file names the outside-systems record writer: only the plugin services may hold it').toEqual([...MAY_NAME_THE_WRITER].sort())
  })

  it('the plugins\' part of the composition root makes it once and passes it to the plugin import and operation services, nowhere else', () => {
    const composition = files.find(f => f.path === MADE_IN)!.source
    const made = [...composition.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*createExternalRecordWriter\s*\(/g)].map(m => m[1])
    expect(made).toHaveLength(1)
    expect(composition.match(/\bcreateExternalRecordWriter\s*\(/g)).toHaveLength(1)
    const uses = handedTo(composition, made[0])
    expect(uses.length).toBeGreaterThan(0)
    for (const callee of uses) expect(HANDED_TO, `the writer is used outside the plugin services' construction (in ${callee ?? 'no call'})`).toContain(callee)
    // The root and every other part (composition/*.ts) get the services, never the writer itself.
    for (const f of files.filter(f => /^composition(\.ts$|\/)/.test(f.path) && f.path !== MADE_IN)) expect(f.source, f.path).not.toMatch(new RegExp(`\\b${made[0]}\\b`))
  })

  it('a service holding it passes its dependencies on only to the plugin services\' own parts', () => {
    const holders = files.filter(f => HOLDERS.test(f.path))
    expect(holders.map(f => f.path)).toEqual(expect.arrayContaining(['services/plugins/plugin-import.ts', 'services/plugins/plugin-operations.ts']))
    for (const f of holders) {
      const imports = new Map([...f.source.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)]
        .flatMap(m => m[1].split(',').map(s => [s.trim().replace(/^type\s+/, '').split(/\s+as\s+/).pop()!, m[2]] as const)))
      const local = new Set([...f.source.matchAll(/function\s+([A-Za-z_$][\w$]*)/g)].map(m => m[1]))
      for (const callee of depsPassedTo(f.source)) {
        const from = imports.get(callee)
        const ok = local.has(callee) || (from !== undefined && /^\.\.?\/plugin-(import|operations|operation-[a-z-]+)$/.test(from))
        expect(ok, `${f.path} passes its dependencies (with the writer) to ${callee}${from ? ` from ${from}` : ''}`).toBe(true)
      }
      // The dependencies as a whole (spread or not) only ever go to such a call, as its first argument: never
      // returned, stored or passed elsewhere. `deps.<name>` reads one dependency; `deps.writer` only to call it (to
      // write; or to ask, both only reading: a type's rules about a write, and which values just read outside the record
      // does not hold — asked here because the writer alone knows how it keeps a value).
      const passed = depsPassedTo(f.source)
      for (const m of f.source.matchAll(/\bdeps\b/g)) {
        const at = m.index!
        const after = f.source.slice(at + 4, at + 40)
        const line = f.source.slice(f.source.lastIndexOf('\n', at) + 1, f.source.indexOf('\n', at))
        if (/^\s*\./.test(after)) {
          if (/^\s*\.\s*writer\b/.test(after)) expect(/^\s*\.\s*writer\s*\.\s*(?:apply|unmetRules|notHeld)\s*\(/.test(after), `${f.path} hands deps.writer on`).toBe(true)
          continue
        }
        if (/^\s*:/.test(after) || /^\s*const\s*\{[^}]*\}\s*=\s*deps\s*$/.test(line)) continue
        const callee = enclosingCall(f.source, at)
        expect(callee !== null && passed.includes(callee), `${f.path} hands its dependencies (with the writer) outside a call to a plugin part: …${f.source.slice(at - 30, at + 20)}…`).toBe(true)
      }
      // The writer itself is only called, never returned or handed on by name.
      const loose = [...f.source.matchAll(/\bwriter\b/g)].filter(m => {
        const at = m.index!
        const after = f.source.slice(at, at + 40)
        const line = f.source.slice(f.source.lastIndexOf('\n', at) + 1, f.source.indexOf('\n', at))
        return !(/^writer\.(?:apply|unmetRules|notHeld)\(/.test(after) || /^writer:\s*ExternalRecordWriter\b/.test(after)
          || f.source[at - 1] === "'" || /^\s*const\s*\{[^}]*\}\s*=\s*deps\s*$/.test(line))
      })
      expect(loose.map(m => f.source.slice(m.index!, m.index! + 30)), `${f.path} hands the writer on`).toEqual([])
    }
  })

  it('the checks see a writer handed to a route, an alias and dependencies passed to another service', () => {
    const src = 'const ext = createExternalRecordWriter({})\nconst a = createPluginImportService({ ...shared, writer: ext })\nregisterRoutes(app, { records: ext })\nconst alias = ext'
    expect(handedTo(src, 'ext')).toEqual(['createPluginImportService', 'registerRoutes', null])
    expect(depsPassedTo('const x = createOperationChecks(deps)\nconst y = createChatService({ ...deps, a })\nfoo(deps.ids)')).toEqual(['createOperationChecks', 'createChatService'])
  })
})

describe('the outside-systems record writer never writes a file', () => {
  const writer = code(join(SRC, 'services/record-engine/external-writer.ts'))

  it('is given exactly the engine dependencies that write rows, none that writes or looks at files', () => {
    const pick = /function createExternalRecordWriter\(deps:\s*Pick<RecordEngineDeps,([^>]*)>\s*\)/.exec(writer)
    expect(pick, 'createExternalRecordWriter takes a Pick of RecordEngineDeps').not.toBeNull()
    const keys = [...pick![1].matchAll(/'([^']+)'/g)].map(m => m[1]).sort()
    // `files` (RecordFileWriter), `folderExists`, `hasCompanyFolder` are the engine's file side: never here.
    // `typeRetirement` only answers whether a type is closed (a migration keeps it 「見るだけ」); `recordWritten` only tells
    // a change's followers (a copy into a company spreadsheet), like `recordChanged`.
    expect(keys).toEqual(['clock', 'companyData', 'ids', 'isMember', 'notify', 'recordChanged', 'recordWritten', 'roleOf', 'transactions', 'typeRetirement'])
  })

  it('imports nothing that reaches the file system, git or an adapter, however indirectly', () => {
    // Every module the writer loads at run time (value imports, followed through), shared/ included.
    const seen = new Set<string>()
    const visit = (file: string) => {
      if (seen.has(file)) return
      seen.add(file)
      expect(code(file), `${relative(SRC, file)} loads a module at run time`).not.toMatch(/\bimport\s*\(|\brequire\s*\(/)
      const specs = [...code(file).matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^'"]*?from\s+['"]([^'"]+)['"]/g)].map(m => m[1])
      for (const spec of specs) {
        // The pure lib helpers services may use (layering.test.ts PURE_LIB): no file, git or database.
        if (/\/lib\/(error-log|content-hash|client-version|write-loss|overview|push-rejections|read-limited|mail-charset|mail-message)$/.test(spec)) continue
        expect(spec, `${relative(SRC, file)} imports`).not.toMatch(/^(node:)?(fs|fs\/promises|child_process|path|os)$|\/adapters\/|\/lib\/|\/db(\/|$)|better-sqlite3/)
        if (!spec.startsWith('.')) continue
        const base = resolve(join(file, '..'), spec)
        const next = [`${base}.ts`, join(base, 'index.ts')].find(p => { try { return statSync(p).isFile() } catch { return false } })
        if (next) visit(next)
      }
    }
    visit(join(SRC, 'services/record-engine/external-writer.ts'))
    expect(seen.size).toBeGreaterThan(3)
  })

  it('every record it stores is a server record with no path', () => {
    const paths = [...writer.matchAll(/\bpath:\s*([^,}\s]+)/g)].map(m => m[1])
    expect(paths.length).toBeGreaterThan(0)
    expect(new Set(paths)).toEqual(new Set(['null']))
    const scopes = [...writer.matchAll(/\bscopeId:\s*([^,}\s]+)/g)].map(m => m[1])
    expect(new Set(scopes)).toEqual(new Set(['null']))
  })
})
