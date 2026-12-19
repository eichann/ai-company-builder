import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatSession, ChatSaveResult, ChatMetadataPatch, ChatSessionSummary } from '../shared/chat-history'
import { isEmptyConversation, normalizeSearchText, summarizeSession } from '../shared/chat-history-summary'
import {
  ArchiveDisk, fsyncDirectory, indexEntryOf, keepsItselfLive, indexInLine, indexOutLine, newGeneration, sameStoredSession, scanText,
  sessionSearchText, textLineIdGen, type ArchivedBody, type ArchiveIndexEntry,
} from './chat-history-archive'
import { isAgentId } from '../shared/agents/registry'
import { TOPIC_RECORD_RE } from '../shared/task-consult'
import { storedRelayField } from '../shared/relay'
import { linkMadeAt, linksOf, reconcileLinks, withLinkAdded, withLinkRemoved } from '../shared/consultation-links'

interface HistoryFile {
  sessions: ChatSession[]
  deletedSessionIds?: string[]
}

function validId(id: string): void {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(id)) {
    throw new Error('相談の識別子が不正です。')
  }
}

function validateSession(s: ChatSession, companyId: string): void {
  if (!s || typeof s !== 'object') throw new Error('相談データの形式が不正です。')
  validId(s.id)
  if (s.companyId !== companyId || typeof s.title !== 'string' ||
      !Array.isArray(s.messages) || !Number.isFinite(Date.parse(s.createdAt)) ||
      !Number.isFinite(Date.parse(s.updatedAt)) ||
      (s.writeSequence !== undefined && (!Number.isSafeInteger(s.writeSequence) || s.writeSequence < 0)) ||
      (s.writerId !== undefined && typeof s.writerId !== 'string') ||
      (s.revision !== undefined && (!Number.isSafeInteger(s.revision) || s.revision < 0))) {
    throw new Error('相談データの形式が不正です。元のファイルは変更していません。')
  }
  const ids = new Set<string>()
  for (const m of s.messages) {
    if (!m || typeof m.id !== 'string' || ids.has(m.id) ||
        !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string' ||
        !Number.isFinite(Date.parse(m.timestamp))) {
      throw new Error('相談のメッセージを読み取れません。元のファイルは変更していません。')
    }
    ids.add(m.id)
  }
}

// Flush the replacement before renaming. Never truncate the only valid copy.
export function atomicWrite(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600)
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(temporary, file)
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
  }
}

/** Writes and flushes a new temporary file next to `file` (the slow part, off the main thread). */
async function writeTemporary(file: string, data: string): Promise<string> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    const handle = await fs.promises.open(temporary, 'wx', 0o600)
    try { await handle.writeFile(data); await handle.sync() } finally { await handle.close() }
    return temporary
  } catch (error) {
    await fs.promises.rm(temporary, { force: true })
    throw error
  }
}

function writeTemporarySync(file: string, data: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    const fd = fs.openSync(temporary, 'wx', 0o600)
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    return temporary
  } catch (error) {
    fs.rmSync(temporary, { force: true })
    throw error
  }
}

/**
 * Makes `${file}.bak` the current (previous) version of `file` without reading
 * it: a hard link to the same inode — the next rename gives `file` a new inode
 * and leaves the old one as the backup — or a copy where links are refused.
 */
