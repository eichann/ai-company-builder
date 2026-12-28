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
//
// Who decides what:
// - a request's state is never given by a caller: every change of the state file — a put, a relay, the start after a
//   close — goes through `setState`, which decides each request's state and since again from its facts
//   (`tomariStateDerived` → T1's `tomariRefreshed`);
// - every write goes through a handle made for one person × company when the work starts (`forSignedIn`): before each
//   read and write it checks the sign-in is still the one it was made under (same account, same session — as
//   writing-style's `sameSignIn`), else it refuses. Work that outlives a sign-in never writes into the next person's file.
import fs from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import { atomicWrite } from '../../chat-history-store'
import {
  emptyTomariConversation, emptyTomariState, readTomariConversation, readTomariGroup, readTomariMade, readTomariMemoLine, readTomariRelay, readTomariRequest, readTomariState,
  TOMARI_ID_RE, TOMARI_LIMITS, tomariConversationJson, tomariStateDerived, tomariStateJson,
  type TomariCompaction, type TomariConversation, type TomariHandoffEntry, type TomariMemoLine, type TomariMessage, type TomariRead,
  type TomariFinishStatus, type TomariGroupEntry, type TomariMadeEntry, type TomariRelayEntry, type TomariRequestEntry, type TomariState,
} from '../../../shared/tomari-file'
import type { AgentSession } from '../../../shared/agent'
import { tomariAfterRestart, tomariPutAwayAllowed, type TomariLinkedRecordStatus } from '../../../shared/tomari-requests'
import {
  emptyTomariWorkStoryLineNote, isTomariWorkStoryLineDay, readTomariWorkStoryLineNote, TOMARI_WORK_STORY_LINE_DECLINED_MAX,
  TOMARI_WORK_STORY_LINE_KEY, tomariWorkStoryLineName, type TomariWorkStoryLineNote,
} from '../../../shared/tomari-work-story-line'
import { safeLog, type SafeLog } from '../../app-log'

/** How the file read: as saved; restored from its backup (the broken one kept aside); or neither (とまり starts empty). */
export type TomariFileHealth = 'ok' | 'restored' | 'unreadable'

export interface TomariView {
  state: TomariState
  messages: TomariMessage[]
  /** The rest of conversation.json: the session the next turn resumes, the draft, 「ここで覚え直しました」, retired sessions. */
  conversation: TomariConversation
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
  /** The current sign-in (services/session.ts `cookies`: a new array on each sign-in); a handle refuses once it changed. */
  session: () => unknown
  /** The app's current answer: an admin has the AI stopped for this member in this company (a fact of every state). */
  aiStopped?: (companyId: string) => boolean
  now?: () => number
  log?: Pick<SafeLog, 'warn'>
  /** The state file of this company changed (a request, a relay, the memo): the screen's 「頼んだこと」 reads it again. */
  stateChanged?: (companyId: string) => void
}

/**
 * A request as its owner puts it: facts only. Its state and since are the store's (`tomariStateDerived`); a `state`
 * slipped in anyway is ignored.
 */
export interface TomariRequestPut {
  id: string
  askedAt: number
  messageId: string | null
  handoff: TomariHandoffEntry | null
  /** Linked records by id, each with its state as the server answered for the member (a repeated id is refused). */
  records: readonly { id: string; status: TomariLinkedRecordStatus }[]
  /** Its cards in とまり's conversation the member has not pressed yet. */
  unpressedCards: number
}

type Stamp = string | null

interface Part<T> {
  value: T
  extra: Record<string, unknown>
  newer: boolean
  stamp: Stamp
}

interface Entry {
  state: Part<TomariState>
  conversation: Part<TomariConversation>
  health: TomariFileHealth
  revision: number
}

/** Where one person × company keeps とまり, and the sign-in it was opened under. */
interface Place {
  key: string
  folder: string
  companyId: string
  userId: string
  session: unknown
}

