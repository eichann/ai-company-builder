/**
 * Chat write guard: refuse an AI edit inside a folder the member may only
 * read, BEFORE the tool runs.
 *
 * Without it the AI happily edits a read-only folder, the push is rejected
 * with [WRITE_DENIED], and sync puts the server version back and moves the
 * edit to .backups/ — which members experience as "the AI's work vanished".
 * The server check and that recovery stay the safety net: this guard never
 * blocks when it does not know (no cached write access), and only judges
 * paths inside the company root.
 *
 * Covered: Claude Code's Write / Edit / MultiEdit / NotebookEdit (from the
 * PreToolUse hook in agents/claude.ts, which runs in every permission mode,
 * bypassPermissions included, and for subagents), the api-key mode's
 * writeFile tool, and — best effort — Bash output redirections (`>`, `>>`,
 * `&>`, `tee`) to a literal path. Not covered: other Bash writes (cp, mv,
 * sed -i, scripts, `cd X && … > y`), Codex. Those still meet the server.
 *
 * The same check refuses writes into a folder that is not downloaded on
 * this computer (sparse exclusions, `getNotDownloaded`) — known locally, so
 * it applies even when the write access is unknown. Sync's outside-checkout
 * hold-back (sync/outside-checkout.ts) stays the safety net there.
 *
 * Two more refusals share the hook:
 * - AI instruction files (CLAUDE.md / CLAUDE.local.md / AGENTS.md, `.claude/rules/*.md`, any depth, A–Z case
 *   folded) for a member who may not change them: owners/admins anywhere,
 *   department managers inside their own department — the server's push
 *   check enforces the same rule; unknown authority never blocks.
 * - Skill files (everything under `.claude/skills|agents|commands` and
 *   `.agents/skills`, any depth)
 *   for a member who may not change them: owners/admins, department managers
 *   inside their department, the people on 「Skill を直せる人」 — the push
 *   check's rule. A skill this member keeps private (`getPrivateSkills`) is
 *   never shared, so it is theirs to write. Unknown authority never blocks.
 * - Agent config (`.mcp.json`, `.codex/`, and everything else in `.claude/`
 *   and `.agents/`, shared/core/agent-config.ts) for a member who is not
 *   owner/admin — the push check's rule; unknown authority never blocks.
 * - Git's own folder (`.git` at any depth, any spelling a disk folds to it, where a link leads,
 *   outside the company too) for everyone, owners included: the app's git reads it outside the
 *   sandbox (checkGitDir).
 * - `git clone` (and `gh repo clone`) into the company folder outside
 *   `.workspace/`: an external repository there would be shared with the
 *   whole company (or stop sync as a nested repository).
 * - The company map (records.md): type definitions (`.acb/types/`, at the
 *   company root) for a member who is not owner/admin (the push check's
 *   rule; unknown authority never blocks), and — `decideRecordEdit` — a
 *   Write / Edit / MultiEdit that would write state, assignee, due… into a
 *   record file's frontmatter, or change an existing record's id or type:
 *   the AI changes a record only through the record tools (records/tools.ts).
 * Private folders (`getPrivateFolderView`): a write that would create
 * something at a folder name the member may not use (a private folder they
 * cannot read; asked of the server, decideReservedWrite) is refused with the
 * server's [RESERVED_PATH] sentence (it names only what the AI typed), and a
 * write into a private folder the member may only read with the read-only
 * message. Sync's reserved-path hold-back
 * (sync/reserved-path.ts) stays the safety net.
 */
import { evaluateWrite, readOnlyMessage, type WriteAccess } from '../shared/write-access'
import { isOwnPlace, isWindowsFolder, isWrittenFromTop, placeInCompany, windowsFullPath, writtenFrom } from '../shared/pc-path'
import { excludedFolderOf, notDownloadedAgentMessage } from '../shared/sparse-paths'
import { reservedPathMessage } from '../../shared/types/private-folders'
import { isInstructionFile, mayChangeInstructionFile } from '../../shared/core/instruction-files'
import { isSkillFile, mayChangeSkillFile, type SkillEditing } from '../../shared/core/skill-files'
import { isAgentConfig } from '../../shared/core/agent-config'
import { diskKey, isSameOrAncestorPath, lookalikeKey, pathKey } from '../../shared/core/paths'
import { recordFileEditProblem } from '../../shared/core/records'
import { FULL_ACCESS_ROLES } from '../../shared/core/permissions'
import { insideDeliverableAt } from '../../shared/core/plugin-step-runs'
import { isPersonalFolderPath } from '../../shared/core/local-folders'
import { managedShelfPath } from '../shared/skill-shelf'
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync, type Dirent } from 'node:fs'
import path from 'node:path'
import type { GuardReason } from '../shared/agent-events'

/** Private folders as the guard sees them (from the cached /me/scopes answer, sync/private-folders.ts). */
export interface PrivateFolderView {
  /**
   * The private folder — in the spelling of `rel` — that `rel` would write
   * into although the member cannot read it, or null. A write there is
   * refused with the server's [RESERVED_PATH] wording: sync would move the
   * file to .backups/ instead of sharing it. `file`: `rel` will be a file —
   * also refused (named `rel`) when a private folder lies below it, as the
   * push check refuses such a file.
   */
  reservedFolderOf(rel: string, options?: { file?: boolean }): Promise<string | null>
  /** The readable private folder `rel` lies in when the member may only read it (canWrite false), or null. */
  readOnlyFolderOf(rel: string): string | null
}

