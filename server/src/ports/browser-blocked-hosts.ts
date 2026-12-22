/**
 * Storage of the 「外部の読み込み先」 the members' windows refused (db/schema/browser-blocked-hosts.ts). Rules:
 * services/browser-blocked-hosts.ts.
 */
import type { BrowserBlockedKind, BrowserBlockedLoad } from '../../shared/core/browser-blocked-hosts'

export interface BrowserBlockedHostRow {
  site: string
  host: string
  kind: BrowserBlockedKind
  firstSeenAt: string
  firstSeenBy: string
  lastSeenAt: string
  seenCount: number
  decision: 'added' | 'declined' | null
}

export interface BrowserBlockedHostRepository {
  /**
   * One report, in one transaction: a known host is counted again (a program sighting turns a picture row into a program
   * row, and an `added` picture row back to waiting); a new host is kept only while the domain has fewer than
   * `waitingCap` waiting. Answers the hosts that are waiting now and were not before (new, or asked again).
   */
  seen(companyId: string, site: string, found: readonly BrowserBlockedLoad[], by: string, at: string, waitingCap: number): string[]
  /** Every waiting row of the company (decision NULL), by domain and first sighting. */
  waiting(companyId: string): BrowserBlockedHostRow[]
  /** The row, or null. */
  get(companyId: string, site: string, host: string): BrowserBlockedHostRow | null
  /** Decide a waiting row of this kind (compare-and-set): false when it was not waiting with that kind any more. */
  decide(companyId: string, site: string, host: string, kind: BrowserBlockedKind, decision: 'added' | 'declined', by: string, at: string): boolean
}
