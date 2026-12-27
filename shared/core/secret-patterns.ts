/**
 * Secrets nobody may share (the push checker's [SECRET_DETECTED], `.claude/rules/push-check.md`
 * "Secrets"): one list for the push checker (`server/src/lib/push-check/rules.ts`, which applies
 * it to git's raw bytes — the patterns are ASCII, so bytewise and text matching agree), the
 * server's Skill shelf (a file of a Skill, an instruction text or a rule file) and the holding
 * place of private folders (private-folders.md "Holding: the member's upload"), which never keeps
 * a secret's content.
 *
 * A pattern stops a member's sync when it matches, so it matches what a key looks like, not only how one starts: ordinary
 * text ("task-management-…", code that names a PEM header) must pass (server/tests/unit/secret-patterns.test.ts).
 *
 * Pure: imports nothing.
 */

/**
 * `sk-<kind>-` and a long random part: at least 40 characters with a digit and a capital among them. Not the end of
 * another word ("desk-proj-…"); after an escaped line break it is a start all the same.
 */
const NAMED_SK_KEY = /(?:(?<![0-9A-Za-z])|(?<=\\[nrt]))sk-(?:ant|proj|svcacct|admin)-(?=[\w-]{0,200}[0-9])(?=[\w-]{0,200}[A-Z])[\w-]{40}/
/**
 * A key's own first line: the header ends its line, or the key follows it (written on one line, as in JSON). Code that only
 * names the header, a quote right after it, is not one.
 */
const PEM_KEY = /-----BEGIN (?:ENCRYPTED )?PRIVATE KEY-----(?:[ \t]*(?:[\r\n]|$)|(?:\\+[nr]|[ \t])*[0-9A-Za-z+/]{16})/

/** One kind of key by either shape: a report names a file once per kind. */
const either = (a: RegExp, b: RegExp) => new RegExp(`${a.source}|${b.source}`)

export const SECRET_PATTERNS: ReadonlyArray<{ name: string; re: RegExp }> = [
  { name: 'AWS Access Key ID', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'Private Key', re: either(/-----BEGIN (RSA|EC|OPENSSH|DSA|PGP) PRIVATE KEY-----/, PEM_KEY) },
  { name: 'GitHub Personal Access Token', re: /ghp_[0-9a-zA-Z]{36}/ },
  { name: 'GitHub OAuth Token', re: /gho_[0-9a-zA-Z]{36}/ },
  { name: 'GitHub Fine-grained PAT', re: /github_pat_[0-9a-zA-Z_]{22,}/ },
  { name: 'OpenAI/Anthropic API Key', re: either(/sk-[a-zA-Z0-9]{20,}/, NAMED_SK_KEY) },
  { name: 'Slack Token', re: /xox[bpsa]-[0-9a-zA-Z-]{10,}/ },
  { name: 'Google API Key', re: /AIza[0-9A-Za-z_-]{35}/ },
]

/** The first secret pattern found anywhere in `text` (its name), or null. */
export function secretIn(text: string): string | null {
  for (const p of SECRET_PATTERNS) if (p.re.test(text)) return p.name
  return null
}

/**
 * A settings file that holds secrets by its name: `.env` and `.env.<anything>` (A–Z folded),
 * except the shared templates `.env.example` / `.env.sample` — the same names the company
 * folder's `.gitignore` keeps local (client/electron/sync/git-sync.ts). `path` is '/'-separated;
 * only its last segment counts.
 */
export function isSecretFileName(path: string): boolean {
  const name = (path.split('/').pop() ?? '').replace(/[A-Z]+/g, m => m.toLowerCase())
  if (name === '.env.example' || name === '.env.sample') return false
  return name === '.env' || name.startsWith('.env.')
}
