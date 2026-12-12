/**
 * Whose something in main is. The same person on this computer (one OS user) may sign in to ACB as A, sign out and
 * sign in as B: nothing A asked, kept or wrote may then reach B's screens or B's AI (security review 2026-12-13,
 * items 4, 13, 14 and 15). One rule, in one place, for every copy main keeps — the renderer's copy of it is
 * src/stores/accountCompanyReads.ts:
 *
 *   - A read is pinned when it starts: the server, the signed-in account, the sign-in's generation and its cookies
 *     (`pinAccount`). Its answer is used only while that pin is still the current one (`stillCurrent`); after a
 *     sign-out, another sign-in or another server it is dropped and the read counts as not answered. A credential
 *     renewed later in a long turn is renewed with the pinned cookies, never with whoever is signed in now.
 *   - A copy kept in memory is keyed by `accountKey` (server × account × sign-in), never by the company alone.
 *   - A copy kept on disk lives in the account's folder (`ownerFolderName`: server × account, the same across its
 *     sign-ins). Something written before it had an owner goes to the account signed in only when the app can tell it
 *     is the one that used it (`legacyOwnerIsMe`); otherwise it is set aside, never handed to the next person.
 */
import { createHash } from 'node:crypto'

/** Where a pin is read from (the session and the server's address; a test's fakes). */
export interface AccountSource {
  serverUrl: () => string
  cookies: () => readonly string[]
  /** The account the server confirmed (null before /api/me answered, or signed out). */
  userId?: () => string | null
  /** The sign-in's generation (services/session.ts); a source without one has only its cookies to tell sign-ins apart. */
  generation?: () => number
}

export interface AccountPin {
  readonly server: string
  readonly userId: string | null
  readonly generation: number
  /** The sign-in's cookies when the read started: what a later renewal of the same read is sent with. */
  readonly cookies: readonly string[]
}

const bare = (url: string) => url.replace(/\/+$/, '')

export function pinAccount(source: AccountSource): AccountPin {
  return {
    server: bare(source.serverUrl()),
    userId: source.userId?.() ?? null,
    generation: source.generation?.() ?? 0,
    cookies: [...source.cookies()],
  }
}

/** The pin is still who is signed in, where, in the same sign-in: its answer may be used. */
export function stillCurrent(source: AccountSource, pin: AccountPin): boolean {
  const now = pinAccount(source)
  return now.server === pin.server && now.userId === pin.userId && now.generation === pin.generation
    && now.cookies.join('; ') === pin.cookies.join('; ')
}

/** The in-memory key of a copy kept for this sign-in (prefix it to the company's). */
export function accountKey(pin: AccountPin): string {
  return `${pin.server}\u0000${pin.userId ?? ''}\u0000${pin.generation}`
}

/**
 * The folder name of what one account keeps on this computer (server × account; the same at each of its sign-ins).
 * A digest: the account id and the server's address are not spelled out in folder names.
 */
export function ownerFolderName(server: string, userId: string): string {
  return `u-${createHash('sha256').update(`${bare(server)}\n${userId}`).digest('hex').slice(0, 32)}`
}

/**
 * Whether something written before it had an owner (an older app's history or private-folder list of a company
 * folder) was this account's: the company folder's git identity names it. Every sync and the folder's setup set that
 * identity to the signed-in account's email (sync/git-sync.ts, features/company-setup), and it is read before this
 * sign-in's sync writes its own, so it is the last account that used the folder before the update. Not known (no
 * identity, no email) → false: set aside, never handed over. The folder itself is checked to be this server's and
 * this company's by the caller (features/fs/company-roots.ts, sync's own checkout).
 */
export function legacyOwnerIsMe(recordedEmail: string | null | undefined, myEmail: string | null | undefined): boolean {
  const recorded = recordedEmail?.trim().toLowerCase()
  const mine = myEmail?.trim().toLowerCase()
  return !!recorded && !!mine && recorded === mine
}

/**
 * An object that is always the current account's own (one instance per account, `current()` picks it): what is
 * handed around once at wiring time (a store, a service) and must reach the signed-in account's copy at each call.
 * A call goes to the instance current when it is made; work an instance already began stays its own.
 */
export function forwardToCurrent<T extends object>(current: () => T): T {
  return new Proxy({} as T, {
    get(_, name) {
      const target = current()
      const value = Reflect.get(target, name, target) as unknown
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
    },
  })
}

/**
 * The companies the signed-in account belongs to, as the server answers `GET /api/companies` — asked once per sign-in
 * (requests at the same moment share one), so main decides by the account's own companies, never by a company id a
 * screen sent. `null`: not known (signed out, offline, an unreadable answer); a later call asks again.
 */
export function createMyCompanies(source: AccountSource, doFetch: typeof fetch = (...args) => fetch(...args)) {
  let held: { key: string; ids: Promise<ReadonlySet<string> | null> } | null = null
  /** The last answer that came, for a synchronous look (`knownNow`). */
  let settled: { key: string; ids: ReadonlySet<string> } | null = null
  async function read(pin: AccountPin): Promise<ReadonlySet<string> | null> {
    if (!pin.server || pin.cookies.length === 0 || !pin.userId) return null
    try {
      const res = await doFetch(`${pin.server}/api/companies`, {
        headers: { Cookie: pin.cookies.join('; ') }, redirect: 'error', signal: AbortSignal.timeout(10_000),
      })
      const body = res.ok ? await res.json() as { success?: unknown; data?: unknown } | null : null
      if (body?.success !== true || !Array.isArray(body.data)) return null
      return new Set((body.data as Array<{ id?: unknown }>).map(c => c?.id).filter((id): id is string => typeof id === 'string'))
    } catch {
      return null
    }
  }
  return {
    async isMine(companyId: string): Promise<boolean | null> {
      const pin = pinAccount(source)
      const key = accountKey(pin)
      const ask = () => {
        const ids = read(pin)
        held = { key, ids }
        // Not known: asked again next time (an answer is kept for the sign-in only once it came).
        void ids.then(answer => {
          if (answer === null && held?.ids === ids) held = null
          if (answer !== null && held?.ids === ids) settled = { key, ids: answer }
        })
        return ids
      }
      const earlier = held?.key === key ? held.ids : null
      let ids = await (earlier ?? ask())
      // A company not in a list read earlier (one joined or made since): asked once more before saying no.
      if (earlier && ids && !ids.has(companyId)) ids = await ask()
      if (!stillCurrent(source, pin)) return null
      return ids === null ? null : ids.has(companyId)
    },
    /**
     * Without waiting (a synchronous handler: the unload save): what the answer this sign-in already got says; null
     * when none came yet (offline, not asked) or nobody is signed in.
     */
    knownNow(companyId: string): boolean | null {
      const key = accountKey(pinAccount(source))
      return settled?.key === key ? settled.ids.has(companyId) : null
    },
  }
}

export type MyCompanies = ReturnType<typeof createMyCompanies>
