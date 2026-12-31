/**
 * The guard "the core names no outside service" (owner decision D13, 2026-11-30; plugins.md "The outside
 * system's name"): the core (`server/src/services`, `routes`, `ports`, `shared/core`, the app) never writes
 * the name of a connected service — not in a condition, not in a sentence for members. A service's way of
 * speaking goes in its declaration or one adapter behind a port; member-facing sentences take its display
 * name; features ask a capability ("a connector that can provide contacts"), never a name.
 *
 * Two tests apply it, each to the tree its CI job runs on: `server/tests/unit/no-service-names.test.ts`
 * (the server's core and `shared/core`) and `client/tests/no-service-names.test.ts` (the app). This module
 * holds the names, where each test looks, and how a mention is found, so both count the same way.
 *
 * Google, Slack and Microsoft (owner decision 2026-12-31: all will be supported, so the core speaks in
 * abilities — send mail, post to a chat, put an event on a calendar, read and write files — and each
 * service is a part behind a port) were written into the core before that. Their mentions are counted
 * per file and service in `service-names-baseline.txt`, which only shrinks. Comments and members'
 * sentences count, as for the names above. After removing mentions, in server/:
 * `pnpm tsx ../shared/testing/service-names.ts --update`.
 *
 * Node only, for tests.
 */
import fs from 'node:fs'
import path from 'node:path'
import { compareToBaseline, parseBaseline } from '../design-tokens/design-lint.mjs'

/** The services the core must not name (case-insensitive). Add a service here when a connector for it is planned. */
export const SERVICE_NAMES = ['hubspot', 'lstep', 'newtm', 'salesforce', 'kintone'] as const

const NAME_RE = new RegExp(SERVICE_NAMES.join('|'), 'gi')

/**
 * The services with a baseline, each with the names and product names it goes by. "Teams" is also an
 * ordinary word, so it counts only capitalised (`Teams`, `TEAMS_HOST`, `msTeams`) or as a quoted id
 * (`'teams'`); `teams` in a sentence or a variable is not seen.
 */
export const VENDORS = {
  google: [/googleapis|google/gi],
  gmail: [/gmail/gi],
  slack: [/slack/gi],
  microsoft: [/microsoft|outlook|onedrive|sharepoint|ms[-_]?teams/gi, /(?<![Mm][Ss][-_]?)(?:Teams|TEAMS)|(?<=['"`])teams(?=['"`])/g],
} as const
export type Vendor = keyof typeof VENDORS
const isLetter = (c: string | undefined) => c !== undefined && /[A-Za-z]/.test(c)
const isLower = (c: string | undefined) => c !== undefined && /[a-z]/.test(c)
const isUpper = (c: string | undefined) => c !== undefined && /[A-Z]/.test(c)

/**
 * The mentions of a service name in a text: the name standing as a word of its own — in any case, inside
 * `snake_case`, `SCREAMING_CASE`, `kebab-case`, a path or a sentence, or as a part of a camelCase name
 * (`undoHubspotWrite`, `HubSpotLabel`) — but not as letters inside another word (`approvalStepRefusal`,
 * `BrowserSkillSteps`).
 */
export function serviceNameMentions(text: string): string[] {
  return wordsMatching(text, NAME_RE)
}

/** The mentions of each service with a baseline, found the same way. */
export function vendorMentions(text: string): Record<Vendor, string[]> {
  return Object.fromEntries(Object.entries(VENDORS).map(([v, res]) => [v, res.flatMap(re => wordsMatching(text, re))])) as Record<Vendor, string[]>
}

/** The matches of `re` that stand as a word of their own (see `serviceNameMentions`). */
function wordsMatching(text: string, re: RegExp): string[] {
  const found: string[] = []
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0
    const before = text[at - 1]
    const first = text[at]
    const last = text[at + m[0].length - 1]
    const after = text[at + m[0].length]
    const startsWord = !isLetter(before) || (isLower(before) && isUpper(first))
    const endsWord = !isLetter(after) || (isUpper(after) && isLower(last)) || (isUpper(after) && isUpper(last) && isLower(text[at + m[0].length + 1]))
    if (startsWord && endsWord) found.push(m[0])
  }
  return found
}

/** Every source file (`.ts`, `.tsx`, `.mjs`) under `dir`, skipping `node_modules` and build output. */
export function sourceFilesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).flatMap(name => {
    const p = path.join(dir, name)
    if (fs.statSync(p).isDirectory()) return ['node_modules', 'dist', 'dist-electron', 'out', 'release', 'build'].includes(name) ? [] : sourceFilesUnder(p)
    return /\.(ts|tsx|mjs)$/.test(name) ? [p] : []
  })
}

/** Where one of the two tests looks, and the places there that may name a service by what they are. */
export interface Scope {
  dirs: string[]
  /** Path (or folder ending in `/`) → why it may name services. */
  allowed: Record<string, string>
  skip?: (rel: string) => boolean
}

export const SERVER_SCOPE: Scope = {
  dirs: ['server/src/services', 'server/src/routes', 'server/src/ports', 'server/src/lib', 'shared/core', 'shared/types'],
  allowed: {
    // The key broker's built-in services: the one list of services ACB knows how to send a key to
    // (their label is the display name the rest of the core reads).
    'shared/core/key-broker.ts': 'the built-in key-broker services',
  },
}

