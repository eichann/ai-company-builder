/**
 * What a path someone wrote (an AI's tool call, a command, a page) means on this PC: the one place that reads the
 * spelling. "Is it in the company folder?" has three answers, and `unknown` is one of them: a spelling this does not
 * read is never told as outside.
 *
 * Windows has many spellings of one file: `C:\a`, `C:/a`, `/c/a` (Git Bash and the AI's file tools), `\\?\C:\a`.
 * `\c\a` is not one of them: a folder named `c` on the current drive. Where the file tools and Git Bash read one
 * spelling as two files (`/c\a`, `/c`, `///c/a`, `/x/../c/a`), it is not read. Measured: tests/pc-path.test.ts `AS_TOOLS_READ`.
 * They are read as one only where the company folder is a Windows one (its own path says so); a Mac's paths are compared
 * as they always were. Not read: a short name (`PROGRA~1`), a stream (`a.txt:x`), `~`, and a dot or space at a name's
 * end, which some programs drop and others keep (Node keeps it).
 *
 * Pure: no Node, no Electron, and no look at the disk — a link is the caller's to follow.
 */
import { diskKey, foldAsciiCase } from '../../shared/core/paths'

export type WrittenPlace =
  /** In the company folder; `rel` is '/'-separated and NFC, '' the folder itself. */
  | { kind: 'inside'; rel: string }
  | { kind: 'outside' }
  | { kind: 'unknown' }

const DRIVE = /^[A-Za-z]:[\\/]/

/** Whether a full path, whoever wrote it, can only be a Windows one. `//a/b` is not: on a Mac that is `/a/b`. */
export function isWindowsPath(path: string): boolean {
  return DRIVE.test(path) || path.startsWith('\\\\')
}

/**
 * Whether the company folder (its own path, as the app keeps it) is on a Windows PC. A share is also `//server/share/a`,
 * as the screen keeps it (`screenPath`): a Mac's own folder never starts with two `/`, for the app keeps it resolved.
 */
export function isWindowsFolder(folder: string): boolean {
  return isWindowsPath(folder) || /^\/\/[^\\/]/.test(folder)
}

/** Whether a path is written from the top (a drive, a share or `/`), not from a folder. */
export function isWrittenFromTop(written: string): boolean {
  return written.startsWith('/') || written.startsWith('\\') || DRIVE.test(written)
}

/** `written` below its drive (`\\a` of `C:\\a`), or as it is when it names none; `C:a` has no top and stays. */
export function belowDrive(written: string): string {
  return DRIVE.test(written) ? written.slice(2) : written
}

const isHome = (written: string) => /^~([\\/]|$)/.test(written)

/** Whether `written` says its own place, whatever folder it is used in (a drive, `/`, a share, home). */
export function isOwnPlace(base: string | undefined, written: string): boolean {
  return base !== undefined && isWindowsPath(base) ? isWrittenFromTop(written) || /^[A-Za-z]:/.test(written) || isHome(written) : written.startsWith('/')
}

/** `written` from `base` (a command's `cd`, `git -C`): itself when it says its own place, `/d/a` as `D:/a`; `\a` keeps the drive of `base`. */
export function writtenFrom(base: string | undefined, written: string): string {
  if (!base) return written
  if (DRIVE.test(base) && /^\\(?![\\/])/.test(written)) return base.slice(0, 2) + written
  const mounted = isWindowsPath(base) ? /^\/([A-Za-z])\/(.*)$/s.exec(written) : null
  if (mounted) return `${mounted[1].toUpperCase()}:/${mounted[2]}`
  return isOwnPlace(base, written) ? written : `${base}/${written}`
}

/** Whether `written` is a share (`\\name\share`, `\\?\UNC\name\share`) of the PC that has one of `names` (its name, its addresses). */
export function isShareOf(names: readonly string[], written: string): boolean {
  const server = /^\/\/(?:[?.]\/UNC\/+)?([^/?]+)\//i.exec(written.replace(/\\/g, '/'))?.[1]
  if (!server) return false
  const said = foldAsciiCase(serverName(server))
  const label = (name: string) => /^[\d.]+$|:/.test(name) ? name : name.split('.')[0]
  // Windows' older form of a name is its first 15 characters.
  return names.map(foldAsciiCase).some(name => name !== '' && (label(said) === label(name) || (!/^[\d.]+$/.test(name) && label(said) === label(name).slice(0, 15))))
}

