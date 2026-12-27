// Before a list's first row goes in, and once more after its rows went: the read-only operator opens what is at the site already, and the closed, tool-less AI
// says which rows of the table are among it (shared/browser-already-there.ts). It is an ordinary read run (browse.ts), with the
// app's copy of every page in place of a card. Whatever fails here costs the look only: the list says it could not see.
import { ALREADY_THERE_LIMITS, alreadyThereMaterial, alreadyThereTask, readAlreadyThere, seenPages, type LookedThere } from '../../../shared/browser-already-there'
import type { ListTable } from '../../../shared/browser-list'
import type { BrowserBrowseWiring, BrowseLook } from './browse'

/** One reading of up to fifty rows beside three pages took 5 to 24 seconds (tried). */
const STEP_MS = 60_000

/** `after`: the rows went, and are looked for as they were sent. `account`: the look counts only while the site has this account, by the Skill's marker. */
export interface AlreadyThereAsk {
  companyId: string; conversationId: string | null; site: string; task: string; table: ListTable; signal: AbortSignal
  after?: true; account?: { marker: string; same(mark: string): boolean }
}

export function wireAlreadyThere(browse: BrowserBrowseWiring['browse']) {
  return async (input: AlreadyThereAsk): Promise<LookedThere | null> => {
    const seen = seenPages()
    let found: LookedThere | null = null
    const look: BrowseLook = {
      page: (p, opened) => seen.add(p.text, p.truncated || (p.framesUnread ?? 0) > 0, opened),
      async then({ step, account, whole, timeLeft }) {
        const pages = seen.all()
        if (pages.pages === 0 || timeLeft() <= 0) return
        if (input.account) {
          const mark = await account(input.account.marker)
          if (mark === null || !input.account.same(mark)) return
        }
        const got = await step({ prompt: 'already-there', material: alreadyThereMaterial(input.task, input.table, pages), timeoutMs: Math.min(STEP_MS, timeLeft()) })
        const read = got.ok ? readAlreadyThere(got.text, input.table.rows.length, pages, whole) : null
        // It gave up on the way (not found, blocked, out of steps): what it did find is there, but finding none says nothing.
        if (read && (whole || Object.keys(read.seen.there).length > 0)) found = read
      },
    }
    // Never waited for longer than this: the member is in front of the card.
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(ALREADY_THERE_LIMITS.ms)])
    await browse({ companyId: input.companyId, conversationId: input.conversationId, site: input.site, task: alreadyThereTask(input.task, input.after), items: [], signal, look }).catch(() => {})
    return signal.aborted ? null : found
  }
}
