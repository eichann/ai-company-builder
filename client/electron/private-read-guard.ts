// これを外すと起きる事故：非公開フォルダを読んだ相談の言葉が、尋ねられずに会社の公開の場所や外へ出る（#1271・#1285）
/**
 * Private content → public places (permission plan §1.3 D5).
 *
 * A member who may read a private folder has an AI that may read it too —
 * that is correct, and the server cannot tell a legitimate summary from a
 * leak (it is the same as the member copying a file by hand). What the app
 * can do is notice, per conversation, that the AI has READ something inside
 * a private folder, and from then on ask the member before the AI writes
 * into a public place of the company, or sends anything out (web, MCP).
 *
 * Multi-layered, never complete: a write through Bash that this file cannot
 * parse, or a read through a script, can slip past. The mark itself is kept
 * with the consultation (chat-server.ts `privateMarks`), so it holds after the
 * app restarts or the tab is closed; the member's 許可 lives in memory only. The server keeps the private
 * folder's contents out of the company repository either way (RESERVED_PATH);
 * this guard is about copies the member did not intend.
 *
 * Pure (no Electron): the hooks in agents/claude.ts and chat-server.ts feed
 * it tool calls and results; tests drive it directly.
 */
import { foldAsciiCase } from '../shared/write-access'
import { isWindowsFolder } from '../shared/pc-path'
import { placeInCompany } from './pc-place'
import { excludedFolderOf } from '../shared/sparse-paths'
import { bashWriteTargets } from './write-guard'
import { mayReadUnseen, windowsRuns, windowsSends, windowsWrites } from './windows-commands'
import { inputAsToolReads } from '../shared/agents/claude-tool-input'
import { WEB_RESEARCH_TOOL_ID } from '../shared/web-research'
import { secondOpinionTargetOf } from '../shared/agents/second-opinion'
import { agentShortLabel } from '../shared/agents/registry'

export interface PrivateReadContext {
  /** The company's checkout root (absolute). */
  root: string
  /**
   * Private folders the member may read (company-relative, NFC), read on
   * every call. undefined = unknown (offline, old server): local reads then
   * cannot be recognised, but company_read_file / company_search results
   * still mark the conversation (the server labels them).
   */
  getPrivateFolders: () => readonly string[] | undefined
}

/** What one conversation has read from private folders. */
export interface PrivateReadState {
  /** Private folders (company-relative) the AI read something from, in the order seen. */
  folders: Set<string>
  /** The conversation's earlier tool calls were replayed (seedFromMessages). */
  seeded?: boolean
  /**
   * The kinds of question the member already allowed in this conversation
   * (pressed 許可): that kind is not asked again. Lives as long as the state —
   * in memory, so a conversation reopened after the app restarted asks once more.
   */
  consented?: Set<PrivateAskKind>
  /**
   * Told whenever a folder is added (chat-server.ts keeps the mark with the consultation, private-marks-store.ts, so it
   * holds after the app restarts or the tab is closed). The one place a mark is noticed: every mark goes through `folders`.
   */
  onMarked?: () => void
  /** The mark could not be kept yet (its last write failed): held in memory meanwhile (chat-server.ts). */
  unkept?: boolean
}

/** What a question is about: a write to a public place, or something sent out. Consent is per kind. */
export type PrivateAskKind = 'write' | 'send'

/** Remember that the member allowed this kind of question for the rest of the conversation. */
export function recordPrivateConsent(state: PrivateReadState, kind: PrivateAskKind): void {
  if (!state.consented) state.consented = new Set()
  state.consented.add(kind)
}

/** `folders`, telling its state when something new is added (`onMarked`); a throw there never undoes the mark. */
class MarkedFolders extends Set<string> {
  constructor(private readonly added: () => void) { super() }
  override add(folder: string): this {
    const fresh = !this.has(folder)
    super.add(folder)
    if (fresh) { try { this.added() } catch { /* kept in memory either way */ } }
    return this
  }
}

