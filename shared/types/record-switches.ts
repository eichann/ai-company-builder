/**
 * Wire shapes of 「使う記録」 (which kinds of records a member uses; rule: shared/core/record-switches.ts).
 *
 *   GET /api/companies/:id/me/record-switches                      → MyRecordSwitches (any member, their own)
 *   PUT /api/companies/:id/me/record-switches { switch, value }    → MyRecordSwitches (400 bad body)
 *   GET /api/companies/:id/record-switch-defaults                  → RecordSwitchDefaults (any member)
 *   PUT /api/companies/:id/record-switch-defaults { switch, value } → RecordSwitchDefaults (owner / admin, else 403)
 *
 * An older server has none of them (404): the app then shows everything, as before.
 */
import type { RecordSwitch, RecordSwitchValue } from '../core/record-switches'

export type { RecordSwitch, RecordSwitchValue }

export interface RecordSwitchState {
  /** In force now: the member's choice, else the company's 最初の値. */
  value: RecordSwitchValue
  /** Shown to the member. */
  show: boolean
  /** Runs by itself for the member (read in, made by the AI on its own). */
  runs: boolean
  /** What the member chose; null = never chose (follows the company). */
  chosen: RecordSwitchValue | null
  companyDefault: RecordSwitchValue
}

export interface MyRecordSwitches {
  switches: Record<RecordSwitch, RecordSwitchState>
}

export interface RecordSwitchDefaults {
  /** What a member who never chose starts with. */
  defaults: Record<RecordSwitch, RecordSwitchValue>
  /** The caller may change them (owner / admin). */
  canEdit: boolean
  /** null while the company never set one. */
  updatedAt: string | null
  updatedBy: string | null
  updatedByName: string | null
  /**
   * Owner / admin only (absent for anyone else, and from an older server): how many members never chose each switch —
   * the people whose screen a change of the company's value changes (design 4-2 「○人の画面が変わります」).
   */
  following?: Record<RecordSwitch, number>
  /**
   * Owner / admin only (absent like `following`): how many members the company has — whose screens turning a kind's
   * feature off or on changes (「使わない」 ↔ the rest), those who chose for themselves included.
   */
  members?: number
}

/** PUT body of both. */
export interface RecordSwitchChange {
  switch: RecordSwitch
  value: RecordSwitchValue
}
