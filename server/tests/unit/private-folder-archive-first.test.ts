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

/**
 * Functions that undo a folder still being created (its repository was made a moment ago and holds nothing of
 * anyone's): no history to keep. Each is checked to be called from `createPrivateFolder` only.
 */
const CREATION_ROLLBACKS = new Set(['createPrivateFolder', 'deletePrivateFolderRows'])

/** Top-level functions of a file: name → body (from its `function` keyword to the next top-level one). */
function topLevelFunctions(source: string): Map<string, string> {
  const starts = [...source.matchAll(/^(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)]
  return new Map(starts.map((m, i) => [m[1], source.slice(m.index!, i + 1 < starts.length ? starts[i + 1].index! : source.length)]))
}

/** Where the first removing step is in a body, or -1. */
function firstRemoval(body: string): number {
  const at = REMOVING.map(re => body.search(re)).filter(i => i >= 0)
  return at.length ? Math.min(...at) : -1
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

  it('every function there that removes an existing folder awaits the archive before its first removing step', () => {
    const functions = topLevelFunctions(files.find(f => f.path === ADAPTER)!.source)
    const removers = [...functions].filter(([, body]) => firstRemoval(body) >= 0)
    expect(removers.map(([name]) => name)).toEqual(expect.arrayContaining(['deletePrivateFolder', 'makePrivateFolderPublic']))
    for (const [name, body] of removers) {
      if (CREATION_ROLLBACKS.has(name)) continue
      expect(archivesBefore(body, firstRemoval(body)), `${name} removes a private folder without archiving it first`).toBe(true)
    }
  })

  it('the creation rollbacks are used only while creating', () => {
    const adapter = files.find(f => f.path === ADAPTER)!.source
    const functions = topLevelFunctions(adapter)
    for (const name of CREATION_ROLLBACKS) {
      if (name === 'createPrivateFolder') continue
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
