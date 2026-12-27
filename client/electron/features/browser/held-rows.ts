// The rows of a file a site handed out, held by the app between the file (gone once it was read) and where they go: an AI
// is told a name for them and how many there are, and says where that name goes; it never sees, writes or changes one.
//
// What always holds:
// - Rows are all those counted (shared/browser-table-count.ts `TakenRows`), with where and for what they were received: who
//   takes them picks out what was asked for (shared/browser-rows-to-list.ts).
// - They are handed only to the company and consultation they were read for, in the sign-in they were read in
//   (account-scope.ts). What was begun before a sign-out holds nothing after it (`begin`, before the file is read).
// - In memory for two hours, three to a consultation. Never on the disk, on the server or in a log: they are people's names
//   and amounts. Who shows a card of them keeps the rows it shows (`of` gives them whole), so a card outlives this.
//
// Who asks is what the app knows, never an AI's word. No site and no business word. Removing the feature: this file and
// `take` of browser-table-count.ts.
import { randomBytes } from 'node:crypto'
import { HELD_ROWS_RE } from '../../../shared/browser-browse'
import type { ReceivedRows } from '../../../shared/browser-rows-to-list'
import type { TakeLimits } from '../../../shared/browser-table-count'
import { pinAccount, stillCurrent, type AccountPin, type AccountSource } from '../../account-scope'

/** What the ways out take at once (a list into a site, rows under a spreadsheet's table): more is not held, never cut short. */
export const HELD_LIMITS: TakeLimits = Object.freeze({ rows: 500, columns: 50, characters: 500_000 })
const KEEP_MS = 2 * 60 * 60_000
const PER_CONSULTATION = 3

/** All an AI is told. */
export interface HeldForAi { rows: string; count: number }

/** `generation` is asked for: without it a sign-out and the same member's next sign-in are not told apart. */
export function createHeldRows(account: AccountSource & Required<Pick<AccountSource, 'userId' | 'generation'>>, now: () => number = Date.now) {
  const held = new Map<string, { pin: AccountPin; where: string; until: number; rows: ReceivedRows }>()
  const talk = (companyId: string, conversationId: string) => JSON.stringify([companyId, conversationId])
  const tidy = () => { for (const [ref, h] of held) if (h.until <= now() || !stillCurrent(account, h.pin)) held.delete(ref) }

  return {
    /** Whose the rows will be, taken before anything is read; null: nobody's (signed out, or no consultation yet), so none are held. */
    begin(companyId: string, conversationId: string | null): { hold(taken: ReceivedRows): HeldForAi | null } | null {
      const pin = pinAccount(account)
      if (pin.userId === null || conversationId === null) return null
      const where = talk(companyId, conversationId)
      return {
        /** Null: the member is gone meanwhile. */
        hold(rows) {
          if (!stillCurrent(account, pin)) return null
          tidy()
          const mine = [...held].filter(([, h]) => h.where === where)
          for (const [ref] of mine.slice(0, Math.max(0, mine.length + 1 - PER_CONSULTATION))) held.delete(ref)
          const ref = `rows_${randomBytes(8).toString('hex')}_${rows.rows.length}`
          held.set(ref, { pin, where, until: now() + KEEP_MS, rows })
          // Not only when somebody looks: they leave the memory.
          setTimeout(tidy, KEEP_MS + 1_000).unref()
          return { rows: ref, count: rows.rows.length }
        },
      }
    },

    /** The rows by that name, or null: another's, gone, or never there, which nobody is told apart. */
    of(companyId: string, conversationId: string | null, ref: string): ReceivedRows | null {
      tidy()
      const h = HELD_ROWS_RE.test(ref) ? held.get(ref) : undefined
      return h && conversationId !== null && h.where === talk(companyId, conversationId) ? h.rows : null
    },

    /** At a sign-out they leave the memory at once; that nobody gets them after it does not hang on this. */
    clear(): void { held.clear() },
  }
}
export type HeldRowsStore = ReturnType<typeof createHeldRows>
