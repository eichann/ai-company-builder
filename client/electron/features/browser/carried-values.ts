// The values read off sites, held for the consultation that read them until it uses them (shared/browser-carried.ts): main's
// memory only, by member × company × consultation, for two hours — then deleted, not only refused. Numbers start at the app's start in milliseconds (far more than are ever read) and go up for every
// consultation alike, so one still written in an old chat never names another value, a restart or a sign-out included; without a consultation nothing is held or found.
import { carriedText, withCarriedValues, type CarriedValue } from '../../../shared/browser-carried'
import type { WorkAnswered } from '../../../shared/browser-frame-writes'
import type { Pointed } from '../../../shared/browser-point'
import type { BrowserWorkInput } from './work'
import { BROWSER_ONE_TIME_CODE_WORDS } from '../../../shared/browser-browse-script'
import { isOwnWordsFragment } from '../../../shared/own-words'
import { isSecretFieldName } from '../../../../shared/core/browser-recording'
import { secretIn } from '../../../../shared/core/secret-patterns'

export const CARRIED_LIMITS = Object.freeze({ ms: 2 * 60 * 60_000, perConversation: 200, conversations: 100 })
/** How often what is over is looked for: by the clock, so a PC that slept through it deletes on waking. */
const SWEEP_MS = 60_000

/** Named a secret by its heading or its line, or shaped like a key: never carried, to a record or to a site. */
const isSecret = (label: string, line: string, text: string) =>
  [label, line].some(w => isSecretFieldName(w) || BROWSER_ONE_TIME_CODE_WORDS.test(w)) || secretIn(text) !== null
/** One value written in two ways (width, spaces, a number's commas) reads as one. */
const sameText = (text: string) => text.normalize('NFKC').replace(/[\s,]+/g, '')

export interface CarriedScope { userId: string; companyId: string; conversationId: string | null }

export interface CarriedClock {
  now?: () => number
  /** The first number given (tests); absent: the clock's. */
  first?: number
  /** Calls `fn` again and again; answers how to stop it. */
  every?: (fn: () => void, ms: number) => () => void
}

export function createCarriedValues({ now = Date.now, first = now(), every = (fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); return () => clearInterval(t) } }: CarriedClock = {}) {
  const held = new Map<string, CarriedValue[]>()
  const gone = new Set<{ at: number; fn: () => void }>()
  let stop: (() => void) | null = null
  const over = (at: number) => now() - at > CARRIED_LIMITS.ms
  const sweep = () => {
    for (const [k, values] of held) {
      const left = values.filter(v => !over(Date.parse(v.from.at)))
      if (left.length > 0) held.set(k, left)
      else held.delete(k)
    }
    for (const g of gone) if (over(g.at)) { gone.delete(g); g.fn() }
    if (held.size === 0 && gone.size === 0) { stop?.(); stop = null }
  }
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
        return v && r.line !== null && !isSecret(labels[i], r.line, v.text) ? [{ number: next++, label: labels[i], ...v, from: { site, at, line: r.line } }] : []
      })
      const mine = [...(held.get(k) ?? []), ...added].slice(-CARRIED_LIMITS.perConversation)
      held.delete(k)
      held.set(k, mine)
      while (held.size > CARRIED_LIMITS.conversations) held.delete(held.keys().next().value as string)
      if (held.size > 0) stop ??= every(sweep, SWEEP_MS)
      return added
    },
    /** `fn` runs when what is kept now is deleted for its age: how another copy of it (the read card) goes at the same time. */
    whenGone(fn: () => void): void {
      gone.add({ at: now(), fn })
      stop ??= every(sweep, SWEEP_MS)
    },
    find(scope: CarriedScope, n: number): CarriedValue | null {
      const k = key(scope)
      const v = k === null ? undefined : held.get(k)?.find(x => x.number === n)
      return v && !over(Date.parse(v.from.at)) ? v : null
    },
    /** The latest value read in this consultation that reads as `text`, for one written out instead of named by its number. */
    findText(scope: CarriedScope, text: string): CarriedValue | null {
      const k = key(scope)
      return (k === null ? undefined : held.get(k)?.filter(x => sameText(x.text) === sameText(text) && !over(Date.parse(x.from.at))).at(-1)) ?? null
    },
    /** Sign-out: nothing of the previous account stays. */
    clear(): void { held.clear(); gone.clear(); stop?.(); stop = null },
  }
}
export type CarriedValues = ReturnType<typeof createCarriedValues>

/** The write task with its references to read values replaced before anything of it starts; one written out in the AI's words, not the person's, keeps its source too. */
export const workWithCarried = (work: (input: BrowserWorkInput) => Promise<WorkAnswered>, carried: CarriedValues, userId: () => string | null) =>
  async (input: BrowserWorkInput): Promise<WorkAnswered> => {
    const scope = { userId: userId() ?? '', companyId: input.companyId, conversationId: input.conversationId }
    const r = withCarriedValues(input, n => carried.find(scope, n), text => (isOwnWordsFragment(text, input.ownWords) ? null : carried.findText(scope, text)))
    return 'refused' in r ? { words: r.refused, notStarted: true } : work({ ...input, values: r.values })
  }
