// The rows of a file a site handed out, held by the app between the file (gone once it was read) and where they go: an AI
// is told a name for them and how many there are, and says where that name goes; it never sees, writes or changes one.
//
// What always holds:
// - Rows are only what was counted and what was asked for (shared/browser-table-count.ts `TakenRows` gives no others), and
//   nobody can change them once they are held.
// - They are handed only to the member, company and consultation they were read for, on the server they were read from. What
//   was begun before a sign-out holds nothing after it, even for the same member (`begin`, before the file is read).
// - In memory for two hours, three to a consultation. Never on the disk, on the server or in a log: they are people's names
//   and amounts. Who shows a card of them keeps the rows it shows (`of` gives them whole), so a card outlives this.
//
// Who asks is what the app knows, never an AI's word. No site and no business word. Removing the feature: this file and
// `take` of browser-table-count.ts.
import { randomBytes } from 'node:crypto'
import type { TakeLimits, TakenRows } from '../../../shared/browser-table-count'

/** What the ways out take at once (a list into a site, rows under a spreadsheet's table): more is not held, never cut short. */
export const HELD_LIMITS: TakeLimits = Object.freeze({ rows: 500, columns: 50, characters: 500_000 })
const KEEP_MS = 2 * 60 * 60_000
const PER_CONSULTATION = 3

type Frozen<T> = { readonly [K in keyof T]: Readonly<T[K]> }
export type HeldRows = Frozen<Omit<TakenRows, 'rows'>> & { readonly rows: ReadonlyArray<readonly string[]> }
/** All an AI is told. `named`: each row has a number of its own, by which a second one is found. */
export interface HeldForAi { rows: string; count: number; named: boolean }

export function createHeldRows(deps: { server: () => string; userId: () => string | null; now?: () => number }) {
  const now = deps.now ?? Date.now
  const held = new Map<string, { whose: string; until: number; rows: HeldRows }>()
  /** Signed out so many times. */
  let generation = 0

  const whoseNow = (companyId: string, conversationId: string | null): string | null => {
    const user = deps.userId()
    return user === null || conversationId === null ? null : JSON.stringify([generation, deps.server(), user, companyId, conversationId])
  }
  const tidy = () => { for (const [ref, h] of held) if (h.until <= now()) held.delete(ref) }

  return {
    /** Whose the rows will be, taken before anything is read; null: nobody's (signed out, or no consultation yet), so none are held. */
    begin(companyId: string, conversationId: string | null): { hold(taken: TakenRows): HeldForAi | null } | null {
      const whose = whoseNow(companyId, conversationId)
      return whose === null ? null : {
        /** Null: the member is gone meanwhile. */
        hold(taken) {
          if (whoseNow(companyId, conversationId) !== whose) return null
          tidy()
          const mine = [...held].filter(([, h]) => h.whose === whose)
          for (const [ref] of mine.slice(0, Math.max(0, mine.length + 1 - PER_CONSULTATION))) held.delete(ref)
          const { keyTrouble: t } = taken
          const rows: HeldRows = Object.freeze({
            columns: Object.freeze([...taken.columns]), rows: Object.freeze(taken.rows.map(r => Object.freeze([...r]))), key: taken.key,
            keyTrouble: t && Object.freeze({ column: t.column, empty: Object.freeze([...t.empty]) as number[], twice: Object.freeze([...t.twice]) as number[] }),
          })
          const ref = `rows_${randomBytes(8).toString('hex')}`
          held.set(ref, { whose, until: now() + KEEP_MS, rows })
          // Not only when somebody looks: they leave the memory.
          setTimeout(tidy, KEEP_MS + 1_000).unref()
          return { rows: ref, count: rows.rows.length, named: rows.key !== null }
        },
      }
    },

    /** The rows by that name, or null: another's, gone, or never there, which nobody is told apart. */
    of(companyId: string, conversationId: string | null, ref: string): HeldRows | null {
      tidy()
      const h = held.get(ref)
      return h && h.whose === whoseNow(companyId, conversationId) ? h.rows : null
    },

    /** Sign-out: nothing of the previous account stays, nor comes from what it had begun. */
    clear(): void { generation++; held.clear() },
  }
}
export type HeldRowsStore = ReturnType<typeof createHeldRows>
