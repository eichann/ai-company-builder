/**
 * The push rules as pure functions (no git, no I/O).
 *
 * Ported from the shell pre-receive hook (kept for reference and the
 * differential test at server/tests/fixtures/pre-receive-hook.legacy.sh).
 * The hook ran every text tool under LC_ALL=C, so its matching was bytewise
 * and its case-insensitivity covered A–Z only. To keep exactly that, path
 * lists and diff lines are handled here as *byte strings*: Buffers decoded as
 * latin1, one char per byte (never UTF-8 decoded, so no byte is replaced or
 * re-normalised). With patterns written in ASCII:
 * - JS `i` without `u` folds only ASCII letters against ASCII pattern letters
 *   (a non-ASCII char never canonicalises to an ASCII one), i.e. `grep -i`
 *   in the C locale;
 * - the default sort compares UTF-16 code units = bytes, i.e. `sort` in C.
 * The skill auto-run check is the exception: it was JavaScript already and
 * decoded paths and contents as UTF-8; that is kept as it was.
 *
 * foldAsciiCase below is the bytewise twin of shared/core/paths.ts
 * foldAsciiCase (same A–Z range, applied to git's raw bytes without NFC) —
 * a separate copy on purpose; client/tests/rule-parity-names.test.ts pins
 * the equivalence on NFC input.
 */
import { AGENT_CONFIG_PATTERN, AGENT_FOLDER_PATTERN } from '../../../shared/core/agent-config'
import { INSTRUCTION_FILE_NAMES, RULES_FILE_PATTERN } from '../../../shared/core/instruction-files'
import { SKILL_FOLDER_PATTERN } from '../../../shared/core/skill-files'
import { autorunFindingsInText } from '../../../shared/core/skill-autorun'
import { SECRET_PATTERNS } from '../../../shared/core/secret-patterns'
import { diskKey, lookalikeKey, pathKey } from '../../../shared/core/paths'
import { isLocalOnlyPath, isPersonalFolderPath } from '../../../shared/core/local-folders'

export const ZERO_SHA = '0000000000000000000000000000000000000000'
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

/** Byte string of a UTF-8 text (for messages written next to raw bytes). */
export function utf8Bytes(text: string): string {
  return Buffer.from(text, 'utf8').toString('latin1')
}

/** `sort -u` under LC_ALL=C. */
export function sortUnique(lines: string[]): string[] {
  return [...new Set(lines)].sort()
}

/** Lines of a `$(...)`-captured list: split on "\n", empty lines dropped. */
export function nonEmptyLines(text: string): string[] {
  return text.split('\n').filter(l => l.length > 0)
}

/** Order-preserving de-duplication of non-empty lines (the hook's `awk '!seen[$0]++'`). */
export function dedupe(lines: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const l of lines) {
    if (l.length === 0 || seen.has(l)) continue
    seen.add(l)
    out.push(l)
  }
  return out
}

/** UTF-8 text of a byte string. */
function textOf(bytes: string): string {
  return Buffer.from(bytes, 'latin1').toString('utf8')
}

/**
 * Does this path (a byte string) name something protected by `re`, as spelled
 * or as a disk or tool could read it? `.claude/ſkills/x`, `.mcp.jſon` and
 * `.claude/hooKs/x` are other paths to git and to the bytewise match, and the
 * real ones on a Mac (APFS folds ſ and K). ASCII paths are decided bytewise.
 */
export function namesProtected(re: RegExp, line: string): boolean {
  return re.test(line) || (/[\x80-\xff]/.test(line) && re.test(lookalikeKey(textOf(line))))
}

// ----------------------------------------------------------------------------
// Agent-execution config (owner/admin only)
// ----------------------------------------------------------------------------