export interface WriteGuard {
  /** The company's checkout root (absolute). */
  root: string
  /** Current write access, read on every call (refreshed by sync); undefined = unknown → allow. */
  getAccess: () => WriteAccess | undefined
  /**
   * Folders not downloaded on this computer (repository-relative; read on
   * every call, see sync/not-downloaded.ts). A write there is refused
   * whatever the access: sync would hold the file back instead of sharing it.
   */
  getNotDownloaded?: () => readonly string[]
  /**
   * Private folders the member may read (company-relative; read on every
   * call; undefined = unknown). Not used by this guard: the private-read
   * guard (private-read-guard.ts) asks before their content goes public.
   */
  getPrivateFolders?: () => readonly string[] | undefined
  /**
   * Who may change AI instruction files (read on every call; undefined =
   * unknown → not blocked): the member's role and the folders of the
   * departments they manage (company-relative).
   */
  getInstructionAuthority?: () => InstructionAuthority | undefined
  /** Private folders for the reserved-name and read-only checks (read on every call); undefined = none known. */
  getPrivateFolderView?: () => PrivateFolderView | undefined
  /** The skills kept on this computer (`<folder>/.claude/skills/<name>/`, read when a skill file is written). */
  getPrivateSkills?: () => readonly string[]
  /**
   * A business plugin step's run or consultation (plugin-steps.md "The deliverable folder"): every
   * write must land inside `<department>/.personal/<folder>/` — judged on the path as written and
   * on where it resolves on disk (links followed), so a link cannot lead out. Anything else,
   * outside the company folder included, is refused. Absent: an ordinary consultation.
   */
  writeArea?: WriteArea
  /**
   * Keep a `.personal` file's current version before the AI changes it (features/backups/ai-write-keeper.ts): such a file
   * is never synced, so without this an overwrite or an edit gone wrong could not be undone. Resolves true when kept or
   * there was nothing to keep, false when it could not be kept (the write is then refused). Absent: nothing is kept.
   */
  keepBeforeWrite?: (absolutePath: string) => Promise<boolean>
  /** The AI's write to that file ended: what is on disk now is its own draft (not kept again until someone else changes it). */
  wroteFile?: (absolutePath: string) => void
  /**
   * A scheduled job's run (`jobs.md`): Claude Code's file reads (Read, Glob, Grep) only inside these company
   * paths — its grant's read paths — or its own write area, both as written and where they resolve on disk.
   * Absent: reads are not limited here (an ordinary consultation, a business plugin's step).
   */
  readArea?: readonly string[]
  /**
   * `none`: the working folder of a company without the shared company folder. Nothing written
   * there reaches the push checker, so the checks that only mirror it (write access, not
   * downloaded, private folders, instruction and skill files, type definitions, git clone into
   * the folder) are not made; the app's own rules stay — the deliverable folder, agent config
   * (what the AI loads and runs: settings, hooks, MCP) and record-file frontmatter.
   * Absent: a company with the shared folder (git), every check as before.
   */
  folderKind?: 'none'
  /**
   * With `folderKind: 'none'`: what the company delivered into the working folder (working-folder
   * relative Skill folders and rule files; features/skill-shelf/store.ts, read on every call).
   * Nobody's AI changes those, whatever their role: the next fetch would put them back, and a
   * company Skill changes by publishing.
   */
  getShelfPaths?: () => readonly string[]
}

/**
 * Where an absolute path really lands, links followed (its nearest existing folder's real path + the
 * rest); undefined when unknown. A dangling link on the way counts as where it points: writing through
 * it creates its target (audit #5, Codex review).
 */
export function realPathOf(target: string, hops = 0): string | undefined {
  try {
    let existing = target
    const rest: string[] = []
    while (!existsSync(existing)) {
      const dangling = (() => { try { return lstatSync(existing).isSymbolicLink() } catch { return false } })()
      if (dangling) {
        if (hops >= 40) return undefined
        return realPathOf(path.join(path.resolve(path.dirname(existing), readlinkSync(existing)), ...rest), hops + 1)
      }
      const parent = path.dirname(existing)
      if (parent === existing) return undefined
      rest.unshift(path.basename(existing))
      existing = parent
    }
    return path.join(realpathSync(existing), ...rest)
  } catch {
    return undefined
  }
}

/** The message the AI sees when the app cannot read a path: written another way, the same call goes on. */
export function unreadPathMessage(target: string): string {
  return `このパス（${target}）がどこを指すか、アプリには分かりませんでした。「C:/Users/…」の形の省略のないフルパスか、今のフォルダからのパスに書き直してください。`
}

/** A path nobody could place is refused before any rule asks where it lies (Windows spellings; a Mac's are all read). */
function refuseUnread(root: string, target: string, cwd?: string): GuardDecision {
  return placeInCompany(root, target, cwd).kind === 'unknown'
    ? { deny: true, path: target, folder: '', message: unreadPathMessage(target), code: 'outside-folder' } : { deny: false }
}

/** Company-relative, or null when outside. One not read is null too: `refuseUnread` comes first where null would let it pass. */
function relativeTo(root: string, target: string, cwd?: string): string | null {
  const place = placeInCompany(root, target, cwd)
  return place.kind === 'inside' ? place.rel : null
}

/** The file `target` names, for the disk: from `cwd`, else from `base`. */
function onDisk(base: string, target: string, cwd?: string): string {
  const full = isWindowsFolder(base) ? windowsFullPath(target, base, cwd) : null
  return full === null ? path.resolve(cwd && path.isAbsolute(cwd) ? cwd : base, target) : path.win32.normalize(full)
}

/** Where a path really lands, relative to the company folder's real path ('/'-separated); null when outside it or unknown. */
function realRelativePath(root: string, target: string, cwd?: string): string | null {
  try {
    const realRoot = realpathSync(root)
    const real = realPathOf(onDisk(root, target, cwd))
    if (real === undefined) return null
    const rel = path.relative(realRoot, real)
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null
    return rel.split(path.sep).join('/').normalize('NFC')
  } catch {
    return null
  }
}

/**
 * Where a step's run or consultation may write: `<department>/.personal/<folder>/` (a business plugin's
 * step), `<place>/.personal/<folder>/` (a scheduled job's grant, `jobs.md`), or nowhere (a job whose grant
 * writes nothing).
 */
export type WriteArea = ({ folder: string; place?: string; run?: string | null } | { nowhere: true } | { within: string }) & { reads?: readonly string[]; readOutside?: string }

/**
 * `{ within }` (とまり's finishing started without a press, orchestrator design 2026-12-04 D-N5): every write inside this
 * company folder (company-relative, never the whole company: '' writes nowhere), as written and where it resolves.
 * Segments compared as the disk folds them; `.` / `..` / empty segments refuse.
 */
export function insideWithin(rel: string, within: string): boolean {
  const key = (s: string) => diskKey(s.normalize('NFC'))
  const base = within.split('/')
  const segs = rel.replace(/\\/g, '/').split('/')
  if (within === '' || base.some(s => s === '' || s === '.' || s === '..') || segs.some(s => s === '' || s === '.' || s === '..')) return false
  // Never where git or the AI's setup lives, wherever the folder is (their files run commands).
  if (segs.some(s => ['.git', '.claude', '.agents'].includes(key(s)))) return false
  return segs.length > base.length && base.every((s, i) => key(s) === key(segs[i]))
}

/** The message the AI sees when a finishing's write lands outside its folder. */
export function withinMessage(folder: string): string {
  return `この仕上げで AI がファイルを保存できるのは「${folder}」の中だけです。ほかの場所には保存できません。`
}

/** A set watch's run folder's own mark (occurrence, run, generation only): the app writes it, never the AI. */
export const RUN_FOLDER_MARK = '.acb-job.json'

/**
 * A set watch's run (4b-4 PR5, `jobs.md` "The set watch" "The app runs it"): `run` narrows the write area to one folder the app
 * made for this run, `<place>/.personal/<folder>/<run>/` — null until it is made (nothing is written before). `readOutside`: the
 * one folder outside the company folder its file tools may read — the pinned Skills' copy the app made for this run.
 */
export const RUN_FOLDER_FIRST_MESSAGE = 'この自動の仕事では、先に proposal_folder でこの実行だけのフォルダを作ってください。書けるのはそのフォルダの中だけです。'

/** The message the AI sees when a set watch's write lands outside its run folder. */
export function runFolderMessage(place: string, folder: string, run: string): string {
  return `この自動の仕事で AI がファイルを保存できるのは「${place}/.personal/${folder}/${run}/」の中だけです（この実行のフォルダ。ほかの提案書のフォルダは書き換えられません）。`
}

