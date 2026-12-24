/**
 * Where the server keeps its data. The one place that reads DATA_DIR and
 * REPOS_DIR from the environment.
 *
 * Read once, when this module is first imported: src/index.ts imports
 * ./env (which loads .env) before anything else, and the tests set both
 * variables in tests/setup.ts before importing server code.
 *
 *   DATA_DIR      default <cwd>/data
 *   REPOS_DIR     the bare repositories; default <DATA_DIR>/repos
 *   COMPANY_CREATION_POLICY, OPERATOR_USER_IDS  who may create companies (below)
 *
 * <DATA_DIR>/workdirs held the server's working clones until department and
 * seeding commits moved into the bare repositories (lib/bare-commit.ts).
 * Nothing uses it any more; a leftover one can be deleted.
 */
import { join } from 'path'
import { GOOGLE_HOSTS } from '../../shared/core/google'
import { SLACK_HOSTS } from '../../shared/core/slack'
import { MIN_APP_VERSION_RE } from '../../shared/core/client-version'

export const DATA_DIR = process.env.DATA_DIR || join(process.cwd(), 'data')
export const REPOS_DIR = process.env.REPOS_DIR || join(DATA_DIR, 'repos')

/** The application database (better-sqlite3, src/db). */
export const APP_DB_PATH = join(DATA_DIR, 'app.sqlite')
/** Better Auth's database (users, sessions). */
export const AUTH_DB_PATH = join(DATA_DIR, 'auth.sqlite')

/**
 * The holding place's contents (private-folders.md "Holding: the member's upload"):
 * `<HOLDING_DIR>/<companyId>/<itemId>/<sha256>`, never served by path. Default
 * <DATA_DIR>/holding, so it lives in the data volume and its backups.
 */
export const HOLDING_DIR = process.env.HOLDING_DIR?.trim() || join(DATA_DIR, 'holding')

/**
 * The key broker's key-encryption key (KEK): a file holding 32 random bytes
 * as base64 (`src/cli/generate-broker-kek.ts` writes one). Unset → the broker
 * is off. Keep it outside the repository and outside DATA_DIR (so a database
 * backup never contains it), owner-only (0600), mounted read-only
 * (.claude/rules/key-broker.md). Never generated automatically.
 */
export const BROKER_KEK_FILE = process.env.BROKER_KEK_FILE?.trim() || null

/**
 * Where the KEK that wraps new secrets is: `file` (BROKER_KEK_FILE, the default) or `kms` (a symmetric key in AWS
 * KMS: BROKER_KMS_KEY_ARN, with the access key in BROKER_KMS_CREDENTIALS_FILE). While secrets are moved from one to
 * the other both are configured: the other one only opens what it wrapped (composition/broker-cipher.ts, which
 * turns the broker off on an unknown value or a half-made setting, never falling back to the file).
 */
export const BROKER_KEK_SOURCE = process.env.BROKER_KEK_SOURCE?.trim() || 'file'
export const BROKER_KMS_KEY_ARN = process.env.BROKER_KMS_KEY_ARN?.trim() || null
export const BROKER_KMS_CREDENTIALS_FILE = process.env.BROKER_KMS_CREDENTIALS_FILE?.trim() || null

/**
 * The plugin shelf (「プラグインの棚」, milestone 3, `.claude/rules/plugins.md`):
 * a folder of connector plugin packages, one `<id>@<version>/` folder each,
 * put there by the operator (div). Read at startup. Unset → an empty shelf.
 * Outside DATA_DIR (it is the server's software, not a company's data). A
 * file `stopped` in it lists packages stopped for every company (one `id` or
 * `id@version` per line), read on every plugin call.
 */
export const PLUGINS_DIR = process.env.PLUGINS_DIR?.trim() || null

/**
 * The user manual's built site (`src/cli/build-manual.ts`; server.md "The user manual"), served
 * at /manual/. Read per call (tests point it at a site of their own). Default `<cwd>/manual-site`:
 * `/app/manual-site` in the image, `server/manual-site` after `pnpm manual:build`.
 */
export function manualDir(): string {
  return process.env.MANUAL_DIR?.trim() || join(process.cwd(), 'manual-site')
}

