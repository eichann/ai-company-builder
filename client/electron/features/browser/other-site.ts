// A new window one of the company's sites asks for, to a page of another of them (a receipt the payment site shows on its
// own host, say). The asking window refuses it as ever; the address is kept here, in memory, and the other site's own window
// opens it once, under the AI's read gate, for the consultation that met it. One window is still one site.
//
// The address is the asking page's choice: a window that may write or is the person's is never given it, the consultation's
// AI is told the other site's name alone, what the operator AI is shown has it taken out (`hidingAddress`), and the window
// opened for it is closed with its read.
// Once it cannot be opened (too old, already used, forgotten), that consultation's next read of the site is refused once
// with the reason, so the site's start page is not taken for the page that was asked for.
import { BROWSER_BROWSE_WORDS as W, type BrowserBrowseSurface } from '../../../shared/browser-browse'
import { navigationAllowed, type BrowserRunWindow } from '../../../shared/browser-operation'
import type { BrowserSiteSetting } from '../../../../shared/core/browser-operation'
import { neutralizeOutsideText } from '../../../../shared/core/outside-text'
import type { BrowserBrowseOutcome } from './browse'
import type { PreviewOperator } from './preview'

export const OTHER_SITE_LIMITS = Object.freeze({ keptMs: 5 * 60_000, address: 2_000 })

/** Why an address once kept for a consultation is not there to open. */
export type OtherSiteLost = 'expired' | 'used' | 'forgotten'

const again = (from: string) => `そのページが要る時は、${from} の画面で同じボタンをもう一度押すところからやり直してください。最初のページを読めばよい時は、もう一度 browser_browse を呼んでください。`
export const OTHER_SITE_WORDS = {
  asked: (host: string) => `このページは、会社が許可した別のサイト（${host}）を新しい窓で開こうとしました。そのページを読むには、site に「${host}」を指定して、もう一度 browser_browse を呼んでください。`,
  earlier: (host: string) => `${host} では、先に開こうとしたページがまだ読まれていません。今回の分は覚えていません。先に site に「${host}」を指定して読み、そのあとでボタンを押し直してください。`,
  windowOpen: (host: string) => `${host} の窓がもう開いています。使っている途中かもしれないので、そのままにしました。その窓を閉じてから、もう一度頼んでください。`,
  notOpened: (host: string) => `${host} の、開こうとしたページは開けませんでした。そのページが要る時は、${host} にログインできることを確かめてから、元の画面で同じボタンをもう一度押すところからやり直してください。`,
  lost: {
    expired: (from: string) => `${from} から開こうとしたページは、時間がたったので開けませんでした。${again(from)}`,
    used: (from: string) => `${from} から開こうとしたページは、一度開いたので、もう一度は開けません（ログインが必要だった時も同じです）。${again(from)}`,
    forgotten: (from: string) => `${from} から開こうとしたページは、サイトの設定かログインが変わったので開けませんでした。${again(from)}`,
  },
}

/** An address that reads as one that ends a login: never opened with the other site's. */
const ENDS_LOGIN = /(?:log|sign)[-_]?(?:out|off)(?![a-z])|sessions?[-_/](?:destroy|delete|end|expire)(?![a-z])|ログアウト/i
// Each %XX as its byte, then read as UTF-8: one that is no text stands alone and leaves those beside it read.
const decoded = (url: string): string => url.replace(/(?:%[0-9A-Fa-f]{2})+/g, run => new TextDecoder().decode(Uint8Array.from(run.slice(1).split('%'), hex => parseInt(hex, 16))))

/** The other listed site `url` is a page of; null: the asking site's own, none of them, outside its limit, one that ends a login, or too long. */
export function otherSiteOf(sites: readonly BrowserSiteSetting[], from: string, url: string): string | null {
  if (url.length > OTHER_SITE_LIMITS.address || ENDS_LOGIN.test(decoded(url))) return null
  return sites.find(site => site.host !== from && navigationAllowed(site, url, true))?.host ?? null
}

const HIDDEN = '（伏せています）'
/** The shortest run of an address taken out of the page's words: shorter ones are ordinary words and numbers. */
const HIDDEN_MIN = 4

/** What of an address would give it away, written out or in part, longest first. */
function partsOf(address: string): string[] {
  let u: URL
  try { u = new URL(address) } catch { return [] }
  const parts = [
    u.href, `${u.pathname}${u.search}${u.hash}`, `${u.pathname}${u.search}`, u.pathname, u.search.slice(1), u.hash.slice(1),
    ...u.search.slice(1).split('&').map(pair => pair.slice(pair.indexOf('=') + 1)), ...u.searchParams.values(),
    // A segment that reads as a key rather than as a word.
    ...u.pathname.split('/').filter(s => s.length >= 8 || /\d.*\d/.test(s)),
  ]
  return [...new Set(parts.flatMap(p => [p, decoded(p)]).flatMap(p => [p, neutralizeOutsideText(p)]))].filter(p => p.length >= HIDDEN_MIN)
}

/**
 * The operator of a one-read window: every word it is given has the asked address, and every address the window has shown,
 * taken out, and the page's own address is not said. The app goes on with the real page: only the AI's copy is changed.
 * The screen's picture is as the page draws it (no address bar).
 */
