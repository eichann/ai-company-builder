/**
 * Desktop-app build identity, as sent in the X-ACB-Client-Version header.
 *
 * Format (built by client/scripts/build-info.ts):
 *
 *     <semver>+<sha>.<commitDate>
 *     0.0.1+95346af.20261021031200        release build
 *     0.0.1-dev+95346af.20261021031200    `pnpm dev` run
 *
 * - <semver> is client/package.json's version. A `-dev` pre-release tag marks
 *   a development run.
 * - <sha> is the short commit SHA the build was made from ("nogit" when the
 *   build had no git checkout).
 * - <commitDate> is that commit's committer date in UTC, YYYYMMDDHHmmss
 *   (00000000000000 when unknown). It is the commit date rather than the build
 *   time on purpose: rebuilding an old commit today must not look newer than a
 *   build of a later commit.
 *
 * Ordering (compareClientVersions):
 *   1. semver core (major.minor.patch), numerically;
 *   2. semver pre-release: a version without one is newer than the same core
 *      with one (0.0.1-dev < 0.0.1), identifiers compared per semver §11;
 *   3. commit date, as a tiebreak: a later commit is a newer build.
 *   The SHA never orders anything; two builds with the same core, pre-release
 *   and commit date compare equal.
 *
 * client/package.json has said 0.0.1 for every build so far, so in practice the
 * commit date is what orders builds until the version is bumped. Dev runs
 * always rank below a release with the same core, so a developer's dev build
 * never satisfies a "build >= X" gate set from a release.
 */

const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

export interface ParsedClientVersion {
  raw: string
  major: number
  minor: number
  patch: number
  /** Pre-release identifiers, e.g. ['dev']; empty for a release. */
  prerelease: string[]
  /** Short commit SHA, or null when the build metadata does not carry one. */
  sha: string | null
  /** Commit date YYYYMMDDHHmmss (UTC), or null when absent/unknown. */
  commitDate: string | null
  /** True for a `pnpm dev` run. */
  dev: boolean
}

export function parseClientVersion(raw: string | null | undefined): ParsedClientVersion | null {
  if (!raw) return null
  const m = VERSION_RE.exec(raw.trim())
  if (!m) return null
  const prerelease = m[4] ? m[4].split('.') : []
  const build = m[5] ? m[5].split('.') : []
  const sha = build[0] && build[0] !== 'nogit' ? build[0] : null
  const date = build[1] && /^\d{14}$/.test(build[1]) && !/^0+$/.test(build[1]) ? build[1] : null
  return {
    raw: raw.trim(),
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease,
    sha,
    commitDate: date,
    dev: prerelease.includes('dev'),
  }
}