/** A search pattern that names an agent folder (`.claude`, `.agents`) anywhere. */
function mentionsAgentFolder(pattern: string): boolean {
  const k = diskKey(pattern.normalize('NFC'))
  return k.includes('.claude') || k.includes('.agents')
}

/** Whether a folder holds an agent folder (`.claude`, `.agents`) at any depth, bounded; unsure → true (fail closed). */
function holdsAgentFolder(abs: string): boolean {
  let seen = 0
  const stack = [abs]
  while (stack.length > 0) {
    const dir = stack.pop() as string
    let entries: Dirent[]
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { if (dir === abs) return false; continue }
    for (const e of entries) {
      if (++seen > 20_000) return true
      const k = diskKey(e.name.normalize('NFC'))
      if (k === '.claude' || k === '.agents') return true
      if (e.isDirectory() && k !== '.git' && k !== 'node_modules') stack.push(path.join(dir, e.name))
    }
  }
  return false
}

/** In an agent folder of the company folder (`…/.claude/…`, `.agents/…`: Skills and agent config), as the disk folds names. */
function isSkillTreePath(rel: string): boolean {
  return rel.split('/').some(s => { const k = diskKey(s.normalize('NFC')); return k === '.claude' || k === '.agents' })
}

/** `<place>/.personal/<folder>/<run>/.acb-job.json`: the run folder's mark. */
function isRunMark(rel: string, place: string | null, folder: string, run: string): boolean {
  const head = place === null ? 1 : place.split('/').length
  const segs = rel.split('/')
  return insideRunFolder(rel, place, folder, run) && segs.length === head + 4 && diskKey(segs[head + 3].normalize('NFC')) === diskKey(RUN_FOLDER_MARK)
}

/** Inside `<place>/.personal/<folder>/<run>/<something>` (as the disk folds names). */
function insideRunFolder(rel: string, place: string | null, folder: string, run: string): boolean {
  if (!insideDeliverableAt(rel, place, folder)) return false
  const segments = rel.split('/')
  const head = place === null ? 1 : place.split('/').length
  return segments.length >= head + 4 && diskKey(segments[head + 2].normalize('NFC')) === diskKey(run.normalize('NFC'))
}

/** The message the AI sees when a scheduled job that writes nothing tries to write. */
export const NOWHERE_TO_WRITE_MESSAGE = 'この自動の仕事では、AI はファイルを保存できません。作ったものは、最後のやることの説明に書いてください。'

/** The message the AI sees when a step's write lands outside its deliverable folder. */
export function deliverableFolderMessage(folder: string, place?: string): string {
  if (place !== undefined) return `この自動の仕事では、AI がファイルを保存できるのは「${place}/.personal/${folder}/」の中だけです（責任者だけのフォルダで、ほかの人には共有されません）。ほかの場所には保存できません。`
  return `この手順では、AI がファイルを保存できるのは「（部署のフォルダ）/.personal/${folder}/」の中だけです（あなただけのフォルダで、ほかの人には共有されません）。たとえば「営業部/.personal/${folder}/2026-11-06_相手の名前/」のように、その中に保存してください。ほかの場所には保存できません。`
}

/** A step's write: inside its deliverable folder both as written and as it resolves on disk. */
export function checkDeliverableFolder(guard: WriteGuard, target: string, cwd?: string): GuardDecision {
  const area = guard.writeArea
  if (area === undefined) return { deny: false }
  const rel = relativeTo(guard.root, target, cwd)
  const refused = (message: string): GuardDecision => ({ deny: true, path: rel ?? target, folder: rel === null ? '' : rel.split('/').slice(0, -1).join('/'), message, code: 'deliverable-folder' })
  if ('nowhere' in area) return refused(NOWHERE_TO_WRITE_MESSAGE)
  const real = rel === null ? null : realRelativePath(guard.root, target, cwd)
  if ('within' in area) {
    return rel !== null && real !== null && insideWithin(rel, area.within) && insideWithin(real, area.within) ? { deny: false } : refused(withinMessage(area.within))
  }
  const place = area.place ?? null
  // A set watch's run: only inside the folder made for this run (as written and where it resolves), nothing before it is made.
  if (area.run !== undefined) {
    if (area.run === null) return refused(RUN_FOLDER_FIRST_MESSAGE)
    const run = area.run
    // The run folder's own mark (occurrence, run, generation) is the app's: never the AI's to write.
    if (rel !== null && isRunMark(rel, place, area.folder, run)) return refused(runFolderMessage(area.place ?? '（部署のフォルダ）', area.folder, run))
    if (rel !== null && real !== null && insideRunFolder(rel, place, area.folder, run) && insideRunFolder(real, place, area.folder, run)) return { deny: false }
    return refused(runFolderMessage(area.place ?? '（部署のフォルダ）', area.folder, run))
  }
  if (rel !== null && real !== null && insideDeliverableAt(rel, place, area.folder) && insideDeliverableAt(real, place, area.folder)) return { deny: false }
  return refused(deliverableFolderMessage(area.folder, area.place))
}

/** Who may change AI instruction files: the member's role and the folders of the departments they manage. */
export interface InstructionAuthority {
  role: string
  managedFolders: readonly string[]
  /** Their place on 「Skill を直せる人」; undefined (a server without it) = skill files are not judged here. */
  skillEditing?: SkillEditing
}

// Which files are AI instruction files, and who may change them, is the
// server's own rule (shared/core/instruction-files.ts; the push check uses
// the same copy).
export { isInstructionFile, mayChangeInstructionFile }

/** Never shared (the app's scratch area, backups, personal folders): the push check never sees them. */
export function isUnsharedPath(rel: string): boolean {
  const segments = rel.normalize('NFC').split('/')
  if (segments[0] === '.workspace' || segments[0] === '.backups') return true
  return segments.slice(0, -1).some(s => s.toLowerCase() === '.personal')
}

export function instructionFileMessage(path: string): string {
  return `このファイル（${path}）はAIへの指示ファイルのため、管理者（部署内は部署の管理役）だけが変更できます。変更が必要な場合は、管理者か部署の管理役に依頼してください。`
}

export function skillFileMessage(path: string): string {
  return `このファイル（${path}）はスキルの一部で、使う人のパソコンで動くため、管理者・部署の管理役・「Skill を直せる人」に指定された人だけが変更できます。変更が必要な場合は、管理者に依頼してください。自分で試したいときは、スキルの画面の「新しいスキル」や「他からコピー」で、自分だけのスキルとして作れます。`
}

/** Is `rel` inside a skill this member keeps on this computer? Such a line is `<folder>/.claude/skills/<name>/`. */
export function inPrivateSkill(privateSkills: readonly string[], rel: string): boolean {
  const key = pathKey(rel)
  return privateSkills.some(line => isSameOrAncestorPath(pathKey(line), key))
}

export function agentConfigMessage(path: string): string {
  return `このファイル（${path}）はチャットのAIが読み込んで動かす設定のため、会社のオーナーと管理者だけが変更できます。変更が必要な場合は、管理者に依頼してください。`
}

