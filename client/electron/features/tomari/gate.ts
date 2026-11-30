// Who sees とまり (とまり design §8-2, stage 1: 「まずオーナー本人だけ」): the one gate every とまり part asks — the
// conversation (T10), its settings (T14), the call key and the inbox's box (T11), 「頼んだこと」 (T12). The rule itself is
// `tomariShownTo` (client/shared/tomari-gate.ts); this reads its two facts for the member signed in now: their role in the
// company, as the server answers it with their session, and their 「気づき」 switch (the watch's answer). Anything not
// known (offline, an older server, not read yet, nobody signed in) is "not shown".
//
// The role is read once and kept (polling-reduction plan: every 「とまりが変わった」 asks the gate two or three times, and
// a handed consultation writes とまり's file every minute): per member × company, for ROLE_KEPT_MS on a clock that never
// goes back, read again at most once at a time, and forgotten at sign-in and sign-out (`forget`; an answer that lands
// after it is dropped). Only a definite role is kept: an unknown one is asked again at the next question.
import { tomariShownTo, type TomariGateRole } from '../../../shared/tomari-gate'

/** How long a role read from the server answers the gate (a demotion shows within this). */
export const ROLE_KEPT_MS = 60_000

export interface TomariGateDeps {
  /** The member's role in the company as the server answers it now (null: not known). */
  role: (companyId: string) => Promise<TomariGateRole | null>
  /** The member's 「気づき」 switch is on for this company (the server's answer this app holds). */
  insightsOn: (companyId: string) => boolean
  /** The member signed in now (null: nobody, so not shown and nothing asked). */
  userId: () => string | null
  /** A clock that never goes back (ms); default `performance.now()`. */
  now?: () => number
}

export function createTomariGate(deps: TomariGateDeps) {
  const now = deps.now ?? (() => performance.now())
  const kept = new Map<string, { role: TomariGateRole; at: number }>()
  const reading = new Map<string, Promise<TomariGateRole | null>>()
  let generation = 0

  function roleOf(userId: string, companyId: string): Promise<TomariGateRole | null> {
    const key = `${userId}\u0000${companyId}`
    const known = kept.get(key)
    if (known && now() - known.at < ROLE_KEPT_MS) return Promise.resolve(known.role)
    let pending = reading.get(key)
    if (!pending) {
      const asked = generation
      const startedAt = now()
      pending = deps.role(companyId)
        .catch(() => null)
        .then(role => {
          // Read with the session before a sign-in or sign-out (or while one is under way): nobody's answer now.
          if (asked !== generation || deps.userId() !== userId) return null
          if (role) kept.set(key, { role, at: startedAt })
          else kept.delete(key)
          return role
        })
        .finally(() => { if (reading.get(key) === pending) reading.delete(key) })
      reading.set(key, pending)
    }
    return pending
  }

  return {
    async shown(companyId: string): Promise<boolean> {
      const userId = deps.userId()
      const role = userId ? await roleOf(userId, companyId) : null
      return tomariShownTo({ role, insightsOn: deps.insightsOn(companyId) })
    },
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

/** The role from `GET /api/companies` (the member's companies with their role), with the session in main. */
export async function companyRoleFromServer(baseUrl: string, cookies: string[], companyId: string, fetchImpl: typeof fetch = fetch, timeoutMs = ROLE_READ_TIMEOUT_MS): Promise<TomariGateRole | null> {
  if (!cookies.length) return null
  const response = await fetchImpl(`${baseUrl}/api/companies`, { headers: { Cookie: cookies.join('; ') }, signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) return null
  const data = await response.json() as { data?: Array<{ id?: unknown; role?: unknown }> }
  const role = Array.isArray(data?.data) ? data.data.find(c => c?.id === companyId)?.role : undefined
  return role === 'owner' || role === 'admin' || role === 'member' ? role : null
}