/**
 * Claude Code runs commands from these files without asking (hooks, MCP
 * servers, statusLine, apiKeyHelper, env ...). Case-insensitive (macOS and
 * Windows read .Claude/Settings.json as .claude/settings.json); a file or
 * symlink named `.claude` itself counts too (a link to another folder would
 * otherwise create a .claude around the check).
 *
 * Codex's project layer is the whole `.codex/` folder, at any depth (it
 * walks from the project root to the working directory): `config.toml`
 * (sandbox / permission profiles, network, MCP servers, inline hooks),
 * `hooks.json`, `rules/`, `agents/` — loaded without a prompt once the
 * member trusts the folder. Protected as a whole, and a file or symlink
 * named `.codex` too, like `.claude`.
 *
 * The pattern is shared/core/agent-config.ts's (the app's chat guard asks the
 * same copy); ASCII, so this bytewise `i` match equals the core's.
 */
export const PROTECTED_RE = new RegExp(AGENT_CONFIG_PATTERN, 'i')

/**
 * Default-deny (2026-11-05): everything else in `.claude/` and Codex's
 * `.agents/` (and a file or symlink named `.agents`) is owner/admin only too,
 * so a file kind an agent starts to load later is protected from the start.
 * Skill files and instruction files there keep their own, wider rules below.
 */
export const AGENT_FOLDER_RE = new RegExp(AGENT_FOLDER_PATTERN, 'i')

/** Named agent config (any role but owner/admin is refused). */
export function protectedPaths(changedLines: string[]): string[] {
  return sortUnique(changedLines.filter(l => namesProtected(PROTECTED_RE, l)))
}

/**
 * The rest of `.claude/` and `.agents/`: not named config, not a skill file,
 * not an instruction file (shared/core/agent-config.ts isAgentConfig).
 */
export function agentFolderPaths(changedLines: string[]): string[] {
  return sortUnique(changedLines.filter(l => namesProtected(AGENT_FOLDER_RE, l)
    && !namesProtected(PROTECTED_RE, l)
    && !namesProtected(SKILL_DIR_RE, l)
    && !namesProtected(INSTRUCTION_FILE_RE, l)))
}

/**
 * The company's type definitions (light ontology 4-1, `.claude/rules/records.md`):
 * `.acb/types/` at the repository root, and a file or symlink named `.acb`
 * there (it would put another folder in its place). They decide what every
 * record is and what the state engine lets anyone do with it, so only owners
 * and admins add, change or delete them (owner decision 0.23-3).
 * Case-insensitive like the agent config above.
 */
export const RECORD_TYPES_RE = /^\.acb\/types(\/|$)|^\.acb$/i

export function recordTypePaths(changedLines: string[]): string[] {
  return sortUnique(changedLines.filter(l => namesProtected(RECORD_TYPES_RE, l)))
}

/** A definition file the index reads (`.acb/types/<name>.md`, exact spelling). */
export const RECORD_TYPE_FILE_RE = /^\.acb\/types\/[^/]+\.md$/

/**
 * Instruction files Claude Code (CLAUDE.md, CLAUDE.local.md) and Codex
 * (AGENTS.md, and AGENTS.override.md, which Codex reads in its place) load into every chat in or below their folder, at any depth,
 * case-insensitive. Whoever writes one steers every teammate's AI there (a
 * prompt injection that runs with the member's permissions), so they are
 * protected like agent config — with one difference (owner decision 案B):
 * a department manager may change the ones inside their own department
 * folder. CLAUDE.local.md is personal by convention (normally gitignored),
 * but once committed it is loaded exactly like CLAUDE.md for everyone, so it
 * gets the same protection — not a blanket refusal, which current apps
 * could not recover from (PROTECTED_CONFIG they can: restore the server's
 * version).
 *
 * The Markdown files of `.claude/rules/` count too: Claude Code loads them
 * like CLAUDE.md.
 *
 * The names come from shared/core/instruction-files.ts (the app's chat guard
 * uses the same list); they are ASCII, so this bytewise, ASCII-only `i`
 * match equals the core's A–Z-folded comparison.
 */
export const INSTRUCTION_FILE_RE = new RegExp(
  `(^|/)(${INSTRUCTION_FILE_NAMES.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$|${RULES_FILE_PATTERN}`,
  'i',
)

export function instructionFilePaths(changedLines: string[]): string[] {
  return sortUnique(changedLines.filter(l => namesProtected(INSTRUCTION_FILE_RE, l)))
}

// ----------------------------------------------------------------------------
// Local-only folders (.backups, .workspace — never shared)
// ----------------------------------------------------------------------------