/**
 * The administrator guide's built site (`src/cli/build-manual.ts manual-admin`; server.md "The
 * administrator guide"), served at /manual-admin/ to owners and admins. Read per call. Default
 * `<cwd>/manual-admin-site`: `/app/manual-admin-site` in the image, `server/manual-admin-site`
 * after `pnpm manual-admin:build`.
 */
export function manualAdminDir(): string {
  return process.env.MANUAL_ADMIN_DIR?.trim() || join(process.cwd(), 'manual-admin-site')
}

/** Lifetime of a broker token in minutes (clamped to 15–60 by shared/core/key-broker.ts; default 30). */
export const BROKER_TOKEN_TTL_MINUTES = Number(process.env.BROKER_TOKEN_TTL_MINUTES) || 30

/**
 * The deployment's cloud runner key (クラウド実行 Level 1, `X-ACB-Runner-Key`): set on the server and in the runner's Worker,
 * never in a sandbox the AI reads. Unset (or shorter than 32 characters): no runner is taken. Read at each call.
 */
export function cloudRunnerKey(): string | null {
  const key = process.env.CLOUD_RUNNER_KEY?.trim() ?? ''
  return key.length >= 32 ? key : null
}

/**
 * The member runners' Worker (クラウド実行, runner/cloudflare): its URL and ACB's Ed25519 signing key (PKCS#8 DER, base64;
 * the Worker holds the public key). Both set: the dispatch starts runners; either missing: cloud runs are not set up.
 */
export function cloudRunnerSetup(): { url: string; signingKey: string; acbOrigin: string } | null {
  const url = process.env.CLOUD_RUNNER_URL?.trim() ?? ''
  const signingKey = process.env.CLOUD_RUNNER_SIGNING_KEY?.trim() ?? ''
  if (!/^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?\/?$/.test(url) || signingKey.length < 40 || cloudRunnerKey() === null) return null
  return { url, signingKey, acbOrigin: publicUrl() }
}

/** The relay's largest request body in MB (default 100; key-broker.md). */
export const BROKER_MAX_REQUEST_MB = Number(process.env.BROKER_MAX_REQUEST_MB) || 100

/** How long the relay waits for an upstream's response headers, in seconds (default 600: long AI answers). */
export const BROKER_UPSTREAM_TIMEOUT_SECONDS = Number(process.env.BROKER_UPSTREAM_TIMEOUT_SECONDS) || 600

/**
 * Whether a key is checked once when it is registered or replaced (one free,
 * read-only request to the service's fixed host; key-broker.md). `off` for a
 * server that cannot reach the internet, and in the test suite. Default on.
 */
export const BROKER_KEY_CHECK = process.env.BROKER_KEY_CHECK?.trim().toLowerCase() !== 'off'

/** Where the relay's day (daily caps) begins, as minutes east of UTC (default 540 = Japan). */
export const BROKER_DAY_UTC_OFFSET_MINUTES = Number.isFinite(Number(process.env.BROKER_DAY_UTC_OFFSET_MINUTES)) && process.env.BROKER_DAY_UTC_OFFSET_MINUTES
  ? Number(process.env.BROKER_DAY_UTC_OFFSET_MINUTES)
  : 540

/** A member's sends through ACB per company day when `MAIL_DAILY_SEND_LIMIT` says nothing usable (owner decision 2026-12-14). */
export const MAIL_DAILY_SEND_LIMIT_DEFAULT = 300

/**
 * How many sends (mails and Slack replies, outbound-mail.md "Daily send limit") one member may start per company day:
 * `MAIL_DAILY_SEND_LIMIT` (1–100000), else the default — never unlimited. Read once when the app is built.
 */
export function mailDailySendLimit(env: Readonly<Record<string, string | undefined>> = process.env): number {
  return wholeNumberSetting(env, 'MAIL_DAILY_SEND_LIMIT', 1, 100_000, MAIL_DAILY_SEND_LIMIT_DEFAULT)
}

/** A whole-number env setting within min–max; anything else (unset, blank, a typo, out of range) is the fallback. */
function wholeNumberSetting(env: Readonly<Record<string, string | undefined>>, name: string, min: number, max: number, fallback: number): number {
  const raw = env[name]
  const n = Number(raw)
  return raw !== undefined && raw.trim() !== '' && Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback
}

