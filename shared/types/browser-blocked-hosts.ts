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
}

export interface BrowserBlockedHostsView {
  items: BrowserBlockedHostItem[]
}

/** POST …/agent-browser/blocked-hosts/decide: add the host to the domain's 「詳しい設定」, or keep it out. */
export interface BrowserBlockedHostDecision {
  site: string
  host: string
  add: boolean
}
