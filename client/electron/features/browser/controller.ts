// 「ブラウザ操作」 in the app (agent-browser.md "The app's window"): which sites the member may open
// now, the windows open, and when a window closes and its login is cleared. No Electron: the shell's
// window (electron/browser-window.ts) comes in as `BrowserShell`.
//
// - The login lives in memory (an in-memory partition, gone when the app quits) — unless it is kept on
//   this PC (agent-browser.md "Keeping a login on disk", `kept-logins.ts`): only with `kept` given (a
//   platform where the sandbox runs), only for a site the current valid answer says `browserLoginStorage`
//   → disk for (the member's sandbox `enforce` and their own level not 使わない), and only while this run
//   never ran an AI turn without the sandbox (`beforeAiTurn`, which removes every kept login first).
// - Only a valid policy answer opens anything: no answer, an error or an answer that does not
//   validate = off for the AI until the next valid one; the member's open windows stay (a brief network
//   drop must not cost them their window, owner 2026-11-27). A refusal (the server says this account may not
//   have this company's policy) closes the company's windows and removes its kept logins.
// - A run that needs a site's window opens it by itself (`windowForRun`), through the same path as 「開いてログインする」
//   but without the keyboard (agent-browser.md "The window a run needs"); a login it meets there is the person's to do.
// - A valid answer that drops a site or turns the mode off closes its window and clears its login; one
//   whose site is no longer to be kept (sandbox or level) removes its kept login (the window closes).
// - Signing out clears every login, kept ones included; signing in as another account clears the others'.
// - A site's parts hosts and login helpers are the company's 「詳しい設定」 of that domain (the policy's
//   `browserParts`, redesign step ②: agent-browser.md "A domain's parts and login helpers"); a domain the
//   company set nothing for falls back to the reviewed bundled declaration (`assetHostsOf` / `loginHelpersOf`,
//   until step ⑦), logged. Never the company's free-text list on the site, which only a development build that
//   asks for it adds (`developerAssetHosts`; "Asset hosts").
import { createHash, randomUUID } from 'node:crypto'
import { browserLoginStorage, type BrowserSiteSetting } from '../../../../shared/core/browser-operation'
import { createOtherSiteAsks, otherSiteOf, type OtherSiteDoor, type OtherSiteRead } from './other-site'
import { turnEnclosesKeptLogins, type AiTurnFacts, type KeptLogins } from './kept-logins'
import type { AgentPolicy } from '../../../../shared/types/agent-sandbox'
import type { BrowserLoginHelper } from '../../../../shared/core/plugin-browser-declaration'
import {
  BROWSER_WORDS, browserWindowSiteFrom, type BrowserActionResult, type BrowserRunWindow, type BrowserSitesResult,
} from '../../../shared/browser-operation'
import type { BrowserPreviewSurface, BrowserRunSurface } from '../../../shared/browser-runner'
import type { BrowserBrowseSurface } from '../../../shared/browser-browse'
import type { LookPage } from '../../../shared/browser-look'
import type { BrowserRecordSurface } from '../../../shared/browser-recorder'
import { safeLog, logErrorKind, logId, type SafeLog } from '../../app-log'
import { BROWSER_BLOCKED_LIMITS, type BrowserBlockedLoad, type BrowserBlockedReport } from '../../../../shared/core/browser-blocked-hosts'

/**
 * Who a window is opened for, always said: 'person' (they pressed 「開いてログインする」) = in front, with the keyboard; 'ai' (a
 * run needs it; they may be working in any app) = never in front until they ask for it (browser-window-show.ts).
 */
export type BrowserWindowOpener = 'person' | 'ai'

export interface BrowserWindowSpec {
  partition: string
  site: BrowserSiteSetting
  /** The window is gone (closed by the member or by the app). */
  onClosed: () => void
  openedBy: BrowserWindowOpener
  /**
   * 「外部の読み込み先」 the window refused that a domain's 「詳しい設定」 could allow (`blockedLoadOf`), told at most once
   * per 10 s with up to `BROWSER_BLOCKED_LIMITS.perReport` hosts; absent = not collected.
   */
  onBlocked?: (found: BrowserBlockedLoad[]) => void
  /**
   * Set: a held window (browser-send-hold.ts), for showing work without sending it. Its session is its own; the login is
   * copied from this one, the member's ordinary window's.
   */
  loginFrom?: string
  /**
   * Set: a window for reading this one page (`/…`), never on the screen and never the person's (`BrowserWindowHandle.look`).
   * It uses the ordinary window's session, so the controller opens it only while that window is not there.
   */
  look?: { path: string }
  /**
   * Set: a window for one reading run that opens a page another site asked a new window for (other-site.ts). Asked for the
   * address once, by the reading run, with its gate on; the window closes when that run lets it go.
   */
  startAt?: () => string | null
  /** A press asked for a new window on an address that is not this site's: refused here, told to whoever may open it. */
  onElsewhere?: (url: string) => boolean
}

