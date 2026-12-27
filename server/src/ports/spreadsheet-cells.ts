/**
 * The cells of ACB's own tab in a company spreadsheet, reached with one member's own permission
 * (services/sheet-copies.ts). The core speaks of a file, a tab (by its own id) and rows of cells; how the outside
 * spreadsheet speaks is the implementation's (adapters/google-sheet-cells.ts), whose calls pass the relay's checks for
 * a member's own permission (services/google-relay.ts `coreCall`: the admin's stops, the AI emergency stop, the cap).
 */
import type { FileAudience, FileOwnership } from '../../shared/core/google-relay'
import type { SendFailureKind } from '../../shared/core/send-outcome'
import type { SheetCell } from '../../shared/core/plugin-sheets-declaration'

export interface SheetCaller {
  companyId: string
  /** Whose own permission the calls use: the person, or the owner of the AI's run. */
  userId: string
  /** The copy is an AI's (its run's): the member's emergency stop applies (a read with 読み取り, a write with 書き込み). */
  ai: boolean
  /**
   * ACB looking after a tab by itself: who opens the file, reading the tab, emptying rows (never writing a value). Counted
   * apart from the member's own day, a small share per tab (this names it: the approved destination's id), so a day used
   * up never leaves rows in sight that must go.
   */
  upkeep?: string
  /** What the call is for, in the log's operation name only; absent: a sheet copy. */
  purpose?: 'append'
}

/**
 * Why a call did not go as asked, in the one set of words for a send (shared/core/send-outcome.ts): not-sent — nothing
 * left ACB (a switch is off, no permission, stopped); refused / rate-limited — the outside said no or not now;
 * server-error / unknown — it may have reached the outside (a write is then never re-sent blindly: ask
 * `mayHaveLeft(sendOutcomeOf(f))`).
 */
export interface SheetCallFailure {
  ok: false
  kind: SendFailureKind
  /** A code for the record and the log, never a value. */
  reason: string
}

/** A tab of a file: its own id, its name, and how many columns it has. */
export interface SheetTab { id: number; title: string; columns: number }
/** A file as the member sees it: its name and its tabs in their order, and whether the company holds it (`fileOwnership`). */
export interface SheetFile { ownership: FileOwnership; title: string; tabs: SheetTab[] }

/** A cell read back: a number, a text, or empty. */
export type SheetValue = number | string

export interface SheetCells {
  /**
   * Who can open the file now, read fresh (never from a cache): the file's own permissions and, for a shared drive's
   * file, its members (`fileAudience`). A group passes only when it is one of `approvedGroups`; `groups` lists those seen.
   */
  audience(caller: SheetCaller, spreadsheetId: string, approvedGroups: readonly string[]): Promise<({ ok: true } & FileAudience) | SheetCallFailure>
  /** Whose the file is, its name and its tabs, read fresh. */
  about(caller: SheetCaller, spreadsheetId: string): Promise<({ ok: true } & SheetFile) | SheetCallFailure>
  /** Every row of the tab, from its first column to `width` columns (values as stored, not as shown); null when the tab is gone. */
  readCells(caller: SheetCaller, spreadsheetId: string, tabId: number, width: number): Promise<{ ok: true; rows: SheetValue[][] | null } | SheetCallFailure>
  /**
   * Write rows of the tab in one call: each at its row (0 = the header row), or appended after the last row. Every
   * cell is sent as a plain value. `beforeSend` is asked right before the call leaves (nothing awaited after it):
   * false → not sent.
   */
  writeCells(
    caller: SheetCaller, spreadsheetId: string, tabId: number,
    rows: Array<{ at: number | 'append'; cells: readonly SheetCell[] }>, beforeSend: () => boolean,
  ): Promise<{ ok: true } | SheetCallFailure>
  /**
   * Add ACB's own tab to the file, with the id the caller chose (a retry after a lost answer asks for the same one: read
   * it first with `readCells`), named the first of `titles` the file does not use yet, warning whoever edits it by hand (a warning, not a lock: members' own
   * copies still write). `beforeSend` as for `writeCells`.
   */
  addTab(caller: SheetCaller, spreadsheetId: string, tabId: number, titles: readonly string[], beforeSend: () => boolean): Promise<{ ok: true } | SheetCallFailure>
  /** The file a link the admin pasted points at (its id), or null when it is not a spreadsheet's link. */
  fileOf(link: string): string | null
  /** The tab the link opens (its id), or null when it names none. */
  tabOf(link: string): number | null
  /** The link that opens the file at the tab. */
  linkOf(spreadsheetId: string, tabId: number): string
}

/**
 * Only adding below a table a person keeps: no row is addressed, so nothing that is there can be
 * written over, and ACB's own tab is neither made nor emptied. The composition root makes it from `SheetCells`.
 */
export interface SheetRowsBelow extends Pick<SheetCells, 'about' | 'audience' | 'readCells' | 'fileOf' | 'tabOf' | 'linkOf'> {
  /** Add rows after the tab's last row with anything in it, all in one call: all of them or none. `beforeSend` as for `writeCells`. */
  addBelow(caller: SheetCaller, spreadsheetId: string, tabId: number, rows: ReadonlyArray<readonly SheetCell[]>, beforeSend: () => boolean): Promise<{ ok: true } | SheetCallFailure>
}
export function rowsBelow(cells: SheetCells): SheetRowsBelow {
  return {
    about: cells.about, audience: cells.audience, readCells: cells.readCells, fileOf: cells.fileOf, tabOf: cells.tabOf, linkOf: cells.linkOf,
    addBelow: (caller, spreadsheetId, tabId, rows, beforeSend) => cells.writeCells(caller, spreadsheetId, tabId, rows.map(row => ({ at: 'append', cells: row })), beforeSend),
  }
}

/** The largest tab id a file takes (tab ids are chosen by ACB: 0 … this). */
export const MAX_SHEET_TAB_ID = 2 ** 31 - 1