/**
 * Who may create companies: `operator` (default), later `approved` /
 * `self_serve` (services/company-creation-policy.ts). Raw value; the
 * composition root parses it and refuses to start on an unknown or
 * not-yet-implemented one.
 */
export const COMPANY_CREATION_POLICY = process.env.COMPANY_CREATION_POLICY?.trim() || null

/**
 * Server operators: the accounts (Better Auth user ids, comma-separated) that
 * may create companies once the first company exists (services/companies.ts
 * `mayCreate`). Ids, not emails: sign-up through an invitation does not verify
 * the address, so an email listed before its account exists could be claimed
 * by any invitee. Read on every call (cheap), so tests can set it at run time;
 * the server reads it again after a restart like every other setting.
 * A signed-in operator finds their id at GET /api/me.
 */
export function operatorUserIds(): ReadonlySet<string> {
  return new Set((process.env.OPERATOR_USER_IDS ?? '').split(',').map(s => s.trim()).filter(Boolean))
}

/** A company's bare repository; the id is reduced to [A-Za-z0-9_-]. */
export function companyRepoPath(companyId: string): string {
  return join(REPOS_DIR, `${companyId.replace(/[^a-zA-Z0-9_-]/g, '')}.git`)
}

/**
 * Practice upstreams (staging only): requests for a service go to a practice
 * copy on this machine instead of the real one — per service, each switched
 * on by its own variable, so one practice service never redirects another:
 *   ACB_FAKE_HUBSPOT_URL  the key broker's HubSpot (relay, key check, connector) → `pnpm fake:hubspot`
 *   ACB_FAKE_GOOGLE_URL   every Google host of the Google connection → `pnpm fake:google`
 *                         (google-connector.md; the browser's sign-in page too)
 *   ACB_FAKE_SLACK_URL    slack.com (the Slack connection) → `pnpm fake:slack`
 *                         (slack-connector.md; the browser's sign-in page too)
 *   ACB_FAKE_PORTAL_URL   a contract-3 connector's host → `pnpm fake:portal`. That host is named by
 *                         ACB_FAKE_PORTAL_HOST and its key-broker service by ACB_FAKE_PORTAL_SERVICE
 *                         (default `portal`): a real service's host is not written in this public code
 * Server-wide, never per company: a company able to change where a service
 * goes could make the server send its key to another company's or an
 * internal address.
 *
 * Effective only when ALL hold, so one stray variable cannot switch it on in
 * production:
 *   ACB_ALLOW_FAKE_UPSTREAMS=1   the explicit staging marker
 *   NODE_ENV is not `production`
 *   PUBLIC_URL (default http://localhost:3001) is on this machine (localhost / loopback)
 *   each URL: http(s)://<127.0.0.1 | [::1] | localhost | host.docker.internal>[:port], nothing more
 * Anything set but not effective is reported (`ignored`) and changes nothing.
 * The production compose file passes none of these variables.
 */
export interface PracticeUpstream {
  service: string
  /** The real host the service's requests name (they keep naming it; only the connection moves). */
  host: string
  target: { protocol: 'http:' | 'https:'; hostname: string; port: number }
}

export type PracticeUpstreams =
  | { state: 'off' }
  | { state: 'ignored'; reason: string }
  | { state: 'on'; upstreams: PracticeUpstream[] }

const PRACTICE_TARGET_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost', 'host.docker.internal'])
const LOCAL_PUBLIC_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost'])

/** Each practice variable → the service it redirects and the real hosts it covers. */
const PRACTICE_VARIABLES: ReadonlyArray<{ variable: string; service: string; hosts: readonly string[] }> = [
  { variable: 'ACB_FAKE_HUBSPOT_URL', service: 'hubspot', hosts: ['api.hubapi.com'] },
  { variable: 'ACB_FAKE_GOOGLE_URL', service: 'google', hosts: GOOGLE_HOSTS },
  { variable: 'ACB_FAKE_SLACK_URL', service: 'slack', hosts: SLACK_HOSTS },
]

/** A host name, nothing around it. */
const PRACTICE_HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/
const PRACTICE_SERVICE_RE = /^[a-z][a-z0-9-]{0,39}$/