export function typeDefinitionMessage(path: string): string {
  return `このファイル（${path}）は会社の記録の形を決める定義のため、オーナーと管理者だけが変更できます。変更が必要な場合は、管理者に依頼してください。`
}

export function recordFileMessage(path: string, problem: 'state' | 'identity'): string {
  return problem === 'state'
    ? `記録のファイル（${path}）の先頭には id・type・links だけを書きます。状態・担当・期限などはサーバーが持つため、ファイルには書けません。変えるときは記録の道具（mcp__acb_records__…）を使ってください。`
    : `記録のファイル（${path}）の id と type は変えられません（別の記録になってしまうため）。内容の文章だけを編集してください。`
}

/** `.acb/types/` at the company root, or a file named `.acb` there (the push check's rule, A–Z folded). */
const TYPE_DEFINITION_RE = /^\.acb\/types(\/|$)|^\.acb$/i

export type GuardDecision =
  | { deny: false }
  /** `code`: which rule refused, for the AI action log (shared/agent-events.ts); never shown. */
  | { deny: true; path: string; folder: string; message: string; code: GuardReason }

const FILE_TOOLS: Record<string, string> = {
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
}

/** Inside a `.personal` folder at any depth (company-relative; shared/core/local-folders.ts, the one copy of that rule). */
const inPersonalFolder = (rel: string): boolean => isPersonalFolderPath(rel)

/**
 * The `.personal` files this call would change, absolute: a file tool's target (Write, Edit, MultiEdit, NotebookEdit),
 * or a shell redirect's (best effort, as the rest of this guard). Other shell writes (rm, mv, sed -i…) are not seen.
 */
export function personalWriteTargets(guard: Pick<WriteGuard, 'root'>, toolName: string, toolInput: Record<string, unknown> | undefined, cwd?: string): string[] {
  const key = FILE_TOOLS[toolName]
  const command = toolInput?.command
  // A shell command: its redirects, and every literal word that names something under `.personal` (rm, mv, cp, sed -i…
  // name the file; one that does not exist keeps nothing). Not seen: a path built at run time, or one after a `cd`.
  const targets: unknown[] = key ? [toolInput?.[key]] : toolName === 'Bash' && typeof command === 'string' ? [...bashWriteTargets(command, isWindowsFolder(guard.root)), ...personalWords(command, isWindowsFolder(guard.root))] : []
  const out: string[] = []
  for (const target of targets) {
    if (typeof target !== 'string' || target === '') continue
    // As written, and where it resolves on disk (a folder link may lead into `.personal` under another name): the file
    // kept is the one on disk.
    const rel = relativeTo(guard.root, target, cwd)
    const real = realRelativePath(guard.root, target, cwd)
    if (!(rel !== null && inPersonalFolder(rel)) && !(real !== null && inPersonalFolder(real))) continue
    const file = path.join(guard.root, ...(real ?? rel ?? '').split('/'))
    if (!out.includes(file)) out.push(file)
  }
  return out
}

/** The words of a command that name a `.personal` path, quotes removed (`a/.personal/b.md`, `'x/.PERSONAL/y'`). */
function personalWords(command: string, windows: boolean): string[] {
  const out: string[] = []
  for (const m of command.matchAll(/"([^"]*)"|'([^']*)'|([^\s;&|<>()"']+)/g)) {
    const said = m[1] ?? m[2] ?? m[3] ?? ''
    // The slashes stay as they are written: `\a` and `/a` may name two files (shared/pc-path.ts). The shell reads `\\` as `\`, but not in '…'.
    const word = windows && m[2] === undefined ? said.replace(/\\\\/g, '\\') : said
    if (isPersonalFolderPath(windows ? word.replace(/\\+/g, '/') : word)) out.push(word)
  }
  return out
}

/**
 * The first word of a command that names a `.personal` file in a spelling not read (Windows): what it would change is
 * not known. Not asked of what is only text: what `echo` / `printf` say, a heredoc's body. `~…` is the shell's own.
 */