function comparePrereleaseIdentifier(a: string, b: string): number {
  const an = /^\d+$/.test(a)
  const bn = /^\d+$/.test(b)
  if (an && bn) return Math.sign(Number(a) - Number(b))
  if (an) return -1
  if (bn) return 1
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Compare two parsed build identities: negative when a is older than b,
 * positive when newer, 0 when they rank equal. See the module comment.
 */
export function compareClientVersions(a: ParsedClientVersion, b: ParsedClientVersion): number {
  for (const k of ['major', 'minor', 'patch'] as const) {
    if (a[k] !== b[k]) return Math.sign(a[k] - b[k])
  }
  const ap = a.prerelease
  const bp = b.prerelease
  if (ap.length === 0 && bp.length > 0) return 1
  if (ap.length > 0 && bp.length === 0) return -1
  for (let i = 0; i < Math.min(ap.length, bp.length); i++) {
    const c = comparePrereleaseIdentifier(ap[i], bp[i])
    if (c !== 0) return c
  }
  if (ap.length !== bp.length) return Math.sign(ap.length - bp.length)
  // Unknown commit date ranks below any known one.
  const ad = a.commitDate ?? ''
  const bd = b.commitDate ?? ''
  return ad < bd ? -1 : ad > bd ? 1 : 0
}

/** A parsed build as the API sends it (GET /companies/:id/client-activity) and the admin console shows it. */
export interface ClientBuild {
  /** major.minor.patch, with "-<pre-release>" when there is one. */
  semver: string
  sha: string | null
  commitDate: string | null
  dev: boolean
}

export function clientBuildOf(parsed: ParsedClientVersion): ClientBuild {
  const pre = parsed.prerelease.length ? `-${parsed.prerelease.join('.')}` : ''
  return { semver: `${parsed.major}.${parsed.minor}.${parsed.patch}${pre}`, sha: parsed.sha, commitDate: parsed.commitDate, dev: parsed.dev }
}

/** A raw X-ACB-Client-Version as a ClientBuild, or null when it does not parse. */
export function parseClientBuild(raw: string | null | undefined): ClientBuild | null {
  const parsed = parseClientVersion(raw)
  return parsed ? clientBuildOf(parsed) : null
}

/**
 * compareClientVersions for two ClientBuilds (what the API sends instead of
 * the raw version). A semver that does not parse ranks below one that does.
 */
export function compareClientBuilds(a: ClientBuild, b: ClientBuild): number {
  const asParsed = (x: ClientBuild) => {
    const p = parseClientVersion(x.semver)
    return p ? { ...p, commitDate: x.commitDate } : null
  }
  const [pa, pb] = [asParsed(a), asParsed(b)]
  if (!pa || !pb) return pa ? 1 : pb ? -1 : 0
  return compareClientVersions(pa, pb)
}

/** A commit date as builds carry it (YYYYMMDDHHmmss, UTC): what a plugin's `min_app_build` and the gates below name. */
export const COMMIT_DATE_RE = /^\d{14}$/

/**
 * Was build `version` made from a commit at or after `cutoff` (a commit date)? Decided by the commit date alone, as
 * the server's gates are (`server/src/lib/client-version.ts`): the semver has said 0.0.1 for every build. Unknown — no
 * version, one that does not parse, one without a commit date — or no cutoff yet is no.
 */
export function builtSince(version: string | null | undefined, cutoff: string | null): boolean {
  if (cutoff === null) return false
  const parsed = parseClientVersion(version)
  return !!parsed && !!parsed.commitDate && parsed.commitDate >= cutoff
}

/**
 * What a desktop app says it reads, beside its build (`X-ACB-Client-Reads: <word>, <word>`): sent by the app's every
 * request to the server (`client/electron/client-identity.ts`). A build's commit date cannot tell whether it carries
 * some code — a branch made before a change and committed after it, a dev build, `nogit` — so the server gives an
 * answer the app must understand only to an app that says so here. An app before this header says nothing.
 */
export const CLIENT_READS_HEADER = 'X-ACB-Client-Reads'
/** The app reads the interfaces' new names (`work`, `actor`, `artifact`) as their old ones (records.md "Interface names"). */
export const READS_INTERFACE_ALIASES = 'interface-aliases'
/**
 * The app reads 「頼まれています」 (`detail: handed` of 決めること, `DECIDE_DETAILS`) on a row without acceptance, so the server
 * may list another type's work that first came to the member (design 型の型の入れ替え §9-4, `decide-list.md`). An app
 * before 2026-12-11 dropped that detail and said 「引き受けるか決めてください」.
 */
export const READS_DECIDE_HANDED = 'decide-handed'
/** The words this app sends in `X-ACB-Client-Reads`. */
export const CLIENT_READS: readonly string[] = [READS_INTERFACE_ALIASES, READS_DECIDE_HANDED]

/** Does the `X-ACB-Client-Reads` value say `word` (comma-separated, exact words, spaces around ignored)? */
export function clientReads(header: string | null | undefined, word: string): boolean {
  return typeof header === 'string' && header.split(',').some(w => w.trim() === word)
}

/**
 * Committer date (UTC, YYYYMMDDHHmmss) of the first main commit whose desktop app reads the interfaces' new names
 * (`work`, `actor`, `artifact`: design 2026-12-13, `INTERFACE_ALIASES` in record-types.ts) as their old ones. **Null
 * until that commit is on main**: until then every app is sent the old names (`withLegacyInterfaceNames`) and no
 * plugin may write a new one (`plugin-package.ts`). Set it (one line, computed like the server's other gates from the
 * merge commit: `TZ=UTC git log -1 --format=%cd --date=format-local:%Y%m%d%H%M%S <merge>`) once the change is merged.
 */
export const INTERFACE_ALIASES_APP_COMMIT_DATE: string | null = null

/**
 * The refusal of an app older than the minimum: HTTP 426 with this `code` (and a Japanese `error`, `minVersion`,
 * `appDownloadUrl`). The server answers it; the desktop app shows its 「アプリを新しくしてください」 banner on it.
 */
export const APP_UPDATE_REQUIRED = 'APP_UPDATE_REQUIRED'
export const APP_UPDATE_REQUIRED_STATUS = 426

/**
 * The server's minimum app version (`MIN_APP_VERSION`, server.md "The minimum app version"): `major.minor.patch`
 * only, as client/package.json's version is written.
 */
export const MIN_APP_VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

/**
 * Does build `version` meet the minimum (`major.minor.patch`)? Its major.minor.patch alone decides: a pre-release
 * (`-dev`) and the commit date never matter, so a development run of the current version passes. A missing or
 * unparsable version never meets it.
 */
export function meetsMinimumAppVersion(version: string | null | undefined, minimum: string): boolean {
  const parsed = parseClientVersion(version)
  const min = MIN_APP_VERSION_RE.exec(minimum)
  if (!parsed || !min) return false
  const have = [parsed.major, parsed.minor, parsed.patch]
  for (let i = 0; i < 3; i++) {
    const need = Number(min[i + 1])
    if (have[i] !== need) return have[i] > need
  }
  return true
}
