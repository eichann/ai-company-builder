// とまり's own file on this PC (とまり design 2026-11-30 §4-1, piece T2; shape and reading client/shared/tomari-file.ts):
//   <dir>/<userId>/<companyId>/state.json  and  conversation.json   (folder 0700, files 0600)
// Per account and company: another account signed in on this PC reads another folder; nobody signed in reads and writes
// nothing. Never sent anywhere, never logged (only fixed words). Not the consultations' history (`chat-history/`), so an
// older app never touches it.
//
// Safe to write and read:
// - every save is atomic (a fsynced temporary file renamed over the old one) after the old one became `.bak`;
// - a file that does not read (cut short, edited by hand) is moved aside to `<file>.broken-<ms>` — never saved over —
//   and `.bak` is used and written back; with no good backup とまり starts empty and says so (`health`);
// - a file that cannot be read for another reason (permissions, a disk error) is left alone: nothing is written over it;
// - a newer app's file is read as far as understood and never written (`readOnly`);
// - one store per app run (the main process): the app's windows all change it through main, each change a synchronous
//   read-modify-write of the latest copy, so two windows never lose each other's change; a change made from an older
//   view (`expectRevision`) is refused; a file changed on disk underneath is read again before the next change;
// - the first time a file is read in a run, what was under way when the app stopped does not go on by itself
//   (`tomariAfterRestart`: working → 止まりました, 送るところ → 届いたか分からない), saved at once.
import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import { atomicWrite } from '../../chat-history-store'
import {
  emptyTomariState, prunedTomariRequests, readTomariConversation, readTomariMemoLine, readTomariRelay, readTomariRequest, readTomariState,
  TOMARI_ID_RE, TOMARI_LIMITS, tomariConversationJson, tomariStateJson,
  type TomariMemoLine, type TomariMessage, type TomariRead, type TomariRelayEntry, type TomariRequestEntry, type TomariState,
} from '../../../shared/tomari-file'
import { tomariAfterRestart, tomariStateSince } from '../../../shared/tomari-requests'

/** How the file read: as saved; restored from its backup (the broken one kept aside); or neither (とまり starts empty). */
export type TomariFileHealth = 'ok' | 'restored' | 'unreadable'

export interface TomariView {
  state: TomariState
  messages: TomariMessage[]
  health: TomariFileHealth
  /** A newer app's file: shown, never written by this version. */
  readOnly: boolean
  /** Bumped by every change in this run: a change made from an older view can be refused. */
  revision: number
}

export interface TomariStoreDeps {
  /** The folder holding every account's files (<userData>/tomari). */
  dir: () => string
  /** The signed-in member (services/session.ts); null = nobody: nothing read or written. */
  userId: () => string | null
  now?: () => number
  log?: Pick<Console, 'warn'>
}

/** A request as put by its owner: `since` is the store's (`tomariStateSince`). */
export type TomariRequestPut = Omit<TomariRequestEntry, 'since'>

type Stamp = string | null

interface Part<T> {
  value: T
  extra: Record<string, unknown>
  newer: boolean
  stamp: Stamp
}

interface Entry {
  state: Part<TomariState>
  conversation: Part<TomariMessage[]>
  health: TomariFileHealth
  revision: number
}

/** Not this shape, or not readable at all (left alone). */
class Unreadable extends Error {}

const READ_FAILED = '[tomari] the file could not be read; nothing is written over it'

function stampOf(file: string): Stamp {
  try {
    const s = fs.statSync(file)
    return `${s.ino}:${s.size}:${s.mtimeMs}`
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Unreadable()
  }
}

/** The file's JSON, or 'missing', or 'bad' (not JSON). Other errors: `Unreadable` (left alone). */
function readJson(file: string): unknown {
  let text: string
  try { text = fs.readFileSync(file, 'utf8') } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
    throw new Unreadable()
  }
  try { return JSON.parse(text) } catch { return 'bad' }
}