interface WindowsPath {
  top: string
  segments: string[]
  /** Written `/a/…`: here is where a file tool looks; Git Bash looks below its own folder, which is no company's. */
  fileToolsOnly?: boolean
}

/** The parts below the top, `.` and `..` applied; null when a part is no plain name, or `..` climbs past the top (read in two ways). */
function windowsSegments(start: readonly string[], rest: string): string[] | null {
  const out = [...start]
  for (const part of rest.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') { if (out.length === 0) return null; out.pop(); continue }
    if (/[. ]$|:/.test(part)) return null
    out.push(part)
  }
  return out
}

/** A server's name in one spelling: full-width letters as plain ones, without a port or the dots and spaces at its end. */
const serverName = (server: string): string => server.normalize('NFKC').replace(/@.*$/s, '').replace(/[\s.]+$/, '')

/** An ordinary name (letters, digits, `-`, `_`, joined by dots), or an address as four plain numbers; anything else may be this very PC. */
function isPlainServer(server: string): boolean {
  const host = serverName(server)
  if (/^127\.|^localhost(\.|$)|\.ipv6-literal\.net$/i.test(host)) return false
  if (/^(0x[\da-f]+|\d+)(\.(0x[\da-f]+|\d+))*$/i.test(host)) return /^(?!0\.)(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){3}$/.test(host)
  return /^[\p{L}\p{M}0-9_-]+(\.[\p{L}\p{M}0-9_-]+)*$/u.test(host)
}