export function practiceUpstreamsFrom(env: Readonly<Record<string, string | undefined>>): PracticeUpstreams {
  const portalHost = env.ACB_FAKE_PORTAL_HOST?.trim().toLowerCase() ?? ''
  const portalService = env.ACB_FAKE_PORTAL_SERVICE?.trim() || 'portal'
  const variables = [...PRACTICE_VARIABLES, { variable: 'ACB_FAKE_PORTAL_URL', service: portalService, hosts: [portalHost] }]
  const set = variables.filter(v => env[v.variable]?.trim())
  if (set.length === 0) return { state: 'off' }
  if (env.ACB_ALLOW_FAKE_UPSTREAMS?.trim() !== '1') return { state: 'ignored', reason: 'ACB_ALLOW_FAKE_UPSTREAMS=1 is not set' }
  if (env.NODE_ENV?.trim().toLowerCase() === 'production') return { state: 'ignored', reason: 'NODE_ENV is production' }
  let publicHost: string
  try {
    publicHost = new URL(env.PUBLIC_URL?.trim() || 'http://localhost:3001').hostname.toLowerCase()
  } catch {
    return { state: 'ignored', reason: 'PUBLIC_URL is not a URL' }
  }
  if (!LOCAL_PUBLIC_HOSTS.has(publicHost)) return { state: 'ignored', reason: 'PUBLIC_URL is not on this machine' }
  if (env.ACB_FAKE_PORTAL_URL?.trim()) {
    if (!PRACTICE_HOST_RE.test(portalHost)) return { state: 'ignored', reason: 'ACB_FAKE_PORTAL_HOST must be a host name' }
    // A built-in service keeps its own variable: this one never takes over HubSpot, Google or Slack.
    if (!PRACTICE_SERVICE_RE.test(portalService) || PRACTICE_VARIABLES.some(v => v.service === portalService || v.hosts.includes(portalHost))) {
      return { state: 'ignored', reason: 'ACB_FAKE_PORTAL_SERVICE / _HOST must not be a built-in practice service' }
    }
  }
  const upstreams: PracticeUpstream[] = []
  for (const v of set) {
    let url: URL
    try {
      url = new URL(env[v.variable]!.trim())
    } catch {
      return { state: 'ignored', reason: `${v.variable} is not a URL` }
    }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !PRACTICE_TARGET_HOSTS.has(url.hostname.toLowerCase())
      || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
      return { state: 'ignored', reason: `${v.variable} must be http(s)://127.0.0.1, localhost or host.docker.internal with a port only` }
    }
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80
    const target = { protocol: url.protocol as 'http:' | 'https:', hostname: url.hostname.toLowerCase(), port }
    for (const host of v.hosts) upstreams.push({ service: v.service, host, target: { ...target } })
  }
  return { state: 'on', upstreams }
}

/** This server's practice upstreams (read once at startup; `src/index.ts` logs the state). */
export const PRACTICE_UPSTREAMS = practiceUpstreamsFrom(process.env)

/**
 * The waits around a Google document's baseline right after ACB put it (google-drive.md "A Google document's own
 * changes"; `DriveDocTiming` in services/google-drive.ts), read per use, each an integer in its range or its default:
 * `ACB_DRIVE_DOC_SETTLE_MS` (between the two exports and before an export's retry; 0–10000, 1500),
 * `ACB_DRIVE_DOC_QUIET_MS` (after the upload answer, before the first read; 0–20000, 8000),
 * `ACB_DRIVE_DOC_GAP_MS` (between two reads that must agree; 0–10000, 2000),
 * `ACB_DRIVE_DOC_BUDGET_MS` (after the upload answer, the observation gives up; 0–25000, 25000 — the document's times
 * must lie within 30 s of the answer, so a longer one could not help). Worst case well inside the app's 120 s put timeout.
 * Tests set their own.
 */
