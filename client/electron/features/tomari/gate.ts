// Who sees とまり (とまり design §8-2, stage 1: 「まずオーナー本人だけ」): the one gate every とまり part asks — the
// conversation (T10), its settings (T14), the call key and the inbox's box (T11), 「頼んだこと」 (T12). The rule itself is
// `tomariShownTo` (client/shared/tomari-gate.ts); this reads its two facts for the member signed in now: their role in the
// company, as the server answers it with their session, and their 「気づき」 switch (the watch's answer). Anything not
// known (offline, an older server, not read yet) is "not shown".
import { tomariShownTo, type TomariGateRole } from '../../../shared/tomari-gate'

export interface TomariGateDeps {
  /** The member's role in the company as the server answers it now (null: not known). */
  role: (companyId: string) => Promise<TomariGateRole | null>
  /** The member's 「気づき」 switch is on for this company (the server's answer this app holds). */
  insightsOn: (companyId: string) => boolean
}

export function createTomariGate(deps: TomariGateDeps) {
  return {
    async shown(companyId: string): Promise<boolean> {
      let role: TomariGateRole | null = null
      try { role = await deps.role(companyId) } catch { role = null }
      return tomariShownTo({ role, insightsOn: deps.insightsOn(companyId) })
    },
  }
}

export type TomariGate = ReturnType<typeof createTomariGate>

/** The role from `GET /api/companies` (the member's companies with their role), with the session in main. */
export async function companyRoleFromServer(baseUrl: string, cookies: string[], companyId: string, fetchImpl: typeof fetch = fetch): Promise<TomariGateRole | null> {
  if (!cookies.length) return null
  const response = await fetchImpl(`${baseUrl}/api/companies`, { headers: { Cookie: cookies.join('; ') } })
  if (!response.ok) return null
  const data = await response.json() as { data?: Array<{ id?: unknown; role?: unknown }> }
  const role = Array.isArray(data?.data) ? data.data.find(c => c?.id === companyId)?.role : undefined
  return role === 'owner' || role === 'admin' || role === 'member' ? role : null
}
