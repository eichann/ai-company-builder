// A new window one of the company's sites asks for, to a page of another of them (a receipt the payment site shows on its
// own host, say). The asking window refuses it as ever; the address is kept here, in memory, and the other site's own window
// opens it once, under the AI's read gate, for the consultation that met it. One window is still one site.
//
// The address is the asking page's choice: a window that may write or is the person's is never given it, the consultation's
// AI is told the other site's name alone, it is not logged or sent, and the window opened for it is closed with its read.
// Once it cannot be opened (too old, already used, forgotten), that consultation's next read of the site is refused once
// with the reason, so the site's start page is not taken for the page that was asked for.
import { BROWSER_BROWSE_WORDS as W, type BrowserBrowseSurface } from '../../../shared/browser-browse'
import { navigationAllowed, type BrowserRunWindow } from '../../../shared/browser-operation'
import type { BrowserSiteSetting } from '../../../../shared/core/browser-operation'
import type { BrowserBrowseOutcome } from './browse'

export const OTHER_SITE_LIMITS = Object.freeze({ keptMs: 5 * 60_000, address: 2_000 })

/** Why an address once kept for a consultation is not there to open. */
export type OtherSiteLost = 'expired' | 'used' | 'forgotten'

const again = (from: string) => `そのページが要る時は、${from} の画面で同じボタンをもう一度押すところからやり直してください。最初のページを読めばよい時は、もう一度 browser_browse を呼んでください。`
export const OTHER_SITE_WORDS = {
  asked: (host: string) => `このページは、会社が許可した別のサイト（${host}）を新しい窓で開こうとしました。そのページを読むには、site に「${host}」を指定して、もう一度 browser_browse を呼んでください。`,
  earlier: (host: string) => `${host} では、先に開こうとしたページがまだ読まれていません。今回の分は覚えていません。先に site に「${host}」を指定して読み、そのあとでボタンを押し直してください。`,
  windowOpen: (host: string) => `${host} の窓がもう開いています。使っている途中かもしれないので、そのままにしました。その窓を閉じてから、もう一度頼んでください。`,
  lost: {
    expired: (from: string) => `${from} から開こうとしたページは、時間がたったので開けませんでした。${again(from)}`,
    used: (from: string) => `${from} から開こうとしたページは、一度開いたので、もう一度は開けません（ログインが必要だった時も同じです）。${again(from)}`,
    forgotten: (from: string) => `${from} から開こうとしたページは、サイトの設定かログインが変わったので開けませんでした。${again(from)}`,
  },
}

/** An address that reads as one that ends a login: never opened with the other site's. */
const ENDS_LOGIN = /(?:log|sign)[-_]?(?:out|off)(?![a-z])|ログアウト/i
const decoded = (url: string): string => { try { return decodeURIComponent(url) } catch { return url } }

/** The other listed site `url` is a page of; null: the asking site's own, none of them, outside its limit, one that ends a login, or too long. */
export function otherSiteOf(sites: readonly BrowserSiteSetting[], from: string, url: string): string | null {
  if (url.length > OTHER_SITE_LIMITS.address || ENDS_LOGIN.test(decoded(url))) return null
  return sites.find(site => site.host !== from && navigationAllowed(site, url, true))?.host ?? null
}

interface Ask { userId: string; companyId: string; from: string; to: string; at: number }
/** `url` null: it is not to be opened any more, for `lost`. */
type Claimed = Ask & { conversationId: string } & ({ url: string; lost: null } | { url: null; lost: OtherSiteLost })

/**
 * What a run is meeting now (`met`, by asking and asked site: the first one stays), and what a consultation holds (`held`,
 * by asked site and consultation: an unread one is not replaced). An address goes after `keptMs`.
 */