export interface BrowserWindowHandle {
  /** To the front, with the keyboard: only for a press of the person's (`openWindow` is the one caller). */
  focus(): void
  /** Closed by the app: the session refuses everything at once and the page cannot keep it open. */
  close(): void
  /** The site's setting changed (its asset hosts): the window's rules read the new one at once. */
  updateSite(site: BrowserSiteSetting): void
  /** What an operation run uses (agent-browser.md "The runner"); the shell's window always has it. */
  run?: BrowserRunSurface
  /** What the preview reads through (agent-browser.md "The operator and the preview"); the shell's window always has it. */
  preview?: BrowserPreviewSurface
  /** What a recording observes through (agent-browser.md "Recording"); the shell's window always has it. */
  record?: BrowserRecordSurface
  /** What the operator's window tools act through (agent-browser.md "The operator's window tools"); the shell's window always has it. */
  browse?: BrowserBrowseSurface
  /** Resolves once the page has loaded the first time (true), or false when it did not in time, closed or the signal ended. */
  whenLoaded?(signal: AbortSignal): Promise<boolean>
  /** Only a look's window (`BrowserWindowSpec.look`) has it: its page, once it is there; `need-login`: the site asked for a login. */
  look?(signal: AbortSignal): Promise<LookPage | 'need-login' | null>
  /**
   * Left over: the AI opened it for a work that ended for certain (`BrowserBrowseSurface.finished`), the person never did
   * anything with it, nothing of it is on its way to the site, and it is not seen on the screen. Anything not known: false.
   * `seenToo`: the same, on the screen or not — only for what the member themselves just asked (`closeDone`).
   */
  leftOver?(seenToo?: boolean): boolean
  /** The person opened it, or did anything with the one the AI opened; `since` (ms): did anything with it from then on, whoever opened it. */
  person?(since?: number): boolean
}

/** What the shell provides (electron/browser-window.ts). */
export interface BrowserShell {
  open(spec: BrowserWindowSpec): BrowserWindowHandle
  /** Cookies, storage, caches and service workers of that partition. */
  clearPartition(partition: string): Promise<void>
}

/** The sites the member may open (empty: off), from a valid policy answer. */
export function browserSitesOf(policy: AgentPolicy): BrowserSiteSetting[] {
  const browser = policy.browser
  return browser?.mode === 'on' ? browser.sites : []
}

/**
 * The window's in-memory session: one per account × company × site (no `persist:`). A kept login's
 * session is `kept-logins.ts` `partition` instead. A site with a limit has one of its own per limit: nothing an earlier
 * limit left (a page, a cache, a worker) is in it, cleared yet or not.
 */
export function browserPartition(userId: string, companyId: string, host: string, within: readonly string[] = []): string {
  const hash = createHash('sha256').update(JSON.stringify([userId, companyId, host, ...within])).digest('hex').slice(0, 32)
  return `acb-browser-${hash}`
}

export interface BrowserControllerDeps {
  shell: BrowserShell
  /** The signed-in account (null while signed out). */
  userId: () => string | null
  /** The member's sites for this company may have changed (the settings re-read). */
  onChanged?: (companyId: string) => void
  /**
   * The asset hosts of a site's host from the reviewed declaration this build carries and the approved
   * list approves (main composes it, `bundledAssetHosts`); absent = none.
   */
  assetHostsOf?: (host: string) => readonly string[]
  /** The login helpers of the same bundled declaration (`bundledLoginHelpers`): the fallback likewise; absent = none. */
  loginHelpersOf?: (host: string) => readonly BrowserLoginHelper[]
  /** A development build that asks for it also adds the company's free-text asset hosts (a developer setting). */
  developerAssetHosts?: boolean
  /**
   * Logins kept on this PC (`kept-logins.ts`); main gives it only where the company sandbox runs (`sandboxPlatform`).
   * Absent: every login lives in memory, as before.
   */
  kept?: KeptLogins
  /**
   * Does this AI turn keep the kept logins' place unreadable (`enforce`, and `sandboxKeepsPlaceUnread` for the
   * partitions folder and the turn's company folder)? Main composes it; absent = no turn does.
   */
  turnEnclosesKept?: (turn: AiTurnFacts) => boolean
  /**
   * Tells the server what a window refused (`POST …/agent-browser/blocked-hosts`), for an owner / admin to decide; absent =
   * not told. Only for a domain whose parts are the company's own (or none at all): never one running on the bundled
   * declaration, whose company row would replace the reviewed fallback.
   */
  reportBlocked?: (companyId: string, report: BrowserBlockedReport) => void
  log?: Pick<SafeLog, 'warn'>
}

interface OpenWindow {
  userId: string
  companyId: string
  host: string
  partition: string
  handle: BrowserWindowHandle
  /** Opened for one read of a page another site asked for (other-site.ts): nobody else's to use. */
  onlyFor?: OtherSiteRead
}

