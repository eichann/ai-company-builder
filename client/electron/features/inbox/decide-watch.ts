// 「決めること」 of the new 受け箱 (notifications.md "The new 受け箱"), read in main with the session through the shared
// `DecideReads`. No clock of its own: it is read on the title bar's watcher's own moments (`look`: the 5-minute check, a
// push signal, the member's own write) — and only for the company whose switch the renderer turned on (`watch`). What
// the screen gets is `DecideState` (`client/shared/decide-inbox.ts`): never a session, never another company's answer.
//
// - Another company, the switch off, sign-out (`stop`): everything read before is forgotten, and an answer to a read asked
//   before it is dropped (the era). A read whose session changed meanwhile comes back `discarded` and is dropped too.
// - Reads of one company run one after another (`again`): a look asked while one runs runs once more after it.
// - The answer's meaning (an older server, a refusal, a failure) is `nextDecideState`'s.

import { DECIDE_NONE, nextDecideState, setsToPress, type DecideState } from '../../../shared/decide-inbox'
import { DESKTOP_NOTICES_PER_CHECK } from '../../../shared/notifications-app'
import type { DecideReads } from '../../services/decide-reads'

export interface DecideWatchDeps {
  reads: DecideReads
  /** The company's state changed: main tells the window (`inbox:decideChanged`). */
  onChanged: (companyId: string) => void
  /**
   * A set became ready to press since the watch began, with the record it was prepared on and its items: each set once, at most
   * `DESKTOP_NOTICES_PER_CHECK` an answer (the PC opened in the morning: the others wait in 受け箱). What the first
   * answer already holds is not news (as the title bar's turn).
   */
  onSetReady?: (companyId: string, recordId: string, itemIds: string[]) => void
  /** This PC's clock (tests): the time a read answered, said as 「最後に確かめた時刻」. */
  now?: () => Date
}

const COMPANY = /^[A-Za-z0-9_-]{1,100}$/

export function createDecideWatch(deps: DecideWatchDeps) {
  const now = deps.now ?? (() => new Date())
  let watching: string | null = null
  /** 頼まれごと asked too (`?include=handed`). */
  let handed = false
  let era = 0
  const known = new Map<string, DecideState>()
  /** The sets seen in this watch (null: no answer yet). */
  let seenSets: Set<string> | null = null
  const running = new Map<string, { again: boolean; done: Promise<void> }>()

  function publish(companyId: string, next: DecideState) {
    const before = known.get(companyId) ?? DECIDE_NONE
    known.set(companyId, next)
    if (JSON.stringify(before) !== JSON.stringify(next)) deps.onChanged(companyId)
    if (next.status !== 'ready') return
    const first = seenSets === null
    seenSets ??= new Set()
    let told = 0
    for (const [key, { recordId, itemIds }] of setsToPress(next)) {
      if (seenSets.has(key)) continue
      seenSets.add(key)
      if (!first && told++ < DESKTOP_NOTICES_PER_CHECK) deps.onSetReady?.(companyId, recordId, itemIds)
    }
  }

  async function loop(companyId: string, state: { again: boolean }): Promise<void> {
    try {
      do {
        state.again = false
        const asked = era
        const shared = await deps.reads.decide(companyId, handed)
        // Another company, the switch off or a sign-out since it was asked: this answer is nobody's now.
        if (asked !== era || watching !== companyId || shared.discarded) continue
        publish(companyId, nextDecideState(known.get(companyId) ?? DECIDE_NONE, shared.value, now().toISOString()))
      } while (state.again && watching === companyId)
    } finally {
      running.delete(companyId)
    }
  }

  /** Read the watched company again (one of the watcher's moments); any other company: nothing. */
  function look(companyId: string): Promise<void> {
    if (companyId !== watching) return Promise.resolve()
    const run = running.get(companyId)
    if (run) { run.again = true; return run.done }
    const state = { again: false, done: Promise.resolve() }
    state.done = loop(companyId, state)
    running.set(companyId, state)
    return state.done
  }

  return {
    /**
     * The company whose switch is on in the window (null: off), and whether 頼まれごと are asked too. Another company, or
     * the other question, forgets what was read (an answer to the other question never shows).
     */
    watch(companyId: string | null, withHanded = false): Promise<void> {
      if (companyId !== null && !COMPANY.test(companyId)) return Promise.resolve()
      if (companyId === watching && withHanded === handed) return look(companyId ?? '')
      watching = companyId
      handed = withHanded
      era++
      known.clear()
      seenSets = null
      if (companyId === null) return Promise.resolve()
      return look(companyId)
    },
    look,
    /** What the screen shows for this company (another company than the watched one: nothing read). */
    state(companyId: string): DecideState {
      return companyId === watching ? known.get(companyId) ?? DECIDE_NONE : DECIDE_NONE
    },
    /** Sign-out / quit: forget everything; answers on their way are dropped. */
    stop(): void {
      watching = null
      era++
      known.clear()
      seenSets = null
    },
  }
}

export type DecideWatch = ReturnType<typeof createDecideWatch>