export const createPrivateReadState = (): PrivateReadState => {
  const state: PrivateReadState = { folders: new Set() }
  state.folders = new MarkedFolders(() => state.onMarked?.())
  return state
}

/**
 * The mark of private reads carried over from other conversations (とまり's finishing, made from consultations that read
 * one: orchestrator design 2026-12-04 I16c). Not a folder: it names none, so no private folder's files count as read by
 * it — it only makes public writes and sends ask, as a read of its own would.
 */
export const CARRIED_PRIVATE_READ = '\u0000carried'

export function carryPrivateReads(state: PrivateReadState): void {
  state.folders.add(CARRIED_PRIVATE_READ)
}

/**
 * Whether this conversation's own state is marked. Another consultation is asked through private-mark.ts (`markOf`):
 * one not seen in this run is never 「読んでいない」 for that.
 */
export function hasReadPrivate(state: PrivateReadState): boolean {
  return state.folders.size > 0
}

const conversations = new Map<string, PrivateReadState>()

/** The state of one conversation (by the app's session id), created on first use. */
export function privateReadStateFor(appSessionId: string): PrivateReadState {
  let state = conversations.get(appSessionId)
  if (!state) {
    state = createPrivateReadState()
    conversations.set(appSessionId, state)
  }
  return state
}

/** The state of one conversation if this run tracks it (never creates one). */
export function privateReadStateIfAny(appSessionId: string): PrivateReadState | undefined {
  return conversations.get(appSessionId)
}

/** Forget a conversation (new chat / tab closed / history deleted). */
export function forgetPrivateReads(appSessionId: string): void {
  conversations.delete(appSessionId)
}

/**
 * The private folder `target` is in, or null (outside the company, public, or the private folders are not known). A
 * spelling not read counts as a read of one (`CARRIED_PRIVATE_READ`: it names none).
 */
export function privateFolderOfPath(ctx: PrivateReadContext, target: string, cwd?: string): string | null {
  const folders = ctx.getPrivateFolders()
  if (!folders || folders.length === 0 || !target) return null
  const place = placeInCompany(ctx.root, target, cwd)
  if (place.kind === 'unknown') return CARRIED_PRIVATE_READ
  if (place.kind === 'outside' || place.rel === '') return null
  return excludedFolderOf(folders, place.rel)
}

const READ_TOOLS: Record<string, string> = { Read: 'file_path', View: 'file_path', NotebookRead: 'notebook_path' }

/**
 * Note a tool call BEFORE it runs: reading a file inside a private folder,
 * or a shell command that names one (or runs inside one). Conservative —
 * marking a conversation that then reads nothing only costs a confirmation.
 */
export function noteToolInput(ctx: PrivateReadContext | undefined, state: PrivateReadState, toolName: string, toolInput: Record<string, unknown> | undefined, cwd?: string): void {
  if (!ctx) return
  const key = READ_TOOLS[toolName]
  if (key) {
    const target = toolInput?.[key]
    const folder = typeof target === 'string' ? privateFolderOfPath(ctx, target, cwd) : null
    if (folder) state.folders.add(folder)
    return
  }
  if (toolName === 'Grep') {
    // Content of every file below the searched folder can come back.
    const target = typeof toolInput?.path === 'string' && toolInput.path ? toolInput.path : (cwd ?? ctx.root)
    const inside = privateFolderOfPath(ctx, target, cwd)
    if (inside) state.folders.add(inside)
    return
  }
  if (toolName === 'Bash') {
    const command = typeof toolInput?.command === 'string' ? toolInput.command : ''
    const inCwd = cwd ? privateFolderOfPath(ctx, cwd) : null
    if (inCwd) state.folders.add(inCwd)
    for (const folder of foldersNamedFrom(ctx, command, cwd)) state.folders.add(folder)
  }
}

