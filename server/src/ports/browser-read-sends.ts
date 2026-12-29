/** Storage of the kept read sends (services/browser-read-sends.ts). */
export interface BrowserReadSendRow {
  id: string
  companyId: string
  userId: string
  site: string
  withinKey: string
  host: string
  path: string
  rule: string
  shapeKey: string
  createdAt: string
}

export interface BrowserReadSendRepository {
  /**
   * Keeps the row. The same shape already kept: nothing changes ('kept'). `cap`: the member's rows on the site, at most
   * ('full': nothing written). Counted and written as one.
   */
  add(row: BrowserReadSendRow, cap: number): 'added' | 'kept' | 'full'
  ofMember(companyId: string, userId: string): BrowserReadSendRow[]
  ofCompany(companyId: string): BrowserReadSendRow[]
  byId(companyId: string, id: string): BrowserReadSendRow | null
  remove(companyId: string, id: string): void
  forgetOfMember(companyId: string, userId: string, site: string): void
  /** Everyone's rows of these sites, and every row that sends to one of these hosts. */
  forget(companyId: string, sites: readonly string[], hosts: readonly string[]): void
}
