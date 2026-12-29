// A new window one of the company's sites asks for, to a page of another of them (a receipt the payment site shows on its
// own host, say). The asking window refuses it as ever; the address is kept here, in memory, and the other site's own window
// opens it once, under the AI's read gate, for the consultation that met it. One window is still one site.
//
// The address is the asking page's choice: it is never loaded while a window is the person's, never said to the
// consultation's AI (only the other site's name is), never logged or sent, and the window that opened it is closed with the run.
import { navigationAllowed } from '../../../shared/browser-operation'
import type { BrowserSiteSetting } from '../../../../shared/core/browser-operation'
import type { BrowserBrowseOutcome } from './browse'

export const OTHER_SITE_LIMITS = Object.freeze({ keptMs: 5 * 60_000, address: 2_000 })

export const OTHER_SITE_WORDS = {
  asked: (host: string) => `このページは、会社が許可した別のサイト（${host}）を新しい窓で開こうとしました。そのページを読むには、site に「${host}」を指定して、もう一度 browser_browse を呼んでください。`,
  windowOpen: (host: string) => `${host} の窓がもう開いています。使っている途中かもしれないので、そのままにしました。その窓を閉じてから、もう一度頼んでください。`,
}

/** The other listed site `url` is a page of; null: the asking site's own, none of them, outside its limit, or too long. */
export function otherSiteOf(sites: readonly BrowserSiteSetting[], from: string, url: string): string | null {
  if (url.length > OTHER_SITE_LIMITS.address) return null
  return sites.find(site => site.host !== from && navigationAllowed(site, url, true))?.host ?? null
}

interface Ask {
  userId: string
  companyId: string
  from: string
  url: string
  at: number
  /** The consultation whose run met it; null until that run has ended. */
  conversationId: string | null
}

/** One per account × company × destination: a later one replaces it, and it goes after `keptMs`. */
export function createOtherSiteAsks(now: () => number = Date.now) {
  const asks = new Map<string, Ask>()
  const keyOf = (userId: string, companyId: string, to: string) => `${userId}\0${companyId}\0${to}`
  /** An address is not held past its time: gone at the next look, and by a timer of its own when nobody looks. */
  const sweep = () => { for (const [key, ask] of asks) if (now() - ask.at >= OTHER_SITE_LIMITS.keptMs) asks.delete(key) }
  const find = (userId: string, companyId: string, to: string, conversationId: string): { from: string; url: string } | null => {
    sweep()
    const ask = asks.get(keyOf(userId, companyId, to))
    return ask && ask.conversationId === conversationId ? { from: ask.from, url: ask.url } : null
  }
  return {
    asked(userId: string, companyId: string, from: string, to: string, url: string): void {
      sweep()
      asks.set(keyOf(userId, companyId, to), { userId, companyId, from, url, at: now(), conversationId: null })
      setTimeout(sweep, OTHER_SITE_LIMITS.keptMs + 1_000).unref()
    },
    /** A run of that consultation on `from` ended: what it met since `since` is that consultation's. Answers its destination. */
    claim(userId: string, companyId: string, from: string, conversationId: string, since: number): string | null {
      sweep()
      for (const [key, ask] of asks) {
        if (ask.userId !== userId || ask.companyId !== companyId || ask.from !== from || ask.conversationId !== null || ask.at < since) continue
        asks.set(key, { ...ask, conversationId })
        return key.slice(keyOf(userId, companyId, '').length)
      }
      return null
    },
    find,
    /** `find`, once. */
    take(userId: string, companyId: string, to: string, conversationId: string): { from: string; url: string } | null {
      const found = find(userId, companyId, to, conversationId)
      if (found) asks.delete(keyOf(userId, companyId, to))
      return found
    },
    /** A cleared login, a changed list of sites (also the first after a sign-out): nothing kept before it counts after it. */
    forget(userId: string, companyId: string): void {
      for (const [key, ask] of asks) if (ask.userId === userId && ask.companyId === companyId) asks.delete(key)
    },
    size: (): number => asks.size,
  }
}

/** One call of the reading task: the owner of the window opened for it, told apart by being this very object. */
export interface OtherSiteRead { readonly conversationId: string }

/** The controller's side of it (controller.ts). The window itself opens where any run's does (`windowForRun`), once the run may read. */
export interface OtherSiteDoor {
  claim(companyId: string, from: string, conversationId: string, since: number): string | null
  /** A page is asked for this consultation there, and another window of the site is in the way. */
  inTheWay(companyId: string, host: string, read: OtherSiteRead): boolean
  /** The window opened for this read alone, if it is still there. */
  close(companyId: string, host: string, read: OtherSiteRead): void
}

/** The reading task, telling of a page another site asked for, and putting away the window one was opened in. */
export function browseAcrossSites<Input extends { companyId: string; conversationId: string | null; site: string; part?: unknown }>(
  browse: (input: Input & { asking?: OtherSiteRead }) => Promise<BrowserBrowseOutcome>, sites: OtherSiteDoor, now: () => number = Date.now,
): (input: Input) => Promise<BrowserBrowseOutcome> {
  return async input => {
    const { companyId, conversationId, site } = input
    // A Skill's part names its own site and pages.
    if (!conversationId || input.part) return browse(input)
    const since = now()
    const read: OtherSiteRead = { conversationId }
    try {
      const outcome = await browse({ ...input, asking: read })
      if (outcome.kind !== 'card') {
        return sites.inTheWay(companyId, site, read) ? { kind: 'refused', words: OTHER_SITE_WORDS.windowOpen(site) } : outcome
      }
      const asked = sites.claim(companyId, site, conversationId, since)
      return asked ? { ...outcome, words: `${outcome.words}\n${OTHER_SITE_WORDS.asked(asked)}` } : outcome
    } finally {
      sites.close(companyId, site, read)
    }
  }
}
