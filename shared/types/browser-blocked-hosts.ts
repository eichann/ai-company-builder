/**
 * 「外部の読み込み先」 waiting for an owner / admin (GET /api/companies/:id/agent-browser/blocked-hosts; rules:
 * server/src/services/browser-blocked-hosts.ts, shared/core/browser-blocked-hosts.ts). Each row is one host a registered
 * domain's pages tried to load that the window refused, not decided yet and not already allowed.
 */
import type { BrowserBlockedKind } from '../core/browser-blocked-hosts'

export interface BrowserBlockedHostItem {
  /** The registered domain whose pages tried it. */
  site: string
  /** The host, as the core spells it. */
  host: string
  /** A program (`script`), else a picture, a style or a font. */
  kind: BrowserBlockedKind
  firstSeenAt: string
  lastSeenAt: string
  /** How many reports named it (one per member's app run at most). */
  count: number
  /** The name of the member whose PC found it first (null: no longer a member, or no name). */
  foundBy: string | null
  /**
   * The domain has no 「詳しい設定」 of the company yet: adding makes one, which then replaces whatever the app carries for
   * that domain (the admin page says so). The app never reports such a domain while it runs on a bundled declaration.
   */
  firstSetting: boolean
}

export interface BrowserBlockedHostsView {
  items: BrowserBlockedHostItem[]
}

/**
 * POST …/agent-browser/blocked-hosts/decide: add the host to the domain's 「詳しい設定」, or keep it out. `kind` is the one
 * the admin saw: a row that became a program meanwhile is refused (its warning was never shown).
 */
export interface BrowserBlockedHostDecision {
  site: string
  host: string
  kind: BrowserBlockedKind
  add: boolean
}