/** One spelling read as the AI's file tools and Git Bash read it, from `base`; null: not read, or they do not agree. */
function readWindows(written: string, base: WindowsPath | null): WindowsPath | null {
  let p = written.normalize('NFC').replace(/\\/g, '/')
  if (isHome(p)) return null
  const device = /^\/\/[?.]\/(.*)$/s.exec(p)
  if (device) {
    if (/^UNC\//i.test(device[1])) p = `//${device[1].slice(4)}`
    else if (DRIVE.test(device[1])) p = device[1]
    else return null
  }
  const at = (top: string, start: readonly string[], rest: string): WindowsPath | null => {
    const segments = windowsSegments(start, rest)
    return segments && { top, segments }
  }
  const share = /^\/\/([^/]+)\/+([^/]+)(.*)$/s.exec(p)
  // A drive's own share (`C$`) and this PC's name for itself lead back to its folders.
  if (share) return share[2].endsWith('$') || !isPlainServer(share[1]) ? null : at(`//${share[1]}/${share[2]}`, [], share[3])
  if (/^\/\/[^/]/.test(p)) return null
  if (DRIVE.test(p)) return at(p.slice(0, 2).toUpperCase(), [], p.slice(3))
  if (/^[A-Za-z]:/.test(p)) return null
  // `/c/…` is a drive only as it is written: with `\` before or after the letter it is a folder's name to a file tool.
  const mounted = /^\/([A-Za-z])\/(.*)$/s.exec(p)
  if (mounted && /^\/[A-Za-z]\//.test(written)) return at(`${mounted[1].toUpperCase()}:`, [], mounted[2])
  if (/^\/+(proc|cygdrive)(\/|$)/i.test(p)) return null
  if (p.startsWith('/')) {
    const path = base && at(base.top, [], p)
    if (!path || written.startsWith('\\')) return path
    // What is left of a drive's name (`/c`, `/c\a`, `///c/a`, `/x/../c/a`) is that drive to Git Bash alone.
    return /^[A-Za-z]$/.test(path.segments[0] ?? '') ? null : { ...path, fileToolsOnly: true }
  }
  const path = base && at(base.top, base.segments, p)
  return path && base.fileToolsOnly ? { ...path, fileToolsOnly: true } : path
}

/** A name Windows may have made for a longer one. */
const isShortName = (name: string) => /^[^~.]{1,6}~\d{1,6}(\.[^.~]{0,3})?$/.test(name)

function placeOnWindows(root: string, target: string, cwd?: string): WrittenPlace {
  const top = readWindows(root, null)
  const from = cwd ? readWindows(cwd, top) : top
  const path = readWindows(target, from)
  if (!top || !path) return { kind: 'unknown' }
  if (diskKey(path.top) !== diskKey(top.top)) return { kind: 'outside' }
  let sure = !path.fileToolsOnly
  for (let i = 0; i < top.segments.length; i++) {
    // The company folder lies below it.
    if (i >= path.segments.length) return { kind: 'outside' }
    if (diskKey(path.segments[i]) === diskKey(top.segments[i])) continue
    if (!isShortName(path.segments[i]) && !isShortName(top.segments[i])) return { kind: 'outside' }
    sure = false
  }
  const rel = path.segments.slice(top.segments.length)
  return sure && !rel.some(isShortName) ? { kind: 'inside', rel: rel.join('/') } : { kind: 'unknown' }
}

/** A Mac's: resolved as it is spelled; compared after NFC and, failing that, with A–Z folded (its disk ignores case). */
function placeElsewhere(root: string, target: string, cwd?: string): WrittenPlace {
  const joined = isWrittenFromTop(target) ? target : `${cwd && isWrittenFromTop(cwd) ? cwd : root}/${target}`
  const resolve = (p: string): string[] | null => {
    const out: string[] = []
    for (const seg of p.normalize('NFC').replace(/\\/g, '/').split('/')) {
      if (seg === '' || seg === '.') continue
      if (seg === '..') {
        if (out.length === 0) return null
        out.pop()
      } else out.push(seg)
    }
    return out
  }
  const r = resolve(root)
  const t = resolve(joined)
  if (!r || !t || t.length < r.length) return { kind: 'outside' }
  const same = (a: string, b: string) => a === b || foldAsciiCase(a) === foldAsciiCase(b)
  for (let i = 0; i < r.length; i++) if (!same(r[i], t[i])) return { kind: 'outside' }
  return { kind: 'inside', rel: t.slice(r.length).join('/') }
}

/** Where `target` (written from the top, or from `cwd`, else from `root`) lies, seen from the company folder `root`. */
export function placeInCompany(root: string, target: string, cwd?: string): WrittenPlace {
  return isWindowsFolder(root) ? placeOnWindows(root, target, cwd) : placeElsewhere(root, target, cwd)
}

/** Whether a word of a command is a path from the top that is not read (`/c\a`), or one that climbs past the top. */
export function isUnreadFromTop(root: string, word: string, cwd?: string): boolean {
  const unread = (written: string) => placeInCompany(root, written, cwd).kind === 'unknown'
  if (/^[\\/]/.test(word)) return unread(word)
  // Up to its last `..`: a word that is code or text (`HEAD:a`, `a.md: …`) is not one of these.
  const climb = /^(?:[A-Za-z]:[\\/])?(?:[^:]*[\\/])?\.\.(?=[\\/])/.exec(word)?.[0]
  return climb !== undefined && !isHome(word) && unread(climb)
}

/** The full Windows path of `target` in one spelling (`C:/a/b`), from `cwd`, else from the Windows folder `base`; null: not read. */
export function windowsFullPath(target: string, base: string, cwd?: string): string | null {
  const top = readWindows(base, null)
  const path = readWindows(target, cwd ? readWindows(cwd, top) : top)
  return path && [path.top, ...path.segments].join('/') + (path.segments.length === 0 ? '/' : '')
}

/** A full Windows path as Git Bash spells it (`C:\a` as `/c/a`), which Claude Code's permission rules take too; anything else as it is. */
export function mountedPath(path: string): string {
  if (!isWindowsPath(path)) return path
  const slashed = path.replace(/\\/g, '/')
  return DRIVE.test(path) ? `/${path[0].toLowerCase()}${slashed.slice(2)}` : slashed
}

declare const fullPath: unique symbol
/** A full path as the screen gets it (`screenPath`): it may be read as any text, and only `screenPath` makes one. */
export type FullPath = string & { readonly [fullPath]: true }

/**
 * A full path for the screen, which cuts a path at `/`: a Windows one with `/` (`C:/a`, `//server/share/a`). Anything
 * else as it is — a Mac's full path starts with `/`, and a name there may hold a `\`. What the screen sends back goes
 * through `AllowedRoots.validate`, which makes it the PC's own spelling again.
 */
export function screenPath(path: string): FullPath {
  return (isWindowsPath(path) ? path.replace(/\\/g, '/') : path) as FullPath
}
