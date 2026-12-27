/**
 * The company's AI sandbox setting (shared/core/agent-sandbox.ts) → each
 * agent's own built-in sandbox configuration (pure: no Node, Electron or SDK
 * imports). Paths are POSIX, or a Windows PC's where the home folder is one
 * (sandbox-windows.ts); Windows is record-only, owner decision 2026-10-25.
 *
 * The app does not sandbox anything itself. It hands this to:
 * - Claude Code: the SDK `sandbox` option (the CLI's `--settings` layer) plus
 *   `permissions.deny` in the inline flag settings. Verified on CLI 2.1.304:
 *   with `strictAllowlist` and `allowUnsandboxedCommands: false` there, the
 *   company repository's `.claude/settings.json` can neither switch the
 *   sandbox off nor add hosts or readable paths, and bypassPermissions /
 *   `dangerouslyDisableSandbox` do not escape it. The sandbox covers Bash and
 *   its children only; the Read tool is covered by the `Read(...)` denies.
 * - Codex: a permission profile (`default_permissions` + `permissions.acb` +
 *   `features.network_proxy`) in the thread config. A legacy `sandbox` /
 *   `sandbox_mode` anywhere switches profiles off, so the caller must not
 *   pass one (and checks that the profile took effect).
 *
 * Findings and verification: `.claude/rules/agent-sandbox.md`.
 */

import { normalizeSandboxDomain, sandboxAllowsHost, type AgentSandboxSettings } from '../../../shared/core/agent-sandbox'
import { lookalikeKey } from '../../../shared/core/paths'
import { isWindowsPath, mountedPath } from '../pc-path'
import { windowsCachePlaces, windowsCommandNames, windowsPlace, windowsSecretPlaces, windowsWithin, type WindowsDataDirs } from './sandbox-windows'

/**
 * Places no sandboxed AI command may read: SSH / cloud / package-registry
 * credentials, keychains, browser profiles (cookies), password managers.
 * The same list as the company Macs' managed settings (Jamf), so a computer
 * without them gets the same floor, plus cloud credentials the developer
 * variant leaves readable. The app's own data folder is added per computer.
 */
export const SECRET_READ_PATHS: readonly string[] = [
  '~/.ssh',
  '~/.aws',
  '~/.azure',
  '~/.config/gcloud',
  '~/.gnupg',
  '~/.kube',
  '~/.netrc',
  '~/.docker/config.json',
  '~/.git-credentials',
  '~/.config/gh/hosts.yml',
  '~/Library/Keychains',
  '/Library/Keychains',
  '~/Library/Cookies',
  '~/Library/Safari',
  '~/Library/Containers/com.apple.Safari',
  '~/Library/Application Support/Google/Chrome',
  '~/Library/Application Support/Microsoft Edge',
  '~/Library/Application Support/BraveSoftware',
  '~/Library/Application Support/Arc',
  '~/Library/Application Support/Vivaldi',
  '~/Library/Application Support/com.operasoftware.Opera',
  '~/Library/Application Support/Firefox',
  '~/Library/Application Support/1Password',
  '~/Library/Group Containers/2BUA8C4S2C.com.1password',
  '~/Library/Application Support/Bitwarden',
  '~/.password-store',
]

/**
 * Package caches commands may write (outside the working folder): without
 * them `npm install` / `pip install` fail inside the sandbox (findings §A.2).
 */
export const CACHE_WRITE_PATHS: readonly string[] = [
  '~/.npm',
  '~/Library/Caches/pip',
  '~/.cache/pip',
  '~/.cache/uv',
  '~/Library/Caches/pnpm',
]

/** The Codex permission profile the app defines (never one from the company's or member's config). */
export const CODEX_SANDBOX_PROFILE = 'acb'

/** Facts about this computer and conversation the policy needs (main process supplies them). */
export interface SandboxHost {
  /** The member's home folder (absolute). */
  home: string
  /** The company folder the conversation works in (absolute). */
  companyRoot?: string
  /** The app's own data folders (userData): session cookies, the encrypted API key, queues. */
  appDataDirs?: readonly string[]
  /** Folders the member's tools run from (PATH entries, version managers). */
  toolDirs?: readonly string[]
  /** The ACB server's host name: always reachable (sync, company files, the key broker later). */
  serverHost?: string
  /** Where the agent CLIs keep their settings when moved (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`; absolute or `~/`). */
  agentConfigDirs?: { codex?: string; claude?: string }
  /** A Windows PC's own facts: where its programs keep their data, and its names on the network. */
  windows?: { dataDirs?: WindowsDataDirs; pcNames?: readonly string[] }
}