/** Private folders whose path appears in `text` (relative or absolute spelling, NFC/NFD, A–Z folded). */
export function foldersNamedIn(ctx: PrivateReadContext, text: string): string[] {
  const folders = ctx.getPrivateFolders()
  if (!folders || folders.length === 0 || !text) return []
  const said = isWindowsFolder(ctx.root) ? text.replace(/\\+/g, '/') : text
  const hay = said.normalize('NFC').toLowerCase()
  return folders.filter(f => {
    const needle = f.normalize('NFC').toLowerCase()
    // The folder itself, or something inside it — not merely a longer name.
    const at = (from: number): boolean => {
      const i = hay.indexOf(needle, from)
      if (i < 0) return false
      const after = hay[i + needle.length]
      const before = i === 0 ? '' : hay[i - 1]
      const boundaryBefore = before === '' || /[\s/'"`=(:]/.test(before)
      const boundaryAfter = after === undefined || /[\s/'"`;|&)>]/.test(after)
      return (boundaryBefore && boundaryAfter) || at(i + 1)
    }
    return at(0)
  })
}

/** A command's text as its shell joins the words of it: no quotes or escapes, one `/` for each step, and lists cut apart. */
function asShellJoins(command: string, windows: boolean): string {
  const joined = windows ? command.replace(/\\+/g, '/') : command.replace(/\\\n?/g, '')
  return joined.replace(/\$?["']/g, '').replace(/\/(?:\.?\/)+/g, '/').replace(/[,<{}]/g, ' ')
}

/**
 * Private folders a command names from the company's top or from `cwd` — a command run in a private folder's parent
 * names it by its last part(s) (`cat 給与/a.csv` in `経理`). Read as it is written and as its shell joins it: either
 * counts. For a command only: in a result's text (`foldersNamedIn`) a comma is ordinary writing.
 */
export function foldersNamedFrom(ctx: PrivateReadContext, command: string, cwd?: string): string[] {
  const readings = [command, asShellJoins(command, isWindowsFolder(ctx.root))]
  const namedIn = (at: PrivateReadContext) => readings.flatMap(text => foldersNamedIn(at, text))
  const named = new Set(namedIn(ctx))
  const place = cwd ? placeInCompany(ctx.root, cwd) : null
  const from = place?.kind === 'inside' ? place.rel : null
  const folders = ctx.getPrivateFolders()
  if (from && folders && command) {
    const base = `${from.normalize('NFC')}/`
    const below = folders.filter(f => f.normalize('NFC').toLowerCase().startsWith(base.toLowerCase()))
    const rel = (f: string) => f.normalize('NFC').slice(base.length)
    const hit = namedIn({ root: ctx.root, getPrivateFolders: () => below.map(rel) })
    for (const f of below) if (hit.includes(rel(f))) named.add(f)
  }
  return [...named]
}

/** Text of a tool result, whatever shape the SDK hands back. */
function resultText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  try { return JSON.stringify(value) } catch { return '' }
}

/**
 * Note a tool RESULT: a Grep or shell command whose output lists a path
 * inside a private folder has put (part of) that file in the conversation.
 */
export function noteToolResult(ctx: PrivateReadContext | undefined, state: PrivateReadState, toolName: string, toolResponse: unknown): void {
  if (!ctx) return
  // Glob lists names only (no content): not marked.
  if (toolName !== 'Grep' && toolName !== 'Bash') return
  for (const folder of foldersNamedIn(ctx, resultText(toolResponse))) state.folders.add(folder)
}

/**
 * Note what the app's read-only company file tools returned
 * (company-files/tools.ts): `company_read_file` labels content from a private
 * folder with `privateFolder`; `company_search` lists the private folders it
 * searched, and a match inside one is private content.
 */
export function noteCompanyFileResult(state: PrivateReadState, toolName: string, output: string): void {
  let data: Record<string, unknown>
  try { data = JSON.parse(output) } catch { return }
  if (!data || typeof data !== 'object' || 'error' in data) return
  if (toolName === 'company_read_file' && typeof data.privateFolder === 'string' && data.privateFolder) {
    state.folders.add(data.privateFolder.normalize('NFC'))
    return
  }
  if (toolName === 'company_search' && data.privateFolders && typeof data.privateFolders === 'object' && Array.isArray(data.matches)) {
    const searched = Object.keys(data.privateFolders as Record<string, unknown>).map(p => p.normalize('NFC'))
    for (const m of data.matches as Array<{ path?: unknown }>) {
      if (typeof m?.path !== 'string') continue
      const folder = excludedFolderOf(searched, m.path)
      if (folder) state.folders.add(folder)
    }
  }
}

/**
 * Replay the tool calls of a conversation the app shows (UI messages), so a
 * conversation reopened after the app restarted is marked again. Only what
 * the UI kept: inputs of local reads, and company file tool outputs.
 */
export function seedFromMessages(ctx: PrivateReadContext | undefined, state: PrivateReadState, messages: unknown, cwd?: string): void {
  if (!Array.isArray(messages)) return
  for (const message of messages as Array<{ parts?: unknown }>) {
    if (!Array.isArray(message?.parts)) continue
    for (const part of message.parts as Array<Record<string, unknown>>) {
      const type = typeof part?.type === 'string' ? part.type : ''
      const toolName = type === 'dynamic-tool' ? String(part.toolName ?? '') : type.startsWith('tool-') ? type.slice(5) : ''
      if (!toolName) continue
      let input = part.input as Record<string, unknown> | undefined
      if (typeof input === 'string') { try { input = JSON.parse(input) } catch { input = undefined } }
      noteToolInput(ctx, state, toolName, inputAsToolReads(toolName, input), cwd)
      const company = /^mcp__acb_company_files__(company_\w+)$/.exec(toolName)
      if (company && part.output !== undefined) {
        const out = part.output
        const text = typeof out === 'string' ? out
          : Array.isArray((out as { content?: unknown })?.content)
            ? ((out as { content: Array<{ text?: string }> }).content.map(c => c.text ?? '').join(''))
            : resultText(out)
        noteCompanyFileResult(state, company[1], text)
      }
    }
  }
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

export type PrivateWriteDecision =
  | { ask: false }
  | { ask: true; kind: PrivateAskKind; message: string }

const FILE_TOOLS: Record<string, string> = { Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' }

/**
 * The app's own MCP servers: never send anything out (acb_review only shows a
 * request to the member; acb_app only lists, closes and reopens the main window's
 * tabs on this computer). Not the web research (`acb_web`): its question goes out
 * to the web.
 */
const APP_MCP_SERVERS = ['acb_company_files', 'acb_consultations', 'acb_review', 'acb_app']

/**
 * Never shared: the app's scratch area, and anything inside a `.personal/`
 * at any depth (sync excludes it, the push checker refuses it as
 * [PERSONAL_PATH]) — except the `.gitignore` directly inside one, which is
 * shared. `rel` is already resolved lexically (`..` applied) and NFC; the
 * folder name is A–Z-folded like the push checker's /\.personal\//i.
 */
function isUnsharedPath(rel: string): boolean {
  const segments = rel.normalize('NFC').split('/')
  if (segments[0] === '.workspace' || segments[0] === '.backups') return true
  const isPersonal = (s: string) => foldAsciiCase(s) === '.personal'
  const last = segments.length - 1
  if (last >= 1 && isPersonal(segments[last - 1]) && foldAsciiCase(segments[last]) === '.gitignore') return false
  return segments.slice(0, -1).some(isPersonal)
}

const PREFIX = 'この会話では非公開フォルダの内容を読んでいます。'

export function publicWriteMessage(place: string): string {
  return `${PREFIX}公開の場所（${place}）に書き込もうとしています。全員に共有されてもよい内容か確認してください。`
}

export function sendOutMessage(what: string): string {
  return `${PREFIX}外部に送信する可能性のある操作（${what}）をしようとしています。非公開の内容が含まれていないか確認してください。`
}

export function webResearchMessage(): string {
  return `${PREFIX}Webで調べるために、AIが書いた質問を外部（検索やWebサイト）に送ろうとしています。質問に非公開の内容が含まれていないか確認してください。`
}

/** 「もう一方の AI に聞く」: the material goes to another company's AI (second-opinion.ts). */
export function otherAiMessage(name: string): string {
  return `${PREFIX}${name}（別の会社の AI）に意見を聞くために、この相談の内容を送ろうとしています。非公開の内容が含まれていないか確認してください。`
}

export function shellWriteMessage(command: string): string {
  return `${PREFIX}このコマンド（${command}）は、会社フォルダの公開の場所に書き込む可能性があります。全員に共有されてもよい内容か確認してください。`
}

/** Added to the member's confirm (not to the AI's refusal): allowing once is enough for this kind. */
export const CONSENT_NOTE = '許可すると、この会話ではこれ以降は確認しません。'

/** The member's confirm for a decision that asks. */
export function privateConfirmMessage(decision: { message: string }): string {
  return `${decision.message}${CONSENT_NOTE}`
}

/**
 * An agent that cannot be asked before each write or send (Codex: its sandbox writes the whole working folder and runs
 * its own commands, and no hook of the app sees them — `decidePrivateWrite` never runs for it). Once its conversation
 * carries a private-read mark, the member is asked before the AI goes on at all — at the start of a turn, and a turn
 * that reads one is stopped there (agents/codex.ts) — and 許可 covers both kinds for the rest of the conversation, as
 * two answers to `decidePrivateWrite` would. Before any mark (or once both kinds are allowed) nothing is asked.
 */
export function decidePrivateTurn(state: PrivateReadState | undefined, agentLabel: string): PrivateWriteDecision {
  if (!state || !hasReadPrivate(state)) return { ask: false }
  if (state.consented?.has('write') && state.consented.has('send')) return { ask: false }
  return { ask: true, kind: 'write', message: privateTurnMessage(agentLabel) }
}

/** The member allowed an agent of `decidePrivateTurn` to go on: both kinds, for the rest of the conversation. */
export function recordPrivateTurnConsent(state: PrivateReadState): void {
  recordPrivateConsent(state, 'write')
  recordPrivateConsent(state, 'send')
}

export function privateTurnMessage(agentLabel: string): string {
  return `${PREFIX}${agentLabel} は、公開の場所への書き込みや外部への送信の前に 1 つずつ確認できません。続けると、非公開の内容が確認なしで公開の場所に書かれたり外部に送られたりするおそれがあります。続けてよいか確認してください。`
}

const short = (command: string) => (command.length > 80 ? `${command.slice(0, 80)}…` : command)

/** A target that is public: inside the company, outside every private folder, and shared. */
function publicPlace(ctx: PrivateReadContext, target: string, cwd?: string): string | null {
  const at = placeInCompany(ctx.root, target, cwd)
  if (at.kind === 'unknown') return target // it may be public: asked
  if (at.kind === 'outside') return null // not shared by sync
  const rel = at.rel
  if (isUnsharedPath(rel)) return null
  const folders = ctx.getPrivateFolders() ?? []
  if (rel !== '' && excludedFolderOf(folders, rel)) return null
  return rel === '' ? '会社フォルダのトップ' : rel
}

/** Shell commands that may write files whose targets this file cannot see. */
const SHELL_WRITES = /(^|[\s;&|(])(cp|mv|rsync|ditto|install|ln|tar|zip|unzip|sed\s+-i|perl\s+-[a-z]*i|git\s+(add|commit|push|mv|apply|am|stash\s+pop)|python3?|node|ruby|osascript)(\s|$)/
/** Shell commands that can send data off the machine. */
const SHELL_SENDS = /(^|[\s;&|(])(curl|wget|nc|ncat|scp|sftp|ssh|ftp|telnet|open)(\s|$)/
/** Commands that run a heredoc's body as code (its body is then commands, not data). */
const RUNS_BODY = /(^|[\s;&|(])(bash|sh|zsh|dash|ksh|fish|python3?|node|deno|bun|ruby|perl|php|osascript|swift|source|\.|eval|xargs|ssh)(\s|$)/

/**
 * A command split around its heredoc: `scan` is what may contain commands
 * (the first line, plus what follows the terminator), `tail` is what follows
 * the first line that bashWriteTargets does not parse. The body of a single
 * heredoc fed to a data sink (`cat > .personal/x.md <<'EOF'`) is text, not
 * commands: words in it must not trigger a question. Anything this cannot
 * read (two heredocs, no terminator, an interpreter) keeps the body.
 */
function splitHeredoc(command: string, windows: boolean): { scan: string; tail: string } {
  const newline = command.indexOf('\n')
  if (newline < 0) return { scan: command, tail: '' }
  const first = command.slice(0, newline)
  const rest = command.slice(newline + 1)
  const heredocs = first.match(/(?<!<)<<(?!<)/g) ?? []
  if (heredocs.length === 0) return { scan: command, tail: '' } // bashWriteTargets parses every line
  const m = /(?<!<)<<(?!<)(-?)\s*(['"]?)([A-Za-z_][\w.-]*)\2/.exec(first)
  if (!m || heredocs.length > 1 || RUNS_BODY.test(first) || (windows && windowsRuns(first))) return { scan: command, tail: rest }
  const lines = rest.split('\n')
  const end = lines.findIndex(l => (m[1] ? l.replace(/^\t+/, '') : l) === m[3])
  if (end < 0) return { scan: command, tail: rest }
  const after = lines.slice(end + 1).join('\n')
  return { scan: after ? `${first}\n${after}` : first, tail: after }
}

/** A redirect to a file, or tee, in shell text (fd duplications and /dev/null aside). */
const writesSomewhere = (text: string) => />/.test(text.replace(/\d?>&\d|\d?>\s*\/dev\/null/g, '')) || /(^|[\s;&|(])tee(\s|$)/.test(text)

/**
 * After the conversation read private content: ask before a write to a
 * public place of the company, and before anything that may send data out.
 * Before that (or with no context), never asks.
 */
export function decidePrivateWrite(ctx: PrivateReadContext | undefined, state: PrivateReadState | undefined, toolName: string, toolInput: Record<string, unknown> | undefined, cwd?: string): PrivateWriteDecision {
  if (!ctx || !state || !hasReadPrivate(state)) return { ask: false }
  const decision = askFor(ctx, toolName, toolInput, cwd)
  // The member already allowed this kind in this conversation.
  if (decision.ask && state.consented?.has(decision.kind)) return { ask: false }
  return decision
}

const askWrite = (message: string): PrivateWriteDecision => ({ ask: true, kind: 'write', message })
const askSend = (message: string): PrivateWriteDecision => ({ ask: true, kind: 'send', message })

function askFor(ctx: PrivateReadContext, toolName: string, toolInput: Record<string, unknown> | undefined, cwd?: string): PrivateWriteDecision {
  const key = FILE_TOOLS[toolName]
  if (key) {
    const target = toolInput?.[key]
    if (typeof target !== 'string' || !target) return { ask: false }
    const place = publicPlace(ctx, target, cwd)
    return place === null ? { ask: false } : askWrite(publicWriteMessage(place))
  }
  if (toolName === 'Bash') {
    const command = typeof toolInput?.command === 'string' ? toolInput.command : ''
    const windows = isWindowsFolder(ctx.root)
    const { scan, tail } = splitHeredoc(command, windows)
    if (SHELL_SENDS.test(scan) || (windows && windowsSends(scan))) return askSend(sendOutMessage(short(command)))
    for (const target of bashWriteTargets(command, windows)) {
      const place = publicPlace(ctx, target, cwd)
      if (place !== null) return askWrite(publicWriteMessage(place))
    }
    // Targets this file cannot see (cp, mv, scripts, a redirect after cd or
    // after a heredoc…): may land anywhere in the company. Literal targets
    // that are all inside .personal/ (or another unshared place) ask nothing.
    const changesDir = /(^|[\s;&|(])(cd|pushd)(\s|$)/.test(scan)
    if (SHELL_WRITES.test(scan) || (windows && windowsWrites(scan)) || (changesDir && writesSomewhere(scan)) || writesSomewhere(tail)) return askWrite(shellWriteMessage(short(command)))
    return { ask: false }
  }
  if (toolName === 'WebFetch' || toolName === 'WebSearch') {
    const what = typeof toolInput?.url === 'string' ? `${toolName}: ${toolInput.url}` : typeof toolInput?.query === 'string' ? `${toolName}: ${toolInput.query}` : toolName
    return askSend(sendOutMessage(what))
  }
  if (toolName === WEB_RESEARCH_TOOL_ID) return askSend(webResearchMessage())
  const otherAi = secondOpinionTargetOf(toolName)
  if (otherAi) return askSend(otherAiMessage(agentShortLabel(otherAi)))
  const mcp = /^mcp__(.+?)__/.exec(toolName)
  if (mcp && !APP_MCP_SERVERS.includes(mcp[1])) return askSend(sendOutMessage(toolName))
  return { ask: false }
}

/** Ways a command reaches files it does not name: patterns, variables, substitutions, `..`/`~`, moving, searching below. */
const REACHES_UNSEEN = /[*?[\]$`~]|\.\.|(^|[\s;&|(])(cd|pushd|find|grep\s+-[a-zA-Z]*[rR]|rg|ag|ack|ls\s+-[a-zA-Z]*R|du|tree|tar|zip|rsync|cp\s+-[a-zA-Z]*[rRa]|xargs|git)(\s|$)/

/**
 * Before an agent of `decidePrivateTurn` reads a private folder at all (owner decision 2026-12-17): a command it asks to
 * run outside its enclosure (where the private folders are kept unreadable, agents/codex.ts) is asked first when it may
 * read one — it names one from the top or from where it runs, runs inside one, or could reach one in ways not read here
 * (patterns, variables, moving elsewhere, a search below, a script). Unknown private folders: every command. Once the
 * conversation is marked, `decidePrivateTurn` decides instead. A member who reads no private folder is never asked.
 */
export function decidePrivateCommand(ctx: PrivateReadContext | undefined, state: PrivateReadState | undefined, command: string, cwd: string | undefined, agentLabel: string): PrivateWriteDecision {
  if (!ctx || (!!state && hasReadPrivate(state))) return { ask: false }
  const folders = ctx.getPrivateFolders()
  if (folders && folders.length === 0) return { ask: false }
  const reads = !folders
    || (!!cwd && privateFolderOfPath(ctx, cwd) !== null)
    || foldersNamedFrom(ctx, command, cwd).length > 0
    || REACHES_UNSEEN.test(command) || RUNS_BODY.test(command)
    || (isWindowsFolder(ctx.root) && mayReadUnseen(command))
  return reads ? { ask: true, kind: 'write', message: privateCommandMessage(command, agentLabel) } : { ask: false }
}


/** The member decides before an agent that cannot be held away from private folders this turn goes on. */
export function privateUnheldMessage(agentLabel: string): string {
  return `${agentLabel} が非公開フォルダの中を読まないように囲えませんでした。読んだ場合、そのあと公開の場所への書き込みや外部への送信が確認なしに行われるおそれがあります。続けてよいか確認してください。`
}

export function privateCommandMessage(command: string, agentLabel: string): string {
  return `「${short(command)}」は非公開フォルダの中を読むかもしれません。${agentLabel} は、読んだあとの公開の場所への書き込みや外部への送信を 1 つずつ確認できません。続けると、非公開の内容が確認なしで公開の場所に書かれたり外部に送られたりするおそれがあります。続けてよいか確認してください。`
}

/**
 * The private folders to keep unreadable for an agent of `decidePrivateTurn` this turn (absolute paths): none needed
 * (`[]`: no private folder, or the conversation already marked — it asked), or null when they are not known (the agent
 * cannot be held: the member is asked before the turn, `privateUnheldMessage`).
 */
export function privateFoldersToHold(ctx: PrivateReadContext | undefined, state: PrivateReadState | undefined): string[] | null {
  if (!ctx || (!!state && hasReadPrivate(state))) return []
  const folders = ctx.getPrivateFolders()
  if (!folders) return null
  const root = ctx.root.replace(/[\\/]+$/, '')
  return folders.map(f => `${root}/${f.normalize('NFC')}`)
}
