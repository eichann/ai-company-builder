// The values read off sites, held for the consultation that read them until it uses them (shared/browser-carried.ts): main's
// memory only, by member × company × consultation, for two hours. Numbers start at the app's start in milliseconds (far more than are ever read) and go up for every
// consultation alike, so one still written in an old chat never names another value, a restart or a sign-out included; without a consultation nothing is held or found.
import { CARRIED_WORDS, carriedText, carriedWordsForAi, withCarriedValues, type CarriedValue } from '../../../shared/browser-carried'
import type { Pointed } from '../../../shared/browser-point'
import type { BrowserWorkDeps, BrowserWorkInput } from './work'

export const CARRIED_LIMITS = Object.freeze({ ms: 2 * 60 * 60_000, perConversation: 200, conversations: 100 })

export interface CarriedScope { userId: string; companyId: string; conversationId: string | null }

export function createCarriedValues(now: () => number = Date.now, first = now()) {
  const held = new Map<string, CarriedValue[]>()
  let next = first
  const key = (s: CarriedScope) => (s.conversationId ? JSON.stringify([s.userId, s.companyId, s.conversationId]) : null)
  return {
    /** Keeps what was read under `labels`; answers the ones that can be carried, each with its number. */
    keep(scope: CarriedScope, site: string, labels: readonly string[], read: readonly Pointed[]): CarriedValue[] {
      const k = key(scope)
      if (k === null) return []
      const at = new Date(now()).toISOString()
      const added = read.flatMap((r, i): CarriedValue[] => {
        const v = carriedText(r.value)
        return v && r.line !== null ? [{ number: next++, label: labels[i], ...v, from: { site, at, line: r.line } }] : []
      })
      const mine = [...(held.get(k) ?? []), ...added].slice(-CARRIED_LIMITS.perConversation)
      held.delete(k)
      held.set(k, mine)
      while (held.size > CARRIED_LIMITS.conversations) held.delete(held.keys().next().value as string)
      return added
    },
    find(scope: CarriedScope, n: number): CarriedValue | null {
      const k = key(scope)
      const v = k === null ? undefined : held.get(k)?.find(x => x.number === n)
      return v && now() - Date.parse(v.from.at) <= CARRIED_LIMITS.ms ? v : null
    },
    /** Sign-out: nothing of the previous account stays. */
    clear: () => held.clear(),
  }
}
export type CarriedValues = ReturnType<typeof createCarriedValues>

/** The write task with its references to read values replaced before anything of it starts. */
export const workWithCarried = (work: (input: BrowserWorkInput) => Promise<{ words: string }>, carried: CarriedValues, userId: () => string | null) =>
  async (input: BrowserWorkInput): Promise<{ words: string }> => {
    const scope = { userId: userId() ?? '', companyId: input.companyId, conversationId: input.conversationId }
    const r = withCarriedValues(input, n => carried.find(scope, n))
    return 'refused' in r ? { words: r.refused } : work({ ...input, values: r.values })
  }

/** The numbers a site answered to a write, kept like any value read there; their source is the app's word, never the answer's text. */
export const receiptsCarried = (carried: CarriedValues): NonNullable<BrowserWorkDeps['carryReceipts']> => (scope, site, receipts) =>
  carriedWordsForAi(carried.keep(scope, site, receipts.map(r => r.label), receipts.map(r => ({ value: { kind: 'code', value: r.value }, line: CARRIED_WORDS.answered }))))