export const CLIENT_SCOPE: Scope = {
  dirs: ['client'],
  allowed: {
    // A site's folders: its checkers and declaration, its map and readers, its opened lines (agent-browser.md).
    'client/connectors/': 'a site\'s browser checkers and declaration',
    'client/connector-maps/': 'a site\'s map and its readers',
    'client/browser-lines/': 'a site\'s opened lines (data)',
    // The composition root hands each site's folder to the browser core (which knows no site).
    'client/electron/main.ts': 'the composition root',
    // Test fixtures written by a script, for the plugin trust tests.
    'client/scripts/plugin-trust-fixtures.ts': 'test fixtures',
  },
  skip: rel => rel.startsWith('client/tests/') || /\.(test|spec)\.tsx?$/.test(rel),
}

const relTo = (root: string, file: string) => path.relative(root, file).split(path.sep).join('/')
const isAllowed = (rel: string, allowed: Record<string, string>) => Object.keys(allowed).some(a => rel === a || (a.endsWith('/') && rel.startsWith(a)))

export function scopeFiles(root: string, scope: Scope): string[] {
  return scope.dirs.flatMap(d => sourceFilesUnder(path.join(root, d))).filter(f => !scope.skip?.(relTo(root, f)))
}

type Counts = Record<string, Partial<Record<Vendor, number>>>
export const VENDOR_BASELINE = 'shared/testing/service-names-baseline.txt'

/** file → service → mentions, over the scope's files that may not name services freely. */
export function vendorCounts(root: string, scope: Scope): Counts {
  const counts: Counts = {}
  for (const file of scopeFiles(root, scope)) {
    const rel = relTo(root, file)
    if (isAllowed(rel, scope.allowed)) continue
    const found = Object.entries(vendorMentions(fs.readFileSync(file, 'utf8'))).filter(([, m]) => m.length > 0)
    if (found.length > 0) counts[rel] = Object.fromEntries(found.map(([v, m]) => [v, m.length]))
  }
  return counts
}

/** Where the counts differ from the baseline, either way: empty only when they are the same. */
export function vendorProblems(current: Counts, baseline: Counts): string[] {
  const { grown, moved, shrunk } = compareToBaseline(current, baseline)
  return [
    ...[...grown, ...moved].map(x => `${x.file}: names ${x.rule} ${x.now} time(s) (baseline ${x.before}). Say the ability (mail, chat, calendar, files) or the display name; the service's way of speaking goes in an adapter behind a port`),
    ...shrunk.map(x => `${x.file}: names ${x.rule} ${x.now} time(s), fewer than its baseline ${x.before} — lower ${VENDOR_BASELINE} (in server/: pnpm tsx ../shared/testing/service-names.ts --update)`),
  ]
}

/** The baseline's lines that one test holds: the app's are under client/, every other line is the server test's. */
export function vendorBaseline(root: string, scope: Scope): Counts {
  const all = parseBaseline(fs.readFileSync(path.join(root, VENDOR_BASELINE), 'utf8')) as Counts
  return Object.fromEntries(Object.entries(all).filter(([file]) => file.startsWith('client/') === (scope === CLIENT_SCOPE)))
}

/**
 * The files (repository-relative, `/`-separated) whose mention count differs from what is allowed:
 * a file in `allowed` may name services freely; a file in `known` may name them at most that many times
 * (the list only shrinks: a count that went down must be lowered there, so it cannot grow back); any
 * other file not at all.
 */
export function serviceNameProblems(
  root: string, files: string[], allowed: Record<string, string>, known: Record<string, number>,
): string[] {
  const problems: string[] = []
  const seen = new Set<string>()
  for (const file of files) {
    const rel = relTo(root, file)
    if (isAllowed(rel, allowed)) continue
    const count = serviceNameMentions(fs.readFileSync(file, 'utf8')).length
    if (count === 0 && !(rel in known)) continue
    seen.add(rel)
    const limit = known[rel] ?? 0
    if (count > limit) problems.push(`${rel}: names a service ${count} time(s) (allowed ${limit}). Use the display name, a capability or an adapter behind a port`)
    else if (count < limit) problems.push(`${rel}: names a service ${count} time(s), fewer than its known ${limit} — lower it in the known list`)
  }
  for (const rel of Object.keys(known)) if (!seen.has(rel)) problems.push(`${rel}: in the known list but not found any more — remove it`)
  return problems
}

/** `--update`: writes the baseline from the tree. It refuses to add a mention (a rename or split only moves counts). */
function updateBaseline(root: string): number {
  const file = path.join(root, VENDOR_BASELINE)
  const current: Counts = { ...vendorCounts(root, CLIENT_SCOPE), ...vendorCounts(root, SERVER_SCOPE) }
  if (fs.existsSync(file)) {
    const { grown } = compareToBaseline(current, parseBaseline(fs.readFileSync(file, 'utf8')))
    if (grown.length > 0) {
      for (const x of grown) console.error(`${x.file}: ${x.rule} ${x.before} → ${x.now}`)
      console.error('Not written: the baseline only shrinks.')
      return 1
    }
  }
  const lines = Object.keys(current).sort().map(f => [f, ...Object.entries(current[f]).map(([v, n]) => `${v}=${n}`)].join(' '))
  fs.writeFileSync(file, [
    '# Mentions of Google, Slack and Microsoft in the core and the app, per file (shared/testing/service-names.ts).',
    '# It only shrinks. Never raise a count to get a change through.',
    ...lines,
  ].join('\n') + '\n')
  return 0
}

const script = process.argv[1]
if (script && path.basename(script) === 'service-names.ts' && process.argv.includes('--update')) {
  process.exit(updateBaseline(path.resolve(path.dirname(script), '../..')))
}
