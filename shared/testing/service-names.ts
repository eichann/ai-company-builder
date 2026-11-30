/**
 * The guard "the core names no outside service" (owner decision D13, 2026-11-30; plugins.md "The outside
 * system's name"): the core (`server/src/services`, `routes`, `ports`, `shared/core`, the app) never writes
 * the name of a connected service — not in a condition, not in a sentence for members. A service's way of
 * speaking goes in its declaration or one adapter behind a port; member-facing sentences take its display
 * name; features ask a capability ("a connector that can provide contacts"), never a name.
 *
 * Two tests apply it, each to the tree its CI job runs on: `server/tests/unit/no-service-names.test.ts`
 * (the server's core and `shared/core`) and `client/tests/no-service-names.test.ts` (the app). This module
 * holds the names and how a mention is found, so both count the same way. Node only, for tests.
 */
import fs from 'node:fs'
import path from 'node:path'

/** The services the core must not name (case-insensitive). Add a service here when a connector for it is planned. */
export const SERVICE_NAMES = ['hubspot', 'lstep', 'newtm', 'salesforce', 'kintone'] as const

const NAME_RE = new RegExp(SERVICE_NAMES.join('|'), 'gi')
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
  const found: string[] = []
  for (const m of text.matchAll(NAME_RE)) {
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
    const rel = path.relative(root, file).split(path.sep).join('/')
    if (Object.keys(allowed).some(a => rel === a || (a.endsWith('/') && rel.startsWith(a)))) continue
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
