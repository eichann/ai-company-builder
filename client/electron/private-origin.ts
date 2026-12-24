// Whether a file of the company folder sits in a private folder (one only some members read): the one check behind what
// the browser's file card and a mail draft's card say about a file that is about to leave the company. Decided by main
// from the file's place and the private folders the server lists for this member, never by the AI.
// Limit: it looks only at where the file is now; a copy, a remade file or a hard link elsewhere is not known.
import fs from 'node:fs'
import path from 'node:path'
import { lookalikeKey, pathKey } from '../../shared/core/paths'
import type { AttachmentOrigin } from '../../shared/core/mail'

/** Whether `dir` is a private folder's own copy (its `.git` config names a private folder repository as a remote). */
function isPrivateCopy(dir: string): boolean {
  try {
    const config = fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8')
    return config.split('\n').some(line => /^\s*url\s*=\s*\S*\/scopes\/[^/\s]+\.git\s*$/.test(line))
  } catch {
    return false
  }
}

/** The deepest of the member's private folders holding `folder` (company-relative; itself included). */
export function deepestPrivateFolder<T extends { path: string }>(folder: string, privates: readonly T[]): T | undefined {
  const key = pathKey(folder)
  let best: T | undefined
  for (const p of privates) {
    const k = pathKey(p.path)
    if ((key === k || key.startsWith(`${k}/`)) && (!best || k.length > pathKey(best.path).length)) best = p
  }
  return best
}

/**
 * The deepest folder on the way to `folder` (itself included) that is a private folder's own copy: its own `.git` whose
 * origin is one of the server's private folder repositories (`…/scopes/<id>.git`, server services/private-folders.ts).
 * A folder with a `.git` of something else (a member's own project) is not one.
 */
export function deepestPrivateCopy(root: string, folder: string): string | null {
  if (folder === '') return null
  const segs = folder.split('/')
  for (let i = segs.length; i > 0; i--) {
    if (isPrivateCopy(path.join(root, ...segs.slice(0, i)))) return segs.slice(0, i).join('/')
  }
  return null
}

/**
 * Where a file of the company folder comes from, for the line on a mail's card: `private` when a private folder holds it —
 * by the path named or by where that really is (a link) —, `unknown` when that cannot be said (the private folders could
 * not be read, or the backup history, which may hold their files' copies), else undefined. `privates` null: not known.
 * A private folder's own copy on this PC is one even when the server no longer lists it.
 */
export function originOfFile(root: string, file: string, privates: readonly string[] | null): AttachmentOrigin | undefined {
  const named = path.resolve(root, file)
  let real: string
  let realRoot: string
  try {
    realRoot = fs.realpathSync(root)
    real = fs.realpathSync(named)
  } catch {
    return 'unknown'
  }
  const folders = [path.relative(path.resolve(root), named), path.relative(realRoot, real)].map(rel => rel.split(path.sep).slice(0, -1).join('/'))
  const listed = privates?.map(p => ({ path: p })) ?? []
  if (folders.some(f => deepestPrivateFolder(f, listed) !== undefined || deepestPrivateCopy(realRoot, f) !== null)) return 'private'
  if (privates === null || folders.some(f => f.split('/').some(seg => lookalikeKey(seg) === '.backups'))) return 'unknown'
  return undefined
}