export function createBrowserController(deps: BrowserControllerDeps) {
  const log = deps.log ?? safeLog
  /** `${user}\0${company}` → the sites from the last valid answer; absent = unknown = off. */
  const known = new Map<string, BrowserSiteSetting[]>()
  /** The hosts the last valid answer says are 使わない for this member (read only through `known`: with no answer there is no site). */
  const notForMember = new Map<string, Set<string>>()
  const windows = new Map<string, OpenWindow>()
  /** New windows one site asked for on another's page (other-site.ts). */
  const asks = createOtherSiteAsks()
  /** Partitions used this run (their login lives until the app quits or they are cleared). */
  const partitions = new Map<string, { userId: string; companyId: string; host: string }>()
  const keyOf = (userId: string, companyId: string) => `${userId}\0${companyId}`
  interface ApartWindow { userId: string; companyId: string; site: BrowserSiteSetting; handle: BrowserWindowHandle | null; /** A look's: the ordinary window's session it uses. */ look?: string }
  /** The held windows (`openHeld`) and the looks' (`lookWindow`) open now: never among `windows`, so no run or preview can find one. */
  const heldWindows = new Set<ApartWindow>()
  const closeHeld = (where: (w: ApartWindow) => boolean) => {
    for (const w of [...heldWindows]) if (where(w)) { heldWindows.delete(w); try { w.handle?.close() } catch { /* already gone */ } }
  }
  /** Where each domain's parts came from at the last answer, so the fallback is logged once per change. */
  const sourceSaid = new Map<string, 'company' | 'bundled' | 'none'>()
  /** `${user}\0${company}\0${host}\0${found host}`: told the server this app run (each once; the server keeps the count). */
  const blockedTold = new Set<string>()
  /** `${user}\0${company}` → whether the last valid answer's sandbox for the member was 囲う (Settings' login line). */
  const enclosed = new Map<string, boolean>()
  /**
   * `${user}\0${company}\0${host}` → the app removed the site's kept login for safety (its sandbox or level changed, or an
   * AI turn without the sandbox ran): a run that then finds no window says why. Gone when the member opens or clears it.
   */
  const loginRemoved = new Set<string>()
  /** The same key → when a run with nobody there met the site's sign-in: its login is over there, though held here. Until the person comes to its window. */
  const signedOutAt = new Map<string, number>()
  const siteKey = (userId: string, companyId: string, host: string) => `${userId}\0${companyId}\0${host}`

  const clear = async (partition: string): Promise<boolean> => {
    partitions.delete(partition)
    try {
      await deps.shell.clearPartition(partition)
      return true
    } catch (error) {
      log.warn('[browser] a login could not be cleared', { error: logErrorKind(error) })
      return false
    }
  }
  const closeWindow = (win: OpenWindow) => {
    windows.delete(win.partition)
    try { win.handle.close() } catch { /* already gone */ }
  }
  /** What else must be gone before an AI turn that is not enclosed (`enclosedOnly`). */
  const emptiedBefore: Array<{ place: string; empty: () => Promise<boolean> }> = []
  const sitesOf = (companyId: string): BrowserSiteSetting[] | undefined => {
    const user = deps.userId()
    return user ? known.get(keyOf(user, companyId)) : undefined
  }
  /**
   * What a window refused, told the server when its domain's parts are the company's own or none (`sourceSaid`, read when
   * told: the policy may have changed since the window opened) and the account and site are still the window's.
   */
  const reportBlocked = (userId: string, companyId: string, host: string, found: readonly BrowserBlockedLoad[]) => {
    const sites = sitesOf(companyId)
    if (!deps.reportBlocked || deps.userId() !== userId || !sites?.some(s => s.host === host)) return
    const from = sourceSaid.get(`${userId}\0${companyId}\0${host}`)
    if (from !== 'company' && from !== 'none') return
    // A domain the company registered is never another's part (the server refuses such a report whole).
    const fresh = found.filter(f => !sites.some(s => s.host === f.host) && !blockedTold.has(`${userId}\0${companyId}\0${host}\0${f.host}\0${f.kind}`))
    if (fresh.length === 0) return
    for (const f of fresh) blockedTold.add(`${userId}\0${companyId}\0${host}\0${f.host}\0${f.kind}`)
    try {
      deps.reportBlocked(companyId, { site: host, found: fresh.slice(0, BROWSER_BLOCKED_LIMITS.perReport) })
    } catch (error) {
      log.warn('[browser] refused loads could not be told', { error: logErrorKind(error) })
    }
  }
  /** `${user}\0${company}` → the hosts whose login the last valid answer lets this PC keep (`browserLoginStorage`). */
  const keptHosts = new Map<string, Set<string>>()
  /** May this site's login be kept on this PC now (the answer, this run, a partition not removed earlier in it)? */
  const keepsNow = (userId: string, companyId: string, host: string): boolean =>
    !!deps.kept?.mayKeep(userId, companyId, host) && !!keptHosts.get(keyOf(userId, companyId))?.has(host)
  /** What Settings says: kept now, and no window of the site already open in memory (a new login there is not kept). */
  const keptShown = (userId: string, companyId: string, host: string): boolean =>
    keepsNow(userId, companyId, host) &&
    ![...windows.values()].some(w => w.userId === userId && w.companyId === companyId && w.host === host && !deps.kept!.isKept(w.partition))
  /** Removes kept logins (closing their windows first); logs and answers false when one is left on disk. */
  const removeKept = async (scope: Parameters<KeptLogins['remove']>[0], closeWhere: (win: Pick<OpenWindow, 'userId' | 'companyId' | 'host'>) => boolean): Promise<boolean> => {
    if (!deps.kept) return true
    closeHeld(w => w.look !== undefined && deps.kept!.isKept(w.look) && closeWhere({ userId: w.userId, companyId: w.companyId, host: w.site.host }))
    for (const win of [...windows.values()]) if (deps.kept.isKept(win.partition) && closeWhere(win)) closeWindow(win)
    const ok = await deps.kept.remove(scope)
    if (!ok) {
      // Nothing more is kept in this run once a removal failed (the disk is not what the rules say).
      deps.kept.stop()
      log.warn('[browser] a kept login is still on disk after removing it; nothing more is kept this run')
    }
    return ok
  }
  const leftOver = (win: OpenWindow): boolean => { try { return win.handle.leftOver?.() === true } catch { return false } }
  const cameBack = (win: OpenWindow) => {
    const key = siteKey(win.userId, win.companyId, win.host)
    const at = signedOutAt.get(key)
    if (at === undefined || win.handle.person?.(at) !== true) return
    signedOutAt.delete(key)
    deps.kept?.signedIn(win.userId, win.companyId, win.host)
  }
  const openOf = (userId: string, companyId: string, host: string) => [...windows.values()].find(w => w.userId === userId && w.companyId === companyId && w.host === host)
  /** The site's session: kept on this PC when the current answer and this run allow it (`keepsNow`), else in memory. */
  const memoryOf = (userId: string, companyId: string, host: string): string =>
    browserPartition(userId, companyId, host, known.get(keyOf(userId, companyId))?.find(s => s.host === host)?.within)
  const partitionOf = (userId: string, companyId: string, host: string): { partition: string; kept: boolean } => {
    const kept = keepsNow(userId, companyId, host) ? deps.kept!.partition(userId, companyId, host) : null
    return { partition: kept ?? memoryOf(userId, companyId, host), kept: kept !== null }
  }
  /** This app run holds the member's login for the site: its memory session was used in it and not cleared, or one is kept on this PC. */
  const loginHeld = (userId: string, companyId: string, host: string): boolean =>
    partitions.has(memoryOf(userId, companyId, host)) || (keepsNow(userId, companyId, host) && !!deps.kept?.held(userId, companyId, host))
  /**
   * Opens the member's window of a site their current valid policy lists (false: not listed). 'person': they pressed for it
   * (「開いてログインする」) — a window already open comes forward and a new one takes the keyboard; 'ai' (a run): neither.
   */
  const openWindow = (companyId: string, host: string, openedBy: BrowserWindowOpener, only?: { read: OtherSiteRead; startAt: () => string | null }): boolean => {
    const user = deps.userId()
    const site = sitesOf(companyId)?.find(s => s.host === host)
    if (!user || !site) return false
    // Why a kept login is gone stays to be told until the person opens the window themselves: a run's opening is not that.
    if (openedBy === 'person') {
      loginRemoved.delete(siteKey(user, companyId, host))
      signedOutAt.delete(siteKey(user, companyId, host))
      deps.kept?.signedIn(user, companyId, host)
    }
    let existing = openOf(user, companyId, host)
    // The person's press never lands on a window of one read: it goes, and theirs opens.
    if (existing?.onlyFor && openedBy === 'person') { closeWindow(existing); existing = undefined }
    if (existing) { if (openedBy === 'person') existing.handle.focus(); return true }
    // The two never share the session: a look refuses the writes of all of it, and could be written through by the other's page.
    closeHeld(w => w.look !== undefined && w.userId === user && w.companyId === companyId && w.site.host === host)
    const { partition, kept: keptPartition } = partitionOf(user, companyId, host)
    if (!keptPartition) partitions.set(partition, { userId: user, companyId, host })
    const entry: OpenWindow = {
      userId: user, companyId, host, partition, ...(only ? { onlyFor: only.read } : {}),
      handle: deps.shell.open({
        partition, site, openedBy,
        ...(only ? { startAt: only.startAt } : {}),
        onElsewhere: url => {
          const to = otherSiteOf(sitesOf(companyId) ?? [], host, url)
          if (!to || deps.userId() !== user || notForMember.get(keyOf(user, companyId))?.has(to)) return false
          asks.asked(user, companyId, host, to, url)
          return true
        },
        onBlocked: found => reportBlocked(user, companyId, host, found),
        onClosed: () => { cameBack(entry); if (windows.get(partition) === entry) windows.delete(partition) },
      }),
    }
    windows.set(partition, entry)
    return true
  }

  /** A run's own opening of the site's window: no login held is no login (see `windowForRun`). */
  const openForRun = (user: string, companyId: string, host: string, only?: Parameters<typeof openWindow>[3]): boolean => {
    const held = loginHeld(user, companyId, host)
    if (!openWindow(companyId, host, 'ai', only)) return false
    if (!held) {
      signedOutAt.set(siteKey(user, companyId, host), Date.now())
      // On disk too: the folder this window makes would read as a held login after a restart.
      if (keepsNow(user, companyId, host)) deps.kept!.notSignedIn(user, companyId, host)
    }
    return true
  }

  const otherSite: OtherSiteDoor = {
    done(companyId, to, conversationId) {
      const user = deps.userId()
      if (user) asks.done(user, companyId, to, conversationId)
    },
    lost(companyId, to, conversationId) {
      const user = deps.userId()
      return user ? asks.lost(user, companyId, to, conversationId) : null
    },
    claim(companyId, from, conversationId, since) {
      const user = deps.userId()
      return user ? asks.claim(user, companyId, from, conversationId, since) : null
    },
    inTheWay(companyId, host, read) {
      const user = deps.userId()
      if (!user || !asks.find(user, companyId, host, read.conversationId)) return false
      const win = openOf(user, companyId, host)
      return !!win && win.onlyFor !== read && !leftOver(win)
    },
    close(companyId, host, read) {
      const user = deps.userId()
      const win = user ? openOf(user, companyId, host) : undefined
      if (win && win.onlyFor === read) closeWindow(win)
    },
  }

  /** The page asked for this consultation on that site, as the sites are now, or null. */
  const askedFor = (user: string, companyId: string, host: string, conversationId: string) => {
    const found = asks.find(user, companyId, host, conversationId)
    return found && otherSiteOf(sitesOf(companyId) ?? [], found.from, found.url) === host ? found : null
  }
  return {
    otherSite,

    /** A valid policy answer (200, or 304 for the one held). */
    policyAnswered(companyId: string, policy: AgentPolicy) {
      const user = deps.userId()
      if (!user) return
      const listed = browserSitesOf(policy)
      const operated = listed.map(s => s.host)
      const sites = listed.map(s => {
        const { site, from } = browserWindowSiteFrom(s, {
          company: policy.browserParts?.find(p => p.host === s.host),
          bundled: { assetHosts: deps.assetHostsOf?.(s.host) ?? [], loginHelpers: deps.loginHelpersOf?.(s.host) ?? [] },
          signIns: policy.browserSignIns?.find(p => p.host === s.host),
        }, deps.developerAssetHosts === true, operated)
        // Which source a domain's parts come from, said once per change (host only): the bundled one is the
        // fallback until step ⑦, so a company still relying on it shows in the log.
        const said = `${user}\0${companyId}\0${s.host}`
        if (sourceSaid.get(said) !== from) {
          sourceSaid.set(said, from)
          if (from === 'bundled') log.warn('[browser] parts and login helpers from the app\'s bundled declaration (the company set none)', { host: logId(s.host) })
        }
        return site
      })
      const before = known.get(keyOf(user, companyId))
      known.set(keyOf(user, companyId), sites)
      // Where each site's login may live (agent-browser.md "Keeping a login on disk"): the company's half of the rule.
      const levels = policy.browserLevels ?? []
      notForMember.set(keyOf(user, companyId), new Set(levels.filter(l => l.level === 'none').map(l => l.host)))
      const disk = new Set(listed
        // A host that serves many things to one login (`within`): never on disk.
        .filter(s => !s.within && browserLoginStorage(policy.sandbox.mode, levels.find(l => l.host === s.host)?.level) === 'disk')
        .map(s => s.host))
      const keptBefore = [...keptHosts.get(keyOf(user, companyId)) ?? []]
      keptHosts.set(keyOf(user, companyId), disk)
      enclosed.set(keyOf(user, companyId), policy.sandbox.mode === 'enforce')
      // A site still listed whose kept login now goes: a run that then finds no window says why.
      for (const host of keptBefore) if (!disk.has(host) && operated.includes(host) && deps.kept?.held(user, companyId, host)) loginRemoved.add(siteKey(user, companyId, host))
      // Also the first list after a sign-out or a refusal (`before` is none): nothing asked for earlier counts.
      if (JSON.stringify(before) !== JSON.stringify(sites)) asks.forget(user, companyId)
      // A site whose login may no longer be kept (removed, the mode off, the sandbox not 囲う, 使わない): its kept
      // login goes — found on the disk, so one an earlier run left goes too; its window closes.
      void removeKept({ userId: user, companyId, exceptHosts: [...disk] }, win => win.userId === user && win.companyId === companyId && !disk.has(win.host))
      const site = (host: string) => sites.find(s => s.host === host)
      // A held window keeps no rule older than the company's: it closes when its site's setting changed.
      closeHeld(w => w.userId === user && w.companyId === companyId && JSON.stringify(site(w.site.host)) !== JSON.stringify(w.site))
      // Another limit (`within`) is another session: the earlier one's window and login go.
      for (const [partition, owner] of [...partitions]) {
        const now = site(owner.host)
        if (owner.userId !== user || owner.companyId !== companyId || !now || browserPartition(user, companyId, now.host, now.within) === partition) continue
        const win = windows.get(partition)
        if (win) closeWindow(win)
        void clear(partition)
      }
      for (const win of [...windows.values()]) {
        if (win.userId !== user || win.companyId !== companyId) continue
        const now = site(win.host)
        if (now) win.handle.updateSite(now)
        else closeWindow(win)
      }
      for (const [partition, owner] of [...partitions]) {
        if (owner.userId === user && owner.companyId === companyId && !site(owner.host)) void clear(partition)
      }
      if (JSON.stringify(before) !== JSON.stringify(sites) || JSON.stringify(keptBefore) !== JSON.stringify([...disk])) deps.onChanged?.(companyId)
    },

    /**
     * A refresh without a valid answer: off until the next one — nothing opens, and no run finds a window (`siteNow`,
     * `runWindow`, `browseWindow`… answer null), so an AI step in progress stops at its next check. No server, a timeout, a
     * 5xx or an answer that does not validate leave the member's windows and their pages alone (owner 2026-11-27: a brief
     * network drop closed them; the next valid answer closes any site it no longer lists). `refused`: the server refused
     * this account the company's policy (401 / 403 / 404: signed out there, left the company) — the windows close and its
     * kept logins go (the memory login stays until the app quits).
     */
    policyFailed(companyId: string, detail?: { refused?: boolean }) {
      const user = deps.userId()
      if (!user) return
      const had = known.delete(keyOf(user, companyId))
      // Which sites were kept stays through an outage (nothing opens meanwhile: `sitesOf` is gone), so the next answer
      // that takes keeping away still tells a run why (`loginRemoved`).
      if (detail?.refused) keptHosts.delete(keyOf(user, companyId))
      if (detail?.refused) {
        closeHeld(w => w.userId === user && w.companyId === companyId)
        for (const win of [...windows.values()]) {
          if (win.userId === user && win.companyId === companyId) closeWindow(win)
        }
        void removeKept({ userId: user, companyId }, win => win.userId === user && win.companyId === companyId)
      }
      if (had) deps.onChanged?.(companyId)
    },

    /** The sites this member may use: 使わない ones left out; a server that says no level leaves none out. */
    usableHosts(companyId: string): string[] {
      const user = deps.userId()
      const not = user ? notForMember.get(keyOf(user, companyId)) : undefined
      return (sitesOf(companyId) ?? []).map(s => s.host).filter(host => !not?.has(host))
    },

    sites(companyId: string): BrowserSitesResult {
      const user = deps.userId()
      return {
        sites: (sitesOf(companyId) ?? []).map(s => {
          if (user && keptShown(user, companyId, s.host)) return { host: s.host, kept: true }
          // In memory because the member's sandbox is not 囲う: Settings says so (else the plain memory line).
          return { host: s.host, ...(user && enclosed.get(keyOf(user, companyId)) === false ? { notKeptBySandbox: true } : {}) }
        }),
      }
    },

    /**
     * Before every AI turn the app starts (agent-browser.md "Keeping a login on disk"): a turn that keeps the kept
     * logins' place unreadable (`turnEnclosesKept`) goes on; any other first stops keeping for this run (at once,
     * before anything is awaited: a window opened meanwhile lives in memory), closes the kept windows and removes
     * every kept login on this PC — every account's and company's: such a turn can read them all. True only when
     * none is left on disk; false = the turn must not start.
     */
    async beforeAiTurn(turn: AiTurnFacts): Promise<boolean> {
      if (!deps.kept) return true
      if (deps.turnEnclosesKept?.(turn) && emptiedBefore.every(({ place }) => turnEnclosesKeptLogins(place, turn))) return true
      const wasKeeping = deps.kept.keeping()
      deps.kept.stop()
      // A PC where nothing was ever kept (none found at start, none handed out since) has nothing to read or refuse.
      // What was kept goes now: a run that then finds no window says why.
      if (wasKeeping) for (const [key, hosts] of keptHosts) for (const host of hosts) loginRemoved.add(`${key}\0${host}`)
      const emptied = Promise.all(emptiedBefore.map(({ empty }) => empty().catch(() => false)))
      const loginsGone = deps.kept.maybeOnDisk() ? await removeKept({ all: true }, () => true) : true
      const ok = (await emptied).every(Boolean) && loginsGone
      if (wasKeeping) {
        const user = deps.userId()
        for (const [key, hosts] of keptHosts) {
          const [owner, companyId] = key.split('\0')
          if (owner === user && hosts.size > 0) deps.onChanged?.(companyId)
        }
      }
      return ok
    },

    /** For anything else of a site's that lies on this PC's disk (a received file): the kept logins' rule, asked at the moment. */
    enclosedOnly: {
      mayHold(companyId: string): boolean {
        const user = deps.userId()
        return !!user && !!sitesOf(companyId) && enclosed.get(keyOf(user, companyId)) === true && deps.kept?.keeping() === true
      },
      beforeUnenclosed(place: string, empty: () => Promise<boolean>): void { emptiedBefore.push({ place, empty }) },
    },

    /** 「開いてログインする」: only a site of the member's current, valid policy (the renderer's host is only a name). */
    open(companyId: string, host: string): BrowserActionResult {
      return openWindow(companyId, host, 'person') ? { ok: true } : { ok: false, message: BROWSER_WORDS.notAllowed }
    },

    /**
     * A window for showing work without sending it: a session of its own in memory, gone with the window (what the site kept
     * there to send later goes too, and the member's ordinary window is left alone), with the login copied in.
     */
    openHeld(companyId: string, host: string, onClosed: () => void): { ok: true; surface: BrowserRecordSurface } | { ok: false; message: string } {
      const user = deps.userId()
      const site = sitesOf(companyId)?.find(s => s.host === host)
      if (!user || !site) return { ok: false, message: BROWSER_WORDS.notAllowed }
      const partition = `${memoryOf(user, companyId, host)}-show-${randomUUID()}`
      const entry: ApartWindow = { userId: user, companyId, site, handle: null }
      heldWindows.add(entry)
      entry.handle = deps.shell.open({
        partition, site, openedBy: 'person',
        loginFrom: keepsNow(user, companyId, host) ? deps.kept!.partition(user, companyId, host) ?? memoryOf(user, companyId, host) : memoryOf(user, companyId, host),
        onClosed: () => { heldWindows.delete(entry); void clear(partition); onClosed() },
      })
      if (entry.handle.record) return { ok: true, surface: entry.handle.record }
      entry.handle.close()
      return { ok: false, message: BROWSER_WORDS.notAllowed }
    },

    /**
     * A run needs the site's window (agent-browser.md "The window a run needs"; asked before the run looks for it): the
     * open one; else one opened now through `open`'s own path, every check of it included, for any site the member's
     * current valid policy lists, without taking the keyboard. Waits (bounded, and never past the signal) until its page
     * has loaded once. A login form there is the run's to meet (its `need-login` stop): the member logs in in the window
     * that opened. Opening one with no login held is no login: a run with nobody there still waits for one (`siteForRun`)
     * until the person uses the window.
     */
    async windowForRun(companyId: string, host: string, signal: AbortSignal, asking?: OtherSiteRead): Promise<BrowserRunWindow> {
      const user = deps.userId()
      if (!user || !sitesOf(companyId)?.some(s => s.host === host)) return { kind: 'none' }
      // 「使わない」 is this member's own level: no window of it is opened or lent to their run.
      if (notForMember.get(keyOf(user, companyId))?.has(host)) return { kind: 'none', notForMember: true }
      const find = () => openOf(user, companyId, host)
      let win = find()
      let kind: 'open' | 'opened' = 'open'
      const asked = asking && !signal.aborted ? askedFor(user, companyId, host, asking.conversationId) : null
      // The person's own window, or one at work, is left as it is; the page stays asked for.
      if (asked && win && win.onlyFor !== asking) {
        if (!leftOver(win)) return { kind: 'none' }
        closeWindow(win)
        win = undefined
      }
      if (win?.onlyFor && win.onlyFor !== asking) return { kind: 'none' }
      if (!win) {
        const only = asked && asking ? { read: asking, startAt: () => (deps.userId() === user ? asks.take(user, companyId, host, asking.conversationId)?.url ?? null : null) } : undefined
        if (!openForRun(user, companyId, host, only)) return { kind: 'none' }
        log.warn('[browser] a run opened the window it needs', { host: logId(host) })
        win = find()
        kind = 'opened'
      }
      if (win?.handle.whenLoaded) await win.handle.whenLoaded(signal).catch(() => false)
      return { kind, ...(loginRemoved.has(siteKey(user, companyId, host)) ? { loginRemoved: true as const } : {}), ...(win?.onlyFor ? { oneRead: true as const } : {}) }
    },

    /**
     * One page of the site in a window nobody sees, to read it (features/browser/look.ts), with the member's login. Only while the
     * site's own window is not there: the session is one, so a look would refuse what the member's page saves, and that page
     * could send what the look's page asks of it. The member's window opened meanwhile ends the look (`openWindow`).
     */
    async lookWindow(companyId: string, host: string, path: string, signal: AbortSignal): Promise<LookPage | 'need-login' | 'window-open' | null> {
      const user = deps.userId()
      const site = sitesOf(companyId)?.find(s => s.host === host)
      // 「使わない」 is this member's own level: no window of it is opened, not even to read.
      if (!user || !site || signal.aborted || notForMember.get(keyOf(user, companyId))?.has(host)) return null
      const existing = openOf(user, companyId, host)
      if (existing && !leftOver(existing)) return 'window-open'
      if (existing) closeWindow(existing)
      if (!loginHeld(user, companyId, host) || signedOutAt.has(siteKey(user, companyId, host))) return 'need-login'
      const { partition } = partitionOf(user, companyId, host)
      if ([...heldWindows].some(w => w.look === partition)) return null
      const entry: ApartWindow = { userId: user, companyId, site, handle: null, look: partition }
      heldWindows.add(entry)
      entry.handle = deps.shell.open({ partition, site, openedBy: 'ai', look: { path }, onClosed: () => { heldWindows.delete(entry) } })
      const page = await entry.handle.look?.(signal).catch(() => null) ?? null
      if (page && page !== 'need-login') return page
      closeHeld(w => w === entry)
      return page
    },

    /**
     * The member asked for a look: a window of the site the AI opened for a work that ended, which they never did anything
     * with, is closed even where it is seen, so the look need not wait for them to close it. Theirs stays.
     */
    closeDone(companyId: string, host: string): void {
      const user = deps.userId()
      const win = user ? openOf(user, companyId, host) : undefined
      if (win?.handle.leftOver?.(true) === true) closeWindow(win)
    },

    /** The site's own window is open, and is more than left over from a work of the AI's that ended (`lookWindow` closes such a one). */
    windowOpen(companyId: string, host: string): boolean {
      const user = deps.userId()
      const win = user ? openOf(user, companyId, host) : undefined
      return !!win && !leftOver(win)
    },

    /**
     * What stands in the way of a run with nobody there (step-site-reads.ts), before anything opens: a login found missing after
     * the window opened (`loginMet`) wins over that window; then the site's window being there (`windowOpen`), no login held,
     * or the company's current valid policy not listing it.
     */
    siteForRun(companyId: string, host: string): 'free' | 'window-open' | 'need-login' | 'not-listed' {
      const user = deps.userId()
      if (!user || !sitesOf(companyId)?.some(s => s.host === host)) return 'not-listed'
      const win = openOf(user, companyId, host)
      if (win) cameBack(win)
      // A login found missing later wins over the window left open: using it would stop at the login page again.
      if (signedOutAt.has(siteKey(user, companyId, host))) return 'need-login'
      if (win && !leftOver(win)) return 'window-open'
      return loginHeld(user, companyId, host) ? 'free' : 'need-login'
    },

    /** A run with nobody there met the site's sign-in: no such run goes there again until the person came to its window. */
    loginMet(companyId: string, host: string): void {
      const user = deps.userId()
      if (user) signedOutAt.set(siteKey(user, companyId, host), Date.now())
    },

    /** The site's window is there and it is the person's, or is not known not to be. `since`: one they let the run start despite — they came to it from then on. */
    personAt(companyId: string, host: string, since?: number): boolean {
      const user = deps.userId()
      const win = user ? openOf(user, companyId, host) : undefined
      return !!win && win.handle.person?.(since) !== false
    },

    /** Closes the window a run with nobody there opened, its login kept: never one that is the person's (`personAt`). */
    letGo(companyId: string, host: string): void {
      const user = deps.userId()
      const win = user ? openOf(user, companyId, host) : undefined
      if (win && win.handle.person?.() === false) closeWindow(win)
    },

    /** 「ログインを消す」: the window closes and the site's login is cleared; success only once it is. */
    async clearLogin(companyId: string, host: string): Promise<BrowserActionResult> {
      const user = deps.userId()
      if (!user || !sitesOf(companyId)?.some(s => s.host === host)) return { ok: false, message: BROWSER_WORDS.notAllowed }
      loginRemoved.delete(siteKey(user, companyId, host))
      asks.forget(user, companyId)
      closeHeld(w => w.userId === user && w.companyId === companyId && w.site.host === host)
      for (const win of [...windows.values()]) {
        if (win.userId === user && win.companyId === companyId && win.host === host) closeWindow(win)
      }
      // The memory login and the one kept on this PC, both.
      const [memory, kept] = await Promise.all([
        clear(memoryOf(user, companyId, host)),
        removeKept({ userId: user, companyId, host }, () => false),
      ])
      // A removed kept login is not kept again in this run: Settings says so.
      if (deps.kept) deps.onChanged?.(companyId)
      return memory && kept ? { ok: true } : { ok: false, message: BROWSER_WORDS.clearFailed }
    },

    /** The site as the signed-in member's current valid policy lists it, or null (the runner's check before each step). */
    siteNow(companyId: string, host: string): BrowserSiteSetting | null {
      return sitesOf(companyId)?.find(s => s.host === host) ?? null
    },

    /** The signed-in member's open window of a site their current policy lists (the runner's), or null. */
    runWindow(companyId: string, host: string): BrowserRunSurface | null {
      const user = deps.userId()
      if (!user || !sitesOf(companyId)?.some(s => s.host === host)) return null
      const win = openOf(user, companyId, host)
      if (win?.onlyFor) return null
      return win?.handle.run ?? null
    },

    /** The signed-in member's open window of a site their current policy lists, as the preview reads through it, or null. */
    previewWindow(companyId: string, host: string): BrowserPreviewSurface | null {
      const user = deps.userId()
      if (!user || !sitesOf(companyId)?.some(s => s.host === host)) return null
      const win = openOf(user, companyId, host)
      if (win?.onlyFor) return null
      return win?.handle.preview ?? null
    },

    /** The signed-in member's open window of a site their current policy lists, as a recording observes it, or null. */
    recordWindow(companyId: string, host: string): BrowserRecordSurface | null {
      const user = deps.userId()
      if (!user || !sitesOf(companyId)?.some(s => s.host === host)) return null
      const win = openOf(user, companyId, host)
      if (win?.onlyFor) return null
      return win?.handle.record ?? null
    },

    /** The signed-in member's open window of a site their current policy lists, as the operator's window tools act on it, or null. */
    browseWindow(companyId: string, host: string, asking?: OtherSiteRead): BrowserBrowseSurface | null {
      const user = deps.userId()
      if (!user || !sitesOf(companyId)?.some(s => s.host === host)) return null
      const win = openOf(user, companyId, host)
      // A window of one read is that read's alone; while a page is asked for it, no other window stands in for it.
      if (win?.onlyFor ? win.onlyFor !== asking : !!asking && !!askedFor(user, companyId, host, asking.conversationId)) return null
      return win?.handle.browse ?? null
    },

    /** Sign-out: every window closes and every login is cleared, every kept one on this PC included. */
    signedOut() {
      closeHeld(() => true)
      for (const win of [...windows.values()]) closeWindow(win)
      known.clear()
      keptHosts.clear()
      for (const partition of [...partitions.keys()]) void clear(partition)
      void removeKept({ all: true }, () => true)
    },

    /**
     * Signed in (also a session restored at start): another account's windows close and its logins go — the kept
     * ones on this PC too, found on the disk (an earlier run's included).
     */
    signedIn(userId: string) {
      closeHeld(w => w.userId !== userId)
      for (const win of [...windows.values()]) if (win.userId !== userId) closeWindow(win)
      for (const [partition, owner] of [...partitions]) if (owner.userId !== userId) void clear(partition)
      void removeKept({ otherThan: userId }, win => win.userId !== userId)
    },
  }
}

export type BrowserController = ReturnType<typeof createBrowserController>
