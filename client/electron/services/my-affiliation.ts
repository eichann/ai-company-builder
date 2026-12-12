/**
 * The member's 所属 as the server answers it (`GET …/me/affiliation`, tasks.md "Each member's affiliation"), read
 * strictly: anything but a whole, well-formed answer — offline, an error, an older server, not signed in — is
 * `unreadable`, never 全社 and never "belongs nowhere". The IPC `companySetup:myAffiliation` and the chat's instruction
 * texts (owner decision 2026-12-12, `features/chat/server-config.ts`) read it here.
 */
import { affiliationFromAnswer } from '../../../shared/core/affiliation'
import type { AffiliatedDepartment, MyAffiliationAnswer } from '../../../shared/types/task-settings'
import type { Session } from './session'

export interface MyAffiliationDeps {
  session: Pick<Session, 'userId' | 'cookies'>
  serverUrl: () => string
  fetch?: typeof fetch
}

export async function readMyAffiliation(deps: MyAffiliationDeps, companyId: string): Promise<MyAffiliationAnswer> {
  if (!deps.session.userId() || !companyId) return { state: 'unreadable' }
  const headers: Record<string, string> = deps.session.cookies().length > 0 ? { 'Cookie': deps.session.cookies().join('; ') } : {}
  try {
    const res = await (deps.fetch ?? fetch)(`${deps.serverUrl()}/api/companies/${encodeURIComponent(companyId)}/me/affiliation`, { headers, signal: AbortSignal.timeout(5_000) })
    if (!res.ok) return { state: 'unreadable' }
    const body = await res.json() as { success?: unknown; data?: unknown } | null
    return body?.success === true ? myAffiliationOf(body.data) : { state: 'unreadable' }
  } catch {
    return { state: 'unreadable' }
  }
}

/**
 * For every turn: the answer read now, else — the server not reachable — the last one this app run read for the same
 * member and company (a 所属 known a moment ago is still theirs; a sign-in change forgets it). Never more than that.
 */
export function createMyAffiliationReader(deps: MyAffiliationDeps) {
  const kept = new Map<string, MyAffiliationAnswer>()
  return async (companyId: string): Promise<MyAffiliationAnswer> => {
    const key = `${deps.session.userId() ?? ''}\u0000${companyId}`
    const answer = await readMyAffiliation(deps, companyId)
    if (answer.state === 'known') kept.set(key, answer)
    return answer.state === 'known' ? answer : kept.get(key) ?? answer
  }
}

const isDepartment = (v: unknown): v is AffiliatedDepartment => !!v && typeof v === 'object'
  && typeof (v as AffiliatedDepartment).id === 'string' && typeof (v as AffiliatedDepartment).name === 'string' && typeof (v as AffiliatedDepartment).folder === 'string'

/** The server's `MyAffiliation` read strictly (shared/core `affiliationFromAnswer` for the ids); any other shape is unreadable. */
export function myAffiliationOf(data: unknown): MyAffiliationAnswer {
  const affiliation = affiliationFromAnswer(data)
  if (affiliation.state !== 'known') return { state: 'unreadable' }
  const d = data as { departments?: unknown; home?: unknown; bundleKind?: unknown }
  if (!Array.isArray(d.departments) || !d.departments.every(isDepartment)) return { state: 'unreadable' }
  if (d.home !== null && !isDepartment(d.home)) return { state: 'unreadable' }
  const kind = d.bundleKind as { type?: unknown; name?: unknown; source?: unknown } | null | undefined
  const bundleKind = kind && typeof kind.type === 'string' && typeof kind.name === 'string' && (kind.source === 'core' || kind.source === 'plugin')
    ? { type: kind.type, name: kind.name, source: kind.source as 'core' | 'plugin' } : null
  return {
    state: 'known',
    departmentIds: [...affiliation.departmentIds],
    departments: d.departments.map(x => ({ id: x.id, name: x.name, folder: x.folder })),
    home: d.home === null ? null : { id: (d.home as AffiliatedDepartment).id, name: (d.home as AffiliatedDepartment).name, folder: (d.home as AffiliatedDepartment).folder },
    bundleKind,
  }
}
