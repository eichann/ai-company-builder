/**
 * A private folder's own history lives only in its scope repository: deleting the folder or making it public
 * throws that history away, so it is archived first, and when the archive cannot be written nothing is removed
 * (private-folders: `archivePrivateFolder`, before delete and make-public). The behaviour is in
 * tests/integration/private-folders.test.ts ("when a private folder's history cannot be archived…"); this test
 * reads the code so that a new way of removing one cannot skip the archive: every step that removes a scope
 * repository, its reservation or turns a folder public lives in one file, and each function there that takes such a
 * step for an existing folder awaits the archive before the first one, without swallowing its failure.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'fs'
import { join, relative, resolve } from 'path'

const SRC = resolve(__dirname, '../../src')
const ADAPTER = 'adapters/private-folders.ts'

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return tsFiles(p)
    return p.endsWith('.ts') ? [p] : []
  })
}

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

/** What takes a private folder (or its history) away: the scope repository, its reservation, its privacy. */
const REMOVING = [
  /\bremoveScopeRepo\s*\(/,
  /DELETE\s+FROM\s+scope_repos\b/i,
  /\brepo_id\s*=\s*NULL\b/i,
]

/** Inside the private folders' storage also: its scope and rules going, or its rules opened to everyone. */
const REMOVING_IN_STORAGE = [
  ...REMOVING,
  /DELETE\s+FROM\s+scopes\b/i,
  /DELETE\s+FROM\s+scope_rules\b/i,
  /UPDATE\s+scope_rules\s+SET\s+can_read\b/i,
]

/** Exported functions of the storage that take such steps without an archive, each with its reason. */
const NO_HISTORY_LOST: Record<string, string> = {
  // Undoes a folder still being created (its repository was made a moment ago and holds nothing of anyone's).
  createPrivateFolder: 'creation rollback',
  // Replaces the readers of a folder that stays private (its rules are always written with everyone: no read).
  replacePrivateFolderRules: 'readers replaced, still private',
}

/** The rollback helper: called from `createPrivateFolder` only. */
const CREATION_ROLLBACKS = new Set(['deletePrivateFolderRows'])

/** Top-level functions of a file: name → body (from its `function` keyword to the next top-level one). */
function topLevelFunctions(source: string): Map<string, string> {
  const starts = [...source.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)]
  return new Map(starts.map((m, i) => [m[1], source.slice(m.index!, i + 1 < starts.length ? starts[i + 1].index! : source.length)]))
}

/** Where the first removing step is in a body (a statement, or a call to one of `helpers`), or -1. */
function firstRemoval(body: string, helpers: Iterable<string> = []): number {
  const patterns = [...REMOVING_IN_STORAGE, ...[...helpers].map(h => new RegExp(`\\b${h}\\s*\\(`))]
  const at = patterns.map(re => body.search(re)).filter(i => i >= 0)
  return at.length ? Math.min(...at) : -1
}

/** The file's non-exported functions that take a removing step, directly or through another such function. */
function removingHelpers(functions: Map<string, string>): Set<string> {
  const helpers = new Set<string>()
  const local = [...functions].filter(([, body]) => !/^export\b/.test(body))
  for (let changed = true; changed;) {
    changed = false
    for (const [name, body] of local) {
      if (helpers.has(name)) continue
      const own = body.slice(body.indexOf('{'))
      if (firstRemoval(own, [...helpers].filter(h => h !== name)) >= 0) { helpers.add(name); changed = true }
    }
  }
  return helpers
}

