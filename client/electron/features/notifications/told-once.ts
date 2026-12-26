// One notification for one thing: a set ready to press (inbox/decide-watch.ts) and an item new in あなたの番 (watcher.ts) may
// be the same request, found by two reads. Whichever tells of it first is the only one, and nothing goes untold: a side is
// refused only for what the other side told moments ago, once — a request that comes back later is news again.

/** Two looks of the watcher (5 minutes each): the time the two reads may be apart. */
export const SAME_NEWS_MS = 10 * 60_000

export type ToldBy = 'set' | 'turn'

export function createToldOnce(now: () => number = Date.now) {
  const told = new Map<string, { by: ToldBy; at: number }>()
  return {
    /** Whether `by` may tell of these records of the company now; false: the other side told of one of them already. */
    claim(by: ToldBy, companyId: string, recordIds: readonly string[]): boolean {
      const at = now()
      for (const [k, v] of told) if (at - v.at > SAME_NEWS_MS) told.delete(k)
      const keys = recordIds.map(id => `${companyId}/${id}`)
      const others = keys.filter(k => told.has(k) && told.get(k)!.by !== by)
      for (const k of others) told.delete(k)
      if (others.length > 0) return false
      for (const k of keys) told.set(k, { by, at })
      return true
    },
    /** Whether `by` told of this record moments ago: said once, as a refused claim. */
    spoken(by: ToldBy, companyId: string, recordId: string): boolean {
      const k = `${companyId}/${recordId}`
      const v = told.get(k)
      if (!v || v.by !== by || now() - v.at > SAME_NEWS_MS) return false
      told.delete(k)
      return true
    },
    /** Sign-out: another account's news is its own. */
    forget(): void { told.clear() },
  }
}

export type ToldOnce = ReturnType<typeof createToldOnce>