export function driveDocTiming(env: Readonly<Record<string, string | undefined>> = process.env): { settleMs: number; quietMs: number; gapMs: number; budgetMs: number } {
  const read = (name: string, max: number, fallback: number) => {
    const raw = env[name]
    const n = Number(raw)
    return raw !== undefined && Number.isInteger(n) && n >= 0 && n <= max ? n : fallback
  }
  return {
    settleMs: read('ACB_DRIVE_DOC_SETTLE_MS', 10_000, 1500),
    quietMs: read('ACB_DRIVE_DOC_QUIET_MS', 20_000, 8000),
    gapMs: read('ACB_DRIVE_DOC_GAP_MS', 10_000, 2000),
    budgetMs: read('ACB_DRIVE_DOC_BUDGET_MS', 25_000, 25_000),
  }
}

/**
 * The limits of streaming a picked Drive video (google-drive.md "Streaming a picked video"), read per use. Each can be
 * lowered (or raised within its bound) by its variable; anything else falls back to the default.
 * - chunkBytes: at most this many bytes per answer, whatever range was asked (a shorter 206 is valid);
 * - memberDayBytes / companyDayBytes: bytes served per member and per company in a day (the key broker's day);
 * - memberStreams: answers being streamed to one member at once;
 * - memberPerMinute: requests of one member in a minute;
 * - sessionIdleMs: a viewing session (member × file) ends after this long without a request (its one log line then);
 * - answerMs: an answer ends (its slot released, its unsent bytes given back) this long after it started, read or not.
 */
const MIB = 1024 * 1024
const GIB = 1024 * MIB

export function driveViewLimits(env: Readonly<Record<string, string | undefined>> = process.env): {
  chunkBytes: number; memberDayBytes: number; companyDayBytes: number; memberStreams: number; memberPerMinute: number; sessionIdleMs: number; answerMs: number
} {
  const read = (name: string, min: number, max: number, fallback: number) => {
    const raw = env[name]
    const n = Number(raw)
    return raw !== undefined && Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback
  }
  return {
    chunkBytes: read('ACB_DRIVE_VIEW_CHUNK_BYTES', 1, 64 * MIB, 8 * MIB),
    memberDayBytes: read('ACB_DRIVE_VIEW_MEMBER_DAY_BYTES', 1, 1024 * GIB, 3 * GIB),
    companyDayBytes: read('ACB_DRIVE_VIEW_COMPANY_DAY_BYTES', 1, 64 * 1024 * GIB, 50 * GIB),
    memberStreams: read('ACB_DRIVE_VIEW_MEMBER_STREAMS', 1, 64, 4),
    memberPerMinute: read('ACB_DRIVE_VIEW_MEMBER_PER_MINUTE', 1, 10_000, 120),
    sessionIdleMs: read('ACB_DRIVE_VIEW_SESSION_IDLE_MS', 1, 24 * 60 * 60 * 1000, 10 * 60 * 1000),
    answerMs: read('ACB_DRIVE_VIEW_ANSWER_MS', 1, 10 * 60 * 1000, 120_000),
  }
}

/**
 * The address browsers reach this server at (Google's redirect URI is built
 * from it). Read per call; default http://localhost:3001, no trailing slash.
 */
export function publicUrl(): string {
  return (process.env.PUBLIC_URL?.trim() || 'http://localhost:3001').replace(/\/+$/, '')
}

/**
 * Where members download the desktop app (Mac), shown on the invitation page after joining
 * (`APP_DOWNLOAD_URL`, e.g. a release's .dmg). Only an https URL without credentials is used;
 * anything else is null (the page then says to get the app from the admin). Read per call.
 */
export function appDownloadUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.APP_DOWNLOAD_URL?.trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' || url.username || url.password) return null
    return url.toString()
  } catch {
    return null
  }
}

/**
 * The oldest desktop app this server still answers (`MIN_APP_VERSION`, e.g. `0.8.0`; server.md "The minimum app
 * version"). Unset or empty = off (every app answered, as before). Anything but `major.minor.patch` throws: index.ts
 * reads it at start, so a mistyped value stops the server instead of locking every member out or doing nothing.
 * Read per call (tests set it).
 */
export function minAppVersion(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const raw = env.MIN_APP_VERSION?.trim()
  if (!raw) return null
  if (!MIN_APP_VERSION_RE.test(raw)) throw new Error('MIN_APP_VERSION must be major.minor.patch (e.g. 0.8.0), or empty for no minimum')
  return raw
}