function unreadPersonalWord(root: string, command: string, cwd?: string): GuardDecision {
  if (!isWindowsFolder(root)) return { deny: false }
  const newline = command.indexOf('\n')
  const run = command.includes('<<') && newline >= 0 ? command.slice(0, newline) : command
  for (const part of run.split(/&&|\|\||;|\n|\|/)) {
    if (/^\s*(echo|printf)\s/.test(part) && !/\$\(|`/.test(part)) continue
    for (const word of personalWords(part, true)) {
      const unread = word.startsWith('~') ? { deny: false as const } : refuseUnread(root, word, cwd)
      if (unread.deny) return unread
    }
  }
  return { deny: false }
}

/** After a call that may have changed `.personal` files: tell the keeper what is on disk now is the AI's. */
export function notePersonalWrite(guard: WriteGuard | undefined, toolName: string, toolInput: Record<string, unknown> | undefined, cwd?: string): void {
  // A shell command's end proves nothing of who wrote what is there now (it may only read, or run while the member
  // saves): its files are kept again before the next write.
  if (!guard?.wroteFile || toolName === 'Bash') return
  for (const file of personalWriteTargets(guard, toolName, toolInput, cwd)) {
    try { guard.wroteFile(file) } catch { /* the next write keeps once more */ }
  }
}

export function notKeptMessage(rel: string): string {
  return `このファイル（${rel}）の今の内容を残せなかったため、書き換えていません。個人用フォルダ（.personal）のファイルはほかに写しがないので、今の内容を残してから書き換えます。PC の空き容量を確かめてから、もう一度ためしてください。`
}

/**
 * Before a call changes a `.personal` file: its current version kept (backup history, 「AI が書き換える前の内容」), or the
 * call refused. Run after the guards' own refusals, before the tool runs (a call the member then declines may leave one
 * copy more: harmless).
 */
export async function keepBeforePersonalWrite(guard: WriteGuard | undefined, toolName: string, toolInput: Record<string, unknown> | undefined, cwd?: string): Promise<GuardDecision> {
  if (!guard?.keepBeforeWrite) return { deny: false }
  if (toolName === 'Bash' && typeof toolInput?.command === 'string') {
    const unread = unreadPersonalWord(guard.root, toolInput.command, cwd)
    if (unread.deny) return unread
  }
  for (const file of personalWriteTargets(guard, toolName, toolInput, cwd)) {
    const kept = await guard.keepBeforeWrite(file).catch(() => false)
    if (kept) continue
    const rel = path.relative(guard.root, file).split(path.sep).join('/')
    return { deny: true, path: rel, folder: rel.split('/').slice(0, -1).join('/'), message: notKeptMessage(rel), code: 'not-kept' }
  }
  return { deny: false }
}

/**
 * A name a disk takes for git's own folder: `.git` in any A–Z case or look-alike (`lookalikeKey`:
 * APFS / NTFS fold them), with the trailing dots and spaces Windows drops, an NTFS stream suffix
 * (`.git::$INDEX_ALLOCATION`), or its NTFS short names (`GIT~1`, the hashed `GI7EBA~1`: git's own
 * `is_ntfs_dotgit`).
 */
function isGitDirName(name: string): boolean {
  const key = lookalikeKey(name.split(':')[0]).replace(/[. ]+$/, '')
  return key === '.git' || /^(git|gi7eba)~\d+$/.test(key)
}

const inGitDir = (absolute: string): boolean => absolute.split(/[\\/]+/).some(isGitDirName)

export function gitDirMessage(path: string): string {
  return `このファイル（${path}）は、同期の仕組み（.git）が使う場所のため、AI は書き込めません。同期の設定を変える必要がある場合は、ユーザーに伝えてください。`
}

/**
 * Git's own folder (audit #5): never written by the AI, for every role and wherever it is — the
 * company folder, a private folder's clone, `.workspace/`, outside the company —, as written and where
 * it resolves on disk (a link cannot lead in). The app's git reads `.git/config` outside the agent's
 * sandbox with the sync pass (sync/git-factory.ts), so a line there would run the AI's command at the
 * next sync. A file named `.git` counts too (a gitfile points git elsewhere).
 */
function checkGitDir(guard: WriteGuard, target: string, cwd?: string): GuardDecision {
  const absolute = onDisk(guard.root, target, cwd)
  const real = realPathOf(absolute)
  if (!inGitDir(absolute) && !(real !== undefined && inGitDir(real))) return { deny: false }
  const shown = relativeTo(guard.root, target, cwd) ?? absolute
  return { deny: true, path: shown, folder: '.git', message: gitDirMessage(shown), code: 'agent-config' }
}

/**
 * Git's own folder alone, for a call with no write guard: the same refusal as checkWritePath's first
 * step (file tools, literal Bash redirects / tee), the paths judged from `cwd`.
 */
export function decideGitDirWrite(toolName: string, toolInput: Record<string, unknown> | undefined, cwd?: string): GuardDecision {
  const base = cwd && isWrittenFromTop(cwd) ? cwd : process.cwd()
  const guard: WriteGuard = { root: base, getAccess: () => undefined }
  for (const target of toolWriteTargets(base, toolName, toolInput)) {
    const unread = refuseUnread(base, target)
    if (unread.deny) return unread
    const d = checkGitDir(guard, target, base)
    if (d.deny) return d
  }
  return { deny: false }
}

/** Decide for one absolute-or-relative target path. */
export function checkWritePath(guard: WriteGuard, target: string, cwd?: string): GuardDecision {
  if (!target) return { deny: false }
  const unread = refuseUnread(guard.root, target, cwd)
  if (unread.deny) return unread
  // Git's own folder: before everything else, for everyone (owners and unknown access included).
  const gitDir = checkGitDir(guard, target, cwd)
  if (gitDir.deny) return gitDir
  // A step's run or consultation: only its deliverable folder (checked first, outside the company too).
  const area = checkDeliverableFolder(guard, target, cwd)
  if (area.deny) return area
  const rel = relativeTo(guard.root, target, cwd)
  if (rel === null) return { deny: false } // outside the company: not ours to judge
  if (guard.folderKind === 'none') {
    const delivered = checkShelfFile(guard, rel, target, cwd)
    return delivered.deny ? delivered : checkAgentConfig(guard, rel)
  }
  // Not downloaded: the member (and the AI) cannot see what teammates keep
  // there, and sync would hold the file back rather than share it.
  const notDownloaded = guard.getNotDownloaded?.() ?? []
  const missing = notDownloaded.length > 0 ? excludedFolderOf(notDownloaded, rel) : null
  if (missing !== null) {
    const folder = missing.normalize('NFC')
    return { deny: true, path: rel, folder, message: notDownloadedAgentMessage(folder), code: 'not-downloaded' }
  }
  if (isInstructionFile(rel) && !isUnsharedPath(rel)) {
    const authority = guard.getInstructionAuthority?.()
    if (authority && !mayChangeInstructionFile(authority, rel)) {
      return { deny: true, path: rel, folder: rel.split('/').slice(0, -1).join('/'), message: instructionFileMessage(rel), code: 'instruction-file' }
    }
  }
  if (isSkillFile(rel) && !isUnsharedPath(rel)) {
    const authority = guard.getInstructionAuthority?.()
    if (authority?.skillEditing
      && !mayChangeSkillFile({ ...authority, skillEditing: authority.skillEditing }, rel)
      && !inPrivateSkill(guard.getPrivateSkills?.() ?? [], rel)) {
      return { deny: true, path: rel, folder: rel.split('/').slice(0, -1).join('/'), message: skillFileMessage(rel), code: 'skill-file' }
    }
  }
  // Agent config (.mcp.json, .codex/, and everything in .claude/ / .agents/
  // that is not a skill or instruction file): owner/admin only, the push
  // check's rule (shared/core/agent-config.ts). Unknown authority never blocks.
  const config = checkAgentConfig(guard, rel)
  if (config.deny) return config
  if (TYPE_DEFINITION_RE.test(lookalikeKey(rel))) {
    const authority = guard.getInstructionAuthority?.()
    if (authority && !FULL_ACCESS_ROLES.has(authority.role)) {
      return { deny: true, path: rel, folder: '.acb/types', message: typeDefinitionMessage(rel), code: 'type-definition' }
    }
  }
  // A private folder the member may only read: known locally (cached
  // /me/scopes), so it applies even when the write access is unknown. Folder
  // names the member may not use are asked of the server: decideReservedWrite.
  const privateFolders = guard.getPrivateFolderView?.()
  if (privateFolders) {
    const readOnly = privateFolders.readOnlyFolderOf(rel)
    if (readOnly !== null) return { deny: true, path: rel, folder: readOnly, message: readOnlyMessage(readOnly), code: 'read-only-folder' }
  }
  const access = guard.getAccess()
  if (!access || access.all) return { deny: false }
  const decision = evaluateWrite(access, rel)
  if (decision.write) return { deny: false }
  const folder = decision.scopePath ?? rel.split('/').slice(0, -1).join('/')
  return { deny: true, path: rel, folder, message: readOnlyMessage(folder), code: 'read-only-folder' }
}

export function shelfFileMessage(path: string): string {
  return `このファイル（${path}）は会社から届いた Skill や決まりのため、AI は変更できません。この PC で変えても、次に受け取るときに元に戻ります。変更が必要な場合は、スキルの画面の「自分用に直す」でメンバーに直してもらうか、管理者に依頼してください。`
}

/** A file the company delivered: both as written and where it resolves on disk, so a link cannot lead in. */
function checkShelfFile(guard: WriteGuard, rel: string, target: string, cwd?: string): GuardDecision {
  const managed = guard.getShelfPaths?.() ?? []
  if (managed.length === 0) return { deny: false }
  const real = realRelativePath(guard.root, target, cwd)
  const hit = managedShelfPath(managed, rel) ?? (real === null ? null : managedShelfPath(managed, real))
  if (hit === null) return { deny: false }
  return { deny: true, path: rel, folder: hit, message: shelfFileMessage(rel), code: isInstructionFile(hit) ? 'instruction-file' : 'skill-file' }
}

/** Agent config (.mcp.json, .claude/settings*.json, hooks, .codex/…): owner/admin only; unknown authority never blocks. */
function checkAgentConfig(guard: WriteGuard, rel: string): GuardDecision {
  if (isAgentConfig(rel) && !isUnsharedPath(rel)) {
    const authority = guard.getInstructionAuthority?.()
    if (authority && !FULL_ACCESS_ROLES.has(authority.role)) {
      return { deny: true, path: rel, folder: rel.split('/').slice(0, -1).join('/'), message: agentConfigMessage(rel), code: 'agent-config' }
    }
  }
  return { deny: false }
}

/**
 * Literal redirection / tee targets of a shell command, conservatively: only
 * operators outside quotes, only words without expansions or globs, and
 * nothing after a heredoc starts. Returns [] when the command changes
 * directory (relative targets would be resolved against the wrong folder).
 * `windows`: a backslash is part of a path there (`"C:\a"`), read as the shell reads it.
 */
export function bashWriteTargets(command: string, windows = false): string[] {
  const newline = command.indexOf('\n')
  const firstLine = command.includes('<<') && newline >= 0 ? command.slice(0, newline) : command
  if (/(^|[\s;&|(])(cd|pushd)(\s|$)/.test(command)) return []
  if (/\(\(|\[\[/.test(firstLine)) return [] // arithmetic and [[ ]] tests use '>' too
  // Tokenise: words (quotes removed) and operators.
  type Tok = { op?: string; word?: string; literal: boolean }
  const toks: Tok[] = []
  let i = 0
  const s = firstLine
  while (i < s.length) {
    const ch = s[i]
    if (/\s/.test(ch)) { i++; continue }
    const op = /^(&>>|&>|\d*>>|\d*>&|\d*>\||\d*>|\||;|&&|&|<|\(|\))/.exec(s.slice(i))
    if (op) {
      toks.push({ op: op[0].replace(/^\d+/, ''), literal: true })
      i += op[0].length
      continue
    }
    let word = ''
    let literal = true
    while (i < s.length && !/\s/.test(s[i]) && !/[|;&<>()]/.test(s[i])) {
      const c = s[i]
      if (c === "'") {
        const end = s.indexOf("'", i + 1)
        if (end < 0) return []
        word += s.slice(i + 1, end); i = end + 1
      } else if (c === '"') {
        const end = s.indexOf('"', i + 1)
        if (end < 0) return []
        const inner = s.slice(i + 1, end)
        // An odd backslash at its end belongs to the quote.
        if (windows ? /[$`]/.test(inner) || /(^|[^\\])(\\\\)*\\$/.test(inner) : /[$`\\]/.test(inner)) literal = false
        word += windows ? inner.replace(/\\\\/g, '\\') : inner; i = end + 1
      } else if (windows && c === '\\' && i + 1 < s.length) {
        word += s[i + 1]; i += 2
      } else {
        // `~` is the shell's own at a word's start alone; inside one it is part of a name on Windows (`REPORT~1`).
        if (/[$`*?[\]{}~\\]/.test(c) && !(windows && c === '~' && word !== '')) literal = false
        word += c; i++
      }
    }
    toks.push({ word, literal })
  }
  const targets: string[] = []
  for (let k = 0; k < toks.length; k++) {
    const t = toks[k]
    if (t.op && ['>', '>>', '>|', '&>', '&>>'].includes(t.op)) {
      const next = toks[k + 1]
      if (next?.word !== undefined && next.literal && next.word) targets.push(next.word)
    }
    // tee [-a] file...
    if (t.word === 'tee' && (k === 0 || toks[k - 1].op === '|' || toks[k - 1].op === ';' || toks[k - 1].op === '&&')) {
      for (let m = k + 1; m < toks.length && toks[m].word !== undefined; m++) {
        const w = toks[m]
        if (w.word!.startsWith('-')) continue
        if (w.literal && w.word) targets.push(w.word)
      }
    }
  }
  return targets.filter(p => !p.startsWith('/dev/'))
}

