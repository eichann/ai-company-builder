/**
 * Mail archived in the mailbox (owner decision 2026-11-05, inbox.md "Mail archived in the mailbox"), both ways: mail that
 * left the member's mailbox inbox closes or notes its 来た連絡 here, and a close of her own here archives it there.
 */
import { INBOX_ACTIONS, INBOX_ACTOR } from '../../../shared/core/core-types'
import type { LedgerValue } from '../../../shared/core/record-ledger'
import type { CompanyData } from '../../ports/company-data'
import type { InboxSource } from '../../ports/inbox'
import type { RecordRow } from '../../ports/records'
import { logErrorName, logInfo, logWarn } from '../../lib/error-log'
import { str, fieldsOf, type InboxContext } from './inbox-core'

/**
 * Mail that left the mailbox inbox (owner decision 2026-11-05, inbox.md "Mail archived in the
 * mailbox"): at most this many conversations are checked per member and poll (one read each).
 */
export const LEFT_CHECK_MAX = 20
/** The states a message is closed from when its mail left the inbox (the type's `left_inbox`). */
const LEFT_CLOSES_FROM = ['received', 'unsure']
/** The states a message the inbox watches is in: open, or handled with work still open. */
const LEFT_WATCHED_STATES = ['received', 'unsure', 'handled', 'replied']
/** A message closed for good (a person's own close here archives the mail there). */
const CLOSED_STATES = ['handled', 'excluded']

/** The note when the mail left the inbox (「Gmail ではアーカイブ済み」) and when ACB archived it there. */
export const leftInboxNote = (label: string) => `${label} ではアーカイブ済み`
export const archivedThereNote = (label: string) => `${label} でもアーカイブしました`
export const archivedPartlyNote = (label: string) => `${label} でもアーカイブしました（一部はできませんでした）`
export const unarchiveFailedNote = (label: string) => `${label} の受信トレイに戻せませんでした`
/** The most messages one close takes out of the mailbox inbox (the newest; more → 「一部はできませんでした」). */
export const ARCHIVE_MESSAGES_MAX = 50
const DEFAULT_MAILBOX_LABEL = 'メール'