/**
 * Sync keeps conflict backups in `.backups/` and the AI's scratch files in
 * `.workspace/` (both in the essential .gitignore patterns, any depth). A
 * commit that adds or changes something inside one — made by hand, or by
 * another tool — would share a member's backups (the very versions they
 * lost a conflict with) or scratch files with the whole company. A link or
 * file in such a folder's place, or a spelling a Mac folds onto it, is
 * refused too (audit #8): teammates' backups and scratch would be written
 * through it into a shared folder. The rule is shared/core/local-folders.ts,
 * the one the app's sync asks (decoded from git's bytes; the ASCII names
 * match bytewise either way).
 *
 * `addedLines`: paths added or modified (deletions are allowed: that is how
 * one gets unshared).
 */
export function localOnlyPaths(addedLines: string[]): string[] {
  return sortUnique(addedLines.filter(l => isLocalOnlyPath(textOf(l))))
}

// ----------------------------------------------------------------------------
// Personal folders (.personal, never shared)
// ----------------------------------------------------------------------------

/**
 * `addedLines`: paths added or modified (deletions already filtered out by
 * git). Inside a `.personal` folder, or a link / file in its place, but the
 * `.gitignore` the server writes directly inside one (shared/core/local-folders.ts).
 */
export function personalPaths(addedLines: string[]): string[] {
  return sortUnique(addedLines.filter(l => isPersonalFolderPath(textOf(l))))
}

// ----------------------------------------------------------------------------
// Skills / subagents / slash commands
// ----------------------------------------------------------------------------

/**
 * Folder test on byte strings. The folders come from
 * shared/core/skill-files.ts (the app's guards use the same list; Codex's
 * `.agents/skills/` included); they are ASCII, so this bytewise, ASCII-only
 * `i` match equals the core's comparison.
 */
export const SKILL_DIR_RE = new RegExp(SKILL_FOLDER_PATTERN, 'i')

/**
 * Everything in those folders, every file type: a skill's script runs on the
 * computer of every member who uses the skill, so a change is protected like
 * agent config — with the wider list of who may make it (shared/core/skill-files.ts).
 * Includes deletions, and both sides of a rename (the lists are --no-renames).
 */
export function skillFilePaths(changedLines: string[]): string[] {
  return sortUnique(changedLines.filter(l => namesProtected(SKILL_DIR_RE, l)))
}

/** The content-unavailable fallback lists raw paths, so its folder test is the same one. */
export const AUTORUN_DIR_RE = SKILL_DIR_RE
export const AUTORUN_UNAVAILABLE_REASON = '内容を確認できませんでした'

/**
 * Reasons a skill/agent/command Markdown file would run something on load:
 * the blob decoded as UTF-8 and judged by the one copy in
 * shared/core/skill-autorun.ts (the server's Skill shelf asks the same).
 */
export function autorunFindings(buf: Buffer): string[] {
  return autorunFindingsInText(buf.toString('utf8'))
}

/** What the auto-run check has to look at in one ref update. */
export interface AutorunTargets {
  symlinks: Set<string>
  /** Path → blob ids of the versions this push introduces (UTF-8 decoded paths). */
  blobsByPath: Map<string, Set<string>>
}

/**
 * Parse `git diff-tree -r --no-renames --no-abbrev -z` output (plain and
 * combined `-c`) for entries in skill/agent/command folders that are added or
 * modified. Throws on malformed input (the caller then fails closed).
 */
