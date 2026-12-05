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
  /**
   * The handover: true when the work has candidates. `takenRank` / `takenAt`: who took it (their rank in the list) and
   * when; null while no one has (it is then shown under the first candidate, its responsible member so far).
   */
  handover?: boolean
  takenRank?: number | null
  takenAt?: string | null
}

/** `GET /outside-works?scope=` (`&pluginId=`, `&before=`): newest first, 100 a page; `nextBefore` for the page after. */
export interface OutsideWorksPage {
  works: OutsideWorkView[]
  /** Absent from an older server (then: no further page). */
  nextBefore?: string | null
}

/**
 * One input of a work's write as its AI may fill it, from the business plugin installed when the run was claimed
 * (never from an outside answer). The subject and version inputs are left out: the server fills them. An input that
 * is not `required` may be left out (a `null` counts as left out); a text is 1–`CALL_TEXT_INPUT_MAX` characters.
 */
export interface OutsideWorkWriteInput {
  name: string
  /** The plugin's label for it; null when the declaration has none. */
  label: string | null
  kind: 'text' | 'number' | 'boolean' | 'date'
  required: boolean
  /** Text only: the values it may take. */
  choices?: string[]
  /** Numbers only: the bounds, inclusive. */
  min?: number
  max?: number
}

/** The write's inputs, in the claim's answer: the app builds the AI's write tool from them. */
export interface OutsideWorkWriteShape { inputs: OutsideWorkWriteInput[] }

/** One declared input of a read about nobody (a manual's search word, a page's number), as its AI tool takes it. */
export interface OutsideWorkContextInput extends Omit<OutsideWorkWriteInput, 'kind'> {
  kind: 'id' | 'text' | 'number' | 'boolean' | 'date'
}

/**
 * One read around a work (outside-works.md "Reads around a work"), in the claim's answer (`context`, absent from an
 * older server and for a kind without any): the app builds one AI tool per name, from the declaration the run is
 * pinned to (never from an outside answer). `POST /api/records-ai/outside-works/:workId/context/:name` reads it:
 * - `whose`: the work's person — no input (the server fills `{id}`);
 * - `from`: `{ id }` only, an id an earlier answer of the work showed (the server checks it was);
 * - `free`: about nobody — `{ input }` of `inputs` (a page's number as `input.id`), `cursor` on a list that has one.
 */
export interface OutsideWorkContextShape {
  name: string
  label: string
  kind: 'whose' | 'from' | 'free'
  inputs: OutsideWorkContextInput[]
  cursor: boolean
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
  /**
   * Why events do not become works now (null: they do). `backup-not-allowed`: a backup is skipped (they cannot read).
   * `auto-run-company-off` / `auto-run-member-off`: works are made, but the responsible member's AI does not start them.
   */
  problem: 'not-set' | 'off' | 'plugin-not-running' | 'responsible-not-allowed' | 'backup-not-allowed' | 'auto-run-company-off' | 'auto-run-member-off' | 'poll-failed' | 'daily-cap-reached' | null
  /** The handover (outside-works.md "The handover"): up to two backups after the responsible member, the wait in minutes. */
  backupUserIds?: string[]
  handoverMinutes?: number
}


/**
 * `GET /api/companies/:id/outside-work-counts?days=` (owners / admins): how the event-started works made on each company
 * day ended **as they stand now** (a later change moves an earlier day's count). Per kind of work; never a person, a
 * subject or a body. Outcome → reason → count (`shared/core/outside-work-outcomes.ts`).
 */
export type OutsideWorkOutcomeCounts = Record<string, Record<string, number>>
export interface OutsideWorkCountsView {
  /** The company days covered, oldest first (YYYY-MM-DD). */
  days: string[]
  kinds: Array<{ pluginId: string; work: string; label: string; total: OutsideWorkOutcomeCounts; byDay: Record<string, OutsideWorkOutcomeCounts> }>
}