/**
 * The agents' own logins (audit 2026-12-05 中13), in the folder each CLI keeps its settings in — `CODEX_HOME`,
 * `CLAUDE_CONFIG_DIR` when set (`SandboxHost.agentConfigDirs`), else `~/.codex`, `~/.claude`. The CLI reads them
 * itself, outside the sandbox; a command or the Read tool never needs them. (On a Mac Claude Code keeps its login in
 * the Keychain, denied above.)
 */
export function agentLoginFiles(dirs: SandboxHost['agentConfigDirs']): string[] {
  // The default folders always (a login left there from before the move is still a login), and the moved ones.
  return unique([
    ...['~/.codex', dirs?.codex].map(dir => dir ? `${trimSlash(dir)}/auth.json` : undefined),
    ...['~/.claude', dirs?.claude].map(dir => dir ? `${trimSlash(dir)}/.credentials.json` : undefined),
  ])
}

/** The policy with every path absolute and every list merged and de-duplicated. */
export interface ResolvedSandbox {
  allowedDomains: string[]
  denyRead: string[]
  /** Only the company folder / tool folders that lie inside a denied place. */
  allowRead: string[]
  allowWrite: string[]
  /**
   * On a Windows PC only. `unread`: a place to deny is written in a way that cannot be read here, so the lists above
   * lack it — never a sandbox to rely on (`decideTurnSandbox`, `sandboxKeepsPlaceUnread`).
   */
  windows?: { unread: boolean; dataDirs?: WindowsDataDirs; pcNames?: readonly string[] }
}

function trimSlash(value: string): string {
  let out = value
  while (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1)
  return out
}

/** `~/x` → `<home>/x`; absolute paths stay; anything else → undefined. */
export function expandHomePath(value: string, home: string): string | undefined {
  if (isWindowsPath(home)) return windowsPlace(value, home)
  const base = trimSlash(home)
  if (value === '~') return base
  if (value.startsWith('~/')) return trimSlash(`${base}/${value.slice(2)}`)
  if (value.startsWith('/')) return trimSlash(value)
  return undefined
}

/** `inner` is `outer` or inside it (lexically, NFC). A Windows spelling that only may be is not: `mayBeInside`. */
export function isSameOrInside(inner: string, outer: string): boolean {
  if (isWindowsPath(outer)) return windowsWithin(inner, outer) === 'yes'
  const a = trimSlash(inner.normalize('NFC'))
  const b = trimSlash(outer.normalize('NFC'))
  return a === b || a.startsWith(b === '/' ? '/' : `${b}/`)
}

/** The same where a yes keeps a place closed: a Windows spelling that may be the place counts as it. */
function mayBeInside(inner: string, outer: string, pc: { windows?: { pcNames?: readonly string[] } }): boolean {
  return isWindowsPath(outer) ? windowsWithin(inner, outer, pc.windows?.pcNames) !== 'no' : isSameOrInside(inner, outer)
}

function unique(values: Iterable<string | undefined>): string[] {
  const out: string[] = []
  for (const value of values) if (value && !out.includes(value)) out.push(value)
  return out
}

