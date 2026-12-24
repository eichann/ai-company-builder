/**
 * Copies of records into ACB's own tab of a company spreadsheet (services/sheet-copies.ts): the admin's approved
 * destinations (never rewritten; ended once) and each copy (控え). Bound to one company (the company handle).
 * The cells sent (or found there already: unchanged) are kept only in `written` here, never in a log.
 */
export interface SheetDestinationRow {
  id: string
  pluginId: string
  sheet: string
  spreadsheetId: string
  /** The tab's own id inside the spreadsheet (stable across a rename). */
  tabId: number
  /** The declaration it was approved for (`sheetShape`): a different one lapses it. */
  shape: string
  /** Who could open the file when it was approved (a summary, JSON). */
  audience: string
  approvedBy: string
  approvedAt: string
  endedAt: string | null
  endedBy: string | null
  endReason: string | null
}

/** `checked`: an `unknown` copy a person looked at and settled (its screen comes later; the state is stored now). */
export const SHEET_COPY_STATES = ['pending', 'sending', 'applied', 'unchanged', 'failed', 'unknown', 'refused', 'checked'] as const
export type SheetCopyState = typeof SHEET_COPY_STATES[number]
/** Open: at most one per destination and record (pending, sending, unknown). */
export const OPEN_SHEET_COPY_STATES: readonly SheetCopyState[] = ['pending', 'sending', 'unknown']

export interface SheetCopyRow {
  id: string
  destinationId: string
  recordId: string
  /** The record's version whose values were sent (null while pending). */
  recordVersion: number | null
  state: SheetCopyState
  /** Why it was refused or failed: a code, never a value. */
  reason: string | null
  /** What asked for the copy (`correct`, `undo`, `operation`, …). */
  cause: string
  actorKind: 'human' | 'ai'
  actorId: string
  runId: string | null
  /** The row of ACB's tab written (null when appended and not known yet, or not sent). */
  rowNumber: number | null
  /** The cells sent (JSON), null until sending. */
  written: string | null
  createdAt: string
  settledAt: string | null
}

/** An admin's choice (or ACB taking it back) of whether a destination also takes the records only the business's viewers read. */
export interface SheetViewerChoice {
  allowed: boolean
  /** The admin, or `acb` (then with a reason). */
  by: string
  reason: string | null
  at: string
}

export interface SheetCopyRepository {
  /** The choice in force for a destination: the newest one; null = never made (off). */
  viewerChoice(destinationId: string): SheetViewerChoice | null
  /** Add a choice (never rewritten). */
  addViewerChoice(destinationId: string, choice: SheetViewerChoice): void
  /** Any destination of the company still approved (a cheap check before following a change). */
  anyLive(): boolean
  /** Every destination of the company still approved. */
  liveDestinations(): SheetDestinationRow[]
  /** Every destination of the company, approved or ended: the sweep looks after all their tabs (rows stay after an approval ends). */
  allDestinations(): SheetDestinationRow[]
  /** Any destination at all, approved or ended (a cheap check before a sweep). */
  anyDestination(): boolean
  /** Every destination of a plugin, approved or ended, newest first. */
  destinationsOf(pluginId: string): SheetDestinationRow[]
  /** An approved destination holds this tab of the file now (any company's: a tab is one place; only yes or no is told). */
  tabHeld(spreadsheetId: string, tabId: number): boolean
  /** Wanted copies (`pending`) written before `before` and never made (a stop cut them off), oldest first, at most `limit`. */
  stalePending(before: string, limit: number): SheetCopyRow[]
  /**
   * Copies whose cells may have left without an answer, oldest first, at most `limit`: `unknown` since before `before`
   * (when the answer was lost), and `sending` begun before `before` (a stop cut them off mid-send).
   */
  staleUnknown(before: string, limit: number): SheetCopyRow[]
  /**
   * The records of a destination whose values may be in its tab now: their latest copy that wrote or may have written
   * a row (applied, unchanged, checked, or any copy whose cells were about to leave) did not empty it (reason
   * `cleared`) — or that had a copy since `uncertainSince` whose cells left without a sure answer (it may still land
   * after the row was emptied). By record id after `after`, at most `limit` (a sweep pages through all of them).
   */
  recordsInTab(destinationId: string, after: string, limit: number, uncertainSince: string): string[]
  /**
   * The live records of `type` there already at `before`, by id after `after`, at most `limit`: whether the destination's
   * tab has (or may have) their row — their newest copy that wrote one, or is on its way, did not empty it.
   */
  recordsToFill(destinationId: string, type: string, before: string, after: string, limit: number): Array<{ recordId: string; there: boolean }>
  /** The destination in force for a plugin's sheet, or null. */
  liveDestination(pluginId: string, sheet: string): SheetDestinationRow | null
  destination(id: string): SheetDestinationRow | null
  /** Add an approval; false when one is already in force for the sheet or for the tab (end it first). */
  insertDestination(row: Omit<SheetDestinationRow, 'endedAt' | 'endedBy' | 'endReason'>): boolean
  /** End the destination in force (once); false when it was not in force. */
  endDestination(id: string, by: string, reason: string, at: string): boolean
  /** Add a copy; false when an open one already exists for the destination and record. */
  insertCopy(row: SheetCopyRow): boolean
  /** The open copy of a destination and record, or null. */
  openCopy(destinationId: string, recordId: string): SheetCopyRow | null
  /** The record's newest copy in a destination (any state), or null. */
  lastCopy(destinationId: string, recordId: string): SheetCopyRow | null
  /** Move a copy from one state to another (compare-and-set); false when it was not in `from` anymore. */
  moveCopy(id: string, from: SheetCopyState, to: Partial<Pick<SheetCopyRow, 'state' | 'reason' | 'recordVersion' | 'rowNumber' | 'written' | 'settledAt'>> & { state: SheetCopyState }): boolean
  /** A record's copies, newest first. */
  copiesOf(recordId: string, limit: number): SheetCopyRow[]
}
