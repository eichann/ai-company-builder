/**
 * The places of 「AI の囲い」 on a Windows PC (sandbox-policy.ts asks here when the home folder is a Windows one; a Mac's
 * places never come here). The spelling itself is read in one place, shared/pc-path.ts; this adds what the sandbox needs
 * of it: a place in the PC's own spelling (`C:\a\b`), the secret places of Windows, and the places a command names.
 *
 * A place that cannot be read is never dropped: it is undefined here, and whoever asked counts it as denied.
 */
import { diskKey } from '../../../shared/core/paths'
import { isOwnPlace, isShareOf, placeInCompany, windowsFullPath } from '../pc-path'

/** Where programs keep their data: `APPDATA` and `LOCALAPPDATA` when a company moved them, besides the usual folders. */
export interface WindowsDataDirs { roaming?: string; local?: string }

/** Secret places below the data folders (the home folder's own are SECRET_READ_PATHS'). */
const ROAMING_SECRETS = [
  'gcloud', 'gnupg', 'GitHub CLI', 'Mozilla\\Firefox', 'Opera Software', 'Bitwarden',
  'Microsoft\\Credentials', 'Microsoft\\Protect', 'Microsoft\\Crypto', 'Microsoft\\Vault', 'Microsoft\\SystemCertificates',
]
const LOCAL_SECRETS = [
  'Google\\Chrome', 'Microsoft\\Edge', 'BraveSoftware', 'Vivaldi', 'Mozilla\\Firefox', 'Packages\\TheBrowserCompany.Arc_ttt1ap7aakyb4', '1Password',
  'Microsoft\\Credentials', 'Microsoft\\Vault', 'Microsoft\\Windows\\INetCookies',
]
/** Package caches commands may write, as CACHE_WRITE_PATHS on a Mac. */
const LOCAL_CACHES = ['npm-cache', 'pip\\Cache', 'uv\\cache', 'pnpm-cache']

const roamingDirs = (dirs?: WindowsDataDirs) => ['~\\AppData\\Roaming', ...(dirs?.roaming ? [dirs.roaming] : [])]
const localDirs = (dirs?: WindowsDataDirs) => ['~\\AppData\\Local', ...(dirs?.local ? [dirs.local] : [])]
const below = (dirs: readonly string[], names: readonly string[]) => dirs.flatMap(dir => names.map(name => `${dir}\\${name}`))

export const windowsSecretPlaces = (dirs?: WindowsDataDirs): string[] =>
  ['~\\_netrc', ...below(roamingDirs(dirs), ROAMING_SECRETS), ...below(localDirs(dirs), LOCAL_SECRETS)]
export const windowsCachePlaces = (dirs?: WindowsDataDirs): string[] => below(localDirs(dirs), LOCAL_CACHES)

/** `written` in the PC's own spelling, `~` as `home`, a relative one from `cwd`; undefined: not read (or relative, without `cwd`). */
export function windowsPlace(written: string, home: string, cwd?: string): string | undefined {
  const named = /^~(?=[\\/]|$)/.test(written) ? `${home}\\${written.slice(1)}` : written
  if (cwd === undefined && !isOwnPlace(home, named)) return undefined
  return windowsFullPath(named, home, cwd)?.replace(/\//g, '\\')
}

/** Is `inner` the place `outer` or below it? `unknown`: a spelling that may be (a short name, this PC under a network name). */
export function windowsWithin(inner: string, outer: string, pcNames: readonly string[] = []): 'yes' | 'no' | 'unknown' {
  const at = placeInCompany(outer, inner).kind
  if (at === 'inside') return 'yes'
  return at === 'unknown' || isShareOf(pcNames, inner) || isShareOf(pcNames, outer) ? 'unknown' : 'no'
}

/** A command's text with one spelling of every place it names: `/`, one case, `C:/…`, and the home and data folders written out. */
function oneSpelling(text: string, home: string, dirs?: WindowsDataDirs): string {
  const variables: Array<[string, string]> = [
    ['USERPROFILE', home], ['HOME', home], ['HOMEDRIVE%%HOMEPATH', home],
    ['APPDATA', dirs?.roaming ?? `${home}\\AppData\\Roaming`], ['LOCALAPPDATA', dirs?.local ?? `${home}\\AppData\\Local`],
  ]
  let out = text
  // `%NAME%`, `$env:NAME`, `${env:NAME}`, `$NAME`, `${NAME}`: cmd.exe's, PowerShell's and Git Bash's.
  for (const [name, value] of variables) out = out.replace(new RegExp(`%${name}%|\\$(?:env:)?${name}(?![A-Za-z0-9_])|\\$\\{(?:env:)?${name}\\}`, 'gi'), () => value)
  out = out.replace(/(^|[\s'"=:(,])~(?=[\\/]|$|[\s'")])/g, (_all, before: string) => before + home)
  return diskKeyOfText(out.replace(/\\\\[?.]\\/g, '').replace(/[\\/]+/g, '/').replace(/(^|[^A-Za-z0-9_./:-])\/([A-Za-z])\//g, '$1$2:/'))
}
// `diskKey` is a path's: it drops an empty first part, so the text is keyed between marks it keeps.
const diskKeyOfText = (text: string): string => diskKey(`|${text}|`).slice(1, -1)

/** Does a command's text name `place` or something below it? Best effort, as on a Mac: a script can reach anything. */
export function windowsCommandNames(command: string, places: readonly string[], home: string, dirs?: WindowsDataDirs): boolean {
  const text = oneSpelling(command, home, dirs)
  return places.some(place => {
    // A whole drive or share is kept with the separator at its end; what follows it in the text begins with one.
    const needle = oneSpelling(place, home, dirs).replace(/\/+$/, '')
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
      const next = text[at + needle.length]
      if (next === undefined || /[\s/'"`;|&),*]/.test(next)) return true
    }
    return false
  })
}