/** Merge the company setting with this computer's facts. */
export function resolveSandbox(settings: Pick<AgentSandboxSettings, 'allowedDomains' | 'deniedReadPaths'>, host: SandboxHost): ResolvedSandbox {
  const windows = isWindowsPath(host.home)
  const expand = (value: string) => expandHomePath(value, host.home)
  let unread = false
  const deny = (value: string) => { const place = expand(value); if (place === undefined) unread = true; return place }
  const secrets = windows ? [...SECRET_READ_PATHS.filter(place => !/^~?\/Library\//.test(place)), ...windowsSecretPlaces(host.windows?.dataDirs)] : SECRET_READ_PATHS
  const fixed = unique([...secrets, ...agentLoginFiles(host.agentConfigDirs), ...(host.appDataDirs ?? [])].map(deny))
  const denyRead = unique([...fixed, ...settings.deniedReadPaths.map(deny)])
  // The company folder and the tools must stay readable when the company
  // denies a folder around them: re-allow one only when such a denied place
  // contains it, never one inside a secret place, and never one that would
  // re-open a denied place inside it (allowRead wins over denyRead in Claude Code).
  const needed = unique([host.companyRoot, ...(host.toolDirs ?? [])].map(value => value ? expand(value) : undefined))
  const allowRead = needed.filter(root =>
    denyRead.some(denied => isSameOrInside(root, denied)) &&
    !fixed.some(secret => mayBeInside(root, secret, host)) &&
    !denyRead.some(denied => !isSameOrInside(root, denied) && mayBeInside(denied, root, host)))
  const allowedDomains = unique([
    ...settings.allowedDomains.map(normalizeSandboxDomain),
    normalizeSandboxDomain(host.serverHost),
  ])
  const caches = windows ? windowsCachePlaces(host.windows?.dataDirs) : CACHE_WRITE_PATHS
  const allowWrite = unique(caches.map(expand)).filter(path => !denyRead.some(denied => mayBeInside(path, denied, host)))
  return { allowedDomains, denyRead, allowRead, allowWrite, ...(windows ? { windows: { ...host.windows, unread } } : {}) }
}

/** Claude Code's sandbox settings (the SDK's `SandboxSettings` subset the app sets). */
export type ClaudeSandboxSettings = {
  enabled: true
  failIfUnavailable: true
  autoAllowBashIfSandboxed: true
  allowUnsandboxedCommands: false
  network: { allowedDomains: string[]; strictAllowlist: true }
  filesystem: { denyRead: string[]; allowRead: string[]; allowWrite: string[] }
}

/** Claude Code's own web tools: they bypass the sandbox's host list, so enforce denies them. */
export const CLAUDE_WEB_TOOLS = ['WebFetch', 'WebSearch'] as const

/**
 * Claude Code: the `sandbox` option and the `permissions.deny` rules for the
 * inline flag settings. `Read(//abs)` is Claude Code's spelling of an
 * absolute path; both the place and everything under it are denied, so the
 * Read tool (outside the sandbox) is refused too.
 */
export function claudeSandboxOptions(resolved: ResolvedSandbox): { sandbox: ClaudeSandboxSettings; permissionsDeny: string[] } {
  return {
    sandbox: {
      enabled: true,
      // The app decides what happens when it cannot start (the company's onUnavailable).
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      network: { allowedDomains: [...resolved.allowedDomains], strictAllowlist: true },
      filesystem: { denyRead: [...resolved.denyRead], allowRead: [...resolved.allowRead], allowWrite: [...resolved.allowWrite] },
    },
    permissionsDeny: [
      ...CLAUDE_WEB_TOOLS,
      ...resolved.denyRead.map(mountedPath).flatMap(path => [`Read(/${path})`, `Read(/${path}/**)`]),
    ],
  }
}

/**
 * Codex: the thread config that selects the app's permission profile. The
 * workspace profile (write the working folder, read elsewhere) plus: the
 * denied places, the caches, and the network through Codex's proxy with only
 * the allowed hosts (`*.x` = subdomains in both CLIs). In Codex a deny wins
 * over everything, so a denied place that contains the company folder or a
 * tool folder (Claude re-allows those through `allowRead`) is left out —
 * the folder the AI works in must stay readable.
 */
export function codexSandboxConfig(resolved: ResolvedSandbox): Record<string, unknown> {
  const filesystem: Record<string, 'deny' | 'write'> = {}
  for (const path of resolved.allowWrite) filesystem[path] = 'write'
  for (const path of resolved.denyRead) {
    if (!resolved.allowRead.some(root => isSameOrInside(root, path))) filesystem[path] = 'deny'
  }
  const domains: Record<string, 'allow'> = {}
  for (const host of resolved.allowedDomains) domains[host] = 'allow'
  return {
    default_permissions: CODEX_SANDBOX_PROFILE,
    features: { network_proxy: true },
    permissions: {
      [CODEX_SANDBOX_PROFILE]: {
        extends: ':workspace',
        filesystem,
        network: { enabled: true, domains },
      },
    },
  }
}

/**
 * Does an `enforce` turn with this sandbox keep `place` unreadable for **both** agents, and is the place outside
 * the company folder the turn works in? (agent-browser.md "Keeping a login on disk": a login kept on disk lives
 * there.) True only when a denied place contains it that both CLIs really deny — Claude re-allows `allowRead`
 * roots inside a denied place (allowRead wins), Codex leaves out a denied place that contains one
 * (`codexSandboxConfig`) — and no allowed root or writable place contains it. Lexical (NFC), like the rest.
 */
export function sandboxKeepsPlaceUnread(resolved: ResolvedSandbox, place: string, companyRoot: string | undefined): boolean {
  if (resolved.windows?.unread) return false
  if (companyRoot && mayBeInside(place, companyRoot, resolved)) return false
  if (resolved.allowRead.some(root => mayBeInside(place, root, resolved))) return false
  if (resolved.allowWrite.some(path => mayBeInside(place, path, resolved))) return false
  return resolved.denyRead.some(denied =>
    isSameOrInside(place, denied) && !resolved.allowRead.some(root => isSameOrInside(root, denied)))
}

/**
 * Could a managed settings source of Claude Code switch the sandbox the app hands it off or loosen it? Managed
 * settings sit above the app's flag settings, and a managed `sandbox` (e.g. `enabledPlatforms` leaving macOS out)
 * turns it off without an error — the CLI says nothing a turn could check, unlike Codex's `activePermissionProfile`.
 * So any `sandbox` key there counts (a JSON file: a top-level `sandbox`, or a file that does not parse; a managed
 * preferences plist: the word anywhere). Conservative on purpose.
 */
export function managedSettingsTouchSandbox(source: { kind: 'json' | 'plist'; text: string }): boolean {
  if (source.kind === 'plist') return /sandbox/i.test(source.text)
  try {
    const value = JSON.parse(source.text) as unknown
    return !value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => key.toLowerCase() === 'sandbox')
  } catch {
    return true
  }
}

// ---------------------------------------------------------------------------
// Recording (observe) and reading the sandbox's refusals (enforce)
// ---------------------------------------------------------------------------

const URL_RE = /\b(?:https?|wss?|ftp|git|ssh|sftp):\/\/[^\s'"`<>\\)]+/gi
const MAX_HOSTS = 5

/** The hosts of URLs a command names (lower case, ≤ 5; never the path, query or user). */
export function commandHosts(command: string): string[] {
  const hosts: string[] = []
  for (const match of command.matchAll(URL_RE)) {
    let host: string
    try { host = new URL(match[0]).hostname.toLowerCase() } catch { continue }
    if (!host || host.startsWith('[') || hosts.includes(host)) continue
    hosts.push(host)
    if (hosts.length >= MAX_HOSTS) break
  }
  return hosts
}

/** What enforce would refuse about a call: a host outside the list, or a read of a denied place. */
export type SandboxConcern = 'host' | 'read'

const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'View', 'ListDirectory', 'readFile', 'listDirectory', 'readSkillFile'])
const COMMAND_TOOLS = new Set(['Bash', 'executeCommand'])