export function autorunTargets(raw: Buffer): AutorunTargets {
  const tokens = raw.toString('utf8').split('\0')
  const symlinks = new Set<string>()
  const blobsByPath = new Map<string, Set<string>>()
  for (let i = 0; i < tokens.length; i++) {
    const meta = tokens[i]
    if (!meta.startsWith(':')) continue
    const path = tokens[++i]
    if (path === undefined) throw new Error('truncated diff')
    // ":old new osha nsha S" / combined (merge) "::m1 m2 mR s1 s2 sR SS"
    const parents = (meta.match(/^:+/) as RegExpMatchArray)[0].length
    const f = meta.slice(parents).split(' ')
    const mode = f[parents]
    const sha = f[2 * parents + 1]
    // UTF-8 text here: the same test as namesProtected.
    const key = lookalikeKey(path)
    if (!SKILL_DIR_RE.test(path) && !SKILL_DIR_RE.test(key)) continue
    if (mode === undefined || sha === undefined) throw new Error('bad diff line')
    if (/^0+$/.test(mode) || /^0+$/.test(sha)) continue // deleted
    if (mode === '120000') { symlinks.add(path); continue }
    if (mode === '160000' || !/\.md$/i.test(key)) continue
    if (!blobsByPath.has(path)) blobsByPath.set(path, new Set())
    ;(blobsByPath.get(path) as Set<string>).add(sha)
  }
  return { symlinks, blobsByPath }
}

/** Control characters shown as "?" (a path printed on one message line). */
export function cleanControl(p: string): string {
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  return p.replace(/[\x00-\x1f\x7f]/g, '?')
}

/**
 * "path<TAB>reason" lines (UTF-8 text) for the violating entries, symlinks
 * first, each group sorted — the output of the hook's embedded node script.
 */
export function autorunReport(targets: AutorunTargets, contents: Map<string, Buffer>): string[] {
  const out: string[] = []
  for (const p of [...targets.symlinks].sort()) {
    out.push(`${cleanControl(p)}\tシンボリックリンク（リンク先を確認できません）`)
  }
  for (const [p, set] of [...targets.blobsByPath].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (targets.symlinks.has(p)) continue
    const all = new Set<string>()
    for (const sha of set) {
      const content = contents.get(sha)
      if (!content) throw new Error(`missing blob ${sha}`)
      for (const f of autorunFindings(content)) all.add(f)
    }
    if (all.size > 0) out.push(`${cleanControl(p)}\t${[...all].join(', ')}`)
  }
  return out
}

/**
 * The fallback when the content cannot be checked: every path in those
 * folders that the raw diff mentions (deletions and non-Markdown included),
 * as byte strings "path<TAB>内容を確認できませんでした".
 */
export function autorunUnavailable(rawBytes: string): string[] {
  const lines = rawBytes.replace(/\0/g, '\n').split('\n')
    .filter(l => !l.startsWith(':') && namesProtected(AUTORUN_DIR_RE, l))
  return sortUnique(lines).map(l => `${l}\t${utf8Bytes(AUTORUN_UNAVAILABLE_REASON)}`)
}

// ----------------------------------------------------------------------------
// Windows-incompatible paths
// ----------------------------------------------------------------------------

