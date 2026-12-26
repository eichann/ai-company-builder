/**
 * API shapes of 「サイトを使えるようにする」お願い: the sites, the person's own level on each and their PC, decided by an owner /
 * admin with one press. Rules: server/src/services/browser-access-requests.ts. A person's session only.
 *
 * Mounted at /api/companies/:companyId, `X-ACB-Browser-Device` = this PC's key:
 *   POST /browser-access-preview    { sites: BrowserAccessAsk[] } + the key → BrowserAccessPreview (nothing is stored)
 *   POST /browser-access-requests            { sites, seen } + the key → BrowserAccessRequestView
 *        A member's press sends one request (`pending`); an owner / admin's own press is the decision (`applied`).
 *   GET  /browser-access-requests            → BrowserAccessRequestsView (owners / admins: every request; others: their own)
 *   GET  /browser-access-requests/:requestId
 *   POST /browser-access-requests/:requestId/approve  { seen } (owner / admin): all of it, or nothing
 *   POST /browser-access-requests/:requestId/decline  (owner / admin)
 *   POST /browser-access-requests/:requestId/withdraw (its asker alone)
 */
import type { BrowserOperationLevel, BrowserPersonLevel } from '../core/browser-operation'

export const BROWSER_ACCESS_LEVELS = ['read', 'write'] as const
export type BrowserAccessLevel = typeof BROWSER_ACCESS_LEVELS[number]

/** One site asked for; `address`: an https address or a host, which the server turns into the exact host. */
export interface BrowserAccessAsk {
  address: string
  /** 見るだけ / 変えてよい, for the asker. */
  level: BrowserAccessLevel
  /** What it is for, one line (the asker's side wrote it: shown as text, never judged). */
  purpose: string
}

export interface BrowserAccessSite {
  /**
   * The exact host, as the server will register it. Shown whole, with one weight. Which part says whose it is depends on a public list of endings that is not carried here,
   * and a wrong guess would point at the wrong owner.
   */
  host: string
  level: BrowserAccessLevel
  purpose: string
  /** The company's level for the site now; null: not registered. */
  siteLevel: BrowserOperationLevel | null
  /** The asker's own level on it now (for a site not registered yet: what it becomes once registered). */
  personLevel: BrowserPersonLevel
  /** Nothing left to do for this site. */
  ready: boolean
  /**
   * Deciding registers the site, so every member's AI may read it too, with no end date (all but those set to 使わない):
   * the card says so.
   */
  opensToAll: boolean
  /**
   * Hosts it could be taken for: registered ones (`registered`) and others of this same ask. Empty says only that none was
   * found: a screen never presents that as the address being right.
   */
  alike: Array<{ host: string; registered: boolean }>
  /** It is written with letters outside ASCII, which can look like Latin ones. */
  otherLetters: boolean
}

/** Why a request cannot be decided as things are: a screen chooses by `code`, never by the words. */
export const BROWSER_ACCESS_STOPS = ['off', 'no-pc', 'pc-stopped', 'pc-stopped-before', 'site-limit', 'site'] as const
export interface BrowserAccessStop {
  code: typeof BROWSER_ACCESS_STOPS[number]
  /** For the person who can change it. */
  words: string
}

export interface BrowserAccessCard {
  sites: BrowserAccessSite[]
  /** The asker's PC; `none`: this PC is not registered yet. */
  pc: {
    label: string | null
    state: 'none' | 'pending' | 'enabled' | 'revoked'
    /** It waits now, but someone else stopped the same PC and no one made it usable since: decided on the PCs' own screen. */
    stoppedBefore: { at: string; by: { userId: string; name: string | null } } | null
  }
  /** Why it cannot be decided as it is now; empty: it can. */
  stops: BrowserAccessStop[]
  /** Everything asked is there already. */
  ready: boolean
  /** What this card says, digested: passed back with the press, so a card read before a change decides nothing. */
  seen: string
}

/** The card before asking, for the reader. */
export interface BrowserAccessPreview extends BrowserAccessCard {
  /** The reader is an owner / admin: their press on it is the decision (part of `seen`: it never becomes one unseen). */
  decides: boolean
}

export const BROWSER_ACCESS_REQUEST_STATES = ['pending', 'applied', 'declined', 'withdrawn'] as const
export type BrowserAccessRequestState = typeof BROWSER_ACCESS_REQUEST_STATES[number]

export interface BrowserAccessRequestView {
  id: string
  state: BrowserAccessRequestState
  /** Names as the company shows them now (null: no longer a member). */
  requestedBy: { userId: string; name: string | null }
  requestedAt: string
  decidedBy: { userId: string; name: string | null } | null
  decidedAt: string | null
  mine: boolean
  asks: Array<{ host: string; level: BrowserAccessLevel; purpose: string }>
  /** The card as things are now; null once decided. */
  card: BrowserAccessCard | null
}

export interface BrowserAccessRequestsView {
  requests: BrowserAccessRequestView[]
}
