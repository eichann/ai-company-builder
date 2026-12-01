/**
 * Wire shapes of outside works (`.claude/rules/outside-works.md`): a work and who a kind of work's events go to.
 *
 *   GET  /api/companies/:id/outside-works?scope=mine|all             → { works: OutsideWorkView[] }
 *   GET  /api/companies/:id/outside-work-routes                       → { routes: OutsideWorkRouteView[] } (owners / admins)
 *   PUT  /api/companies/:id/plugins/:pluginId/works/:work/route { responsibleUserId, enabled, dailyCap? } → the same
 *   POST /api/companies/:id/outside-works/:workId/close               → OutsideWorkView (「片付け」)
 *
 * Operational facts only: ids, states, times; never a body.
 */
export interface OutsideWorkView {
  id: string
  pluginId: string
  work: string
  label: string
  subject: string
  responsibleUserId: string
  state: string
  /** Why it stopped: the outside's refusal code, `moved-again` after the one regeneration, `unknown-result`. */
  stopCode: string | null
  /** The sentence for people. */
  status: string
  attempt: number
  /** Read since the work (or its regeneration) began: a write may be made now. */
  readyToWrite: boolean
  createdAt: string
  updatedAt: string
  /** An event started it, or a person. */
  startedBy: 'event' | 'person'
  closedBy: string | null
  closedAt: string | null
}

/** Who the works of a kind's events go to, as an owner / admin sees it. */
export interface OutsideWorkRouteView {
  pluginId: string
  work: string
  label: string
  startOn: string[]
  responsibleUserId: string | null
  enabled: boolean
  enabledAt: string | null
  /** Works its events start per company day at most; `madeToday` of them so far; `waiting`: events not taken yet. */
  dailyCap: number
  madeToday: number
  waiting: number
  /** Why events do not become works now (null: they do). */
  problem: 'not-set' | 'off' | 'plugin-not-running' | 'responsible-not-allowed' | 'daily-cap-reached' | null
}