export function createInboxMailbox(ctx: InboxContext) {
  const { deps, handleOf, openWork, logFailure, sourceFor } = ctx
  /** Records already checked at a cursor the poll could not finish in one look (memory only: a restart checks again). */
  const checkedAt = new Map<string, Set<string>>()
  /** Interactions whose mailbox follow-up is running: a second one at once does nothing (one call, one notice). */
  const inFlight = new Set<string>()

  /** Archive calls still running (afterAct cannot wait for Google): tests and shutdown wait on them. */
  const running = new Set<Promise<void>>()
  const track = (p: Promise<void>) => {
    const done = p.catch(e => { logWarn('inbox', 'mailbox follow-up failed', { error: logErrorName(e) }) }).finally(() => { running.delete(done) })
    running.add(done)
  }

  /**
   * The mailbox an email interaction's pointer is in, when it is its owner's own: the record is
   * someone's own (`personal_owner`), its first message was reported by that same member (their
   * poll read it from their mailbox), and it has a thread pointer. Anything else (a department's
   * mail, mail read from another member's mailbox, rows from before the reporter was kept): null —
   * never another member's permission.
   */
  function ownMailbox(handle: CompanyData, row: RecordRow): { owner: string; threadRef: string; fields: Record<string, LedgerValue>; state: string | null; version: number } | null {
    if (row.type !== 'interaction' || row.removedAt !== null || row.personalOwner === null) return null
    const cur = fieldsOf(handle, row.id)
    const threadRef = str(cur.fields.thread_ref)
    if (cur.fields.channel !== 'email' || !threadRef || cur.fields.assignee !== row.personalOwner) return null
    const first = handle.inbox.messagesOf(row.id).find(m => m.sourceRef !== null && m.sourceRef === cur.fields.source_ref)
    if (!first || first.reporterId !== row.personalOwner) return null
    return { owner: row.personalOwner, threadRef, fields: cur.fields, state: cur.state, version: cur.version }
  }

  /** When the newest message of the thread was seen (later entries are about what is there now). */
  const lastSeenOf = (handle: CompanyData, id: string) => handle.inbox.messagesOf(id).map(m => m.seenAt).sort().at(-1) ?? ''

  /** ACB archived it there since the thread's newest message (`archived_there`). */
  const archivedByUsSince = (handle: CompanyData, id: string) => {
    const since = lastSeenOf(handle, id)
    return handle.records.ledger(id).some(e => e.action === INBOX_ACTIONS.archivedThere && e.at >= since)
  }

  /** The member undid an entry with this action since the thread's newest message: they want it as it is. */
  function undoneSince(handle: CompanyData, id: string, action: string): boolean {
    const ledger = handle.records.ledger(id)
    const since = lastSeenOf(handle, id)
    return ledger.some(e => e.action === 'undo' && e.at >= since && ledger.find(x => x.version === e.reversesVersion)?.action === action)
  }

  /**
   * Gmail → ACB: the member's mail left their mailbox inbox (archived, trashed, deleted there). Nothing
   * was made from it → closed (`left_inbox`, as the inbox — never the member; `settled_by` untouched)
   * and its owner told with ［元に戻す］; a task or 返事のお願い still open → only the note
   * 「Gmail ではアーカイブ済み」 (people who keep an empty inbox archive mail that still needs work).
   */
  function mailLeftInbox(companyId: string, handle: CompanyData, row: RecordRow, label: string): 'closed' | 'noted' | 'none' {
    const mine = ownMailbox(handle, row)
    if (!mine) return 'none'
    // ACB took it out of the mailbox itself (the member closed it here, then may have taken that
    // back): the mailbox's change is ours — never a reason to close or note it again.
    if (archivedByUsSince(handle, row.id)) return 'none'
    const work = openWork(handle, row.id)
    const note = leftInboxNote(label)
    if (work.tasks > 0 || work.replies > 0) {
      const since = lastSeenOf(handle, row.id)
      if (handle.records.ledger(row.id).some(e => e.action === INBOX_ACTIONS.leftInboxNoted && e.at >= since)) return 'none'
      const r = deps.writer.transition(companyId, { recordId: row.id, action: INBOX_ACTIONS.leftInboxNoted, expectedVersion: mine.version, to: null, actor: INBOX_ACTOR, note, quiet: true })
      logFailure('left inbox noted', r)
      return r.ok ? 'noted' : 'none'
    }
    if (!LEFT_CLOSES_FROM.includes(mine.state ?? '')) return 'none'
    // The member took a close like this back: it stays open until the thread goes on.
    if (undoneSince(handle, row.id, INBOX_ACTIONS.leftInbox)) return 'none'
    const r = deps.writer.transition(companyId, {
      recordId: row.id, action: INBOX_ACTIONS.leftInbox, expectedVersion: mine.version, to: 'handled', actor: INBOX_ACTOR, note,
      // Its owner hears it, with ［元に戻す］ (the undo of this entry, UNDO_BY_ASSIGNEE).
      notify: [mine.owner],
    })
    logFailure('left inbox', r)
    return r.ok ? 'closed' : 'none'
  }

  /** The member's own email interactions worth checking: what a left inbox would close or note. */
  function leftWatched(handle: CompanyData, userId: string, threadRefs: string[] | null): Array<{ row: RecordRow; threadRef: string }> {
    const rows = handle.records.byIds(handle.records.candidates({
      types: ['interaction'], states: LEFT_WATCHED_STATES,
      fields: [{ name: 'assignee', values: [userId] }, ...(threadRefs ? [{ name: 'thread_ref', values: threadRefs.slice(0, 500) }] : [])],
    }, 200).map(r => r.id))
    const out: Array<{ row: RecordRow; threadRef: string }> = []
    for (const row of rows) {
      const mine = ownMailbox(handle, row)
      if (!mine || mine.owner !== userId) continue
      if (archivedByUsSince(handle, row.id)) continue
      const work = openWork(handle, row.id)
      const open = work.tasks > 0 || work.replies > 0
      if (!open && !LEFT_CLOSES_FROM.includes(mine.state ?? '')) continue
      // Noted already for this thread state: nothing more to do with it.
      if (open && handle.records.ledger(row.id).some(e => e.action === INBOX_ACTIONS.leftInboxNoted && e.at >= lastSeenOf(handle, row.id))) continue
      out.push({ row, threadRef: mine.threadRef })
    }
    return out
  }

  /**
   * One member's look at what left their mailbox inbox (the poll, after reading new mail): the
   * source's change log since the stored cursor names the conversations; only the member's own
   * watched records among them are checked (`inInbox`, at most LEFT_CHECK_MAX). Without a cursor (or
   * one too old) the watched records themselves are checked, newest first, within the same limit.
   * The cursor moves only after a successful look.
   */
  async function syncLeft(companyId: string, userId: string, source: InboxSource): Promise<number> {
    if (!source.leftSince || !source.inInbox) return 0
    const handle = handleOf(companyId)
    const conn = handle.inbox.connection(userId, 'email')
    if (!conn) return 0
    const look = await source.leftSince(companyId, userId, conn.leftCursor ?? null).catch(() => 'not-connected' as const)
    if (look === 'not-connected') return 0
    const watched = (look.threadRefs === null || look.threadRefs.length > 0) ? leftWatched(handle, userId, look.threadRefs) : []
    // More than one look checks: the ones not checked yet at this starting point go first, and the
    // cursor stays until every one was checked (the next polls go on), so none is skipped.
    const key = `${companyId}|${userId}|${conn.leftCursor ?? ''}`
    const seen = checkedAt.get(key) ?? new Set<string>()
    const pending = watched.filter(w => !seen.has(w.row.id))
    const checked = (pending.length > 0 ? pending : watched).slice(0, LEFT_CHECK_MAX)
    const finished = pending.length <= LEFT_CHECK_MAX
    let changed = 0
    if (checked.length > 0) {
      const state = await source.inInbox(companyId, userId, [...new Set(checked.map(c => c.threadRef))]).catch(() => 'not-connected' as const)
      if (state === 'not-connected') return 0
      for (const c of checked) {
        if (state[c.threadRef] !== false) continue
        if (mailLeftInbox(companyId, handle, c.row, source.label ?? DEFAULT_MAILBOX_LABEL) !== 'none') changed++
      }
    }
    if (!finished) {
      for (const c of checked) seen.add(c.row.id)
      checkedAt.set(key, seen)
      logInfo('inbox', 'mail left the inbox: some left for the next look', { left: pending.length - checked.length })
      return changed
    }
    checkedAt.delete(key)
    handle.inbox.setLeftCursor(userId, 'email', look.cursor)
    return changed
  }

  /**
   * ACB → Gmail (owner decision 2026-11-05, opt-in): a message its owner closed here — their own
   * 「済んだ」, 「取り込まない」 or another action of theirs into 対応済み / やることにしなかった, or every
   * task made from it finished — is archived in their own mailbox with their own permission (the
   * source refuses without it: `not-allowed`, nothing sent). Never when work is still open, never
   * when the inbox closed it because the mailbox had already archived it (no loop), never twice
   * for the same thread state, never another member's mailbox.
   */
  async function archiveThere(companyId: string, interactionId: string): Promise<void> {
    const flight = `${companyId}|${interactionId}`
    if (inFlight.has(flight)) return
    inFlight.add(flight)
    try { await archiveThereOnce(companyId, interactionId) } finally { inFlight.delete(flight) }
  }

  /**
   * What a close takes out of the mailbox inbox: the incoming messages ACB took in from the owner's own
   * mailbox (never their own Sent mail), oldest first; the newest `ARCHIVE_MESSAGES_MAX` are tried and
   * `left` counts the rest.
   */
  function archivable(handle: CompanyData, interactionId: string, owner: string): { refs: string[]; left: number } {
    const all = handle.inbox.messagesOf(interactionId).filter(m => m.direction === 'in' && m.reporterId === owner && m.sourceRef !== null).map(m => m.sourceRef as string)
    const refs = all.slice(-ARCHIVE_MESSAGES_MAX)
    return { refs, left: all.length - refs.length }
  }

  async function archiveThereOnce(companyId: string, interactionId: string): Promise<void> {
    const handle = handleOf(companyId)
    const row = handle.records.byIds([interactionId])[0]
    if (!row) return
    const mine = ownMailbox(handle, row)
    if (!mine || !CLOSED_STATES.includes(mine.state ?? '')) return
    const work = openWork(handle, interactionId)
    if (work.tasks > 0 || work.replies > 0) return
    const ledger = handle.records.ledger(interactionId)
    const since = lastSeenOf(handle, interactionId)
    // The mailbox had archived it already (the inbox closed or noted it for that): nothing to do
    // there — and no loop. Once per thread state: archived since its newest message, or put back.
    const already = [INBOX_ACTIONS.leftInbox, INBOX_ACTIONS.leftInboxNoted, INBOX_ACTIONS.archivedThere] as string[]
    if (ledger.some(e => already.includes(e.action) && e.at >= since)) return
    const source = await sourceFor(companyId)
    if (!source?.archive) return
    // Only the incoming messages ACB took in, and of those only the ones in the inbox now: a reply that
    // came since the last poll, the member's own Sent mail and what they archived themselves stay as they are.
    const { refs, left } = archivable(handle, interactionId, mine.owner)
    if (refs.length === 0) return
    const r = await source.archive(companyId, mine.owner, refs, false)
    if (r.stop === 'failed') logWarn('inbox', 'archiving in the mailbox stopped partway', { done: r.changed.length, of: refs.length })
    // Nothing changed (not allowed, nothing in the inbox, or the first call failed): nothing to tell.
    if (r.changed.length === 0) return
    const label = source.label ?? DEFAULT_MAILBOX_LABEL
    const partly = r.stop !== null || left > 0
    // Written meanwhile (another follow-up of the same close): one entry, one notice — ours goes back. Taken back while
    // Google answered (her 「済んだ」 undone, a task or 返事のお願い open again): no note on a record that is open — ours goes back.
    const after = lastSeenOf(handle, interactionId)
    const nowRow = handle.records.byIds([interactionId])[0]
    const nowMine = nowRow ? ownMailbox(handle, nowRow) : null
    const nowWork = openWork(handle, interactionId)
    const stillClosed = !!nowMine && CLOSED_STATES.includes(nowMine.state ?? '') && nowWork.tasks === 0 && nowWork.replies === 0
    const written = !stillClosed || handle.records.ledger(interactionId).some(e => e.action === INBOX_ACTIONS.archivedThere && e.at >= after) ? null
      : deps.writer.transition(companyId, {
        recordId: interactionId, action: INBOX_ACTIONS.archivedThere, expectedVersion: fieldsOf(handle, interactionId).version, to: null, actor: INBOX_ACTOR,
        note: partly ? archivedPartlyNote(label) : archivedThereNote(label),
        // Its owner hears it, with ［元に戻す］: the undo of this entry puts back exactly what it changed (afterAct).
        notify: [mine.owner],
      })
    if (written?.ok) {
      handle.inbox.putArchived(interactionId, written.entry.version, r.changed)
      return
    }
    if (written) logFailure('archived there', written)
    // No entry to undo it by: what was taken out goes back (never archived without a notice and an undo).
    const back = await source.archive(companyId, mine.owner, r.changed, true)
    if (back.changed.length < r.changed.length) logWarn('inbox', 'putting back an archive with no entry stopped', { done: back.changed.length, of: r.changed.length })
  }

  /** ［元に戻す］ of 「Gmail でもアーカイブしました」: exactly the messages that entry took out go back in the inbox. */
  async function unarchiveThere(companyId: string, interactionId: string, entryVersion: number): Promise<void> {
    const handle = handleOf(companyId)
    const row = handle.records.byIds([interactionId])[0]
    const mine = row ? ownMailbox(handle, row) : null
    const refs = handle.inbox.archived(interactionId, entryVersion) ?? []
    const source = mine && refs.length > 0 ? await sourceFor(companyId) : null
    if (!mine || !source?.archive) return
    const r = await source.archive(companyId, mine.owner, refs, true)
    if (r.stop === null) return
    logWarn('inbox', 'putting the mail back in the mailbox stopped', { done: r.changed.length, of: refs.length })
    const now = fieldsOf(handle, interactionId)
    logFailure('unarchive failed', deps.writer.transition(companyId, {
      recordId: interactionId, action: INBOX_ACTIONS.unarchiveFailed, expectedVersion: now.version, to: null, actor: INBOX_ACTOR,
      note: unarchiveFailedNote(source.label ?? DEFAULT_MAILBOX_LABEL), quiet: true,
    }))
  }

  /**
   * Which closes archive the mail there (afterAct): on an interaction, its owner's own action (a
   * person — never the AI's judgement, the inbox or the clock) into 対応済み / やることにしなかった;
   * on a task made from a message, reaching 完了 (its message is then checked: closed, every task
   * finished, at least one done). The undo of 「…でもアーカイブしました」 puts it back.
   */
  /**
   * The person's own act: their press, or their own AI at their request (records.md "The AI at the member's request",
   * owner decision 2026-11-26: such a close behaves exactly like the member pressing it, the archive included).
   */
  const personsOwnAct = (entry: { actorId: string; actorKind: string; askedBy?: string | null }) =>
    entry.actorKind === 'human' || (entry.actorKind === 'ai' && typeof entry.askedBy === 'string' && entry.askedBy === entry.actorId)

  function mailboxFollowUp(companyId: string, change: { type: string; entry: { recordId: string; action: string; actorId: string; actorKind: string; fromState: string | null; toState: string | null; reversesVersion?: number | null; askedBy?: string | null } }): void {
    const { type, entry } = change
    const handle = handleOf(companyId)
    if (type === 'interaction') {
      if (entry.action === 'undo') {
        const reversed = handle.records.ledger(entry.recordId).find(e => e.version === entry.reversesVersion)
        if (reversed?.action === INBOX_ACTIONS.archivedThere) track(unarchiveThere(companyId, entry.recordId, reversed.version))
        return
      }
      const row = handle.records.byIds([entry.recordId])[0]
      if (!row || !personsOwnAct(entry) || entry.actorId !== row.personalOwner) return
      if (entry.toState === null || entry.toState === entry.fromState || !CLOSED_STATES.includes(entry.toState)) return
      track(archiveThere(companyId, entry.recordId))
      return
    }
    // A task a person completed — or their own AI at their request (the AI's own completion, the reply check, is not their say).
    if (type === 'task' && entry.toState === 'done' && entry.fromState !== 'done' && entry.action !== 'undo' && personsOwnAct(entry)) {
      for (const l of handle.records.linksFrom([entry.recordId])) {
        if (l.name === 'interaction' && l.targetId) track(archiveThere(companyId, l.targetId))
      }
    }
  }

  return {
    syncLeft, mailboxFollowUp,
    /** The mailbox follow-ups still running (archive / put back): tests wait for them. */
    async whenIdle(): Promise<void> {
      while (running.size > 0) await Promise.all([...running])
    },
  }
}

export type InboxMailbox = ReturnType<typeof createInboxMailbox>
