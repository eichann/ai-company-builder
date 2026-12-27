/**
 * What the operations door answers a plugin's screen, for the bridge's read and outside-write operations (the shapes
 * `operations-contract.json` names in words). One copy: the server's operations answer with these
 * (server/src/services/operations/operation.ts re-exports them) and the plugin kit's practice bridge builds its
 * answers to them (plugin-kit/src/fake-bridge.ts), so a screen tested on the kit meets exactly what the app hands it.
 * Released screens read these: grow them only with fields old screens can ignore.
 */
import type { LedgerCause, LedgerValue } from '../core/record-ledger'

/** One linked record as a heading: what it is, its title, when it last changed, its state. */
export interface LinkedHeading {
  id: string
  /** The record's type, for the screen's own choices; people read `kindLabel`. */
  kind: string
  kindLabel: string
  title: string
  at: string
  state: string | null
  stateLabel: string | null
}

/** One approval request about a record, as a plugin's screen is told of it. */
export interface ApprovalStatusLine {
  id: string
  /** The plugin's operation asked, or the action an OK was asked for from its screen (`records.request_ok`). */
  operation: string
  state: string
  askedAt: string
  /** The fields asked and the values asked (null with `hands.bridge` written: the card is the core's to show). */
  input: { fields: Record<string, string | number | boolean | null> } | null
  /** While pending: the names of those who may approve it now. */
  waitingFor: string[]
  /** While pending, an action's OK only: the record, its rules or the plugin changed since, so an approval would write nothing; ask again. */
  outdated?: true
  /** Once decided: who decided and when; `note` their words (not with `hands.bridge` written). */
  byName?: string
  at?: string
  note?: string
}

/** How one write ended at one place: done, failed, not known, still on its way, or not tried (the one before failed). */
export type WriteResult = 'done' | 'failed' | 'unknown' | 'waiting' | 'skipped'
export interface RecordHistoryEntry {
  id: string
  at: string
  /** The plugin's operation (`update_deal`), or `undo`. */
  operation: string
  /** A person, or their AI. */
  by: 'person' | 'ai'
  /** Their name, only when they read the record now; else null. */
  byName: string | null
  /** The handed fields it wrote (names only). */
  fields: string[]
  /** ACB's record before → after, of the handed fields only, as the record's 経緯 shows them to this reader (empty: not in ACB yet). */
  changes: Array<{ field: string; before: LedgerValue; after: LedgerValue }>
  /** The reason written with the change (its 経緯's note); null when ACB's record has no entry for it. */
  note: string | null
  /**
   * An approved change: who approved it (null: not named to this reader) and their words (null: none apart from `note`,
   * or not shown), beside the change's own reason in `note`. Added later: absent from an older server.
   */
  approved?: { byName: string | null; note: string | null }
  /** The records the change named as its source (its materials), each one this reader reads now. */
  from: string[]
  /** The outside system first, then ACB's record. */
  targets: [{ place: 'outside'; label: string; result: WriteResult }, { place: 'acb'; result: WriteResult }]
  /** The whole change goes back now with ［元に戻す］ (records.undo without `fields`): the undo's own rule, the outside value asked at the press. */
  undoable: boolean
  /**
   * Each field of it that goes back on its own (records.undo with `fields: [field]`), by the same rule: a field changed
   * since, or one that needs approval to go back, is left out. Added later: absent from an older server.
   */
  undoableFields?: string[]
}
/** Where the record's newest version stands in one of the plugin's company spreadsheets (services/sheet-copies.ts `statusOf`). */
export interface RecordSheetStatus {
  /** The sheet's own label (係数表). */
  label: string
  /** copied: its newest version is there; behind: not yet (an import, or a copy that did not go); on-its-way; unsure: a copy's answer was lost. */
  status: 'copied' | 'behind' | 'on-its-way' | 'unsure'
}
/**
 * `sheets` came after released apps read this answer: optional, so they read it as before (operations contract). So is
 * `sheetsLeftOut` (later still): the labels of the sheets this record is not copied into because only some may see it.
 */
export interface RecordHistoryAnswer { entries: RecordHistoryEntry[]; sheets?: RecordSheetStatus[]; sheetsLeftOut?: string[] }

/** One change of a record's own 経緯 a screen is told of (`records.trail`). */
export interface RecordTrailEntry {
  /** The record's version this change made. */
  version: number
  at: string
  /** The type's action (`set_confidence`) or the core's own (`create`, `undo`). */
  action: string
  /** Who caused it (shared/core/record-ledger.ts `ledgerCause`): a person, through a plugin's screen, their AI, a run, the server, outside. */
  by: LedgerCause
  /** A person's or an AI's owner's name, only when they read the record now; else null. */
  byName: string | null
  /** The handed fields' and the state's values before → after, as the 経緯 shows them to this reader. */
  changes: Array<{ field: string; before: LedgerValue; after: LedgerValue }>
  /** The reason written with it; null unless every field it changed is shown here. */
  note: string | null
  /** The records it named as its source, each one this screen may open now. */
  from: string[]
}
export interface RecordTrailAnswer { entries: RecordTrailEntry[]; more: boolean }

export interface ChangesAnswer {
  changed: Array<{ id: string; type: string; version: number }>
  /** Where the next call starts (opaque: pass it back as given); the same when nothing changed. */
  cursor: string
  /** More changed than one answer holds: call again with `cursor`. */
  more: boolean
}

/** A write's answer to a screen: its id and where it stands (never the values before or the card), and the record's version. */
export interface OutsideWriteAnswer {
  operation: { id: string; state: string; undoable: boolean } | null
  record: { id: string; version: number } | null
}

/** A document filled from a record (`compute.document`): the page, the name it is kept under, and what it was made from. */
export interface FilledDocument {
  html: string
  name: string
  from: { recordId: string; version: number; pluginVersion: string; compute: string }
}
