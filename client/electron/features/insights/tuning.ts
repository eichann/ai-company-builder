// 気づき's tuning on this PC (owner decision 2026-12-15; notifications.md "気づき in the app" "The member's tuning"): each
// member tunes 気づき in their own app — the kinds on or off, each kind's threshold, new ones a day, Mac notifications a
// day — per account × company, kept in config.json under `insightTuning[<userId>][<companyId>]` as only what differs
// from the defaults. The server never stores it: the watch sends it with each read and review (watch.ts `tuningOf`).
// Every value goes through the one rule `readInsightTuning` (shared/core/insights.ts) before it is kept, so what is kept
// is always something the server takes; a change it refuses is not kept and nothing is sent. Nobody signed in: nothing
// read or written.
import { defaultInsightTuning, insightTuningInput, readInsightTuning, type InsightTuning, type InsightTuningInput } from '../../../../shared/core/insights'
import type { ConfigStore } from '../../services/config-store'

const COMPANY = /^[A-Za-z0-9_-]{1,100}$/

export interface InsightTuningDeps {
  config: ConfigStore
  /** The signed-in member (services/session.ts); null = nobody. */
  userId: () => string | null
}

export interface InsightTuningStore {
  /** The member's tuning for this company (the defaults when none was chosen); null when nobody is signed in. */
  get(companyId: unknown): InsightTuning | null
  /** Keep a whole tuning from the screen; null (nothing kept) when the one rule refuses it or nobody is signed in. */
  set(companyId: unknown, tuning: unknown): InsightTuning | null
  /** What a read sends: only what differs from the defaults; null = nothing to send (also nobody signed in). */
  input(companyId: string): InsightTuningInput | null
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const own = (o: Record<string, unknown>, k: string) => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)

export function createInsightTuning(deps: InsightTuningDeps): InsightTuningStore {
  /** What is kept for this member and company, read through the one rule (anything it refuses reads as the defaults). */
  const stored = (userId: string, companyId: string): InsightTuning => {
    const all = deps.config.load().insightTuning
    const mine = isObject(all) ? own(all, userId) : undefined
    const kept = isObject(mine) ? own(mine, companyId) : undefined
    return readInsightTuning(kept) ?? defaultInsightTuning()
  }

  return {
    get(companyId) {
      const userId = deps.userId()
      return userId && typeof companyId === 'string' && COMPANY.test(companyId) ? stored(userId, companyId) : null
    },
    set(companyId, tuning) {
      const userId = deps.userId()
      if (!userId || typeof companyId !== 'string' || !COMPANY.test(companyId)) return null
      // The screen sends the whole tuning (a whole `InsightTuning` is also the wire's form): kept only as the server
      // would take it.
      const read = isObject(tuning) ? readInsightTuning(tuning) : null
      if (!read) return null
      const config = deps.config.load()
      const all = isObject(config.insightTuning) ? config.insightTuning : {}
      const mine = isObject(own(all, userId)) ? own(all, userId) as Record<string, unknown> : {}
      const kept = insightTuningInput(read)
      const next: Record<string, unknown> = { ...mine }
      if (kept) next[companyId] = kept
      else delete next[companyId]
      // A new object: the store's cached one stays as it was if the write fails.
      deps.config.save({ ...config, insightTuning: { ...all, [userId]: next } })
      return read
    },
    input(companyId) {
      const userId = deps.userId()
      return userId ? insightTuningInput(stored(userId, companyId)) : null
    },
  }
}
