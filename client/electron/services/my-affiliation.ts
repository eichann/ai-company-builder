/**
 * The member's 所属 as the server answers it (`GET …/me/affiliation`, tasks.md "Each member's affiliation"), read
 * strictly: anything but a whole, well-formed answer — offline, an error, an older server, not signed in — is
 * `unreadable`, never 全社 and never "belongs nowhere". The IPC `companySetup:myAffiliation` and the chat's instruction
 * texts (owner decision 2026-12-12, `features/chat/server-config.ts`) read it through one reader made in main.ts.
 */
import { affiliationFromAnswer } from '../../../shared/core/affiliation'
import type { AffiliatedDepartment, MyAffiliationAnswer } from '../../../shared/types/task-settings'
import type { Session } from './session'
import { accountKey, pinAccount, stillCurrent, type AccountSource } from '../account-scope'

export interface MyAffiliationDeps {
  session: Pick<Session, 'userId' | 'cookies'> & Partial<Pick<Session, 'generation'>>
  serverUrl: () => string
  fetch?: typeof fetch
}

/** A company id as the server makes them: anything else is never put into the URL. */
const COMPANY = /^[A-Za-z0-9_-]{1,100}$/

/**
 * One read. `refused`: the server answered that this member has no 所属 to read here (not signed in, no longer a member,
 * no such company, or an older server without the route) — unlike a failure to reach it, nothing read before still holds.
 */
export type MyAffiliationRead = { answer: MyAffiliationAnswer; refused: boolean }

const UNREADABLE: MyAffiliationAnswer = { state: 'unreadable' }

export async function readMyAffiliation(deps: MyAffiliationDeps, companyId: unknown): Promise<MyAffiliationRead> {
  if (!deps.session.userId() || typeof companyId !== 'string' || !COMPANY.test(companyId)) return { answer: UNREADABLE, refused: true }
  const headers: Record<string, string> = deps.session.cookies().length > 0 ? { 'Cookie': deps.session.cookies().join('; ') } : {}
  try {
    const res = await (deps.fetch ?? fetch)(`${deps.serverUrl()}/api/companies/${encodeURIComponent(companyId)}/me/affiliation`, {
      headers, redirect: 'error', signal: AbortSignal.timeout(5_000),
    })
    if (res.status === 401 || res.status === 403 || res.status === 404) return { answer: UNREADABLE, refused: true }
    if (!res.ok) return { answer: UNREADABLE, refused: false }
    const body = await res.json() as { success?: unknown; data?: unknown } | null
    return { answer: body?.success === true ? myAffiliationOf(body.data) : UNREADABLE, refused: false }
  } catch {
    return { answer: UNREADABLE, refused: false }
  }
}

/**
 * The one reader main hands out: the answer read now; when the server could not be reached (or answered something
 * unreadable), the last one this app run read for the same member and company (a 所属 known a moment ago is still theirs)
 * — for the screen only: the chat asks `{ kept: false }`, so a new consultation's department texts come only from a
 * 所属 the server confirmed now (security review 2026-12-13 item 15).
 * A refusal (401 / 403 / 404: signed out, no longer a member) drops what was kept, and so do a sign-out and another
 * account (`forget`), so a 所属 never outlives the member's place in the company. A read pinned to a sign-in that is no
 * longer the current one (electron/account-scope.ts) answers `unreadable`, kept or not. Never more than that.
 */
export function createMyAffiliationReader(deps: MyAffiliationDeps) {
  const source: AccountSource = { serverUrl: deps.serverUrl, cookies: deps.session.cookies, userId: deps.session.userId, generation: deps.session.generation }
  let kept = new Map<string, MyAffiliationAnswer>()
  /** Bumped by `forget`: a read begun before it keeps nothing. */
  let era = 0
  /** Per key, the read begun last: an older one answering after it (a 200 after a newer 403) changes nothing kept. */
  const latest = new Map<string, number>()
  return {
    async read(companyId: string, options: { kept?: boolean } = {}): Promise<MyAffiliationAnswer> {
      const pin = pinAccount(source)
      const key = `${accountKey(pin)}\u0000${companyId}`
      const asked = era
      const mine = (latest.get(key) ?? 0) + 1
      latest.set(key, mine)
      const { answer, refused } = await readMyAffiliation(deps, companyId)
      if (asked !== era || !stillCurrent(source, pin)) return UNREADABLE
      if (latest.get(key) !== mine) return answer
      if (answer.state === 'known') { kept.set(key, answer); return answer }
      if (refused) { kept.delete(key); return answer }
      return options.kept === false ? answer : kept.get(key) ?? answer
    },
    /** Signed out, or another account signed in: nothing read stays. */
    forget() {
      era++
      kept = new Map()
      latest.clear()
    },
  }
}

export type MyAffiliationReader = ReturnType<typeof createMyAffiliationReader>

const isDepartment = (v: unknown): v is AffiliatedDepartment => !!v && typeof v === 'object'
  && typeof (v as AffiliatedDepartment).id === 'string' && typeof (v as AffiliatedDepartment).name === 'string' && typeof (v as AffiliatedDepartment).folder === 'string'

/** The server's `MyAffiliation` read strictly (shared/core `affiliationFromAnswer` for the ids); any other shape is unreadable. */
export function myAffiliationOf(data: unknown): MyAffiliationAnswer {
  const affiliation = affiliationFromAnswer(data)
  if (affiliation.state !== 'known') return UNREADABLE
  const d = data as { departments?: unknown; home?: unknown; bundleKind?: unknown }
  if (!Array.isArray(d.departments) || !d.departments.every(isDepartment)) return UNREADABLE
  if (d.home !== null && !isDepartment(d.home)) return UNREADABLE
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