/**
 * Would `enforce` refuse this call? Commands: a named host the list does not
 * allow, or a denied place spelled in the command (absolute, `~/`, `$HOME/`).
 * Read tools: a path inside a denied place — a relative one from the tool's
 * working folder `cwd` (the API key's tools name paths that way). Best effort
 * (a script can reach anything) — this marks the log in observe mode;
 * enforcing is the CLI's job.
 */
export function sandboxConcern(resolved: ResolvedSandbox, tool: string, input: unknown, home: string, cwd?: string): SandboxConcern | undefined {
  const value = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  if (COMMAND_TOOLS.has(tool)) {
    const command = Array.isArray(value.command) ? value.command.filter(w => typeof w === 'string').join(' ') : typeof value.command === 'string' ? value.command : ''
    if (!command) return undefined
    if (commandHosts(command).some(host => !sandboxAllowsHost(resolved.allowedDomains, host))) return 'host'
    if (isWindowsPath(home)) return windowsCommandNames(command, resolved.denyRead, home, resolved.windows?.dataDirs) ? 'read' : undefined
    const homeBase = trimSlash(home)
    const text = command.replace(/\$\{?HOME\}?(?=\/)/g, homeBase).replace(/(^|[\s'"=:])~(?=\/)/g, `$1${homeBase}`)
    if (resolved.denyRead.some(place => containsPath(text, place))) return 'read'
    return undefined
  }
  if (READ_TOOLS.has(tool)) {
    const raw = [value.file_path, value.path, value.notebook_path].find((v): v is string => typeof v === 'string' && v.length > 0)
    if (raw && isWindowsPath(home)) {
      const place = windowsPlace(raw, home, cwd ?? home)
      return place === undefined || resolved.denyRead.some(denied => mayBeInside(place, denied, resolved)) ? 'read' : undefined
    }
    const named = raw ? expandHomePath(raw, home) ?? (cwd?.startsWith('/') ? `${cwd}/${raw}` : undefined) : undefined
    const path = named ? lexicalPath(named) : undefined
    if (path && resolved.denyRead.some(place => isSameOrInside(path, place))) return 'read'
  }
  return undefined
}

/** Claude Code's file tools: they run outside its OS sandbox, held only by permission rules. */
const FILE_TOOL_KEYS: Readonly<Record<string, readonly string[]>> = {
  Read: ['file_path'], NotebookRead: ['notebook_path'], LS: ['path'], Grep: ['path'], Glob: ['path'],
  Write: ['file_path'], Edit: ['file_path'], MultiEdit: ['file_path'], NotebookEdit: ['notebook_path'],
}

/** `.` and `..` resolved in an absolute path (`windowsPlace` has resolved a Windows one, as Windows does: before any link). */
function lexicalPath(absolute: string): string {
  if (isWindowsPath(absolute)) return absolute
  const out: string[] = []
  for (const part of absolute.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return `/${out.join('/')}`
}

/** A tool's path: `~/` expanded, a relative one from `base` — unresolved (as the OS would walk it); undefined when it names none. */
function rawAbsolute(value: string, home: string, base: string): string | undefined {
  if (!value) return undefined
  return expandHomePath(value, home) ?? (base.startsWith('/') ? `${trimSlash(base)}/${value}` : undefined)
}

/** One place a file tool names: `lexical` (`..` resolved as written) and `raw` (for the disk: links before `..`). */
export interface FileToolPlace { lexical: string; raw: string; search: boolean; /** A Windows spelling that is not read: as it was given. */ unread?: true }

/** The fixed folder a Glob pattern starts from (the segments before the first wildcard). */
function globHead(pattern: string): string {
  const parts = pattern.split('/')
  const at = parts.findIndex(part => /[*?[\]{}]/.test(part))
  return (at < 0 ? parts : parts.slice(0, at)).join('/') || (pattern.startsWith('/') ? '/' : '.')
}

/** A pattern written on Windows may cut its folders with `\\`. */
const asGlob = (pattern: string, home: string): string => isWindowsPath(home) ? pattern.replace(/\\/g, '/') : pattern

const SEARCH_TOOLS = new Set(['Grep', 'Glob', 'LS'])

/** Where a file tool's call reads or writes (absolute). A search tool's places are roots it walks below. */
export function fileToolPlaces(tool: string, input: unknown, home: string, cwd: string): FileToolPlace[] {
  const keys = FILE_TOOL_KEYS[tool]
  if (!keys) return []
  const value = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const search = SEARCH_TOOLS.has(tool)
  const places: FileToolPlace[] = []
  const add = (raw: string | undefined) => { if (raw) places.push({ lexical: lexicalPath(raw), raw, search }) }
  const absolute = (given: string, from: string): string | undefined => {
    if (!isWindowsPath(home)) return rawAbsolute(given, home, from)
    const place = windowsPlace(given, home, from)
    if (place === undefined) places.push({ lexical: given, raw: given, search, unread: true })
    return place
  }
  let base = cwd
  for (const key of keys) {
    const given = value[key]
    if (typeof given !== 'string' || !given) continue
    const raw = absolute(given, cwd)
    add(raw)
    if (raw) base = raw
  }
  if (tool === 'Glob' && typeof value.pattern === 'string' && value.pattern) add(absolute(globHead(asGlob(value.pattern, home)), base))
  if (search && places.length === 0) add(isWindowsPath(home) ? absolute(cwd, home) : cwd)
  return places
}

/** A Glob pattern that may climb out of its fixed head: a `..` segment, or a brace or `~` naming another root. */
function globMayClimb(pattern: string): boolean {
  return pattern.split('/').some(part => part === '..') || /\{[^}]*[/~]/.test(pattern) || /(^|[,{])~/.test(pattern)
}

/** An absolute path's key on a folding disk, still absolute (`lookalikeKey` drops the leading `/`). */
const placeKey = (place: string): string => `/${lookalikeKey(trimSlash((isWindowsPath(place) ? place.replace(/\\/g, '/') : place).normalize('NFC')))}`

/**
 * Under enforce: does this Claude Code file tool's call reach a place the sandbox keeps unread
 * (audit #6)? The CLI's `Read(...)` rules match the spelling only; this judges where the path really
 * lands — as written (`..` resolved, `~/` expanded, a relative path from the tool's cwd) and where it
 * resolves on disk (`realPath` of the unresolved path: links followed before `..`, as the OS does) — on
 * keys a case-folding disk would treat as one (`lookalikeKey`), for Read / Grep / Glob / LS /
 * NotebookRead and the write tools. A search root (Grep / Glob / LS, the cwd when none is given) that
 * holds a denied place is refused too, and so is a Glob pattern that may climb out of its fixed head
 * (`..`, a brace or `~` naming another root). A place inside an `allowRead` entry stays readable (as
 * Claude's sandbox: allowRead beats denyRead), judged on the same candidate. Returns what was refused,
 * or undefined.
 */
export function deniedFileToolPlace(
  resolved: ResolvedSandbox, tool: string, input: unknown,
  place: { home: string; cwd: string; realPath: (absolute: string) => string | undefined },
): string | undefined {
  const keyed = (list: readonly string[]) => list.flatMap(p => [p, place.realPath(p)]).filter((p): p is string => !!p).map(placeKey)
  const denied = keyed(resolved.denyRead)
  if (denied.length === 0) return undefined
  // An allowRead entry re-opens only what lies in the denied place it was granted for (lexically): where
  // it resolves counts only when that is in no other denied place, so a company folder that is a link
  // into `~/.ssh` re-opens nothing there.
  const grantedFor = resolved.denyRead.map(d => placeKey(d))
  const allowed = resolved.allowRead.flatMap(a => {
    const lexical = placeKey(a)
    const within = grantedFor.filter(d => isSameOrInside(lexical, d))
    const real = place.realPath(a)
    const realKey = real === undefined ? undefined : placeKey(real)
    const realOk = realKey !== undefined && denied.every(d => !isSameOrInside(realKey, d) || within.some(w => isSameOrInside(realKey, w)))
    return realOk ? [lexical, realKey!] : [lexical]
  })
  const value = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  // A pattern that may climb out of its head cannot be judged by its head: refused under enforce.
  if (tool === 'Glob' && typeof value.pattern === 'string' && globMayClimb(asGlob(value.pattern, place.home))) return value.pattern
  for (const written of fileToolPlaces(tool, input, place.home, place.cwd)) {
    if (written.unread) return written.raw
    for (const candidate of [written.lexical, place.realPath(written.raw)]) {
      if (!candidate) continue
      if (resolved.denyRead.some(d => isWindowsPath(d) && windowsWithin(candidate, d, resolved.windows?.pcNames) === 'unknown')) return candidate
      const key = placeKey(candidate)
      const hit = denied.find(d => isSameOrInside(key, d))
      if (hit !== undefined && !allowed.some(a => isSameOrInside(key, a) && isSameOrInside(a, hit))) return candidate
      // A search walks below its root: a root that holds a denied place reaches it (allowRead never holds one).
      if (written.search && denied.some(d => isSameOrInside(d, key))) return candidate
    }
  }
  return undefined
}

/** `place` appears in `text` as a whole path (followed by `/`, a quote, a space, a separator or the end). */
function containsPath(text: string, place: string): boolean {
  for (let from = 0; ;) {
    const at = text.indexOf(place, from)
    if (at < 0) return false
    const next = text[at + place.length]
    if (next === undefined || /[\s/'"`;|&)]/.test(next)) return true
    from = at + 1
  }
}

/** What the sandbox refused, read from a failed command's output. */
export interface SandboxViolation {
  /** Hosts the network proxy refused (`deny network-outbound host:port`). */
  hosts: string[]
  /** A file access the sandbox reported (a `deny file-…` line). */
  read: boolean
  /** The command failed with `Operation not permitted` (a denied place, when the command names one). */
  notPermitted: boolean
  /**
   * The local proxy refused a connection (`CONNECT tunnel failed, response 403`):
   * a host outside the list, when the command names one. Codex reports no
   * host, only this (verified on codex-cli 0.153.4).
   */
  proxyRefused: boolean
}

/**
 * Claude Code appends `<sandbox_violations>` to a command's error output when
 * the sandbox refused a connection (verified on CLI 2.1.314: `deny
 * network-outbound example.org:443 (host is not on the allow list)`). A
 * refused file read shows only as `Operation not permitted`.
 */
export function parseSandboxViolation(output: unknown): SandboxViolation | undefined {
  if (typeof output !== 'string' || !output) return undefined
  const block = /<sandbox_violations>([\s\S]*?)<\/sandbox_violations>/.exec(output)?.[1]
  const notPermitted = /Operation not permitted/.test(output)
  const proxyRefused = /CONNECT tunnel failed, response 403/.test(output)
  if (block === undefined && !notPermitted && !proxyRefused) return undefined
  const hosts: string[] = []
  let read = false
  for (const line of (block ?? '').split('\n')) {
    const network = /deny network-outbound\s+([A-Za-z0-9.-]+)(?::\d+)?/.exec(line)
    if (network) {
      const host = network[1].toLowerCase()
      if (!hosts.includes(host) && hosts.length < MAX_HOSTS) hosts.push(host)
    } else if (/deny file-/.test(line)) read = true
  }
  return { hosts, read, notPermitted, proxyRefused }
}

// ---------------------------------------------------------------------------
// One turn
// ---------------------------------------------------------------------------

/** What a turn does with the member's policy (`off` → no sandbox part at all). */
export type TurnSandboxDecision =
  | { mode: 'off' }
  | { mode: 'observe' | 'enforce'; resolved: ResolvedSandbox; onUnavailable: AgentSandboxSettings['onUnavailable']; degraded: boolean }

/**
 * The member's mode for this turn. `enforce` with an agent that cannot take
 * the sandbox (registry `capabilities.sandbox`), or with a place to deny that
 * cannot be read on this Windows PC, runs as `observe`
 * (`degraded`: the caller applies the company's `onUnavailable`).
 */
export function decideTurnSandbox(settings: AgentSandboxSettings, host: SandboxHost, canEnforce: boolean): TurnSandboxDecision {
  if (settings.mode === 'off') return { mode: 'off' }
  const resolved = resolveSandbox(settings, host)
  if (settings.mode === 'enforce' && (!canEnforce || resolved.windows?.unread)) return { mode: 'observe', resolved, onUnavailable: settings.onUnavailable, degraded: true }
  return { mode: settings.mode, resolved, onUnavailable: settings.onUnavailable, degraded: false }
}

/** Platforms where the app hands the sandbox to an agent (owner decision: Windows is record only). */
export function sandboxPlatform(platform: string): boolean {
  return platform === 'darwin' || platform === 'linux'
}

// ---------------------------------------------------------------------------
// What the member and the AI are told (plain Japanese for the member)
// ---------------------------------------------------------------------------

export const SANDBOX_MESSAGES = {
  /** enforce + `stop`, and this computer / agent cannot run the sandbox at all (Windows, …). */
  unavailableStop: 'この PC では AI の囲い（サンドボックス）を使えないため、会社の設定により AI を使えません。管理者に相談してください。',
  /** enforce + `stop`, and the agent's sandbox failed to start. */
  startFailedStop: 'サンドボックスを開始できませんでした。会社の設定により、この PC では AI を使えません。管理者に相談してください。',
  /** enforce + `record-only`, and the agent's sandbox failed to start (shown once in the reply). */
  startFailedRecordOnly: 'サンドボックスを開始できませんでした。会社の設定により、今回は記録だけで続けます。',
} as const

/** The sentence the member sees when a command reached for a host outside the list. */
export function blockedHostMessage(host: string): string {
  return `会社の設定で、この宛先（${host}）には接続できません。必要なら管理者に許可を依頼してください。`
}

export const BLOCKED_READ_MESSAGE = '会社の設定で、この場所は AI が読めないようになっています。'

/**
 * For the AI (system prompt, every agent under enforce): relay the refusal in
 * the member's words and never work around it.
 */
export const SANDBOX_INSTRUCTIONS = `

## Company sandbox (「AI の囲い」)
Commands you run are sandboxed by the company: they can reach only the hosts the company allows, and cannot read some places (credentials, keychains, browser data). When a command fails because the sandbox refused a host (for example "<sandbox_violations> deny network-outbound HOST"), tell the user exactly: 「会社の設定で、この宛先（HOST）には接続できません。必要なら管理者に許可を依頼してください。」 with HOST replaced. When a read is refused, tell the user: 「${BLOCKED_READ_MESSAGE}」 Never try to get around the sandbox (another tool, another host, a proxy, copying the file elsewhere, dangerouslyDisableSandbox).`

/** Claude Code's text when `failIfUnavailable` stopped it (strings of CLI 2.1.314). */
export const CLAUDE_SANDBOX_UNAVAILABLE_RE = /failIfUnavailable|sandbox_required_unavailable|sandbox unavailable/i

/**
 * The path one `Operation not permitted` line names (python's `…: 'p'` ending the line — a
 * rename's `'a' -> 'b'` names two and gives none —, or cp / a shell's `p: Operation…`);
 * undefined when unclear.
 */
function refusedPathOf(line: string): string | undefined {
  return /Operation not permitted: '([^']+)'\s*$/.exec(line)?.[1] ?? /(?:^|:\s)([^:]+): Operation not permitted/.exec(line)?.[1]?.trim()
}

/**
 * A command refused writing a Skill file in the company folder: Claude Code's sandbox
 * keeps commands out of `.claude/` whatever the member may change. Without this the AI
 * read it as the company's refusal (and the instructions above forbid "another tool"),
 * so it told an owner it could not change their own private Skill (2026-11-16). Only
 * when every refused path the error names is a Skill file inside the company folder
 * (`root`; a relative path from the command's `cwd`, no `.` / `..` / `~`), also after
 * following links (`realPath`: a link inside a Skill folder may point anywhere):
 * settings, hooks, the home folder and anything unclear keep the usual handling. The
 * text is conditional ("if you were writing"): an EPERM line does not prove a write. Edit / Write are
 * judged by the write guard, which explains a real refusal (chat-write-guard.md "Skill files").
 */
export function skillWriteRefusalContext(toolName: string, error: unknown, violation: SandboxViolation | undefined, place: { root: string; cwd: string; realPath: (path: string) => string | undefined } | undefined): string | undefined {
  if (toolName !== 'Bash' || !place || !violation?.notPermitted || violation.hosts.length || violation.read || typeof error !== 'string') return undefined
  const root = trimSlash(place.root)
  const skillUnder = (top: string | undefined, full: string | undefined) =>
    !!top && !!full && full.startsWith(`${top}/`) && /(?:^|\/)\.(?:claude|agents)\/skills\/[^/]+\/./.test(full.slice(top.length + 1))
  const inCompanySkill = (path: string | undefined) => {
    if (!path || path.startsWith('~') || path.split('/').some(part => part === '.' || part === '..')) return false
    const full = path.startsWith('/') ? path : `${trimSlash(place.cwd)}/${path}`
    return skillUnder(root, full) && skillUnder(place.realPath(root), place.realPath(full))
  }
  const refused = error.split('\n').filter(line => /Operation not permitted/.test(line)).map(refusedPathOf)
  if (refused.length === 0 || !refused.every(inCompanySkill)) return undefined
  return 'Under the sandbox, commands cannot write Skill files (.claude/skills/, .agents/skills/), whatever the member may change. If this command was creating or changing a Skill file in the company folder, use the Edit or Write tool for it instead: that is the intended way, not a way around the sandbox, and the app decides whether this member may change that Skill and explains a refusal. Do not tell the user they lack the right only because this command failed.'
}

/** For the AI after a refused command (Claude's PostToolUseFailure `additionalContext`). */
export function sandboxRefusalContext(violation: SandboxViolation | undefined, concernRead: boolean): string | undefined {
  if (!violation) return undefined
  if (violation.hosts.length) return `The company sandbox refused this connection. Tell the user exactly: ${violation.hosts.map(blockedHostMessage).join(' ')} Do not try another way.`
  if (violation.read || (violation.notPermitted && concernRead)) return `The company sandbox refused this read. Tell the user exactly: ${BLOCKED_READ_MESSAGE} Do not try another way.`
  return undefined
}
