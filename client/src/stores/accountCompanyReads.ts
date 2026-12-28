// What the window holds once per account × company and reads from the server (「画面に出す物」, 所属): the one way such a
// copy is kept, so its rules hold for each the same way (review of #1185–#1194: two stores had each its own copy).
//   - Reading is never done while drawing: `get` only looks; `ensure` (from a subscription) starts the first read.
//   - Nothing outlives the account: a sign-out or another account forgets everything (`forget`, made by
//     `windowAccountCompanyReads` from authStore), and an answer to a read asked before that is dropped.
//   - A held answer is not for ever: `reload` reads it again (the window back to the front), keeping what is held until
//     the new answer comes; an answer to a read begun before a later read or change is older than it, and dropped.
//   - Reads asked together are one: asked again while one is under way, one more read follows it (never a read per ask,
//     and never one dropped for the next: answers slower than the asks still land), and no read runs while a change of
//     the member's own is on its way.
import { useAuthStore } from './authStore'

const SEP = '\u0000'
const keyOf = (accountId: string, companyId: string) => `${accountId}${SEP}${companyId}`
const companyOf = (key: string) => key.slice(key.indexOf(SEP) + 1)

export interface AccountCompanyReadsInput<R, T> {
  /** One read of the server's answer for this company (with the signed-in session, in main). */
  read: (companyId: string) => Promise<R>
  /** The held value from an answer (`before`: what was held, if anything). */
  apply: (before: T | undefined, answer: R) => T
  /** A read that threw: as this answer. */
  failed: R
}

export function createAccountCompanyReads<R, T>({ read, apply, failed }: AccountCompanyReadsInput<R, T>) {
  let held = new Map<string, T>()
  /** Bumped by `forget`: an answer to anything asked before it is dropped. */
  let era = 0
  /** Per key, bumped by every read started and every change begun: only the answer of the latest one is kept. */
  const latest = new Map<string, number>()
  /** The read under way per key, by the number it started at. */
  const reading = new Map<string, number>()
  /** Keys asked to be read again while a read was under way: one more read when it ends. */
  const again = new Set<string>()
  /** Changes on their way per key: no read starts meanwhile (it could answer before the change is made). */
  const changing = new Map<string, number>()
  const listeners = new Set<() => void>()
  const tell = () => { for (const l of listeners) l() }
  const bump = (key: string) => { const n = (latest.get(key) ?? 0) + 1; latest.set(key, n); return n }

  function load(key: string, queue: boolean) {
    if ((changing.get(key) ?? 0) > 0) return
    if (reading.has(key)) { if (queue) again.add(key); return }
    const asked = era
    const mine = bump(key)
    reading.set(key, mine)
    let asking: Promise<R>
    try { asking = Promise.resolve(read(companyOf(key))) } catch { asking = Promise.resolve(failed) }
    void asking.catch(() => failed).then(answer => {
      if (asked !== era || latest.get(key) !== mine) return
      reading.delete(key)
      held.set(key, apply(held.get(key), answer))
      tell()
      if (again.delete(key)) load(key, false)
    })
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /** What is held for this account and company (nothing yet: undefined). Only looks: safe while drawing. */
    get(accountId: string, companyId: string): T | undefined {
      return held.get(keyOf(accountId, companyId))
    },
    /** The first read, when nothing is held and none is under way (call it outside drawing: a subscription, an effect). */
    ensure(accountId: string, companyId: string) {
      const key = keyOf(accountId, companyId)
      if (!held.has(key)) load(key, false)
    },
    /**
     * Read again what is held — all of it, one company's (`companyId`), one account's there too (`accountId`), or what
     * `only` picks (a failure); `queue`: a read under way is followed by one more (something may have changed since it
     * began), else it is the answer.
     */
    reload(options: { only?: (value: T) => boolean; queue?: boolean; accountId?: string; companyId?: string } = {}) {
      for (const [key, value] of held) {
        if (options.companyId !== undefined && companyOf(key) !== options.companyId) continue
        if (options.accountId !== undefined && key !== keyOf(options.accountId, companyOf(key))) continue
        if (!options.only || options.only(value)) load(key, options.queue === true)
      }
    },
    /** Puts a value now (a change on its way: what the screen shows meanwhile). */
    put(accountId: string, companyId: string, value: T) {
      held.set(keyOf(accountId, companyId), value)
      tell()
    },
    /**
     * A change of the member's own begins: a read under way is older than it. `finish(answer)` keeps the change's answer
     * unless something later began (another change) or the account went meanwhile; it always ends the change.
     */
    begin(accountId: string, companyId: string) {
      const key = keyOf(accountId, companyId)
      const asked = era
      const mine = bump(key)
      reading.delete(key)
      again.delete(key)
      changing.set(key, (changing.get(key) ?? 0) + 1)
      return (answer: (before: T | undefined) => T) => {
        if (asked !== era) return
        changing.set(key, (changing.get(key) ?? 1) - 1)
        if (latest.get(key) !== mine) return
        held.set(key, answer(held.get(key)))
        tell()
      }
    },
    /** Signed out, or another account: nothing of what was read stays. */
    forget() {
      era++
      held = new Map()
      latest.clear()
      reading.clear()
      again.clear()
      changing.clear()
      tell()
    },
  }
}

export type AccountCompanyReads<R, T> = ReturnType<typeof createAccountCompanyReads<R, T>>

/**
 * The window's copy: forgets everything when the signed-in account changes or signs out, and reads everything held again
 * when the window comes back to the front (what the admin or another window changed meanwhile shows then).
 */
export function windowAccountCompanyReads<R, T>(input: AccountCompanyReadsInput<R, T>): AccountCompanyReads<R, T> {
  const reads = createAccountCompanyReads(input)
  useAuthStore.subscribe((now, before) => { if (now.user?.id !== before.user?.id) reads.forget() })
  if (typeof window !== 'undefined') window.addEventListener('focus', () => reads.reload({ queue: true }))
  return reads
}