/**
 * The write targets of one tool call (absolute or relative), as
 * decideToolWrite judges them.
 */
function toolWriteTargets(root: string, toolName: string, toolInput: Record<string, unknown> | undefined): string[] {
  const key = FILE_TOOLS[toolName]
  if (key) {
    const target = toolInput?.[key]
    return typeof target === 'string' && target ? [target] : []
  }
  if (toolName === 'Bash' && typeof toolInput?.command === 'string') return bashWriteTargets(toolInput.command, isWindowsFolder(root))
  return []
}

/**
 * The reserved-name half of the guard, asked of the server (POST
 * …/paths/check, cached): a write that would create something at a folder
 * name the member may not use — a private folder they cannot read — is
 * refused with the server's sentence, naming only what the AI typed. Unknown
 * answers allow. Run after decideToolWrite.
 */
export async function decideReservedWrite(guard: WriteGuard | undefined, toolName: string, toolInput: Record<string, unknown> | undefined, cwd?: string): Promise<GuardDecision> {
  const view = guard?.getPrivateFolderView?.()
  if (!guard || !view) return { deny: false }
  for (const target of toolWriteTargets(guard.root, toolName, toolInput)) {
    const rel = relativeTo(guard.root, target, cwd)
    if (!rel) continue
    // Every target of these tools is a file.
    const reserved = await view.reservedFolderOf(rel, { file: true }).catch(() => null)
    if (reserved !== null) {
      const folder = reserved.normalize('NFC')
      return { deny: true, path: rel, folder, message: reservedPathMessage(folder), code: 'reserved-path' }
    }
  }
  return { deny: false }
}

/**
 * Edits of a record file (`.md` with a `type` in its frontmatter) that only
 * the record tools may make: state & co. in the frontmatter, or another id /
 * type. `read` gives the file as it is now (null: none yet). Best effort, like
 * the rest of this guard: Bash writes are not inspected, and the server never
 * reads state from files anyway (records.md).
 */
export function decideRecordEdit(
  guard: WriteGuard | undefined, toolName: string, toolInput: Record<string, unknown> | undefined, cwd?: string,
  read: (absolute: string) => string | null = absolute => { try { return readFileSync(absolute, 'utf8') } catch { return null } },
): GuardDecision {
  if (!guard || !toolInput || !['Write', 'Edit', 'MultiEdit'].includes(toolName)) return { deny: false }
  const target = toolInput.file_path
  if (typeof target !== 'string' || !/\.md$/i.test(target)) return { deny: false }
  const rel = relativeTo(guard.root, target, cwd)
  if (rel === null || isUnsharedPath(rel)) return { deny: false }
  const absolute = onDisk(guard.root, target, cwd)
  const before = read(absolute)
  let after: string | null = null
  if (toolName === 'Write') after = typeof toolInput.content === 'string' ? toolInput.content : null
  else {
    const edits = toolName === 'Edit' ? [toolInput] : Array.isArray(toolInput.edits) ? toolInput.edits as Array<Record<string, unknown>> : []
    after = before
    for (const e of edits) {
      if (after === null || typeof e?.old_string !== 'string' || typeof e?.new_string !== 'string') { after = null; break }
      after = e.replace_all === true ? after.split(e.old_string).join(e.new_string) : after.replace(e.old_string, () => e.new_string as string)
    }
  }
  if (after === null) return { deny: false }
  const problem = recordFileEditProblem(before, after)
  if (!problem) return { deny: false }
  return { deny: true, path: rel, folder: rel.split('/').slice(0, -1).join('/'), message: recordFileMessage(rel, problem), code: 'record-file' }
}