/** Whether the body awaits the archive, with its failure not caught, before `index`. */
function archivesBefore(body: string, index: number): boolean {
  const m = /await\s+archivePrivateFolder\s*\(/.exec(body)
  if (!m || m.index >= index) return false
  const call = body.slice(m.index, body.indexOf('\n', m.index))
  if (/\.catch\s*\(|\.then\s*\(/.test(call)) return false
  // Not inside a try that has a catch (a try … finally is fine: the failure still propagates).
  for (const t of body.matchAll(/\btry\s*\{/g)) {
    const open = t.index! + t[0].length - 1
    if (open > m.index) break
    let depth = 0
    let close = -1
    for (let i = open; i < body.length; i++) {
      if (body[i] === '{') depth++
      else if (body[i] === '}' && --depth === 0) { close = i; break }
    }
    if (close > m.index && /^\s*catch\b/.test(body.slice(close + 1))) return false
  }
  return true
}

describe('deleting a private folder or making it public archives its history first, and removes nothing when that fails', () => {
  const files = tsFiles(SRC).map(f => ({ path: relative(SRC, f).split('\\').join('/'), source: code(readFileSync(f, 'utf8')) }))

  it('only the private folders\' storage removes a scope repository, its reservation or its privacy', () => {
    const removing = files.filter(f => REMOVING.some(re => re.test(f.source))).map(f => f.path)
    // lib/git-server defines removeScopeRepo (it is not a caller).
    expect(removing.filter(p => !p.startsWith('lib/git-server/'))).toEqual([ADAPTER])
  })

  it('every function there that removes a folder, its rules or its privacy awaits the archive before its first such step', () => {
    const functions = topLevelFunctions(files.find(f => f.path === ADAPTER)!.source)
    const helpers = removingHelpers(functions)
    expect([...helpers]).toEqual(expect.arrayContaining(['deleteScopeAndRules', 'deletePrivateFolderRows']))
    // Entry points: the exported functions that take a step themselves or through a helper.
    const entries = [...functions].filter(([name, body]) => /^export\b/.test(body) && firstRemoval(body, helpers) >= 0 && !(name in NO_HISTORY_LOST))
    expect(entries.map(([name]) => name).sort()).toEqual(['deletePrivateFolder', 'makePrivateFolderPublic'])
    for (const [name, body] of entries) {
      expect(archivesBefore(body, firstRemoval(body, helpers)), `${name} removes a private folder without archiving it first`).toBe(true)
    }
  })

  it('the archive itself lets every failure through', () => {
    const adapter = topLevelFunctions(files.find(f => f.path === ADAPTER)!.source).get('archivePrivateFolder')!
    const lib = topLevelFunctions(files.find(f => f.path === 'lib/private-folders.ts')!.source).get('writePrivateFolderArchive')!
    for (const [name, body] of [['archivePrivateFolder', adapter], ['writePrivateFolderArchive', lib]] as const) {
      expect(body, name).toBeDefined()
      expect(body, `${name} catches a failure`).not.toMatch(/\bcatch\b|\.then\s*\(/)
    }
  })

  it('the creation rollbacks are used only while creating', () => {
    const adapter = files.find(f => f.path === ADAPTER)!.source
    const functions = topLevelFunctions(adapter)
    for (const name of CREATION_ROLLBACKS) {
      const callers = [...functions].filter(([fn, body]) => fn !== name && new RegExp(`\\b${name}\\s*\\(`).test(body)).map(([fn]) => fn)
      expect(callers, `${name} is called from`).toEqual(['createPrivateFolder'])
      for (const f of files.filter(f => f.path !== ADAPTER)) expect(f.source, f.path).not.toMatch(new RegExp(`\\b${name}\\b`))
    }
  })

  it('the check sees an archive that is missing, late, caught or swallowed', () => {
    const removal = 'conn.prepare(`DELETE FROM scope_repos WHERE id = ?`).run(id)'
    const ok = `async function a() {\n  await archivePrivateFolder(conn, c, f, 'delete', by)\n  ${removal}\n}`
    expect(archivesBefore(ok, firstRemoval(ok))).toBe(true)
    const inFinally = `async function a() {\n  try {\n    await archivePrivateFolder(conn, c, f, 'delete', by)\n    ${removal}\n  } finally {\n    x()\n  }\n}`
    expect(archivesBefore(inFinally, firstRemoval(inFinally))).toBe(true)
    for (const bad of [
      `async function a() {\n  ${removal}\n}`,
      `async function a() {\n  ${removal}\n  await archivePrivateFolder(conn, c, f, 'delete', by)\n}`,
      `async function a() {\n  await archivePrivateFolder(conn, c, f, 'delete', by).catch(() => null)\n  ${removal}\n}`,
      `async function a() {\n  try {\n    await archivePrivateFolder(conn, c, f, 'delete', by)\n  } catch {\n    log()\n  }\n  ${removal}\n}`,
    ]) expect(archivesBefore(bad, firstRemoval(bad)), bad).toBe(false)
  })
})
