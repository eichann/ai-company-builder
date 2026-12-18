// A press on 「連絡」1枚 and its ［取り消す］ (inbox.md "One contact"): one request, then the card reads the contact again —
// answered, refused or not reached alike. Bound to the company era it started in (shared/lib/companyEra.ts): an answer that
// comes back after a company change or a sign-out says nothing and reads nothing (the request itself was the last
// company's and stays so). Pure TypeScript: the card hands in its ports and what it shows.
import { STILL_ARCHIVED_TEXT, type ContactFinishAnswer, type ContactFinishRequest, type ContactReplyEnd, type ContactUndoAnswer, type ContactUndoRequest } from '../../../shared/contact-card'
import type { TaskWriteResult } from '../../../shared/tasks'
import { ACTED_WORDS, finishedWords, refusalWords, undoneWords, undoRequestOf, type ContactOwnAction } from './contactModel'
import { SCREEN_ERA, type EraPort } from './contactStore'

/** A finish to send again exactly as it was: its answer was lost, and it may have been written. */
export interface ContactResend { request: ContactFinishRequest; end: ContactReplyEnd; hadDrafts: boolean }

/**
 * What the card says after a press: the words, whether it was refused, what ［取り消す］ would send, and — when the press
 * did not reach the server, or its answer was lost — the same press to send again (the server answers `already` for a
 * part it wrote then, with the entry to take back).
 */
export interface ContactSaid {
  text: string; refused: boolean; undo: ContactUndoRequest | null; resend?: ContactResend
  /** After the card's own ［済んだ］ / ［やることにしない］: the entry ［取り消す］ undoes (the record page's undo). */
  undoEntry?: number
}

interface PressDeps {
  era?: EraPort
  /** Shown on the card (only while the era holds). */
  say: (said: ContactSaid) => void
  /** The contact read again (only while the era holds). */
  reread: () => void
}

export async function pressFinish(send: (request: ContactFinishRequest) => Promise<ContactFinishAnswer>, press: ContactResend, deps: PressDeps): Promise<void> {
  const era = deps.era ?? SCREEN_ERA
  const started = era.now()
  const r = await send(press.request)
  if (!era.holds(started)) return
  deps.say(r.success
    ? { text: finishedWords(press.end, r.result, press.hadDrafts), refused: false, undo: undoRequestOf(r.result) }
    : { text: refusalWords(r, 'finish'), refused: true, undo: null, ...(r.offline ? { resend: press } : {}) })
  deps.reread()
}

/**
 * `stillArchived`: after the contact's own part came back, whether its mail stays archived in Gmail (the server's
 * ledger: ACB's archive note after the finish) — then the words say so (owner decision 2026-11-29: Gmail is not put back).
 */
export async function pressUndo(send: (request: ContactUndoRequest) => Promise<ContactUndoAnswer>, request: ContactUndoRequest,
  deps: PressDeps & { stillArchived?: (afterVersion: number) => Promise<boolean> }): Promise<void> {
  const era = deps.era ?? SCREEN_ERA
  const started = era.now()
  const r = await send(request)
  if (!era.holds(started)) return
  const after = r.success && r.result.interaction && request.interaction ? request.interaction.version : null
  if (after !== null && deps.stillArchived && await deps.stillArchived(after)) {
    if (!era.holds(started)) return
    deps.say({ text: `${undoneWords((r as Extract<ContactUndoAnswer, { success: true }>).result)}。${STILL_ARCHIVED_TEXT}`, refused: false, undo: null })
    deps.reread()
    return
  }
  // A refused undo keeps nothing to undo (the card reads again and offers what is true now); one that did not reach the
  // server keeps ［取り消す］ to press again (the server answers `already` for a part taken back meanwhile).
  deps.say(r.success ? { text: undoneWords(r.result), refused: false, undo: null } : { text: refusalWords(r, 'undo'), refused: true, undo: r.offline ? request : null })
  deps.reread()
}

/**
 * The card's own ［済んだ］ / ［やることにしない］ on a 確認待ち 来た連絡 (no 返事のお願い of the member's): the record page's
 * action (`tasks:act` at the version the card read: a change made meanwhile refuses it, in the server's words), then the
 * card reads again. ［取り消す］ undoes that one entry (`entryVersion`, else the version after the one read — the record
 * page's rule).
 */
export async function pressAct(send: () => Promise<TaskWriteResult>, action: ContactOwnAction, expectedVersion: number, deps: PressDeps): Promise<void> {
  const era = deps.era ?? SCREEN_ERA
  const started = era.now()
  const r = await send().catch(() => null)
  if (!era.holds(started)) return
  deps.say(r?.success
    ? { text: ACTED_WORDS[action], refused: false, undo: null, undoEntry: r.entryVersion ?? expectedVersion + 1 }
    : { text: r?.error ?? 'アプリの中でうまくつながりませんでした。読み直した表示で確かめてください', refused: true, undo: null })
  deps.reread()
}

/**
 * ［取り消す］ of that action: the one entry `entry`, at its own version (a change made after it refuses, in the server's
 * words). Not reached (offline, no answer): nothing was taken back, so ［取り消す］ of the same entry stays (Codex review).
 */
export async function pressActUndo(send: () => Promise<TaskWriteResult>, entry: number, deps: PressDeps): Promise<void> {
  const era = deps.era ?? SCREEN_ERA
  const started = era.now()
  const r = await send().catch(() => null)
  if (!era.holds(started)) return
  if (r?.success) deps.say({ text: '取り消しました', refused: false, undo: null })
  else if (!r || r.offline) deps.say({ text: `${r?.error ?? 'アプリの中でうまくつながりませんでした'}（届いたかどうかは、読み直した表示で確かめてください）`, refused: true, undo: null, undoEntry: entry })
  else deps.say({ text: r.error, refused: true, undo: null })
  deps.reread()
}