/** The message the AI sees when a scheduled job's run reads outside its places. */
export function readAreaMessage(places: readonly string[]): string {
  return places.length > 0
    ? `この自動の仕事で読めるのは ${places.map(p => `「${p}」`).join('・')} の中だけです。Glob と Grep には、その中の path を必ず付けてください。`
    : 'この自動の仕事では、ファイルを読めません。'
}

/** Read / Glob / Grep: the place a call reads (`path`, Read's `file_path`); Glob and Grep must name one. */
const READ_TOOLS: Record<string, string> = { Read: 'file_path', Glob: 'path', Grep: 'path', NotebookRead: 'notebook_path' }

/** A scheduled job's read: inside one of its read places or its write area, as written and as it resolves. */
export function checkReadArea(guard: WriteGuard, toolName: string, toolInput: Record<string, unknown> | undefined, cwd?: string): GuardDecision {
  const places = guard.readArea
  const key = READ_TOOLS[toolName]
  if (places === undefined || !key) return { deny: false }
  const refused = (shown: string): GuardDecision => ({ deny: true, path: shown, folder: '', message: readAreaMessage(places), code: 'deliverable-folder' })
  const target = toolInput?.[key]
  if (typeof target !== 'string' || target === '') return refused('')
  // A Glob pattern that climbs out or is absolute reads outside whatever its path says.
  if (toolName === 'Glob' && typeof toolInput?.pattern === 'string' && (isOwnPlace(guard.root, toolInput.pattern) || toolInput.pattern.split(/[\\/]/).includes('..'))) return refused(target)
  // A set watch's pinned copy (4b-4 PR5): the one folder outside the company folder it may read, as written and where it resolves.
  const outside = guard.writeArea?.readOutside
  if (outside !== undefined && insideReadOutside(outside, target, cwd)) return { deny: false }
  const rel = relativeTo(guard.root, target, cwd)
  const real = rel === null ? null : realRelativePath(guard.root, target, cwd)
  if (rel === null || real === null) return refused(target)
  // A set watch reads its Skills from the pinned copy only (I9): never a Skill folder of the company folder, whatever its places.
  if (outside !== undefined && (isSkillTreePath(rel) || isSkillTreePath(real))) return refused(rel)
  // …nor through a search below a read place (Codex review): Glob / Grep may not name a Skill folder in their pattern, and their
  // root may hold none (looked for on disk, bounded; unsure → refused).
  if (outside !== undefined && (toolName === 'Glob' || toolName === 'Grep')) {
    const patterns = [toolInput?.pattern, toolInput?.glob].filter((v): v is string => typeof v === 'string')
    if ((toolName === 'Glob' && patterns.some(mentionsAgentFolder)) || (toolName === 'Grep' && typeof toolInput?.glob === 'string' && mentionsAgentFolder(toolInput.glob))) return refused(rel)
    if (holdsAgentFolder(path.join(realpathSync(guard.root), ...real.split('/')))) return refused(rel)
  }
  const inside = (p: string) => places.some(place => isSameOrAncestorPath(pathKey(place), pathKey(p)))
    || (guard.writeArea !== undefined && 'folder' in guard.writeArea && insideDeliverableAt(p, guard.writeArea.place ?? null, guard.writeArea.folder))
  return inside(rel) && inside(real) ? { deny: false } : refused(rel)
}

/** Whether `target` is inside the folder `outside` (absolute), both as written and where it resolves on disk (links followed). */
function insideReadOutside(outside: string, target: string, cwd?: string): boolean {
  if (!path.isAbsolute(outside)) return false
  const written = onDisk(outside, target, cwd)
  const within = (base: string, p: string) => { const r = path.relative(base, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)) }
  if (!within(path.resolve(outside), written)) return false
  let realBase: string
  try { realBase = realpathSync(outside) } catch { return false }
  const real = realPathOf(written)
  return real !== undefined && within(realBase, real)
}

/** The PreToolUse decision for one Claude Code tool call. */
export function decideToolWrite(guard: WriteGuard | undefined, toolName: string, toolInput: Record<string, unknown> | undefined, cwd?: string): GuardDecision {
  // No guard (none built, or building it failed): git's own folder is still refused, nothing else judged.
  if (!guard) return decideGitDirWrite(toolName, toolInput, cwd)
  if (guard.readArea !== undefined && READ_TOOLS[toolName]) return checkReadArea(guard, toolName, toolInput, cwd)
  const key = FILE_TOOLS[toolName]
  if (key) {
    const target = toolInput?.[key]
    if (typeof target !== 'string') return { deny: false }
    const path = checkWritePath(guard, target, cwd)
    return path.deny ? path : decideRecordEdit(guard, toolName, toolInput, cwd)
  }
  if (toolName === 'Bash') {
    const command = toolInput?.command
    if (typeof command !== 'string') return { deny: false }
    // Nothing in a working folder is shared or synced: a repository there harms nobody.
    const clone = guard.folderKind === 'none' ? { deny: false as const } : checkGitClone(guard.root, command, cwd)
    if (clone.deny) return clone
    for (const target of bashWriteTargets(command, isWindowsFolder(guard.root))) {
      const d = checkWritePath(guard, target, cwd)
      if (d.deny) return d
    }
  }
  return { deny: false }
}

// ---------------------------------------------------------------------------
// git clone → .workspace/
// ---------------------------------------------------------------------------