export function createOtherSiteAsks(now: () => number = Date.now) {
  const met = new Map<string, Ask & { url: string }>()
  const held = new Map<string, Claimed>()
  const keyOf = (...parts: string[]) => parts.join('\0')
  const drop = (key: string, ask: Claimed, lost: OtherSiteLost) => { if (ask.url !== null) held.set(key, { ...ask, url: null, lost }) }
  /** An address is not held past its time: gone at the next look, and by a timer of its own when nobody looks. */
  const sweep = () => {
    for (const [key, ask] of met) if (now() - ask.at >= OTHER_SITE_LIMITS.keptMs) met.delete(key)
    for (const [key, ask] of held) if (now() - ask.at >= OTHER_SITE_LIMITS.keptMs) drop(key, ask, 'expired')
  }
  const find = (userId: string, companyId: string, to: string, conversationId: string): { from: string; url: string } | null => {
    sweep()
    const ask = held.get(keyOf(userId, companyId, to, conversationId))
    return ask && ask.url !== null ? { from: ask.from, url: ask.url } : null
  }
  const mine = (ask: Ask, userId: string, companyId: string) => ask.userId === userId && ask.companyId === companyId
  return {
    asked(userId: string, companyId: string, from: string, to: string, url: string): void {
      sweep()
      const key = keyOf(userId, companyId, from, to)
      if (met.has(key)) return
      met.set(key, { userId, companyId, from, to, url, at: now() })
      setTimeout(sweep, OTHER_SITE_LIMITS.keptMs + 1_000).unref()
    },
    /** A run on `from` begins: what was met there outside a run is nobody's. */
    begin(userId: string, companyId: string, from: string): void {
      for (const [key, ask] of met) if (mine(ask, userId, companyId) && ask.from === from) met.delete(key)
    },
    /** A run of that consultation on `from` ended: what it met since `since` is that consultation's. */
    claim(userId: string, companyId: string, from: string, conversationId: string, since: number): { to: string; earlier: boolean } | null {
      sweep()
      for (const [key, ask] of met) {
        if (!mine(ask, userId, companyId) || ask.from !== from || ask.at < since) continue
        met.delete(key)
        const at = keyOf(userId, companyId, ask.to, conversationId)
        const earlier = !!held.get(at)?.url
        if (!earlier) held.set(at, { ...ask, conversationId, lost: null })
        return { to: ask.to, earlier }
      }
      return null
    },
    find,
    /** `find`, once. */
    take(userId: string, companyId: string, to: string, conversationId: string): { from: string; url: string } | null {
      const found = find(userId, companyId, to, conversationId)
      const key = keyOf(userId, companyId, to, conversationId)
      if (found) drop(key, held.get(key)!, 'used')
      return found
    },
    /** Why the page asked for this consultation there cannot be opened; told once. */
    lost(userId: string, companyId: string, to: string, conversationId: string): { from: string; why: OtherSiteLost } | null {
      sweep()
      const key = keyOf(userId, companyId, to, conversationId)
      const ask = held.get(key)
      if (!ask || ask.url !== null) return null
      held.delete(key)
      return { from: ask.from, why: ask.lost }
    },
    /** A cleared login, a changed list of sites (also the first after a sign-out): nothing kept before it is opened after it. */
    forget(userId: string, companyId: string): void {
      for (const [key, ask] of met) if (mine(ask, userId, companyId)) met.delete(key)
      for (const [key, ask] of held) if (mine(ask, userId, companyId)) drop(key, ask, 'forgotten')
    },
    /** The addresses held. */
    size: (): number => met.size + [...held.values()].filter(a => a.url !== null).length,
  }
}

/** One call of the reading task: the owner of the window opened for it, told apart by being this very object. */
export interface OtherSiteRead { readonly conversationId: string }

/** The controller's side of it (controller.ts). The window itself opens where any run's does (`windowForRun`), once the run may read. */
export interface OtherSiteDoor {
  begin(companyId: string, from: string): void
  claim(companyId: string, from: string, conversationId: string, since: number): { to: string; earlier: boolean } | null
  lost(companyId: string, to: string, conversationId: string): { from: string; why: OtherSiteLost } | null
  /** A page is asked for this consultation there, and another window of the site is in the way. */
  inTheWay(companyId: string, host: string, read: OtherSiteRead): boolean
  /** The window opened for this read alone, if it is still there. */
  close(companyId: string, host: string, read: OtherSiteRead): void
}

/** The reading task's two ways to a window, saying which read asks (main.ts). `browser`: the controller. */
export const readWindows = (browser: () => {
  browseWindow(companyId: string, host: string, asking?: OtherSiteRead): BrowserBrowseSurface | null
  windowForRun(companyId: string, host: string, signal: AbortSignal, asking?: OtherSiteRead): Promise<BrowserRunWindow>
}) => ({
  window: (companyId: string, host: string, asking?: OtherSiteRead) => browser().browseWindow(companyId, host, asking),
  openWindow: (companyId: string, host: string, signal: AbortSignal, asking?: OtherSiteRead) => browser().windowForRun(companyId, host, signal, asking),
})

/** The reading task, telling of a page another site asked for, and putting away the window one was opened in. */
export function browseAcrossSites<Input extends { companyId: string; conversationId: string | null; site: string; part?: unknown }>(
  browse: (input: Input & { asking?: OtherSiteRead }) => Promise<BrowserBrowseOutcome>, sites: OtherSiteDoor, now: () => number = Date.now,
): (input: Input) => Promise<BrowserBrowseOutcome> {
  return async input => {
    const { companyId, conversationId, site } = input
    // A Skill's part names its own site and pages.
    if (!conversationId || input.part) return browse(input)
    const gone = sites.lost(companyId, site, conversationId)
    if (gone) return { kind: 'refused', words: OTHER_SITE_WORDS.lost[gone.why](gone.from) }
    sites.begin(companyId, site)
    const since = now()
    const read: OtherSiteRead = { conversationId }
    try {
      const outcome = await browse({ ...input, asking: read })
      if (outcome.kind !== 'card') {
        // Only where no window is the answer: a stop, a setting or a level says its own.
        return outcome.words === W.noWindow && sites.inTheWay(companyId, site, read) ? { kind: 'refused', words: OTHER_SITE_WORDS.windowOpen(site) } : outcome
      }
      const asked = sites.claim(companyId, site, conversationId, since)
      return asked ? { ...outcome, words: `${outcome.words}\n${(asked.earlier ? OTHER_SITE_WORDS.earlier : OTHER_SITE_WORDS.asked)(asked.to)}` } : outcome
    } finally {
      sites.close(companyId, site, read)
    }
  }
}