/** `c`'s retired sessions with `session` added (once; the oldest go past the cap). */
function retiredWith(c: Pick<TomariConversation, 'retiredSessions'>, session: Pick<AgentSession, 'id'> | null): string[] {
  if (!session || c.retiredSessions.includes(session.id)) return [...c.retiredSessions]
  return [...c.retiredSessions, session.id].slice(-TOMARI_LIMITS.retiredSessions)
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
  const log = deps.log ?? safeLog
  const entries = new Map<string, Entry>()
  /** Folders whose 「アプリを閉じていた間」 was already applied in this run. */
  const restarted = new Set<string>()
  const sessionNow = () => deps.session()
  /** Revisions count up over the whole run (never again from 1 after a cached copy is dropped): an older view stays older. */
  let lastRevision = 0

  /** The signed-in member's place in this company now, or null (nobody signed in, a bad id). */
  function placeOf(companyId: string): Place | null {
    const userId = deps.userId()
    if (!userId || !TOMARI_ID_RE.test(userId) || !TOMARI_ID_RE.test(companyId)) return null
    return { key: `${userId}\u0000${companyId}`, folder: path.join(deps.dir(), userId, companyId), companyId, userId, session: sessionNow() }
  }

  /** Still the sign-in the place was opened under (writing-style's `sameSignIn`). */
  const stillSignedIn = (at: Place) => deps.userId() === at.userId && sessionNow() === at.session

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

  function load(at: Place): Entry {
    const stateFile = path.join(at.folder, 'state.json')
    const conversationFile = path.join(at.folder, 'conversation.json')
    const cached = entries.get(at.key)
    if (cached && cached.state.stamp === stampOf(stateFile) && cached.conversation.stamp === stampOf(conversationFile)) return cached
    const s = loadPart(stateFile, readTomariState, emptyTomariState())
    const c = loadPart(conversationFile, readTomariConversation, emptyTomariConversation())
    const order: TomariFileHealth[] = ['ok', 'restored', 'unreadable']
    const health = order[Math.max(order.indexOf(s.health), order.indexOf(c.health), order.indexOf(cached?.health ?? 'ok'))]
    const entry: Entry = { state: s.part, conversation: c.part, health, revision: ++lastRevision }
    entries.set(at.key, entry)
    if (!restarted.has(at.key)) {
      restarted.add(at.key)
      afterRestart(at, entry)
    } else if (!entry.state.newer) {
      // Read again after a change underneath: shown as its facts give, saved with the next change.
      setState(at, entry, entry.state.value)
    }
    return entry
  }

  /** The only way the state file's value changes: every request's state and since decided again from its facts. */
  function setState(at: Place, entry: Entry, next: TomariState): void {
    entry.state = { ...entry.state, value: tomariStateDerived(entry.state.value, next, deps.aiStopped?.(at.companyId) ?? false, now()) }
  }

  /**
   * What was under way when the app stopped does not go on by itself, and each request's state follows (a handoff
   * cut off is 止まりました, from now): through `setState` like every change. Saved at once. A newer app's file is
   * shown exactly as that app saved it: its states may rest on facts this version does not read, so they are never
   * decided again here (that could show 済みました without its grounds).
   */
  function afterRestart(at: Place, entry: Entry): void {
    if (entry.state.newer) return
    const st = entry.state.value
    const requests = st.requests.map(r => {
      if (!r.handoff) return r
      const status = tomariAfterRestart(r.handoff.status)
      return status === r.handoff.status ? r : { ...r, handoff: { ...r.handoff, status } }
    })
    const relays = st.relays.map(r => {
      const delivery = tomariAfterRestart(r.delivery)
      return delivery === r.delivery ? r : { ...r, delivery, at: now() }
    })
    // A finishing whose group was closed (its members fixed) still starts by itself once every member finished (owner
    // 2026-12-04 夜, loosening D12 for it): noted, so its start line says the app was closed meanwhile; a member cut off by
    // the stop is 止まりました above, so such a group asks for the press (partial) as before. One whose group was not closed
    // yet — the turn that would have fixed its members was cut off, so what it holds may be only part of what was asked —
    // never starts by itself (D12): the member presses.
    const groups = st.groups.map(g => {
      if (g.finish.status !== 'awaiting') return g
      if (g.finish.members.length === 0) return { ...g, finish: { ...g.finish, status: 'resume' as const, changedAt: now() } }
      return g.finish.restartedAt === undefined ? { ...g, finish: { ...g.finish, restartedAt: now() } } : g
    })
    const before = tomariStateJson(st, {})
    setState(at, entry, { ...st, requests, relays, groups })
    if (tomariStateJson(entry.state.value, {}) !== before) writeState(at, entry)
  }

  function writeState(at: Place, entry: Entry): void {
    fs.mkdirSync(at.folder, { recursive: true, mode: 0o700 })
    entry.state.stamp = save(path.join(at.folder, 'state.json'), tomariStateJson(entry.state.value, entry.state.extra))
  }

  function writeConversation(at: Place, entry: Entry): void {
    fs.mkdirSync(at.folder, { recursive: true, mode: 0o700 })
    entry.conversation.stamp = save(path.join(at.folder, 'conversation.json'), tomariConversationJson(entry.conversation.value, entry.conversation.extra))
  }

  /**
   * One change of the latest copy, saved before it returns (false: the sign-in changed, a newer app's file, an older
   * view, or the file could not be read or written — then nothing changed).
   */
  function change(at: Place, part: 'state' | 'conversation', apply: (entry: Entry) => boolean, expectRevision?: number): boolean {
    if (!stillSignedIn(at)) return false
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
      entry.revision = ++lastRevision
      if (part === 'state') told(at.companyId)
      return true
    } catch {
      log.warn(READ_FAILED)
      return false
    }
  }

  /** A listener's failure never undoes a write that was saved. */
  function told(companyId: string): void {
    try { deps.stateChanged?.(companyId) } catch { /* the screen reads again when it next asks */ }
  }

  function readAt(at: Place): TomariView | null {
    if (!stillSignedIn(at)) return null
    try {
      const e = load(at)
      return { state: e.state.value, messages: e.conversation.value.messages, conversation: e.conversation.value, health: e.health, readOnly: e.state.newer || e.conversation.newer, revision: e.revision }
    } catch {
      log.warn(READ_FAILED)
      return null
    }
  }

  /** One person × company's とまり, for work started under the sign-in of the moment (see the head of this file). */
  function handle(at: Place) {
    return {
      userId: at.userId,
      companyId: at.companyId,

      /** This person's とまり, or null once the sign-in changed (or the file could not be read). */
      read: (): TomariView | null => readAt(at),

      /**
       * The 「仕事の説明」 line may be shown today: its day is written before the tool answers (false in `offered`:
       * already shown today, with the note as read). Null: the note is unreadable, newer, malformed or not writable —
       * the line is never shown then.
       */
      offerWorkStoryLine(day: string): { offered: boolean; note: TomariWorkStoryLineNote } | null {
        if (!isTomariWorkStoryLineDay(day)) return null
        const outcome: { value: { offered: boolean; note: TomariWorkStoryLineNote } | null } = { value: null }
        const changed = change(at, 'state', e => {
          if (e.health !== 'ok') return false
          const note = readTomariWorkStoryLineNote(e.state.extra[TOMARI_WORK_STORY_LINE_KEY])
          if (!note) return false
          if (note.shownDay === day) {
            outcome.value = { offered: false, note }
            return false
          }
          const next = { ...note, shownDay: day }
          e.state = { ...e.state, extra: { ...e.state.extra, [TOMARI_WORK_STORY_LINE_KEY]: next } }
          outcome.value = { offered: true, note: next }
          return true
        })
        if (!changed) return outcome.value?.offered === false ? outcome.value : null
        return outcome.value
      },

      /** The member said no to this work's 「仕事の説明」 line: its short name and day only, newest first. */
      declineWorkStoryLine(rawName: string, day: string): boolean {
        const name = tomariWorkStoryLineName(rawName)
        if (!name || !isTomariWorkStoryLineDay(day)) return false
        return change(at, 'state', e => {
          if (e.health !== 'ok') return false
          const note = readTomariWorkStoryLineNote(e.state.extra[TOMARI_WORK_STORY_LINE_KEY])
          if (!note) return false
          const declined = [{ name, day }, ...note.declined.filter(d => d.name !== name)].slice(0, TOMARI_WORK_STORY_LINE_DECLINED_MAX)
          e.state = { ...e.state, extra: { ...e.state.extra, [TOMARI_WORK_STORY_LINE_KEY]: { ...note, declined } } }
          return true
        })
      },

      /** Adds a message at the end of the conversation (a message with the same id is refused). */
      appendMessage(message: TomariMessage): boolean {
        const added = change(at, 'conversation', e => {
          const c = e.conversation.value
          if (!TOMARI_ID_RE.test(message.id) || c.messages.some(m => m.id === message.id)) return false
          e.conversation = { ...e.conversation, value: { ...c, messages: [...c.messages, message] } }
          return true
        })
        // A line the app put in: the open conversation reads it in (the screen's own saves tell nothing).
        if (added && message.appLine === true) told(at.companyId)
        return added
      },

      /** Replaces one message (by id): a reply finished, a card pressed. */
      updateMessage(message: TomariMessage): boolean {
        return change(at, 'conversation', e => {
          const c = e.conversation.value
          const index = c.messages.findIndex(m => m.id === message.id)
          if (index < 0) return false
          const messages = [...c.messages]
          messages[index] = message
          e.conversation = { ...e.conversation, value: { ...c, messages } }
          return true
        })
      },

      /** Removes messages the member chose to take off the screen (design §4-2), from the view they saw. */
      removeMessages(ids: readonly string[], expectRevision: number): boolean {
        return change(at, 'conversation', e => {
          const c = e.conversation.value
          const drop = new Set(ids)
          const messages = c.messages.filter(m => !drop.has(m.id))
          if (messages.length === c.messages.length) return false
          e.conversation = { ...e.conversation, value: { ...c, messages } }
          return true
        }, expectRevision)
      },

      /** Adds or replaces a request (by id) from its facts; its state and since are derived (`setState`). Titles never kept. */
      putRequest(put: TomariRequestPut): boolean {
        return change(at, 'state', e => {
          const st = e.state.value
          if (!Array.isArray(put.records)) return false
          // Only the fact fields, each through the reader; the state here is a placeholder `setState` replaces.
          const entry = readTomariRequest({
            id: put.id, askedAt: put.askedAt, messageId: put.messageId, handoff: put.handoff,
            recordIds: put.records.map(r => r?.id), recordStates: put.records.map(r => r?.status), unpressedCards: put.unpressedCards,
            state: 'unknown', since: 0,
          })
          if (!entry) return false
          // The member's 「確認した」 is theirs, not a fact the owner puts: it stays (it counts only while the state it was pressed on lasts).
          const keep = (r: TomariRequestEntry) => (r.clearedAt !== undefined ? { ...entry, clearedAt: r.clearedAt } : entry)
          const requests = st.requests.some(r => r.id === entry.id) ? st.requests.map(r => r.id === entry.id ? keep(r) : r) : [...st.requests, entry]
          setState(at, e, { ...st, requests })
          return true
        })
      },

      /**
       * What a handed request is known to have made (stage 2b), replaced whole: `next` from `prev` — what the file holds
       * now — so two notes never undo each other; null leaves it. False: no such request, or not written.
       */
      updateMade(requestId: string, next: (prev: TomariMadeEntry | undefined) => TomariMadeEntry | null): boolean {
        return change(at, 'state', e => {
          const st = e.state.value
          if (!st.requests.some(r => r.id === requestId && r.handoff)) return false
          const entry = next(st.made.find(m => m.requestId === requestId))
          const read = entry ? readTomariMade(entry) : null
          if (!read || read.requestId !== requestId) return false
          setState(at, e, { ...st, made: st.made.some(m => m.requestId === requestId) ? st.made.map(m => m.requestId === requestId ? read : m) : [...st.made, read] })
          return true
        })
      },

      /**
       * Adds or replaces a group (by id; stage 2a's finishing). `expect`: the group's finishing status it must have now
       * (null: no such group yet) — a change decided from an older read is refused.
       */
      putGroup(group: TomariGroupEntry, expect: TomariFinishStatus | null): boolean {
        return change(at, 'state', e => {
          const st = e.state.value
          const entry = readTomariGroup(group)
          if (!entry) return false
          const held = st.groups.find(g => g.id === entry.id)
          if ((held?.finish.status ?? null) !== expect) return false
          setState(at, e, { ...st, groups: held ? st.groups.map(g => g.id === entry.id ? entry : g) : [...st.groups, entry] })
          return true
        })
      },

      /** The member put a row away (［確認した］, opening a 済みました, ［片づける］): false when its state may not be (`tomariPutAwayAllowed`). */
      putAway(requestId: string): boolean {
        return change(at, 'state', e => {
          const st = e.state.value
          const entry = st.requests.find(r => r.id === requestId)
          if (!entry || !tomariPutAwayAllowed(entry.state)) return false
          if (entry.clearedAt !== undefined && entry.clearedAt >= entry.since) return true
          setState(at, e, { ...st, requests: st.requests.map(r => r.id === requestId ? { ...r, clearedAt: Math.max(now(), r.since) } : r) })
          return true
        })
      },

      /** Adds or replaces words passed on (by id). Written before the app acts on it (`sending` before sending). */
      putRelay(relay: Omit<TomariRelayEntry, 'at'>): boolean {
        return change(at, 'state', e => {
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
          // The request they are for follows (`setState`): words waiting, failed or unsure are facts of its state.
          setState(at, e, { ...st, relays })
          return true
        })
      },

      /**
       * The screen's copy of the conversation (its words, the input's draft, the agent session it resumes): the
       * messages and the draft as given; a retired session is never stored again (null instead). The compactions and the
       * retired sessions are this store's own and stay.
       */
      saveConversation(next: { messages: readonly TomariMessage[]; draft: string; agentSession: AgentSession | null; plainReplies?: boolean }): boolean {
        return change(at, 'conversation', e => {
          const c = e.conversation.value
          const agentSession = next.agentSession && !c.retiredSessions.includes(next.agentSession.id) ? next.agentSession : null
          // A line the app put in since the screen read the conversation (T7's 「終わりました」) is not the screen's to drop.
          const shown = new Set(next.messages.map(m => m.id))
          const linesAdded = c.messages.filter(m => m.appLine === true && !shown.has(m.id))
          const messages = linesAdded.length ? [...next.messages, ...linesAdded] : next.messages
          const { plainReplies: _was, ...rest } = c
          void _was
          const read = readTomariConversation({ ...rest, version: 1, messages, draft: next.draft, agentSession, ...(next.plainReplies ? { plainReplies: true } : {}) })
          if (!read.ok || read.newer) return false
          e.conversation = { ...e.conversation, value: read.value }
          return true
        })
      },

      /** The agent re-summarised itself in the turn after `afterMessageId` (「ここで覚え直しました」; handed again once). */
      addCompaction(afterMessageId: string | null): boolean {
        return change(at, 'conversation', e => {
          const c = e.conversation.value
          const compaction: TomariCompaction = { afterMessageId, at: now(), handedAgain: false }
          e.conversation = { ...e.conversation, value: { ...c, compactions: [...c.compactions, compaction].slice(-TOMARI_LIMITS.compactions) } }
          return true
        })
      },

      /**
       * A turn handed the agent what it was owed (the brief or the requests and memo): every re-summary so far counts as
       * handed again, and the next turn's marks are cleared.
       */
      turnHanded(): boolean {
        return change(at, 'conversation', e => {
          const c = e.conversation.value
          e.conversation = { ...e.conversation, value: {
            ...c, compactions: c.compactions.map(x => (x.handedAgain ? x : { ...x, handedAgain: true })), nextTurn: { fresh: false, handMemo: false },
          } }
          return true
        })
      },

      /**
       * The agent's sessions so far are never resumed again, and the next turn starts a new one with the brief whatever
       * session the chat would resume (「忘れて」, ［続ける］: design §4-2, §4-4). `forgetUpTo`: the words said until then are
       * never passed again (「忘れて」). `alsoRetire`: the session a turn was about to resume.
       */
      startFresh(options: { forgetUpTo?: number; alsoRetire?: string | null } = {}): boolean {
        return change(at, 'conversation', e => {
          const c = e.conversation.value
          let retiredSessions = retiredWith(c, c.agentSession)
          if (options.alsoRetire) retiredSessions = retiredWith({ retiredSessions }, { id: options.alsoRetire })
          e.conversation = { ...e.conversation, value: {
            ...c, agentSession: null, retiredSessions, nextTurn: { ...c.nextTurn, fresh: true },
            forgottenUpTo: options.forgetUpTo ?? c.forgottenUpTo,
          } }
          return true
        })
      },

      /** The memo was fixed in place: the next turn hands it to the session once. */
      handMemoNext(): boolean {
        return change(at, 'conversation', e => {
          const c = e.conversation.value
          e.conversation = { ...e.conversation, value: { ...c, nextTurn: { ...c.nextTurn, handMemo: true } } }
          return true
        })
      },

      /** Decides every request's state again: a fact from outside the file changed (the AI stopped, or allowed again). */
      refresh(): boolean {
        return change(at, 'state', e => {
          const before = tomariStateJson(e.state.value, {})
          setState(at, e, e.state.value)
          return tomariStateJson(e.state.value, {}) !== before
        })
      },

      /** 「とまりが覚えていること」 made again or fixed in place, from the view it was made from. */
      setMemo(lines: readonly TomariMemoLine[], madeUpTo: string | null, expectRevision: number): boolean {
        return change(at, 'state', e => {
          // Each line rebuilt by its reader: only its id, text and record ids are kept (never a title).
          const kept = lines.map(readTomariMemoLine)
          if (lines.length > TOMARI_LIMITS.memoLines || kept.some(l => l === null) || (madeUpTo !== null && !TOMARI_ID_RE.test(madeUpTo))) return false
          setState(at, e, { ...e.state.value, memo: { lines: kept as TomariMemoLine[], madeUpTo, madeAt: now() } })
          return true
        }, expectRevision)
      },

      /** When the app is closed (④ 「昨日から」). */
      setLastClosed(): boolean {
        return change(at, 'state', e => { setState(at, e, { ...e.state.value, lastClosedAt: now() }); return true })
      },

      /** 「全部忘れる」 (design §4-2): the conversation, the memo and the requests go; records on the server stay. */
      forgetAll(expectRevision: number): boolean {
        if (!stillSignedIn(at)) return false
        try {
          const entry = load(at)
          // Both files checked before either changes: a newer app's file, or an older view, leaves everything as it was.
          if (entry.state.newer || entry.conversation.newer || expectRevision !== entry.revision) return false
          const before = { state: entry.state, conversation: entry.conversation }
          // 「全部忘れる」 forgets the declined works' names, but not today's anti-repeat day: even then the line never
          // comes twice in one day. A note this version cannot read (a newer one's included) stays untouched.
          const extra = { ...entry.state.extra }
          const workStoryLine = readTomariWorkStoryLineNote(extra[TOMARI_WORK_STORY_LINE_KEY])
          if (workStoryLine) {
            if (workStoryLine.shownDay) extra[TOMARI_WORK_STORY_LINE_KEY] = { ...emptyTomariWorkStoryLineNote(), shownDay: workStoryLine.shownDay }
            else delete extra[TOMARI_WORK_STORY_LINE_KEY]
          }
          entry.state = { ...entry.state, extra }
          // The sessions the agent held stay retired, and the next turn starts afresh whatever the chat holds (design §4-2).
          const c = entry.conversation.value
          entry.conversation = { ...entry.conversation, value: {
            ...emptyTomariConversation(), retiredSessions: retiredWith(c, c.agentSession), nextTurn: { fresh: true, handMemo: false }, forgottenUpTo: now(),
          } }
          setState(at, entry, { ...emptyTomariState(), lastClosedAt: entry.state.value.lastClosedAt })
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
          entry.revision = ++lastRevision
          told(at.companyId)
          return true
        } catch {
          log.warn(READ_FAILED)
          return false
        }
      },
    }
  }

  /** とまり of the member signed in now in this company, or null (nobody signed in, a bad id, or the file could not be read). */
  function read(companyId: string): TomariView | null {
    const at = placeOf(companyId)
    return at ? readAt(at) : null
  }

  /**
   * The first answer `find` gives over every company of the member signed in now on this PC (null: none). Throws when
   * it cannot tell: the member's folder cannot be listed, or a company's file did not read or was put back from its
   * backup (it may lack the newest change) and gave no answer.
   */
  /** The companies with a とまり file of the member signed in now on this PC (null: nobody signed in, or none). */
  function companiesOfSignedIn(): string[] | null {
    const userId = deps.userId()
    if (!userId || !TOMARI_ID_RE.test(userId)) return null
    try { return fs.readdirSync(path.join(deps.dir(), userId)).filter(c => TOMARI_ID_RE.test(c)) } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }

  function findAnywhere<T>(find: (view: TomariView) => T | null): T | null {
    const companies = companiesOfSignedIn()
    if (!companies) return null
    let unsure = false
    for (const companyId of companies) {
      const view = read(companyId)
      const found = view ? find(view) : null
      if (found !== null) return found
      if (!view || view.health !== 'ok') unsure = true
    }
    if (unsure) throw new Error('とまりの記録を読めないため、とまりが始めた相談か確かめられません。')
    return null
  }

  return {
    read,

    /**
     * The handle for the member signed in now in this company, or null (nobody signed in, a bad id). Take it when the
     * work starts and write through it: it refuses once the sign-in changed. The only way to write.
     */
    forSignedIn(companyId: string): ReturnType<typeof handle> | null {
      const at = placeOf(companyId)
      return at ? handle(at) : null
    },

    /** ⑥ 「とまりから」: とまり started this consultation (its own record is untouched). */
    startedByTomari(companyId: string, sessionId: string): boolean {
      const view = read(companyId)
      return !!view && view.state.requests.some(r => r.handoff?.sessionId === sessionId)
    },

    /**
     * T8 (D7): とまり started this consultation for the member signed in now, in any company of theirs on this PC — the
     * chat's narrowing knows only the conversation. Throws when it cannot tell — the member's folder cannot be listed, or
     * a company's file did not read or was put back from its backup (it may lack the newest handoff) and does not name
     * the conversation — so the caller narrows (never wider).
     */
    startedByTomariAnywhere(sessionId: string): boolean {
      return findAnywhere(view => view.state.requests.some(r => r.handoff?.sessionId === sessionId) ? true : null) ?? false
    },

    /**
     * The companies whose とまり (of the member signed in now, on this PC) put words into this consultation: handed it work
     * (its first message) or relayed words to it (「伝える」, ③ the review's comments) — whatever became of them. For the
     * private-read mark those words carry (`TomariSession.wordsFrom`). Throws when it cannot tell: a company's file did
     * not read or was put back from its backup, and no other one names the consultation.
     */
    writersInto(sessionId: string): string[] {
      const companies = companiesOfSignedIn()
      if (!companies) return []
      const writers: string[] = []
      let unsure = false
      for (const companyId of companies) {
        const view = read(companyId)
        if (!view || view.health !== 'ok') unsure = true
        if (view && (view.state.requests.some(r => r.handoff?.sessionId === sessionId) || view.state.relays.some(r => r.targetSessionId === sessionId))) writers.push(companyId)
      }
      if (unsure && writers.length === 0) throw new Error('とまりの記録を読めないため、とまりが言葉を渡した相談か確かめられません。')
      return writers
    },

    /**
     * A group's finishing that this consultation is (stage 2a), in any company of the member signed in now: its folder,
     * whether it was started without a press (`enforced`: held to that folder, D-N5) and whether its materials read a
     * private folder (I16c). Null: not a finishing. Throws when it cannot tell (as `startedByTomariAnywhere`).
     */
    finishingAnywhere(sessionId: string): { folder: string | null; enforced: boolean; readPrivate: boolean } | null {
      return findAnywhere(view => {
        const request = view.state.requests.find(r => r.handoff?.sessionId === sessionId && r.id.startsWith('fin-'))
        const group = request ? view.state.groups.find(g => `fin-${g.id}` === request.id) : undefined
        return group ? { folder: group.finish.folder, enforced: group.finish.enforced, readPrivate: group.finish.readPrivate } : null
      })
    },
  }
}

export type TomariStore = ReturnType<typeof createTomariStore>
/** One person × company's とまり (`TomariStore.forSignedIn`). */
export type TomariMemberStore = NonNullable<ReturnType<TomariStore['forSignedIn']>>
