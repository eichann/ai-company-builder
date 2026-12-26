/**
 * `local-file://` URLs for previews of company files (images, markdown
 * images). The renderer appends `?v=<n>`, a per-path counter bumped on every
 * watcher event for the path, so a file replaced under the same name is
 * fetched again instead of served from Chromium's image cache. The protocol
 * handler in the main process drops the query before resolving the path.
 *
 * Only `%`, `?` and `#` are escaped in the path: they are the characters that
 * would otherwise be read as an escape, the query or the fragment. Everything
 * else (Japanese names, spaces) is passed as before.
 *
 * A Windows path is written with `/` after an empty host, as a `file:` URL is (`local-file:///C:/…`):
 * with the drive first it is no URL at all (`C` would be the host and the rest its port).
 */

import { isWindowsFolder } from './pc-path'

const PREFIX = 'local-file://'

/** A Windows path as the part after `local-file://`; a path that starts with `/` (a Mac's) is itself. */
function urlPath(p: string): string {
  if (!isWindowsFolder(p)) return p
  const written = p.replace(/\\/g, '/')
  return written.startsWith('/') ? written : `/${written}`
}

function escapePath(p: string): string {
  return p.replace(/%/g, '%25').replace(/\?/g, '%3F').replace(/#/g, '%23')
}

/** `local-file://<path>` plus `?v=<version>` when a version is given (> 0). */
export function localFileUrl(absPath: string, version?: number): string {
  const base = `${PREFIX}${escapePath(urlPath(absPath))}`
  return version && version > 0 ? `${base}?v=${version}` : base
}

/**
 * The file path a `local-file://` request names: the query and fragment are
 * dropped, then the path is percent-decoded (`/C:/…` is the drive's path `C:/…`). null when the URL is not a
 * local-file URL or cannot be decoded.
 */
export function localFilePathFromUrl(url: string): string | null {
  if (!url.startsWith(PREFIX)) return null
  let rest = url.slice(PREFIX.length)
  const cut = rest.search(/[?#]/)
  if (cut >= 0) rest = rest.slice(0, cut)
  try {
    const path = decodeURIComponent(rest)
    return path.startsWith('/') && isWindowsFolder(path.slice(1)) ? path.slice(1) : path
  } catch {
    return null
  }
}