// [[:cntrl:]] in the C locale = 0x00-0x1f and 0x7f
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const BAD_CHARS_RE = /[<>:"\\|?*]|[\x00-\x1f\x7f]/
const BAD_TRAIL_RE = /(\.| )(\/|$)/
const BAD_RESERVED_RE = /(^|\/)(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.[^/]*)?(\/|$)/i

/** A–Z → a–z only (`tr '[:upper:]' '[:lower:]'` in the C locale). */
export function foldAsciiCase(s: string): string {
  return s.replace(/[A-Z]+/g, m => m.toLowerCase())
}

/**
 * `treeLines`: `git -c core.quotePath=false ls-tree -r --name-only <new>`
 * output lines (byte strings). Returns the reported entries (byte strings) in
 * the hook's order: bad characters, trailing dot/space, reserved names, case
 * collisions (folded, sorted).
 */
export function windowsPathProblems(treeLines: string[]): string[] {
  const chars = utf8Bytes(' （Windowsで使用できない文字を含む）')
  const trail = utf8Bytes(' （フォルダ・ファイル名の末尾がドットまたはスペース）')
  const reserved = utf8Bytes(' （Windows予約デバイス名）')
  const caseDup = utf8Bytes(' （大文字小文字のみ異なるパスが複数存在）')
  const out: string[] = []
  for (const l of treeLines) if (BAD_CHARS_RE.test(l)) out.push(l + chars)
  for (const l of treeLines) if (BAD_TRAIL_RE.test(l)) out.push(l + trail)
  for (const l of treeLines) if (BAD_RESERVED_RE.test(l)) out.push(l + reserved)
  // Paths that differ only by case are one file on the default macOS/Windows
  // file systems. A–Z only, bytewise: full-width (Ａ/ａ) and accented (É/é)
  // pairs are not folded; Japanese names have no case, so no false positives.
  const folded = treeLines.map(foldAsciiCase).sort()
  for (let i = 1; i < folded.length; i++) {
    if (folded[i] === folded[i - 1] && (i === 1 || folded[i - 2] !== folded[i])) out.push(folded[i] + caseDup)
  }
  return out.filter(l => l.length > 0)
}

/**
 * Paths a disk folds onto each other although bytes, NFC and A–Z say two
 * (shared/core diskKey): `docs/ſecret.md` next to `docs/secret.md`, a new
 * `ſales/x` next to the folder `sales/`. On a Mac the second replaces the first
 * or never arrives, and that member's pull stops. Compared at every folder
 * level; two spellings of one NFC path (a Mac's NFD) are not a collision.
 *
 * Reported only when the added path itself creates the pair (`addedLines`): the
 * windows check reads the whole tree, and a pair already in a repository, or a
 * new file inside a folder of one, must not stop a member's push. Same entry
 * shape as the case collisions above.
 */
export function diskCollisions(treeLines: string[], addedLines: string[]): string[] {
  if (addedLines.length === 0) return []
  const prefixes = (line: string): string[] => {
    const parts = textOf(line).split('/')
    return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
  }
  // A collision needs a spelling that differs from its key; most trees have none.
  const folds = (line: string) => /[\x80-\xff]/.test(line) && diskKey(textOf(line)) !== pathKey(textOf(line))
  if (!treeLines.some(folds)) return []
  const added = new Set(addedLines)
  const spellings = new Map<string, Set<string>>()
  /** Spellings the tree had before this push: anything at or above a path it did not add. */
  const existing = new Set<string>()
  for (const line of treeLines) {
    for (const p of prefixes(line)) {
      const key = diskKey(p)
      const set = spellings.get(key) ?? new Set<string>()
      set.add(pathKey(p))
      spellings.set(key, set)
      if (!added.has(line)) existing.add(pathKey(p))
    }
  }
  const creates = (p: string) => (spellings.get(diskKey(p))?.size ?? 0) > 1 && !existing.has(pathKey(p))
  const caseDup = utf8Bytes(' （大文字小文字のみ異なるパスが複数存在）')
  return sortUnique(addedLines).filter(l => prefixes(l).some(creates)).map(l => l + caseDup)
}

// ----------------------------------------------------------------------------
// Gitlinks (nested repositories)
// ----------------------------------------------------------------------------

/** Paths whose new mode is 160000 in `git diff-tree -r <base> <new>` output (byte string). */
export function addedGitlinks(diffTreeOut: string): string[] {
  const out: string[] = []
  for (const line of diffTreeOut.split('\n')) {
    const fields = line.split('\t')
    const modes = fields[0].split(/[ \t\n]+/).filter(s => s.length > 0)
    if (modes[1] === '160000') out.push(fields[1] ?? '')
  }
  return out
}

// ----------------------------------------------------------------------------
// Secrets
// ----------------------------------------------------------------------------
// The patterns are shared/core/secret-patterns.ts (the Skill shelf scans with the same list).
export { SECRET_PATTERNS }

/**
 * Secret scan over a unified diff, fed line by line (byte strings).
 *
 * Only added lines ("+...") are scanned; file names come from the "+++ b/"
 * headers (a trailing tab that git adds to names with spaces is removed;
 * quoted names stay quoted) and are never scanned themselves. Combined diffs
 * of merge commits (`diff --cc` / `diff --combined`, N marker columns) count
 * a line only when it is added relative to every parent ("++"): content the
 * merge brings in from one side is that side's commit's business — new
 * commits are scanned on their own, and the server's are already there.
 * Several diffs can be fed to one scanner; entries stay deduplicated.
 * - 'line': each added line counts for the first pattern it matches; one
 *   entry per file × pattern, in diff order (existing branches: the net
 *   old..new diff, then every new commit's own diff);
 * - 'file': one entry per file, with the lowest-numbered pattern found
 *   anywhere in it, files in order of their first hit (new branches: the
 *   whole content of the files the tip commit changed).
 */
/** "@@ ..." → 1, "@@@ ..." (combined diff, two parents) → 2, … */
function hunkColumns(line: string): number {
  let n = 0
  while (line.charCodeAt(n) === 64 /* @ */) n++
  return Math.max(1, n - 1)
}

export class SecretScanner {
  private header = false
  private file = ''
  /** Marker columns of the current hunk: 1, or the parent count of a combined diff. */
  private columns = 1
  private readonly seen = new Set<string>()
  private readonly lineEntries: Array<{ file: string; pattern: number }> = []
  private readonly fileOrder: string[] = []
  private readonly fileBest = new Map<string, number>()

  constructor(private readonly mode: 'line' | 'file') {}

  push(line: string): void {
    if (line.startsWith('diff --git ') || line.startsWith('diff --cc ') || line.startsWith('diff --combined ')) {
      this.header = true
      this.file = ''
      this.columns = 1
      return
    }
    if (this.header) {
      if (line.startsWith('+++ ')) {
        let p = line.slice(4)
        if (p.startsWith('"b/')) this.file = '"' + p.slice(3)
        else {
          if (p.startsWith('b/')) p = p.slice(2)
          if (p.endsWith('\t')) p = p.slice(0, -1)
          this.file = p
        }
      } else if (line.startsWith('@@')) {
        this.header = false
        this.columns = hunkColumns(line)
      }
      return
    }
    if (line.startsWith('@@')) {
      this.columns = hunkColumns(line)
      return
    }
    for (let c = 0; c < this.columns; c++) if (line.charCodeAt(c) !== 43 /* + */) return
    const content = line.slice(this.columns)
    let best = -1
    for (let i = 0; i < SECRET_PATTERNS.length; i++) {
      if (SECRET_PATTERNS[i].re.test(content)) { best = i; break }
    }
    if (best === -1) return
    if (this.mode === 'line') {
      const key = `${this.file}\0${best}`
      if (this.seen.has(key)) return
      this.seen.add(key)
      this.lineEntries.push({ file: this.file, pattern: best })
      return
    }
    const prev = this.fileBest.get(this.file)
    if (prev === undefined) {
      this.fileOrder.push(this.file)
      this.fileBest.set(this.file, best)
    } else if (best < prev) this.fileBest.set(this.file, best)
  }

  /** "  - <file> (<pattern name>)" entries (byte strings), leaving out the files in `except`. */
  entries(except: ReadonlySet<string> = new Set()): string[] {
    const found = this.mode === 'line'
      ? this.lineEntries
      : this.fileOrder.map(file => ({ file, pattern: this.fileBest.get(file) as number }))
    return found.filter(e => !except.has(e.file)).map(e => `  - ${e.file} (${SECRET_PATTERNS[e.pattern].name})`)
  }

  /** The files something was found in (byte strings). */
  files(): Set<string> {
    return new Set(this.mode === 'line' ? this.lineEntries.map(e => e.file) : this.fileOrder)
  }
}

// ----------------------------------------------------------------------------
// Ref lines
// ----------------------------------------------------------------------------

export interface RefUpdate {
  oldSha: string
  newSha: string
  refname: string
}

/**
 * pre-receive stdin ("<old> <new> <ref>" per line), read like bash's
 * `while read old new ref`: whitespace-separated, the ref takes the rest, and
 * a last line without a newline is not processed.
 */
export function parseRefUpdates(input: string): RefUpdate[] {
  const lines = input.split('\n')
  lines.pop() // the part after the last newline (empty, or an unterminated line)
  const out: RefUpdate[] = []
  for (const line of lines) {
    const trimmed = line.replace(/^[ \t]+/, '')
    const m = /^(\S*)[ \t]*(\S*)[ \t]*(.*)$/.exec(trimmed) as RegExpExecArray
    out.push({ oldSha: m[1], newSha: m[2], refname: m[3].replace(/[ \t]+$/, '') })
  }
  return out
}