function preserveBackupSync(file: string): void {
  if (!fs.existsSync(file)) return
  const temporary = `${file}.bak.${randomUUID()}.tmp`
  try {
    try { fs.linkSync(file, temporary) } catch { fs.copyFileSync(file, temporary, fs.constants.COPYFILE_FICLONE) }
    fs.renameSync(temporary, `${file}.bak`)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

function diskStamp(file: string): string | null {
  try {
    const stat = fs.statSync(file)
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}`
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** What the store keeps in memory of one company's archive. */
interface ArchiveState {
  disk: ArchiveDisk
  /** The index (id → summary of the put-away), null until read. */
  index: Map<string, ArchiveIndexEntry> | null
  /** The last archived bodies read (read-only gets), least recently used first. */
  bodies: Map<string, ArchivedBody>
  /** Month files of search text by name (bytes), and their total size. */
  text: Map<string, Buffer>
  textBytes: number
  textUsedAt: number
  /** Deletions sanitised so far: a month file read across one is not kept. */
  purges: number
}

const ARCHIVE_NOT_READY = '過去の相談をいまは調べられません。少し待ってからもう一度お試しください。'
const ARCHIVE_BATCH = 200
const ARCHIVED_BODIES_KEPT = 20
const ARCHIVE_SEARCH_HITS = 50
/** The most one archive list answers (a record's 「つながっているもの」 asks for all linked ones). */
export const ARCHIVED_LIST_MAX = 100_000
const TEXT_KEPT_MS = 2 * 60_000
const TEXT_CACHE_BYTES = 64 * 1024 * 1024

const READ_ERROR = '相談履歴を読み取れません。履歴を保護するため保存を停止しました。バックアップからの復旧が必要です。'

/** One company's history, as the store holds it in memory. */
interface Entry {
  data: HistoryFile
  /** Top-level keys this version does not know, written back unchanged. */
  extra: Record<string, unknown>
  byId: Map<string, ChatSession>
  deleted: Set<string>
  /** Identity of the file on disk that `data` matches (null: no file). */
  stamp: string | null
  /** Memory is ahead of the disk. */
  dirty: boolean
  /**
   * Deletions so far, and how many of them a committed write has also cleared from `.bak`. While the second is behind,
   * every write (asynchronous or the synchronous one that overtakes it) replaces `.bak` with the new content too.
   */
  deletions: number
  sanitizedThrough: number
  /** Every write takes a number; a write commits only if no later one already has. */
  sequence: number
  committed: number
  writing: Promise<void> | null
  timer: ReturnType<typeof setTimeout> | null
  writeError: Error | null
}

export interface ChatHistoryStoreOptions {
  /** Coalescing window for writes after a save / patch (default 250 ms). */
  writeDelayMs?: number
  /**
   * Whether a consultation may be put away now, asked right before it moves (besides the store's own rules: not
   * pinned, no draft): the one decision in main (`features/chat-history/auto-archive.ts` `archivable`) — a tab or
   * window holding it, a turn, a run, とまり's request or a relay on it says no. Absent: yes.
   */
  mayArchive?: (companyId: string, session: ChatSession) => boolean
  /** The archive search gives the main thread back at least this often (ms, default 8). */
  searchSliceMs?: number
  /** Retry delay after a failed write (default 5 s). */
  retryDelayMs?: number
  /** A company's history was read from disk (ms spent, conversations): the startup timeline's `chatHistory.load`. */
  onLoaded?: (ms: number, sessions: number) => void
}

// Serialised form of each session, keyed by the (never mutated) session object:
// a write re-serialises only the sessions that changed since the last one.
const sessionJson = new WeakMap<ChatSession, string>()
const sessionSummary = new WeakMap<ChatSession, ChatSessionSummary>()
const searchTextCache = new WeakMap<ChatSession, string>()

function serializedSession(session: ChatSession): string {
  let json = sessionJson.get(session)
  if (json === undefined) { json = JSON.stringify(session); sessionJson.set(session, json) }
  return json
}

function sortSessions<T extends { pinned?: boolean; updatedAt: string }>(sessions: T[]): T[] {
  return sessions.sort((a, b) =>
    Number(!!b.pinned) - Number(!!a.pinned) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
}

/**
 * Main-process-owned store.
 *
 * Every operation is synchronous against an in-memory copy of the company's
 * history (loaded once, reloaded when the file's identity — inode, size,
 * mtime — changes underneath while nothing is pending), so read/modify/write
 * cannot interleave and reads never touch the disk. Writes are coalesced and
 * done off the main thread: the new file is written and fsynced as a
 * temporary file, then — on the main thread, in order — the current file
 * becomes `.bak` (hard link, no re-read) and the temporary file is renamed
 * over it. The file on disk is always a complete version; the format is the
 * same JSON as before (compact), so older app versions read it.
 *
 * Callers must not mutate returned sessions: the store replaces session
 * objects, it never edits them in place.
 */
export class ChatHistoryStore {
  private entries = new Map<string, Entry>()
  private failures = new Map<string, { stamp: string | null; error: Error }>()
  // The last time a patch stamped (ms): each patch's stamp is later, so a link made again in the same millisecond (or
  // after the clock went back) never has the `at` an earlier 取り消す compares with (`removeLink.at`).
  private lastPatchMs = 0
  private writeDelayMs: number
  private retryDelayMs: number
  private onLoaded: ChatHistoryStoreOptions['onLoaded']
  private mayArchiveHook: ChatHistoryStoreOptions['mayArchive']
  private searchSliceMs: number
  private waiters = new Map<string, Array<{ after: number; resolve: () => void; reject: (error: Error) => void }>>()
  private archives = new Map<string, ArchiveState>()
  // One queue per company: put away, bring back, a deletion's sanitising and the check after startup never overlap.
  private queues = new Map<string, Promise<unknown>>()
  // A deletion's sanitising waiting for its tombstone to be on disk (then queued): `flush` waits for it too.
  private sanitising = new Set<Promise<void>>()

  constructor(private directory: string, options: ChatHistoryStoreOptions = {}) {
    this.writeDelayMs = options.writeDelayMs ?? 250
    this.retryDelayMs = options.retryDelayMs ?? 5_000
    this.onLoaded = options.onLoaded
    this.mayArchiveHook = options.mayArchive
    this.searchSliceMs = options.searchSliceMs ?? 8
  }

  private file(companyId: string): string {
    validId(companyId)
    return path.join(this.directory, `${companyId}.json`)
  }

  private load(companyId: string): Entry {
    const file = this.file(companyId)
    const cached = this.entries.get(companyId)
    // Pending changes make memory authoritative.
    if (cached && (cached.dirty || cached.writing)) return cached
    const stamp = diskStamp(file)
    if (cached && cached.stamp === stamp) return cached
    const failed = this.failures.get(companyId)
    if (failed && failed.stamp === stamp) throw failed.error
    let data: HistoryFile
    let extra: Record<string, unknown> = {}
    const started = performance.now()
    try {
      if (stamp === null) data = { sessions: [], deletedSessionIds: [] }
      else {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (!parsed || !Array.isArray(parsed.sessions) ||
            (parsed.deletedSessionIds !== undefined && !Array.isArray(parsed.deletedSessionIds))) throw new Error('schema')
        const { sessions, deletedSessionIds, ...rest } = parsed as HistoryFile & Record<string, unknown>
        data = { sessions, deletedSessionIds }
        extra = rest
        const ids = new Set<string>()
        for (const s of data.sessions) {
          validateSession(s, companyId)
          if (ids.has(s.id)) throw new Error('duplicate session id')
          ids.add(s.id)
        }
        for (const id of data.deletedSessionIds ?? []) validId(id)
      }
    } catch {
      const error = new Error(READ_ERROR)
      this.failures.set(companyId, { stamp, error })
      throw error
    }
    this.failures.delete(companyId)
    if (!cached) this.removeLeftoverTemporaries(file)
    const entry: Entry = {
      data, extra,
      byId: new Map(data.sessions.map(s => [s.id, s])),
      deleted: new Set(data.deletedSessionIds ?? []),
      stamp, dirty: false,
      deletions: cached?.deletions ?? 0, sanitizedThrough: cached?.sanitizedThrough ?? 0,
      sequence: cached?.sequence ?? 0, committed: cached?.committed ?? 0,
      writing: null, timer: null, writeError: null,
    }
    // Times an earlier version stamped by re-saving are put back once, and written with the next save.
    const repaired = repairedUpdateTimes(data.sessions)
    for (const s of repaired) {
      const index = data.sessions.findIndex(x => x.id === s.id)
      data.sessions[index] = s
      entry.byId.set(s.id, s)
    }
    // Links an older app left out of step with its topic are put right in memory (not written for it).
    for (const [index, s] of data.sessions.entries()) {
      const links = linksOf(s)
      if (JSON.stringify(links) === JSON.stringify(s.links)) continue
      const fixed = { ...s }
      setLinks(fixed, links)
      data.sessions[index] = fixed
      entry.byId.set(s.id, fixed)
    }
    this.entries.set(companyId, entry)
    if (repaired.length > 0) this.schedule(companyId, entry)
    if (stamp !== null) this.onLoaded?.(performance.now() - started, data.sessions.length)
    return entry
  }

  /** Temporary files a killed process left behind (never a complete version on their own). */
  private removeLeftoverTemporaries(file: string): void {
    try {
      const base = path.basename(file)
      for (const name of fs.readdirSync(path.dirname(file))) {
        if (name.startsWith(`${base}.`) && name.endsWith('.tmp')) fs.rmSync(path.join(path.dirname(file), name), { force: true })
      }
    } catch { /* best effort */ }
  }

  private serialize(entry: Entry): string {
    const tail = JSON.stringify({ ...entry.extra, deletedSessionIds: entry.data.deletedSessionIds ?? [] })
    return `{"sessions":[${entry.data.sessions.map(serializedSession).join(',')}],${tail.slice(1)}`
  }

  /** Last step of every write, always on the main thread: backup, then replace. */
  private commit(companyId: string, file: string, entry: Entry, sequence: number, temporary: string, backup: string | null, deletions: number): void {
    if (entry.committed > sequence) {
      // A later version is already on disk (a synchronous flush overtook this write).
      fs.rmSync(temporary, { force: true })
      if (backup) fs.rmSync(backup, { force: true })
      return
    }
    if (backup) fs.renameSync(backup, `${file}.bak`)
    else preserveBackupSync(file)
    fs.renameSync(temporary, file)
    // The rename survives a power cut too (an archive move removes a conversation from this file only after its body is safe).
    fsyncDirectory(path.dirname(file))
    entry.committed = sequence
    if (backup) entry.sanitizedThrough = Math.max(entry.sanitizedThrough, deletions)
    entry.stamp = diskStamp(file)
    this.settleWaiters(companyId, entry.committed, null)
  }

  private schedule(companyId: string, entry: Entry, delay = this.writeDelayMs): void {
    entry.dirty = true
    if (entry.writing) return // its completion schedules the next write
    if (entry.timer) {
      if (delay > 0) return
      clearTimeout(entry.timer)
    }
    entry.timer = setTimeout(() => { entry.timer = null; this.startWrite(companyId, entry) }, delay)
  }

  private startWrite(companyId: string, entry: Entry): void {
    if (entry.writing || !entry.dirty) return
    entry.writing = this.writeAsync(companyId, entry).finally(() => {
      entry.writing = null
      if (entry.dirty && !entry.timer) this.schedule(companyId, entry, entry.writeError ? this.retryDelayMs : this.writeDelayMs)
    })
  }

  private async writeAsync(companyId: string, entry: Entry): Promise<void> {
    const file = this.file(companyId)
    const sequence = ++entry.sequence
    const json = this.serialize(entry)
    const deletions = entry.deletions
    const sanitize = deletions > entry.sanitizedThrough
    entry.dirty = false
    let temporary: string | null = null
    let backup: string | null = null
    try {
      temporary = await writeTemporary(file, json)
      // A deletion's backup must not keep the deleted conversation.
      if (sanitize) backup = await writeTemporary(`${file}.bak`, json)
      this.commit(companyId, file, entry, sequence, temporary, backup, deletions)
      entry.writeError = null
    } catch (error) {
      if (temporary) fs.rmSync(temporary, { force: true })
      if (backup) fs.rmSync(backup, { force: true })
      if (entry.committed < sequence) {
        entry.dirty = true
        entry.writeError = error instanceof Error ? error : new Error(String(error))
        console.error('[chat-history] Write failed; retrying:', entry.writeError.message)
        this.settleWaiters(companyId, entry.committed, entry.writeError)
      }
    }
  }

  private writeSync(companyId: string, entry: Entry): void {
    // An asynchronous write still in flight is overtaken (its commit is then discarded, so this one also clears `.bak`
    // of a deletion that write was to clear: `sanitizedThrough` moves only when a sanitising write commits).
    if (!entry.dirty && !entry.writing) return
    const file = this.file(companyId)
    const sequence = ++entry.sequence
    const json = this.serialize(entry)
    const deletions = entry.deletions
    const temporary = writeTemporarySync(file, json)
    let backup: string | null = null
    try {
      if (deletions > entry.sanitizedThrough) backup = writeTemporarySync(`${file}.bak`, json)
      this.commit(companyId, file, entry, sequence, temporary, backup, deletions)
    } catch (error) {
      fs.rmSync(temporary, { force: true })
      if (backup) fs.rmSync(backup, { force: true })
      throw error
    }
    entry.dirty = false
    entry.writeError = null
    if (entry.timer) { clearTimeout(entry.timer); entry.timer = null }
  }

  /** Resolves the waits for a commit past `committed` (or fails every wait of the company: a write failed). */
  private settleWaiters(companyId: string, committed: number, error: Error | null): void {
    const list = this.waiters.get(companyId)
    if (!list?.length) return
    const keep = list.filter(w => {
      if (error) { w.reject(error); return false }
      if (committed > w.after) { w.resolve(); return false }
      return true
    })
    if (keep.length) this.waiters.set(companyId, keep)
    else this.waiters.delete(companyId)
  }

  /** Like `whenCommitted`, but a failed write is waited past: resolves with the first later write that succeeds. */
  private async whenWritten(companyId: string, after: number): Promise<void> {
    for (;;) {
      try { await this.whenCommitted(companyId, after); return } catch { /* retried by the store; wait for that write */ }
      // The store's retry is a new write; wait for its outcome (its number is past the failed one).
      await new Promise<void>(resolve => setTimeout(resolve, Math.min(this.retryDelayMs, 1_000)))
    }
  }

  /**
   * Resolves once a write that started after the change made now is on disk (`whenCommitted(c, entry.sequence)` taken
   * right after the change); rejects when a write fails meanwhile.
   */
  private whenCommitted(companyId: string, after: number): Promise<void> {
    const entry = this.entries.get(companyId)
    if (entry && entry.committed > after) return Promise.resolve()
    return new Promise((resolve, reject) => {
      this.waiters.set(companyId, [...(this.waiters.get(companyId) ?? []), { after, resolve, reject }])
    })
  }

  /** Before a change: a store whose last write failed tries again now and reports the failure. */
  private writable(companyId: string): Entry {
    const entry = this.load(companyId)
    if (entry.writeError) this.writeSync(companyId, entry)
    return entry
  }

  /**
   * Waits until everything changed so far is on disk (tests, shutdown): the live files, and the archive's work queued
   * or started meanwhile (a move's index and text, a deletion's sanitising), which writes in the same folder.
   */
  async flush(): Promise<void> {
    for (;;) {
      const pending = [...this.entries.entries()].filter(([, e]) => e.dirty || e.writing)
      if (!pending.length) {
        const queued = [...this.queues.values()]
        await Promise.all([...this.sanitising, ...queued])
        const settled = !this.sanitising.size && [...this.queues.values()].every((q, i) => q === queued[i])
          && ![...this.entries.values()].some(e => e.dirty || e.writing)
        if (settled) return
        continue
      }
      for (const [companyId, entry] of pending) {
        if (entry.timer) { clearTimeout(entry.timer); entry.timer = null }
        if (!entry.writing) this.startWrite(companyId, entry)
      }
      await Promise.all(pending.map(([, e]) => e.writing))
      if (pending.some(([, e]) => e.writeError && e.dirty)) throw pending.find(([, e]) => e.writeError)![1].writeError
    }
  }

  /** Writes everything pending now, on the calling thread (app quit). */
  flushSync(): void {
    for (const [companyId, entry] of this.entries) {
      try { this.writeSync(companyId, entry) }
      catch (error) { console.error('[chat-history] Final write failed:', error instanceof Error ? error.message : error) }
    }
  }

  list(companyId: string): ChatSession[] {
    const entry = this.load(companyId)
    return sortSessions(entry.data.sessions.filter(s => !entry.deleted.has(s.id)))
  }

  /** The session list without message bodies (sidebar, tabs). */
  summaries(companyId: string): ChatSessionSummary[] {
    return this.list(companyId).map(session => {
      let summary = sessionSummary.get(session)
      if (!summary) { summary = summarizeSession(session); sessionSummary.set(session, summary) }
      return summary
    })
  }

  /** Ids of the sessions whose title, draft or any message contains `query` (NFKC, case-insensitive). */
  search(companyId: string, query: string): string[] {
    const needle = normalizeSearchText(String(query ?? '').trim())
    if (!needle) return []
    return this.list(companyId).filter(session => {
      let text = searchTextCache.get(session)
      if (text === undefined) {
        // The app's instruction to the AI is not the member's words (app-instruction.ts): not searched.
        text = sessionSearchText(session)
        searchTextCache.set(session, text)
      }
      return text.includes(needle)
    }).map(session => session.id)
  }

  /**
   * The conversation, live or put away (read only: reading never brings it back). A deleted one is never answered,
   * wherever a copy may still be on disk.
   */
  get(companyId: string, sessionId: string): ChatSession | null {
    validId(sessionId)
    const entry = this.load(companyId)
    if (entry.deleted.has(sessionId)) return null
    const live = entry.byId.get(sessionId)
    if (live) return live
    const archived = this.archivedBodySync(companyId, sessionId)
    return archived ? archived.session : null
  }

  /**
   * The conversation a member opens: one put away comes back to the live list first (owner decision 1 of the archive
   * memo, 2026-12-04), so the tab works on the live copy. `restored`: it was put away.
   */
  open(companyId: string, sessionId: string): { session: ChatSession; restored: boolean } | null {
    validId(sessionId)
    const entry = this.writable(companyId)
    if (entry.deleted.has(sessionId)) return null
    const live = entry.byId.get(sessionId)
    if (live) return { session: live, restored: false }
    const restored = this.restoreInMemory(companyId, entry, sessionId)
    return restored ? { session: restored, restored: true } : null
  }

  /** The title alone (live, else the archive's index without reading the body when it is loaded). */
  titleOf(companyId: string, sessionId: string): string | null {
    validId(sessionId)
    const entry = this.load(companyId)
    if (entry.deleted.has(sessionId)) return null
    const live = entry.byId.get(sessionId)
    if (live) return live.title
    const index = this.archives.get(companyId)?.index
    if (index) return index.get(sessionId)?.summary.title ?? null
    return this.archivedBodySync(companyId, sessionId)?.session.title ?? null
  }

  private replace(entry: Entry, session: ChatSession): void {
    const index = entry.data.sessions.findIndex(s => s.id === session.id)
    if (index >= 0) entry.data.sessions[index] = session
    else entry.data.sessions.push(session)
    entry.byId.set(session.id, session)
  }

  save(companyId: string, incoming: ChatSession): ChatSaveResult {
    validateSession(incoming, companyId)
    const entry = this.writable(companyId)
    if (entry.deleted.has(incoming.id)) return { status: 'deleted' }
    let existing = entry.byId.get(incoming.id)
    if (!existing) {
      // Put away: a save that changes nothing (it was only looked at) leaves it there; any change brings it back first,
      // and the usual checks (writer, revision) are made against the archived copy.
      const archived = this.archivedBodySync(companyId, incoming.id)
      if (archived && sameStoredSession(archived.session, incoming)) return { status: 'saved', session: archived.session }
      if (archived) existing = this.restoreInMemory(companyId, entry, incoming.id) ?? undefined
    }
    const sameWriter = !!incoming.writerId && incoming.writerId === existing?.writerId
    if (existing && ((sameWriter && (incoming.writeSequence ?? 0) <= (existing.writeSequence ?? 0)) ||
        (!sameWriter && (incoming.revision ?? 0) !== (existing.revision ?? 0)))) {
      return { status: 'conflict', session: existing }
    }
    const now = new Date().toISOString()
    const session: ChatSession = {
      ...incoming,
      // Metadata is edited through patch(), not a stale full-conversation snapshot.
      ...(existing ? {
        title: existing.titleAutoGenerated !== undefined ? existing.title : incoming.title,
        titleAutoGenerated: existing.titleAutoGenerated,
        pinned: existing.pinned,
        pinnedAt: existing.pinnedAt,
        createdAt: existing.createdAt,
        claudeSessionId: existing.claudeSessionId || incoming.claudeSessionId,
        agentSession: existing.agentSession !== undefined ? existing.agentSession : incoming.agentSession,
        // The topic set or taken off by patch() stays; a save only brings the first one (「相談する」).
        topicRecordId: existing.topicDetached ? undefined : existing.topicRecordId ?? incoming.topicRecordId,
        topicDetached: existing.topicDetached,
      } : {}),
      revision: (existing?.revision ?? 0) + 1,
      // 「更新」 is when the conversation itself changed (a message or the draft): a save of the same
      // words in another shape (a newer app's fields, a restore) keeps the time and the list's order.
      updatedAt: existing && (existing.draftInput ?? '') === (incoming.draftInput ?? '') &&
        sameConversation(existing.messages, incoming.messages)
        ? existing.updatedAt : now,
    }
    // 「とまりが伝えました」 (relay.ts): a stored mark always agrees with its message's id; one that does not is dropped
    // (the id decides anyway), so the file never holds a mark the id would contradict.
    if (session.messages.some(m => m.relay !== undefined && storedRelayField(m) === null)) {
      session.messages = session.messages.map(m => {
        if (m.relay === undefined || storedRelayField(m) !== null) return m
        const { relay: _dropped, ...rest } = m
        void _dropped
        return rest
      })
    }
    // A topic a save brings is a record id, as patch() requires, so it always has its main link
    // (one an earlier version stored is left as it is).
    if (session.topicRecordId !== existing?.topicRecordId &&
        !(typeof session.topicRecordId === 'string' && TOPIC_RECORD_RE.test(session.topicRecordId))) delete session.topicRecordId
    // A starting topic waits only for the first message, and only while the consultation has no topic of its own.
    if (session.startTopicRecordId !== undefined && (typeof session.startTopicRecordId !== 'string' || !TOPIC_RECORD_RE.test(session.startTopicRecordId) ||
        session.topicRecordId || session.topicDetached || session.messages.some(m => m.role === 'user'))) delete session.startTopicRecordId
    // Links are metadata: never taken from a save (only patch() changes them). The kept links, with
    // the topic as their main one (a first save carrying 「相談する」's topic adds it).
    setLinks(session, reconcileLinks(existing?.links, session.topicRecordId, now))
    this.replace(entry, session)
    this.schedule(companyId, entry)
    return { status: 'saved', session }
  }

  patch(companyId: string, sessionId: string, patch: ChatMetadataPatch): ChatSession | null {
    validId(sessionId)
    const entry = this.writable(companyId)
    if (entry.deleted.has(sessionId)) return null
    // A change to a consultation put away brings it back first (its id, links and topic stay as they were).
    const existing = entry.byId.get(sessionId) ?? this.restoreInMemory(companyId, entry, sessionId)
    if (!existing) return null
    // Asked only while the topic is still that record: changed meanwhile → nothing is written (the caller says so).
    if (patch.ifTopicRecordId !== undefined && (existing.topicRecordId ?? null) !== patch.ifTopicRecordId) return existing
    // A drop's 取り消す: only the link that drop made; linked again since (another window) or gone → nothing is written.
    if (patch.removeLink?.at !== undefined &&
        linkMadeAt(reconcileLinks(existing.links, existing.topicRecordId, existing.updatedAt), patch.removeLink) !== patch.removeLink.at) return existing
    const session: ChatSession = { ...existing }
    if (patch.title !== undefined) {
      if (typeof patch.title !== 'string' || !patch.title.trim()) throw new Error('相談名が空です。')
      // Late AI title jobs never overwrite an explicit user rename.
      if (!(patch.titleAutoGenerated === true && session.titleAutoGenerated === false)) {
        session.title = patch.title.trim()
        session.titleAutoGenerated = patch.titleAutoGenerated ?? false
      }
    }
    if (typeof patch.pinned === 'boolean') {
      session.pinned = patch.pinned
      session.pinnedAt = patch.pinned ? new Date().toISOString() : undefined
    }
    if (patch.agentSession !== undefined) {
      if (patch.agentSession !== null && (!isAgentId(patch.agentSession.providerId) || typeof patch.agentSession.id !== 'string' || !patch.agentSession.id)) throw new Error('不正なAIセッションです。')
      session.agentSession = patch.agentSession
    }
    if (typeof patch.claudeSessionId === 'string') session.claudeSessionId = patch.claudeSessionId
    if (patch.topicRecordId === null) {
      delete session.topicRecordId
      session.topicDetached = true
    } else if (patch.topicRecordId !== undefined) {
      if (typeof patch.topicRecordId !== 'string' || !TOPIC_RECORD_RE.test(patch.topicRecordId)) throw new Error('不正な記録です。')
      session.topicRecordId = patch.topicRecordId
      // Set by the member (a consultation dropped on a やること): a later save must keep it.
      delete session.topicDetached
    }
    // Links follow the topic (a changed topic replaces the main link), then the patch's own link
    // changes. Anything refused throws before the session is replaced: a patch applies whole or not at all.
    this.lastPatchMs = Math.max(Date.now(), this.lastPatchMs + 1)
    const now = new Date(this.lastPatchMs).toISOString()
    let links = reconcileLinks(existing.links, session.topicRecordId, now)
    if (patch.addLink !== undefined) links = withLinkAdded(links, patch.addLink, now)
    if (patch.removeLink !== undefined) {
      const removed = withLinkRemoved(links, patch.removeLink)
      links = removed.links
      // The member took the main topic off: as `topicRecordId: null`; no other link becomes the topic.
      if (removed.removedMain) {
        delete session.topicRecordId
        session.topicDetached = true
      }
    }
    setLinks(session, links)
    // A topic set now ends a starting topic still waiting for the first message (it is not this one any more).
    if (session.topicRecordId || session.topicDetached) delete session.startTopicRecordId
    this.replace(entry, session)
    this.schedule(companyId, entry)
    return session
  }

  /**
   * Deletes a conversation, live or put away. The tombstone comes first (every read checks it before anything else,
   * so nothing of it is answered from here on); once the tombstone is on disk the archive's copies — body, displaced
   * copies, text lines of every generation, index lines — are removed (`purgeArchived`, safe to run again: the check
   * after startup finishes one a crash cut short).
   */
  delete(companyId: string, sessionId: string): void {
    validId(sessionId)
    const entry = this.writable(companyId)
    entry.data.sessions = entry.data.sessions.filter(s => s.id !== sessionId)
    entry.byId.delete(sessionId)
    entry.deleted.add(sessionId)
    entry.data.deletedSessionIds = [...entry.deleted]
    entry.deletions++
    // No coalescing window: the deleted conversation leaves the disk (and the backup) right away.
    this.schedule(companyId, entry, 0)
    const state = this.archives.get(companyId)
    if (state) {
      state.bodies.delete(sessionId)
      state.index?.delete(sessionId)
      this.dropTextCache(state)
    }
    // Once the tombstone is on disk (a failed write is retried; this waits for the one that succeeds, outside the queue).
    const sanitised = this.whenWritten(companyId, entry.sequence)
      .then(() => this.enqueue(companyId, () => this.purgeArchived(companyId, new Set([sessionId]))))
      .catch(error => console.warn('[chat-history] Archive sanitising deferred:', error instanceof Error ? error.message : error))
      .finally(() => this.sanitising.delete(sanitised))
    this.sanitising.add(sanitised)
  }

  // ---- The archive (「しまった棚」, chat-history-archive.ts) ----

  private archiveOf(companyId: string): ArchiveState {
    validId(companyId)
    let state = this.archives.get(companyId)
    if (!state) {
      state = { disk: new ArchiveDisk(this.directory, companyId, s => validateSession(s, companyId)), index: null, bodies: new Map(), text: new Map(), textBytes: 0, textUsedAt: 0, purges: 0 }
      this.archives.set(companyId, state)
    }
    return state
  }

  private enqueue<T>(companyId: string, task: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(companyId) ?? Promise.resolve()).then(task)
    this.queues.set(companyId, run.catch(() => undefined))
    return run
  }

  /** The archived copy (read only), from the last 20 read or from disk; null when there is none or it is unreadable. */
  private archivedBodySync(companyId: string, sessionId: string): ArchivedBody | null {
    const state = this.archiveOf(companyId)
    const cached = state.bodies.get(sessionId)
    if (cached) { state.bodies.delete(sessionId); state.bodies.set(sessionId, cached); return cached }
    // The index, once read, knows every archived id: nothing else is on disk to look for.
    if (state.index && !state.index.has(sessionId)) return null
    const body = state.disk.readSync(sessionId)
    if (!body || body === 'unreadable') return null
    state.bodies.set(sessionId, body)
    while (state.bodies.size > ARCHIVED_BODIES_KEPT) state.bodies.delete(state.bodies.keys().next().value as string)
    return body
  }

  /**
   * Brings a consultation put away back into the live list in memory (written at once). Its archived copy is removed
   * only after the live file with it is on disk; until then both exist, and the live one counts (I2).
   */
  private restoreInMemory(companyId: string, entry: Entry, sessionId: string): ChatSession | null {
    const body = this.archivedBodySync(companyId, sessionId)
    if (!body) return null
    this.replace(entry, body.session)
    const state = this.archiveOf(companyId)
    state.bodies.delete(sessionId)
    state.index?.delete(sessionId)
    this.schedule(companyId, entry, 0)
    const after = entry.sequence
    void this.enqueue(companyId, () => this.finishRestore(companyId, sessionId, body.gen, after))
      .catch(error => console.warn('[chat-history] Archive tidy-up deferred:', error instanceof Error ? error.message : error))
    return body.session
  }

  private async finishRestore(companyId: string, sessionId: string, gen: string, after: number): Promise<boolean> {
    try { await this.whenCommitted(companyId, after) } catch { return false } // both copies stay; the live one counts
    const entry = this.load(companyId)
    if (entry.deleted.has(sessionId) || !entry.byId.has(sessionId)) return false
    const state = this.archiveOf(companyId)
    const current = await state.disk.read(sessionId)
    if (!current || current === 'unreadable' || current.gen !== gen) return true
    await state.disk.removeBody(sessionId)
    state.bodies.delete(sessionId)
    await state.disk.appendIndex([indexOutLine(sessionId, gen)]).catch(() => { state.index = null })
    return true
  }

  /**
   * Puts these consultations away (at most 200 at a time; the member's ［しまう］ in stage A). Each moves only while it
   * is still the very object checked (any save or patch replaces it) and may be put away (not pinned, no draft, nothing
   * running on it): the body is written and flushed first, then — synchronously — placed and taken out of the live list,
   * which is written once for all. Answers the ids put away.
   */
  archive(companyId: string, sessionIds: readonly string[]): Promise<string[]> {
    for (const id of sessionIds) validId(id)
    return this.enqueue(companyId, async () => {
      const started = performance.now()
      const state = this.archiveOf(companyId)
      const moved: ArchivedBody[] = []
      for (const id of [...new Set(sessionIds)].slice(0, ARCHIVE_BATCH)) {
        const before = this.load(companyId)
        const session = before.byId.get(id)
        if (!session || before.deleted.has(id) || !this.mayArchive(companyId, session)) continue
        const body: ArchivedBody = { v: 1, gen: newGeneration(), archivedAt: new Date().toISOString(), session }
        let temporary: string
        try { temporary = await state.disk.writeTemporary(body, randomUUID()) } catch (error) {
          console.warn('[chat-history] Could not put a consultation away:', error instanceof Error ? error.message : error)
          continue
        }
        // From here to the end of the move nothing is awaited: the check and the move are one step.
        const entry = this.load(companyId)
        if (entry.byId.get(id) !== session || entry.deleted.has(id) || !this.mayArchive(companyId, session)) {
          fs.rmSync(temporary, { force: true })
          continue
        }
        try { state.disk.placeSync(temporary, session) } catch (error) {
          fs.rmSync(temporary, { force: true })
          console.warn('[chat-history] Could not put a consultation away:', error instanceof Error ? error.message : error)
          continue
        }
        entry.data.sessions = entry.data.sessions.filter(s => s !== session)
        entry.byId.delete(id)
        state.bodies.delete(id)
        state.index?.set(id, indexEntryOf(body))
        moved.push(body)
      }
      if (!moved.length) return []
      this.schedule(companyId, this.load(companyId))
      // The derived lines (rebuilt from the bodies if this stops halfway).
      try {
        await state.disk.appendIndex(moved.map(body => indexInLine(indexEntryOf(body))))
        const touched = await state.disk.appendText(moved.map(body => ({ id: body.session.id, gen: body.gen, archivedAt: body.archivedAt, text: sessionSearchText(body.session) })))
        for (const name of touched) this.dropTextFile(state, name)
      } catch (error) {
        console.warn('[chat-history] Archive index deferred:', error instanceof Error ? error.message : error)
        state.index = null
        this.dropTextCache(state)
      }
      console.info(`[chat-history] archived ${moved.length} in ${Math.round(performance.now() - started)} ms`)
      return moved.map(body => body.session.id)
    })
  }

  private mayArchive(companyId: string, session: ChatSession): boolean {
    return !keepsItselfLive(session) && (this.mayArchiveHook?.(companyId, session) ?? true)
  }

  /**
   * Brings one consultation back to the live list and waits until the live file with it is on disk and the archived
   * copy is gone. `active`: it was live already; `missing`: nowhere (or unreadable); `deleted`: deleted.
   */
  restore(companyId: string, sessionId: string): Promise<'restored' | 'active' | 'missing' | 'deleted'> {
    validId(sessionId)
    return this.enqueue(companyId, async () => {
      const entry = this.writable(companyId)
      if (entry.deleted.has(sessionId)) return 'deleted'
      if (entry.byId.has(sessionId)) return 'active'
      const body = this.archivedBodySync(companyId, sessionId)
      if (!body) return 'missing'
      this.replace(entry, body.session)
      const state = this.archiveOf(companyId)
      state.bodies.delete(sessionId)
      state.index?.delete(sessionId)
      this.schedule(companyId, entry, 0)
      if (!(await this.finishRestore(companyId, sessionId, body.gen, entry.sequence))) throw new Error('相談を戻せませんでした。もう一度お試しください。')
      return 'restored'
    })
  }

  /** Reads the archive's index once (with its repair); every later archive question is answered from memory. */
  archiveReady(companyId: string): Promise<void> {
    const state = this.archiveOf(companyId)
    if (state.index) return Promise.resolve()
    return this.enqueue(companyId, async () => { await this.loadIndex(companyId) })
  }

  private async loadIndex(companyId: string): Promise<Map<string, ArchiveIndexEntry>> {
    const state = this.archiveOf(companyId)
    if (state.index) return state.index
    const { entries, lines, outs, damaged } = await state.disk.readIndex()
    const { ids } = await state.disk.listSessions()
    const deleted = this.load(companyId).deleted
    let rewrite = damaged || (lines > 8 && outs * 4 > lines)
    const onDisk = new Set(ids)
    for (const id of [...entries.keys()]) {
      if (!onDisk.has(id) || deleted.has(id)) { entries.delete(id); rewrite = true }
    }
    // Bodies the index does not list (a put-away cut short before its index line): read and added, with their text.
    const added: ArchivedBody[] = []
    for (const id of ids) {
      if (entries.has(id) || deleted.has(id)) continue
      const body = await state.disk.read(id)
      if (!body || body === 'unreadable') continue
      entries.set(id, indexEntryOf(body))
      added.push(body)
      rewrite = true
    }
    if (rewrite) await state.disk.rewriteIndex(entries.values())
    if (added.length) {
      const touched = await state.disk.appendText(added.map(body => ({ id: body.session.id, gen: body.gen, archivedAt: body.archivedAt, text: sessionSearchText(body.session) })))
      for (const name of touched) this.dropTextFile(state, name)
    }
    // A deletion made while this was read is not brought back by it.
    const now = this.load(companyId).deleted
    for (const id of [...entries.keys()]) if (now.has(id)) entries.delete(id)
    state.index = entries
    return entries
  }

  /** The archive's summaries that are not live, not deleted (index read). */
  private archivedSummaries(companyId: string, index: Map<string, ArchiveIndexEntry>): ChatSessionSummary[] {
    const entry = this.load(companyId)
    const out: ChatSessionSummary[] = []
    for (const e of index.values()) {
      if (entry.deleted.has(e.id) || entry.byId.has(e.id)) continue
      out.push({ ...e.summary, archived: true })
    }
    return out
  }

  /**
   * Live and archived summaries together, each id once (the live one wins), for finding a record's consultation by
   * today's order (`consultationAbout`). Throws while the archive's index is not read yet or cannot be read: a caller
   * must not take "not found" from it (it would start a second consultation about the same 件).
   */
  summariesWithArchived(companyId: string): ChatSessionSummary[] {
    const index = this.archives.get(companyId)?.index
    if (!index) {
      void this.archiveReady(companyId).catch(() => undefined)
      throw new Error(ARCHIVE_NOT_READY)
    }
    return [...this.summaries(companyId), ...this.archivedSummaries(companyId, index)]
  }

  /** The archived consultations linked to any of these records (main topic or another link), newest first. */
  async archivedAbout(companyId: string, recordIds: readonly string[]): Promise<ChatSessionSummary[]> {
    await this.archiveReady(companyId)
    const index = this.archiveOf(companyId).index
    if (!index) throw new Error(ARCHIVE_NOT_READY)
    const wanted = new Set(recordIds)
    return this.archivedSummaries(companyId, index)
      .filter(s => (s.topicRecordId && wanted.has(s.topicRecordId)) || s.links?.some(link => link.kind === 'record' && wanted.has(link.id)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async archivedCount(companyId: string): Promise<number> {
    await this.archiveReady(companyId)
    const index = this.archiveOf(companyId).index
    return index ? this.archivedSummaries(companyId, index).length : 0
  }

  /**
   * The archived consultations whose title, draft or words contain `query`, by the live search's rule
   * (`sessionSearchText`), without reading their bodies: the index's titles first, then the month files of search
   * text, newest first, giving the main thread back every few milliseconds. `hits`: newest first, at most 50;
   * `complete: false` when it was stopped (`signal`) before the end.
   */
  async searchArchived(companyId: string, query: string, signal?: AbortSignal): Promise<{ hits: ChatSessionSummary[]; total: number; complete: boolean }> {
    const needle = normalizeSearchText(String(query ?? '').trim())
    if (!needle) return { hits: [], total: 0, complete: true }
    await this.archiveReady(companyId)
    const state = this.archiveOf(companyId)
    const index = state.index
    if (!index) throw new Error(ARCHIVE_NOT_READY)
    const found = new Set<string>()
    for (const e of index.values()) if (normalizeSearchText(e.summary.title).includes(needle)) found.add(e.id)
    const slice = this.timeSlice(signal)
    let complete = true
    for (const name of await state.disk.textFiles()) {
      if (signal?.aborted) { complete = false; break }
      const content = await this.textOf(state, name)
      const done = await scanText(content, needle, (id, gen) => { if (index.get(id)?.gen === gen) found.add(id) }, slice)
      if (!done) { complete = false; break }
    }
    const hits = this.archivedSummaries(companyId, index).filter(s => found.has(s.id))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return { hits: hits.slice(0, ARCHIVE_SEARCH_HITS), total: hits.length, complete }
  }

  private timeSlice(signal?: AbortSignal): { due: () => boolean; pause: () => Promise<boolean> } {
    let since = performance.now()
    return {
      due: () => performance.now() - since >= this.searchSliceMs,
      pause: async () => {
        await new Promise<void>(resolve => setImmediate(resolve))
        since = performance.now()
        return !signal?.aborted
      },
    }
  }

  /** A month's search text (bytes), kept for two minutes after its last use (64 MB at most). */
  private async textOf(state: ArchiveState, name: string): Promise<Buffer> {
    const now = Date.now()
    if (now - state.textUsedAt > TEXT_KEPT_MS) this.dropTextCache(state)
    state.textUsedAt = now
    const cached = state.text.get(name)
    if (cached !== undefined) return cached
    const purges = state.purges
    const content = await state.disk.readTextBytes(name)
    // Read while a deletion rewrote the file: used for this search only (its hits are filtered), never kept.
    if (purges === state.purges && state.textBytes + content.length <= TEXT_CACHE_BYTES) {
      state.text.set(name, content)
      state.textBytes += content.length
    }
    return content
  }

  private dropTextFile(state: ArchiveState, name: string): void {
    const content = state.text.get(name)
    if (content === undefined) return
    state.text.delete(name)
    state.textBytes -= content.length
  }

  private dropTextCache(state: ArchiveState): void {
    state.text.clear()
    state.textBytes = 0
  }

  /** Removes every archived trace of these deleted consultations, then writes the index without them. */
  private async purgeArchived(companyId: string, ids: ReadonlySet<string>): Promise<void> {
    if (!ids.size) return
    const state = this.archiveOf(companyId)
    for (const id of ids) state.bodies.delete(id)
    state.purges++
    this.dropTextCache(state)
    await state.disk.purge(ids)
    const { entries } = await state.disk.readIndex()
    const hadLines = [...ids].some(id => entries.has(id)) || (await state.disk.indexMentions(ids))
    if (state.index) for (const id of ids) state.index.delete(id)
    if (hadLines) {
      for (const id of ids) entries.delete(id)
      const kept = state.index ?? entries
      await state.disk.rewriteIndex(kept.values())
    }
    this.dropTextCache(state)
  }

  /**
   * The check after startup (off the startup path): temporary files a killed move left, a consultation both live and
   * archived (the live one counts: the archived copy goes when it is the same, is kept aside when it differs), the
   * archived traces of deleted consultations, and the index and text rebuilt where they miss something.
   */
  reconcileArchive(companyId: string): Promise<void> {
    return this.enqueue(companyId, async () => {
      const state = this.archiveOf(companyId)
      const { ids, temporaries } = await state.disk.listSessions()
      await state.disk.removeTemporaries(temporaries)
      let both = 0
      let displaced = 0
      for (const id of ids) {
        if (this.load(companyId).deleted.has(id) || !this.load(companyId).byId.has(id)) continue
        // Live in memory is not yet live on disk (one opened a moment ago, its write pending or failing): the archived
        // copy goes only once the live file with it is written.
        const pending = this.load(companyId)
        if (pending.writeError) continue // the live file cannot be written now: both stay
        if (pending.dirty || pending.writing) {
          // Dirty: a write still to start; else the one in flight (the latest number) already has it.
          try { await this.whenCommitted(companyId, pending.dirty ? pending.sequence : pending.sequence - 1) } catch { continue }
        }
        const body = await state.disk.read(id)
        const live = this.load(companyId).byId.get(id)
        if (!body || !live) continue
        both++
        if (body !== 'unreadable' && sameStoredSession(body.session, live)) await state.disk.removeBody(id)
        else { state.disk.displaceSync(id); displaced++ }
        state.bodies.delete(id)
        if (body !== 'unreadable') await state.disk.appendIndex([indexOutLine(id, body.gen)])
      }
      // Counts only (never ids or words): a copy kept aside is recoverable from displaced/ (shown in the app in stage B).
      if (both) console.info(`[chat-history] archive check: ${both} both live and archived, ${displaced} kept aside`)
      await this.purgeArchived(companyId, new Set(this.load(companyId).deleted))
      state.index = null
      const index = await this.loadIndex(companyId)
      // Text lines a put-away cut short never wrote: made again from the bodies.
      const have = new Set<string>()
      for (const name of await state.disk.textFiles()) {
        for (const line of (await state.disk.readText(name)).split('\n')) {
          const key = textLineIdGen(line)
          if (key) have.add(key)
        }
      }
      const missing: ArchivedBody[] = []
      for (const e of index.values()) {
        if (have.has(`${e.id}\u0000${e.gen}`)) continue
        const body = await state.disk.read(e.id)
        if (body && body !== 'unreadable' && body.gen === e.gen) missing.push(body)
      }
      if (missing.length) {
        const touched = await state.disk.appendText(missing.map(body => ({ id: body.session.id, gen: body.gen, archivedAt: body.archivedAt, text: sessionSearchText(body.session) })))
        for (const name of touched) this.dropTextFile(state, name)
      }
    })
  }

  /**
   * The consultations put away, newest change first (「しまったもの」): the first `limit` and how many there are.
   * `linked`: only those linked to a record (a record's 「つながっているもの」).
   */
  async archivedList(companyId: string, { limit, linked = false }: { limit: number; linked?: boolean }): Promise<{ items: ChatSessionSummary[]; total: number; previous: number }> {
    await this.archiveReady(companyId)
    const index = this.archiveOf(companyId).index
    if (!index) throw new Error(ARCHIVE_NOT_READY)
    const all = this.archivedSummaries(companyId, index)
      .filter(s => !linked || !!s.topicRecordId || !!s.links?.some(link => link.kind === 'record'))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return { items: all.slice(0, Math.max(0, Math.min(limit, ARCHIVED_LIST_MAX))), total: all.length, previous: (await this.archiveOf(companyId).disk.displacedKeys()).length }
  }

  /**
   * The copies kept aside (an archived copy that differed from the live one, `displaced/`), as 「（前の版）」 entries:
   * a key to bring one back by and its summary. Those of deleted consultations are never answered.
   */
  async previousVersions(companyId: string): Promise<Array<{ key: string; summary: ChatSessionSummary }>> {
    const state = this.archiveOf(companyId)
    const out: Array<{ key: string; summary: ChatSessionSummary }> = []
    for (const key of await state.disk.displacedKeys()) {
      const body = await state.disk.readDisplaced(key)
      if (!body || body === 'unreadable' || this.load(companyId).deleted.has(body.session.id)) continue
      out.push({ key, summary: { ...summarizeSession(body.session), archived: true } })
    }
    return out.sort((a, b) => b.summary.updatedAt.localeCompare(a.summary.updatedAt))
  }

  /**
   * Brings a copy kept aside back to the live list as a consultation of its own (a new id: the live one keeps its id,
   * links and topic; the copy is titled 「…（前の版）」 and linked to nothing). The kept copy is removed only once the
   * live file with the new one is on disk. Answers the new id, or null when the copy is gone or its consultation deleted.
   */
  restorePrevious(companyId: string, key: string): Promise<string | null> {
    return this.enqueue(companyId, async () => {
      const state = this.archiveOf(companyId)
      const body = await state.disk.readDisplaced(key)
      if (body === 'unreadable') throw new Error('前の版を読み取れませんでした。')
      const entry = this.writable(companyId)
      if (!body || entry.deleted.has(body.session.id)) return null
      const copy: ChatSession = { ...body.session, id: randomUUID(), title: `${body.session.title}（前の版）`, titleAutoGenerated: false }
      // Its own consultation: no topic or links (the live one keeps the 件) and no AI session (its next turn must not
      // continue the live one's conversation with the AI).
      for (const key of ['revision', 'writerId', 'writeSequence', 'pinned', 'pinnedAt', 'topicRecordId', 'topicDetached', 'links', 'startTopicRecordId', 'claudeSessionId', 'agentSession'] as const) delete copy[key]
      validateSession(copy, companyId)
      this.replace(entry, copy)
      this.schedule(companyId, entry, 0)
      await this.whenCommitted(companyId, entry.sequence)
      await state.disk.removeDisplaced(key)
      return copy.id
    })
  }

  /**
   * Deletes a conversation only when its live copy is blank (`isEmptyConversation`: nothing sent, no draft, not renamed
   * or pinned) — the one decision behind discarding a blank tab (P5 of the archive memo: one put away is never "not in
   * the summaries, so blank"). `kept`: it has something, or it is put away; `absent`: never stored (or deleted).
   */
  deleteIfBlank(companyId: string, sessionId: string): 'deleted' | 'kept' | 'absent' {
    validId(sessionId)
    const entry = this.load(companyId)
    if (entry.deleted.has(sessionId)) return 'absent'
    const live = entry.byId.get(sessionId)
    if (!live) return this.archivedBodySync(companyId, sessionId) ? 'kept' : 'absent'
    if (!isEmptyConversation(summarizeSession(live))) return 'kept'
    this.delete(companyId, sessionId)
    return 'deleted'
  }

  /** Companies with an archive on this computer (the check after startup runs for these). */
  archivedCompanies(): string[] {
    try {
      return fs.readdirSync(this.directory, { withFileTypes: true })
        .filter(d => d.isDirectory() && /^[a-zA-Z0-9_-]{1,200}$/.test(d.name) && fs.existsSync(path.join(this.directory, d.name, 'archive')))
        .map(d => d.name)
    } catch { return [] }
  }

  /**
   * Whether a conversation is live, put away or deleted, for removing what belongs to deleted ones (hand-off files).
   * Reads the archive's index first. `unknown`: none of these (never removed on that ground).
   */
  async whereIs(companyId: string, sessionId: string): Promise<'live' | 'archived' | 'deleted' | 'unknown'> {
    validId(sessionId)
    const entry = this.load(companyId)
    if (entry.deleted.has(sessionId)) return 'deleted'
    if (entry.byId.has(sessionId)) return 'live'
    await this.archiveReady(companyId)
    const index = this.archiveOf(companyId).index
    if (!index) throw new Error(ARCHIVE_NOT_READY)
    return index.has(sessionId) ? 'archived' : 'unknown'
  }
}


/** Sets or removes `links` on a session being built (never one already handed out). */
function setLinks(session: ChatSession, links: ChatSession['links']): void {
  if (links) session.links = links
  else delete session.links
}

/** Same messages as before (the autosave sends the whole conversation each time). */
/** The same messages, by what was said (id, who, words), whatever other fields a version stores with them. */
function sameConversation(a: ChatSession['messages'], b: ChatSession['messages']): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i].content !== b[i].content || a[i].id !== b[i].id || a[i].role !== b[i].role) return false
  }
  return true
}

/** How far after its last message a conversation without a draft may have been saved (a long reply). */
const REPAIR_SLACK_MS = 15 * 60_000

/**
 * The time an earlier version stamped on conversations it only re-saved (2026-11-02: every
 * conversation showed the time the new app first opened). With no draft, a conversation changes only
 * by its messages, so a time well after its last message is put back to that message's time.
 * Answers the sessions to replace (none when nothing needs it).
 */
export function repairedUpdateTimes(sessions: readonly ChatSession[]): ChatSession[] {
  const out: ChatSession[] = []
  for (const s of sessions) {
    if (s.draftInput?.trim()) continue
    const last = s.messages.reduce((t, m) => Math.max(t, Date.parse(m.timestamp) || 0), Date.parse(s.createdAt) || 0)
    const at = Date.parse(s.updatedAt)
    if (last > 0 && at - last > REPAIR_SLACK_MS) out.push({ ...s, updatedAt: new Date(last).toISOString() })
  }
  return out
}
