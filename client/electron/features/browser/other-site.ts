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
  const live = (ask: Ask | undefined): ask is Ask => !!ask && now() - ask.at < OTHER_SITE_LIMITS.keptMs
  return {
    asked(userId: string, companyId: string, from: string, to: string, url: string): void {
      asks.set(keyOf(userId, companyId, to), { userId, companyId, from, url, at: now(), conversationId: null })
    },
    /** A run of that consultation on `from` ended: what it met since `since` is that consultation's. Answers its destination. */
    claim(userId: string, companyId: string, from: string, conversationId: string, since: number): string | null {
      for (const [key, ask] of asks) {
        if (ask.userId !== userId || ask.companyId !== companyId || ask.from !== from || ask.conversationId !== null || ask.at < since) continue
        asks.set(key, { ...ask, conversationId })
        return key.slice(keyOf(userId, companyId, '').length)
      }
      return null
    },
    find(userId: string, companyId: string, to: string, conversationId: string): { from: string; url: string } | null {
      const ask = asks.get(keyOf(userId, companyId, to))
      return live(ask) && ask.conversationId === conversationId ? { from: ask.from, url: ask.url } : null
    },
    /** `find`, once. */
    take(userId: string, companyId: string, to: string, conversationId: string): { from: string; url: string } | null {
      const found = this.find(userId, companyId, to, conversationId)
      if (found) asks.delete(keyOf(userId, companyId, to))
      return found
    },
    /** A cleared login, a changed list of sites (also the first after a sign-out): nothing kept before it counts after it. */
    forget(userId: string, companyId: string): void {
      for (const [key, ask] of asks) if (ask.userId === userId && ask.companyId === companyId) asks.delete(key)
    },
  }
}

/** The controller's side of it (controller.ts). */
export interface OtherSiteDoor {
  claim(companyId: string, from: string, conversationId: string, since: number): string | null
  /** A window of `host` for this one run, when the consultation has a page to open there. */
  open(companyId: string, host: string, conversationId: string): { close(): void } | 'window-open' | null
}

/** The reading task, with a page another site asked for: opened for it, and told of when a run meets one. */
export function browseAcrossSites<Input extends { companyId: string; conversationId: string | null; site: string; part?: unknown }>(
  browse: (input: Input) => Promise<BrowserBrowseOutcome>, sites: OtherSiteDoor, now: () => number = Date.now,
): (input: Input) => Promise<BrowserBrowseOutcome> {
  return async input => {
    const { companyId, conversationId, site } = input
    // A Skill's part names its own site and pages.
    if (!conversationId || input.part) return browse(input)
    const opened = sites.open(companyId, site, conversationId)
    if (opened === 'window-open') return { kind: 'refused', words: OTHER_SITE_WORDS.windowOpen(site) }
    const since = now()
    try {
      const outcome = await browse(input)
      if (outcome.kind !== 'card') return outcome
      const asked = sites.claim(companyId, site, conversationId, since)
      return asked ? { ...outcome, words: `${outcome.words}\n${OTHER_SITE_WORDS.asked(asked)}` } : outcome
    } finally {
      opened?.close()
    }
  }
}
