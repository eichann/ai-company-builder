// Who sees とまり (owner decision 2026-11-30: every member, with their own 「とまりを使う」 on): the one gate every とまり
// part asks — the conversation (T10), the call key and the inbox's box (T11), 「頼んだこと」 (T12), the Mac notification
// (T15). The rule itself is `tomariShownTo` (client/shared/tomari-gate.ts); this reads its two facts for the member signed
// in now: their role in the company, as the server answers it with their session (any role: it says they belong to the
// company now), and their 「とまりを使う」 (T14's setting). Anything not known (offline, an older server, not read yet,
// nobody signed in, not in the company) is "not shown".
//
// The role is read once and kept (polling-reduction plan: every 「とまりが変わった」 asks the gate two or three times, and
// a handed consultation writes とまり's file every minute): per member × company, for ROLE_KEPT_MS on a clock that never
// goes back, read again at most once at a time, and forgotten at sign-in and sign-out (`forget`; an answer that lands
// after it is dropped). Only a definite role is kept: an unknown one is asked again at the next question.
//
// `answer` tells a definite no (switched off, nobody signed in, the server answered without this company) from a role
// that could not be read now ('unknown': the read failed or timed out, or a sign-in changed under it), so the screen asks
// `tomari:open` again a few times after the latter (useTomariSlot; 0.7.10 lost とまり until the settings closed).
import { tomariShownTo, type TomariGateRole } from '../../../shared/tomari-gate'

/** How long a role read from the server answers the gate (leaving the company shows within this). */
export const ROLE_KEPT_MS = 60_000

/** The gate's answer: shown, a definite no, or not known now (still not shown; worth asking again). */
export type TomariGateAnswer = boolean | 'unknown'

export interface TomariGateDeps {
  /** The member's role in the company as the server answers it now (null: not in it; a throw: could not be read). */
  role: (companyId: string) => Promise<TomariGateRole | null>
  /** The signed-in member's own 「とまりを使う」 (T14, this PC, per account; on by default). */
  tomariOn: () => boolean
  /** The member signed in now (null: nobody, so not shown and nothing asked). */
  userId: () => string | null
  /** A clock that never goes back (ms); default `performance.now()`. */
  now?: () => number
}

export function createTomariGate(deps: TomariGateDeps) {
  const now = deps.now ?? (() => performance.now())
  const kept = new Map<string, { role: TomariGateRole; at: number }>()
  const reading = new Map<string, Promise<TomariGateRole | null | 'unknown'>>()
  let generation = 0

  function roleOf(userId: string, companyId: string): Promise<TomariGateRole | null | 'unknown'> {
    const key = `${userId}\u0000${companyId}`
    const known = kept.get(key)
    if (known && now() - known.at < ROLE_KEPT_MS) return Promise.resolve(known.role)
    let pending = reading.get(key)
    if (!pending) {
      const asked = generation
      const startedAt = now()
      pending = deps.role(companyId)
        .catch(() => 'unknown' as const)
        .then(role => {
          // Read with the session before a sign-in or sign-out (or while one is under way): nobody's answer now.
          if (asked !== generation || deps.userId() !== userId) return 'unknown' as const
          if (role && role !== 'unknown') kept.set(key, { role, at: startedAt })
          else kept.delete(key)
          return role
        })
        .finally(() => { if (reading.get(key) === pending) reading.delete(key) })
      reading.set(key, pending)
    }
    return pending
  }

  async function answer(companyId: string): Promise<TomariGateAnswer> {
    const userId = deps.userId()
    // Switched off: nothing of とまり, and nothing asked of the server for it.
    const tomariOn = deps.tomariOn()
    const role = userId && tomariOn ? await roleOf(userId, companyId) : null
    // Turned off while the role was read: still off (a definite no, whatever the read said).
    if (!(tomariOn && deps.tomariOn())) return false
    if (role === 'unknown') return 'unknown'
    return tomariShownTo({ role, tomariOn: true })
  }

  return {
    async shown(companyId: string): Promise<boolean> {
      return (await answer(companyId)) === true
    },
    /** As `shown`, telling a definite no from a role that could not be read now (`tomari:open`: the screen asks again). */
    answer,
    /** Sign-in or sign-out: every role kept or being read belongs to the session before. */
    forget(): void {
      generation++
      kept.clear()
      reading.clear()
    },
  }
}

export type TomariGate = ReturnType<typeof createTomariGate>

/** How long one role read may take: every question of the member × company waits on the one read (then: not shown). */
export const ROLE_READ_TIMEOUT_MS = 5_000

/**
 * The role from `GET /api/companies` (the member's companies with their role), with the session in main: null when the
 * server answered without this company (or there is no session); a throw when it could not be read (offline, the
 * timeout, a refusal or a server error), which the gate takes as not known now.
 */
export async function companyRoleFromServer(baseUrl: string, cookies: string[], companyId: string, fetchImpl: typeof fetch = fetch, timeoutMs = ROLE_READ_TIMEOUT_MS): Promise<TomariGateRole | null> {
  if (!cookies.length) return null
  const response = await fetchImpl(`${baseUrl}/api/companies`, { headers: { Cookie: cookies.join('; ') }, signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`companies: ${response.status}`)
  const data = await response.json() as { data?: Array<{ id?: unknown; role?: unknown }> }
  const role = Array.isArray(data?.data) ? data.data.find(c => c?.id === companyId)?.role : undefined
  return role === 'owner' || role === 'admin' || role === 'member' ? role : null
}