export function hidingAddress(operator: PreviewOperator, addresses: () => ReadonlyArray<string | null | undefined>): PreviewOperator {
  const seen = new Set<string>()
  const hide = (value: unknown, parts: readonly string[]): unknown => {
    if (typeof value === 'string') return parts.reduce((text, part) => text.split(part).join(HIDDEN), value)
    if (Array.isArray(value)) return value.map(v => hide(v, parts))
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'address' ? HIDDEN : hide(v, parts)]))
  }
  return {
    model: operator.model,
    resolve: (cliPath, parentEnv) => operator.resolve(cliPath, parentEnv),
    step(job) {
      for (const address of addresses()) if (address) seen.add(address)
      const parts = [...new Set([...seen].flatMap(partsOf))].sort((a, b) => b.length - a.length)
      return operator.step({ ...job, material: hide(job.material, parts) })
    },
  }
}

interface Ask { userId: string; companyId: string; from: string; to: string; at: number }
/** `url` null: it is not to be opened any more, for `lost`. */
type Claimed = Ask & { conversationId: string } & ({ url: string; lost: null } | { url: null; lost: OtherSiteLost })

/** How long why an address is gone is still said. */
const LOST_SAID_MS = 60 * 60_000
/** The most addresses met and not yet claimed. */
const MET_MAX = 20

/**
 * What runs are meeting now (`met`, in order: each claims the first one it met), and what a consultation holds (`held`,
 * by asked site and consultation: an unread one is not replaced). An address goes after `keptMs`.
 */
export function createOtherSiteAsks(now: () => number = Date.now) {
  let met: Array<Ask & { url: string }> = []
  const held = new Map<string, Claimed>()
  const keyOf = (...parts: string[]) => parts.join('\0')
  const drop = (key: string, ask: Claimed, lost: OtherSiteLost) => { if (ask.url !== null) held.set(key, { ...ask, url: null, lost, at: now() }) }
  /** An address is not held past its time: gone at the next look, and by a timer of its own when nobody looks. */
  const sweep = () => {
    met = met.filter(ask => now() - ask.at < OTHER_SITE_LIMITS.keptMs)
    for (const [key, ask] of held) {
      if (ask.url === null) { if (now() - ask.at >= LOST_SAID_MS) held.delete(key) } else if (now() - ask.at >= OTHER_SITE_LIMITS.keptMs) drop(key, ask, 'expired')
    }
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
      met = [...met, { userId, companyId, from, to, url, at: now() }].slice(-MET_MAX)
      setTimeout(sweep, OTHER_SITE_LIMITS.keptMs + 1_000).unref()
    },
    /** A run of that consultation on `from` ended: what it met first since `since` is that consultation's, the rest it met there is nobody's. */
    claim(userId: string, companyId: string, from: string, conversationId: string, since: number): { to: string; earlier: boolean } | null {
      sweep()
      const its = (ask: Ask) => mine(ask, userId, companyId) && ask.from === from && ask.at >= since
      const first = met.find(its)
      if (!first) return null
      met = met.filter(ask => !its(ask))
      const at = keyOf(userId, companyId, first.to, conversationId)
      const earlier = !!held.get(at)?.url
      if (!earlier) held.set(at, { ...first, conversationId, lost: null })
      return { to: first.to, earlier }
    },
    /** The read that took the address saw it through: nothing is left to say of it. */
    done(userId: string, companyId: string, to: string, conversationId: string): void {
      const key = keyOf(userId, companyId, to, conversationId)
      if (held.get(key)?.lost === 'used') held.delete(key)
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
      met = met.filter(ask => !mine(ask, userId, companyId))
      for (const [key, ask] of held) if (mine(ask, userId, companyId)) drop(key, ask, 'forgotten')
    },
    /** The addresses held. */
    size: (): number => met.length + [...held.values()].filter(a => a.url !== null).length,
  }
}

/** One call of the reading task: the owner of the window opened for it, told apart by being this very object. */
export interface OtherSiteRead { readonly conversationId: string }

/** The controller's side of it (controller.ts). The window itself opens where any run's does (`windowForRun`), once the run may read. */
export interface OtherSiteDoor {
  done(companyId: string, to: string, conversationId: string): void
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
    const since = now()
    const read: OtherSiteRead = { conversationId }
    try {
      const outcome = await browse({ ...input, asking: read })
      if (outcome.kind !== 'card') {
        // Only where no window is the answer: a stop, a setting or a level says its own.
        return outcome.words === W.noWindow && sites.inTheWay(companyId, site, read) ? { kind: 'refused', words: OTHER_SITE_WORDS.windowOpen(site) } : outcome
      }
      if (!outcome.unfinished) sites.done(companyId, site, conversationId)
      const asked = sites.claim(companyId, site, conversationId, since)
      return asked ? { ...outcome, words: `${outcome.words}\n${(asked.earlier ? OTHER_SITE_WORDS.earlier : OTHER_SITE_WORDS.asked)(asked.to)}` } : outcome
    } finally {
      sites.close(companyId, site, read)
    }
  }
}