/** The current file becomes `.bak` (a hard link: no re-read), then the new one replaces it atomically. */
function save(file: string, data: string): Stamp {
  const link = `${file}.bak.${randomUUID()}.tmp`
  try {
    fs.linkSync(file, link)
    fs.renameSync(link, `${file}.bak`)
  } catch (e) {
    fs.rmSync(link, { force: true })
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
  }
  atomicWrite(file, data)
  return stampOf(file)
}

export function createTomariStore(deps: TomariStoreDeps) {
  const now = deps.now ?? (() => Date.now())
  const log = deps.log ?? console
  const entries = new Map<string, Entry>()
  /** Folders whose 「アプリを閉じていた間」 was already applied in this run. */
  const restarted = new Set<string>()

  function folderOf(companyId: string): { key: string; folder: string } | null {
    const userId = deps.userId()
    if (!userId || !TOMARI_ID_RE.test(userId) || !TOMARI_ID_RE.test(companyId)) return null
    return { key: `${userId}\u0000${companyId}`, folder: path.join(deps.dir(), userId, companyId) }
  }

  /**
   * One file, strictly; a broken one moved aside and its backup used (and written back). Returns the part and
   * whether it had to be restored ('restored') or could not be ('unreadable').
   */
  function loadPart<T>(file: string, read: (raw: unknown) => TomariRead<T>, empty: T): { part: Part<T>; health: TomariFileHealth } {
    const stamp = stampOf(file)
    const raw = readJson(file)
    if (raw === 'missing') return { part: { value: empty, extra: {}, newer: false, stamp: null }, health: 'ok' }
    const main = raw === 'bad' ? { ok: false as const } : read(raw)
    if (main.ok) return { part: { value: main.value, extra: main.extra, newer: main.newer, stamp }, health: 'ok' }
    // Not this shape: kept aside, never saved over.
    fs.renameSync(file, `${file}.broken-${now()}`)
    let backup: TomariRead<T> = { ok: false }
    try {
      const b = readJson(`${file}.bak`)
      if (b !== 'missing' && b !== 'bad') backup = read(b)
    } catch { /* an unreadable backup is no backup */ }
    if (backup.ok) {
      const part: Part<T> = { value: backup.value, extra: backup.extra, newer: backup.newer, stamp: null }
      // Written back at once (not over the `.bak` it came from): the next read finds it in place.
      atomicWrite(file, fs.readFileSync(`${file}.bak`, 'utf8'))
      part.stamp = stampOf(file)
      log.warn('[tomari] a file did not read; its backup was used')
      return { part, health: 'restored' }
    }
    log.warn('[tomari] a file did not read and had no good backup; it was kept aside')
    return { part: { value: empty, extra: {}, newer: false, stamp: null }, health: 'unreadable' }
  }

  function load(at: { key: string; folder: string }): Entry {
    const stateFile = path.join(at.folder, 'state.json')
    const conversationFile = path.join(at.folder, 'conversation.json')
    const cached = entries.get(at.key)
    if (cached && cached.state.stamp === stampOf(stateFile) && cached.conversation.stamp === stampOf(conversationFile)) return cached
    const s = loadPart(stateFile, readTomariState, emptyTomariState())
    const c = loadPart(conversationFile, readTomariConversation, [] as TomariMessage[])
    const order: TomariFileHealth[] = ['ok', 'restored', 'unreadable']
    const health = order[Math.max(order.indexOf(s.health), order.indexOf(c.health), order.indexOf(cached?.health ?? 'ok'))]
    const entry: Entry = { state: s.part, conversation: c.part, health, revision: (cached?.revision ?? 0) + 1 }
    entries.set(at.key, entry)
    if (!restarted.has(at.key)) {
      restarted.add(at.key)
      afterRestart(at, entry)
    }
    return entry
  }

  /** What was under way when the app stopped does not go on by itself; saved at once (a newer app's file: shown only). */
  function afterRestart(at: { key: string; folder: string }, entry: Entry): void {
    const st = entry.state.value
    let changed = false
    const requests = st.requests.map(r => {
      if (!r.handoff) return r
      const status = tomariAfterRestart(r.handoff.status)
      if (status === r.handoff.status) return r
      changed = true
      return { ...r, handoff: { ...r.handoff, status } }
    })
    const relays = st.relays.map(r => {
      const delivery = tomariAfterRestart(r.delivery)
      if (delivery === r.delivery) return r
      changed = true
      return { ...r, delivery, at: now() }
    })
    if (!changed) return
    entry.state = { ...entry.state, value: { ...st, requests, relays } }
    if (!entry.state.newer) writeState(at, entry)
  }

  function writeState(at: { folder: string }, entry: Entry): void {
    fs.mkdirSync(at.folder, { recursive: true, mode: 0o700 })
    entry.state.stamp = save(path.join(at.folder, 'state.json'), tomariStateJson(entry.state.value, entry.state.extra))
  }

  function writeConversation(at: { folder: string }, entry: Entry): void {
    fs.mkdirSync(at.folder, { recursive: true, mode: 0o700 })
    entry.conversation.stamp = save(path.join(at.folder, 'conversation.json'), tomariConversationJson(entry.conversation.value, entry.conversation.extra))
  }

  /**
   * One change of the latest copy, saved before it returns (false: nobody signed in, a bad id, a newer app's file, an
   * older view, or the file could not be read or written — then nothing changed).
   */
  function change(companyId: string, part: 'state' | 'conversation', apply: (entry: Entry) => boolean, expectRevision?: number): boolean {
    const at = folderOf(companyId)
    if (!at) return false
    try {
      const entry = load(at)
      if (entry[part].newer) return false
      if (expectRevision !== undefined && expectRevision !== entry.revision) return false
      const before = { state: entry.state, conversation: entry.conversation }
      const restore = () => { entry.state = before.state; entry.conversation = before.conversation }
      if (!apply(entry)) { restore(); return false }
      try {
        if (part === 'state') writeState(at, entry)
        else writeConversation(at, entry)
      } catch (e) {
        restore()
        entries.delete(at.key)
        throw e
      }
      entry.revision++
      return true
    } catch {
      log.warn(READ_FAILED)
      return false
    }
  }

  function setState(entry: Entry, next: TomariState): void {
    entry.state = { ...entry.state, value: next }
  }

  /** とまり of the signed-in member in this company, or null (nobody signed in, a bad id, or the file could not be read). */
  function read(companyId: string): TomariView | null {
    const at = folderOf(companyId)
    if (!at) return null
    try {
      const e = load(at)
      return { state: e.state.value, messages: e.conversation.value, health: e.health, readOnly: e.state.newer || e.conversation.newer, revision: e.revision }
    } catch {
      log.warn(READ_FAILED)
      return null
    }
  }

  return {
    read,

    /** Adds a message at the end of the conversation (a message with the same id is refused). */
    appendMessage(companyId: string, message: TomariMessage): boolean {
      return change(companyId, 'conversation', e => {
        if (!TOMARI_ID_RE.test(message.id) || e.conversation.value.some(m => m.id === message.id)) return false
        e.conversation = { ...e.conversation, value: [...e.conversation.value, message] }
        return true
      })
    },

    /** Replaces one message (by id): a reply finished, a card pressed. */
    updateMessage(companyId: string, message: TomariMessage): boolean {
      return change(companyId, 'conversation', e => {
        const index = e.conversation.value.findIndex(m => m.id === message.id)
        if (index < 0) return false
        const messages = [...e.conversation.value]
        messages[index] = message
        e.conversation = { ...e.conversation, value: messages }
        return true
      })
    },

    /** Removes messages the member chose to take off the screen (design §4-2), from the view they saw. */
    removeMessages(companyId: string, ids: readonly string[], expectRevision: number): boolean {
      return change(companyId, 'conversation', e => {
        const drop = new Set(ids)
        const messages = e.conversation.value.filter(m => !drop.has(m.id))
        if (messages.length === e.conversation.value.length) return false
        e.conversation = { ...e.conversation, value: messages }
        return true
      }, expectRevision)
    },

    /** Adds or replaces a request (by id); its `since` follows its state (`tomariStateSince`). Titles never kept. */
    putRequest(companyId: string, put: TomariRequestPut): boolean {
      return change(companyId, 'state', e => {
        const st = e.state.value
        const prev = st.requests.find(r => r.id === put.id) ?? null
        const entry = readTomariRequest({ ...put, since: tomariStateSince(prev, put.state, now()) })
        if (!entry) return false
        const requests = prev ? st.requests.map(r => r.id === entry.id ? entry : r) : [...st.requests, entry]
        setState(e, { ...st, requests: prunedTomariRequests(requests) })
        return true
      })
    },

    /** Adds or replaces words passed on (by id). Written before the app acts on it (`sending` before sending). */
    putRelay(companyId: string, relay: Omit<TomariRelayEntry, 'at'>): boolean {
      return change(companyId, 'state', e => {
        const st = e.state.value
        const entry = readTomariRelay({ ...relay, at: now() })
        if (!entry) return false
        const exists = st.relays.some(r => r.id === entry.id)
        let relays = exists ? st.relays.map(r => r.id === entry.id ? entry : r) : [...st.relays, entry]
        // Past the cap, the oldest settled ones go first (delivered, cancelled); nothing undecided is dropped.
        const over = relays.length - TOMARI_LIMITS.relays
        if (over > 0) {
          const drop = new Set(relays.filter(r => r.delivery === 'delivered' || r.delivery === 'cancelled').sort((a, b) => a.at - b.at).slice(0, over).map(r => r.id))
          relays = relays.filter(r => !drop.has(r.id))
        }
        setState(e, { ...st, relays })
        return true
      })
    },

    /** 「とまりが覚えていること」 made again or fixed in place, from the view it was made from. */
    setMemo(companyId: string, lines: readonly TomariMemoLine[], madeUpTo: string | null, expectRevision: number): boolean {
      return change(companyId, 'state', e => {
        // Each line rebuilt by its reader: only its id, text and record ids are kept (never a title).
        const kept = lines.map(readTomariMemoLine)
        if (lines.length > TOMARI_LIMITS.memoLines || kept.some(l => l === null) || (madeUpTo !== null && !TOMARI_ID_RE.test(madeUpTo))) return false
        setState(e, { ...e.state.value, memo: { lines: kept as TomariMemoLine[], madeUpTo, madeAt: now() } })
        return true
      }, expectRevision)
    },

    /** When the app is closed (④ 「昨日から」). */
    setLastClosed(companyId: string): boolean {
      return change(companyId, 'state', e => { setState(e, { ...e.state.value, lastClosedAt: now() }); return true })
    },

    /** ⑥ 「とまりから」: とまり started this consultation (its own record is untouched). */
    startedByTomari(companyId: string, sessionId: string): boolean {
      const view = read(companyId)
      return !!view && view.state.requests.some(r => r.handoff?.sessionId === sessionId)
    },

    /** 「全部忘れる」 (design §4-2): the conversation, the memo and the requests go; records on the server stay. */
    forgetAll(companyId: string, expectRevision: number): boolean {
      const at = folderOf(companyId)
      if (!at) return false
      try {
        const entry = load(at)
        // Both files checked before either changes: a newer app's file, or an older view, leaves everything as it was.
        if (entry.state.newer || entry.conversation.newer || expectRevision !== entry.revision) return false
        const before = { state: entry.state, conversation: entry.conversation }
        entry.conversation = { ...entry.conversation, value: [] }
        setState(entry, { ...emptyTomariState(), lastClosedAt: entry.state.value.lastClosedAt })
        try {
          writeConversation(at, entry)
          writeState(at, entry)
        } catch (e) {
          entry.state = before.state
          entry.conversation = before.conversation
          entries.delete(at.key)
          throw e
        }
        // Nothing forgotten stays recoverable: the backups and the copies kept aside go too.
        for (const name of fs.readdirSync(at.folder)) {
          if (/^(?:state|conversation)\.json\.(?:bak|broken-\d+)$/.test(name)) fs.rmSync(path.join(at.folder, name), { force: true })
        }
        entry.revision++
        return true
      } catch {
        log.warn(READ_FAILED)
        return false
      }
    },
  }
}

export type TomariStore = ReturnType<typeof createTomariStore>
