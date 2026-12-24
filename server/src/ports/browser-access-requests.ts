/**
 * One company's 「サイトを使えるようにする」 requests — from its handle (`CompanyData`), every method limited to that company.
 * Rules: services/browser-access-requests.ts.
 */
export interface BrowserAccessRequestRow {
  id: string
  userId: string
  sites: Array<{ host: string; level: 'read' | 'write'; purpose: string }>
  /** The asker's PC registration (`browser_devices.id`). */
  deviceId: string
  /** Digest of what is asked, by whom: the same open ask is one request. */
  content: string
  state: 'pending' | 'applied' | 'declined' | 'withdrawn'
  requestedAt: string
  decidedBy: string | null
  decidedAt: string | null
}

export interface BrowserAccessRequestRepository {
  insert(row: BrowserAccessRequestRow): void
  byId(id: string): BrowserAccessRequestRow | null
  /** The pending ones first, newest first within each; at most `limit`; only `userId`'s when given. */
  list(limit: number, userId?: string): BrowserAccessRequestRow[]
  /** pending → applied / declined / withdrawn (compare-and-set); true for the one caller that moved it. */
  decide(id: string, state: 'applied' | 'declined' | 'withdrawn', by: string, at: string): boolean
}