/** Words of one simple command, quotes removed; `literal` is false when a word has an expansion. */
function shellWords(segment: string): Array<{ word: string; literal: boolean }> {
  const out: Array<{ word: string; literal: boolean }> = []
  for (const m of segment.match(/(?:'[^']*'|"[^"]*"|[^\s'"]+)+/g) ?? []) {
    const literal = !/[$`*?{}~]/.test(m.replace(/'[^']*'/g, ''))
    out.push({ word: m.replace(/'([^']*)'|"([^"]*)"/g, (_, a, b) => a ?? b ?? ''), literal })
  }
  return out
}

/** Options of `git clone` that take a separate value. */
const CLONE_VALUE_OPTIONS = new Set(['-b', '--branch', '-o', '--origin', '-c', '--config', '--depth', '--reference', '--reference-if-able', '-u', '--upload-pack', '--separate-git-dir', '--template', '--filter', '-j', '--jobs', '--shallow-since', '--shallow-exclude', '--server-option', '--bundle-uri', '--ref-format'])

/** The directory name git picks for a clone without one: last path part, minus `.git`. */
export function defaultCloneDir(repo: string): string {
  const trimmed = repo.replace(/[\\/]+$/, '').replace(/\.git$/i, '').replace(/[\\/]+$/, '')
  const last = trimmed.split(/[\\/:]/).pop() ?? ''
  return last || 'repo'
}

export function cloneMessage(name: string): string {
  return `外部のGitリポジトリは、会社フォルダ直下の「.workspace/」の中に置いてください（.workspace/ は共有されません）。会社フォルダの他の場所に置くと、会社の全員に共有されたり、同期が止まったりします。例: git clone <URL> .workspace/${name}`
}

type ShellWord = { word: string; literal: boolean }

/**
 * Each `git <sub>` (and `gh repo clone`, as sub 'clone') in a shell command:
 * the words after the subcommand and the directory it runs in (`cwd`, a
 * literal `cd` before it, `git -C`). Invocations whose directory cannot be
 * worked out (`cd $X`) are left out.
 */
function gitInvocations(command: string, cwd?: string): Array<{ sub: string; rest: ShellWord[]; here?: string }> {
  const found: Array<{ sub: string; rest: ShellWord[]; here?: string }> = []
  let dir = cwd
  let dirKnown = true
  for (const segment of command.split(/&&|\|\||;|\n|\|/)) {
    const words = shellWords(segment.trim())
    if (words.length === 0) continue
    const head = words[0].word
    if (head === 'cd' || head === 'pushd') {
      const to = words[1]
      if (to && to.literal && to.word !== '-') dir = writtenFrom(dir, to.word)
      else dirKnown = false
      continue
    }
    let here = dir
    let hereKnown = dirKnown
    if (/(^|\/)git$/.test(head)) {
      let i = 1
      for (; i < words.length && words[i].word.startsWith('-'); i++) {
        const w = words[i].word
        if (w === '-C') {
          const to = words[++i]
          if (to?.literal) here = writtenFrom(here, to.word)
          else hereKnown = false
        } else if (w === '-c' || w === '--git-dir' || w === '--work-tree' || w === '--namespace') i++
      }
      if (!words[i] || !hereKnown) continue
      found.push({ sub: words[i].word, rest: words.slice(i + 1), here })
    } else if (/(^|\/)gh$/.test(head) && words[1]?.word === 'repo' && words[2]?.word === 'clone') {
      const dash = words.findIndex(w => w.word === '--')
      if (hereKnown) found.push({ sub: 'clone', rest: words.slice(3, dash >= 0 ? dash : undefined), here })
    }
  }
  return found
}

/** Positional words of a subcommand, skipping options (and the values of `valueOptions`). */
function positionalWords(rest: ShellWord[], valueOptions: Set<string>): ShellWord[] {
  const positional: ShellWord[] = []
  for (let k = 0; k < rest.length; k++) {
    const w = rest[k].word
    if (w === '--') { positional.push(...rest.slice(k + 1)); break }
    if (w.startsWith('-')) {
      if (valueOptions.has(w)) k++
      continue
    }
    positional.push(rest[k])
  }
  return positional
}

/**
 * Where each `git clone` / `gh repo clone` in a shell command would put the
 * repository: the target as written plus the directory it is relative to
 * (`cwd`, a literal `cd` before it, `git -C`). Clones whose target cannot be
 * worked out (expansions, `cd $X`) are left out.
 */
export function gitCloneTargets(command: string, cwd?: string): Array<{ target: string; cwd?: string; name: string }> {
  const found: Array<{ target: string; cwd?: string; name: string }> = []
  for (const { sub, rest, here } of gitInvocations(command, cwd)) {
    if (sub !== 'clone') continue
    const positional = positionalWords(rest, CLONE_VALUE_OPTIONS)
    const repo = positional[0]
    if (!repo) continue
    const target = positional[1]
    if (target && !target.literal) continue
    const name = defaultCloneDir(target ? target.word : repo.word)
    found.push({ target: target ? target.word : name, cwd: here, name })
  }
  return found
}

/** Options of `git init` that take a separate value. */
const INIT_VALUE_OPTIONS = new Set(['-b', '--initial-branch', '--template', '--separate-git-dir', '--object-format', '--ref-format'])

export function initMessage(name: string): string {
  return `新しいGitリポジトリは、会社フォルダ直下の「.workspace/」の中に作ってください（.workspace/ は共有されません）。会社フォルダの他の場所に作ると、同期のたびにメンバーに確認が表示され、中身は共有されません。例: git init .workspace/${name}`
}

/**
 * Where each `git init` in a shell command would create a repository: its
 * directory argument (default `.`) and the directory it is relative to.
 * Targets that cannot be worked out (expansions, `cd $X`) are left out.
 */
export function gitInitTargets(command: string, cwd?: string): Array<{ target: string; cwd?: string; name: string }> {
  const found: Array<{ target: string; cwd?: string; name: string }> = []
  for (const { sub, rest, here } of gitInvocations(command, cwd)) {
    if (sub !== 'init') continue
    const target = positionalWords(rest, INIT_VALUE_OPTIONS)[0]
    if (target && !target.literal) continue
    const word = target ? target.word : '.'
    const lastPart = (p?: string) => p?.replace(/[\\/]+$/, '').split(/[\\/]/).filter(x => x && x !== '.' && x !== '..').pop()
    const name = lastPart(word) ?? lastPart(here) ?? 'repo'
    found.push({ target: word, cwd: here, name })
  }
  return found
}

/** Is a repository at this company-relative path inside `.workspace/` (not `.workspace` itself)? */
function inWorkspace(rel: string): boolean {
  const segments = rel.normalize('NFC').split('/')
  return segments[0] === '.workspace' && segments.length > 1
}

/**
 * Refuse a clone, or a new `git init`, into the company folder outside
 * `.workspace/`. Sync would not share such a repository (it asks the member
 * and keeps it on that computer), so the AI is sent to `.workspace/` first.
 * `git init` of the company folder itself (re-initialising it) is left alone.
 */
export function checkGitClone(root: string, command: string, cwd?: string): GuardDecision {
  if (/\bclone\b/.test(command)) {
    for (const clone of gitCloneTargets(command, cwd)) {
      const unread = refuseUnread(root, clone.target, clone.cwd ?? root)
      if (unread.deny) return unread
      const rel = relativeTo(root, clone.target, clone.cwd ?? root)
      if (rel === null) continue // outside the company: not shared
      if (inWorkspace(rel)) continue
      return { deny: true, path: rel, folder: rel.normalize('NFC').split('/').slice(0, -1).join('/'), message: cloneMessage(clone.name), code: 'git-clone' }
    }
  }
  if (/\binit\b/.test(command)) {
    for (const init of gitInitTargets(command, cwd)) {
      const unread = refuseUnread(root, init.target, init.cwd ?? root)
      if (unread.deny) return unread
      const rel = relativeTo(root, init.target, init.cwd ?? root)
      if (rel === null || rel === '') continue // outside the company, or the company folder itself
      if (inWorkspace(rel)) continue
      return { deny: true, path: rel, folder: rel.normalize('NFC').split('/').slice(0, -1).join('/'), message: initMessage(init.name), code: 'git-init' }
    }
  }
  return { deny: false }
}