/**
 * `TRUSTED_PROXIES`: the peers whose `X-Forwarded-For` names the client (default loopback). Read by the webhook
 * intake's and the Slack events' address limits and by sign-in's per-address limit (lib/address-limit.ts
 * `withClientAddress`): one list, so every limit counts a client the same way (deployment.md).
 */
export function trustedProxies(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  const proxies = (env.TRUSTED_PROXIES ?? '').split(',').map(s => s.trim()).filter(Boolean)
  return proxies.length > 0 ? proxies : ['127.0.0.1', '::1']
}

/**
 * The address limit in front of the webhook intake (webhooks.md "The address limit"), read once when the app is built.
 * - `ACB_WEBHOOK_FAILURES_PER_MINUTE` (1–100000, 60): requests per client address in a minute that may end refused
 *   (401 / 400 / 413 / 404 …) or still be running; a burst of a whole minute's worth is allowed;
 * - `ACB_WEBHOOK_REQUESTS_PER_MINUTE` (1–1000000, 600): all requests per client address in a minute;
 * - `ACB_WEBHOOK_LIMIT_ADDRESSES` (100–1000000, 10000): addresses remembered at once (the least recently seen goes);
 * - `TRUSTED_PROXIES` (comma-separated IPs or CIDRs; default `127.0.0.1,::1`): peers whose `X-Forwarded-For` is read.
 *   Behind Docker's published port the peer is the compose network's gateway, so the compose files set the private
 *   ranges Docker hands out (deployment.md).
 */
export function webhookAddressLimits(env: Readonly<Record<string, string | undefined>> = process.env): {
  failuresPerMinute: number; requestsPerMinute: number; maxAddresses: number; trustedProxies: string[]
} {
  const read = (name: string, min: number, max: number, fallback: number) => wholeNumberSetting(env, name, min, max, fallback)
  return {
    failuresPerMinute: read('ACB_WEBHOOK_FAILURES_PER_MINUTE', 1, 100_000, 60),
    requestsPerMinute: read('ACB_WEBHOOK_REQUESTS_PER_MINUTE', 1, 1_000_000, 600),
    maxAddresses: read('ACB_WEBHOOK_LIMIT_ADDRESSES', 100, 1_000_000, 10_000),
    trustedProxies: trustedProxies(env),
  }
}

/**
 * The limits on receiving a push (push-check.md "Limits on receiving", owner decision 2026-12-14):
 * - `PUSH_MAX_SIZE` (default `20GB`): one push's data at most; git-http hands it to every receive-pack as
 *   `receive.maxInputSize`, so git stops reading there (chunked uploads included) and nothing lands.
 * - `PUSH_MIN_FREE_DISK` (default `10GB`): no push is received while the disk holding REPOS_DIR has less free.
 * A size is a whole number with an optional unit `KB` / `MB` / `GB` / `TB` (1024-based; no unit = bytes), above 0
 * (git reads 0 as "no limit"). Anything else throws: index.ts reads it at start, so a typo stops the server instead of
 * leaving pushes unlimited. Read per call (tests set their own).
 */
export function pushLimits(env: Readonly<Record<string, string | undefined>> = process.env): { maxPushBytes: number; minFreeDiskBytes: number } {
  return {
    maxPushBytes: sizeSetting(env, 'PUSH_MAX_SIZE', 20 * GIB),
    minFreeDiskBytes: sizeSetting(env, 'PUSH_MIN_FREE_DISK', 10 * GIB),
  }
}

const SIZE_UNITS: Record<string, number> = { '': 1, B: 1, KB: 1024, MB: MIB, GB: GIB, TB: 1024 * GIB }

function sizeSetting(env: Readonly<Record<string, string | undefined>>, name: string, fallback: number): number {
  const raw = env[name]?.trim()
  if (!raw) return fallback
  const m = /^(\d+)\s*([A-Za-z]*)$/.exec(raw)
  const unit = m ? SIZE_UNITS[m[2].toUpperCase()] : undefined
  const bytes = m && unit !== undefined ? Number(m[1]) * unit : NaN
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error(`${name} must be a size above 0 such as 20GB or 500MB, or empty for the default`)
  return bytes
}
