// The declined works of 「仕事の説明」 on this PC (client/shared/work-story-offer.ts):
//   <dir>/<userId>/<companyId>/note.json  (folder 0700 where the shell permits it, file 0600)
// Per account and company: another account signed in on this PC reads another folder; nobody signed in reads and writes
// nothing. Never sent to the ACB server, never logged (only fixed words); the offer tool hands its short names and days to this turn's AI. The note is small and non-critical on purpose: when it
// cannot be read as exactly this version's shape, nothing is offered and nothing is written over it.
//
// Safe enough for what it holds:
// - every save is atomic (a fsynced temporary file renamed over the old one);
// - reads and writes are synchronous read-modify-writes in the one main process, so two windows never lose each other's
//   change;
// - every write goes through a handle made for one person × company when the work starts: before each read and write it
//   checks the sign-in is still the one it was made under (same account, same session), else it refuses.
import fs from 'node:fs'
import path from 'node:path'
import { atomicWrite } from '../../chat-history-store'
import {
  emptyWorkStoryOfferNote, isWorkStoryOfferDay, readWorkStoryOfferNote, WORK_STORY_OFFER_DECLINED_MAX, workStoryOfferName,
  type WorkStoryOfferNote,
} from '../../../shared/work-story-offer'
import { safeLog, type SafeLog } from '../../app-log'

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,200}$/

export interface WorkStoryOfferStoreDeps {
  /** The folder holding every account's notes (<userData>/work-story-offers). */
  dir: () => string
  /** The signed-in member; null = nobody: nothing read or written. */
  userId: () => string | null
  /** The current sign-in (a new array on each sign-in); a handle refuses once it changed. */
  session: () => unknown
  log?: Pick<SafeLog, 'warn'>
}

export interface WorkStoryOfferMemberStore {
  userId: string
  companyId: string
  /** The note as it is now, or null when unreadable, malformed, newer, or the sign-in changed. */
  read(): WorkStoryOfferNote | null
  /** The member said no to this work: its short name and day only, newest first. False: not written. */
  decline(rawName: string, day: string): boolean
}

export interface WorkStoryOfferStore {
  forSignedIn(companyId: string): WorkStoryOfferMemberStore | null
}

interface Place {
  folder: string
  file: string
  companyId: string
  userId: string
  session: unknown
}

function readFileNote(file: string): WorkStoryOfferNote | null {
  let text: string
  try { text = fs.readFileSync(file, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyWorkStoryOfferNote()
    return null
  }
  try { return readWorkStoryOfferNote(JSON.parse(text)) } catch { return null }
}

export function createWorkStoryOfferStore(deps: WorkStoryOfferStoreDeps): WorkStoryOfferStore {
  const log = deps.log ?? safeLog
  const sessionNow = () => deps.session()

  function placeOf(companyId: string): Place | null {
    const userId = deps.userId()
    if (!userId || !SAFE_ID_RE.test(userId) || !SAFE_ID_RE.test(companyId)) return null
    const folder = path.join(deps.dir(), userId, companyId)
    return { folder, file: path.join(folder, 'note.json'), companyId, userId, session: sessionNow() }
  }

  const stillSignedIn = (at: Place) => deps.userId() === at.userId && sessionNow() === at.session

  function readAt(at: Place): WorkStoryOfferNote | null {
    if (!stillSignedIn(at)) return null
    return readFileNote(at.file)
  }

  return {
    forSignedIn(companyId) {
      const at = placeOf(companyId)
      if (!at) return null
      return {
        userId: at.userId,
        companyId: at.companyId,
        read: () => readAt(at),
        decline(rawName, day) {
          const name = workStoryOfferName(rawName)
          if (!name || !isWorkStoryOfferDay(day) || !stillSignedIn(at)) return false
          const current = readAt(at)
          if (!current) return false
          const next: WorkStoryOfferNote = {
            version: current.version,
            declined: [{ name, day }, ...current.declined.filter(entry => entry.name !== name)].slice(0, WORK_STORY_OFFER_DECLINED_MAX),
          }
          try {
            fs.mkdirSync(at.folder, { recursive: true, mode: 0o700 })
            atomicWrite(at.file, `${JSON.stringify(next, null, 2)}\n`)
            return true
          } catch {
            log.warn('[work-story-offer] the note could not be written')
            return false
          }
        },
      }
    },
  }
}
