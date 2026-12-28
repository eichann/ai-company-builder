/**
 * Wire shapes of 「画面に出す物」 (which kinds of records a member uses; rule: shared/core/record-switches.ts).
 *
 *   GET /api/companies/:id/me/record-switches                      → MyRecordSwitches (any member, their own)
 *   PUT /api/companies/:id/me/record-switches { switch, value }    → MyRecordSwitches (400 bad body)
 *   GET /api/companies/:id/record-switch-defaults                  → RecordSwitchDefaults (any member)
 *   PUT /api/companies/:id/record-switch-defaults { switch, value } → RecordSwitchDefaults (owner / admin, else 403)
 *   PUT /api/companies/:id/record-use { switch, use }               → RecordUseView (owner / admin, else 403)
 *
 * An older server has none of them (404): the app then shows everything, as before.
 */
import type { RecordSwitch, RecordSwitchValue } from '../core/record-switches'
import type { FeaturesView } from './features'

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
  /**
   * Off (`runs` false), yet work the company marked as required still runs for the member for this kind
   * (`REQUIRED_WORK_NOTE`). Absent from an older server, and when nothing required runs for them. Never a name.
   */
  requiredRuns?: boolean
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

/**
 * PUT /api/companies/:id/record-use { switch, use } (owner / admin): one kind's choice in 「使う機能」 — its feature and
 * its 最初の値 written together (rule: shared/core/record-use.ts). Answers both views after.
 */
export interface RecordUseChange {
  switch: RecordSwitch
  use: RecordSwitchValue | 'unused'
}

/**
 * 会社が必須にする仕事 (owner decision 2026-12-17):
 *   GET /api/companies/:id/required-work                          → RequiredWorkView (owner / admin, else 403)
 *   PUT /api/companies/:id/required-work { kind, id, required }   → RequiredWorkView (owner / admin; 400 bad body, 404 no such work)
 * Required work keeps running for a member who turned its kind of record off. Default: not required.
 */
export interface RequiredWorkItem {
  kind: 'job' | 'plugin-step'
  /** A job's id, or `<pluginId>__<step>`. */
  id: string
  name: string
  required: boolean
}

export interface RequiredWorkView {
  work: RequiredWorkItem[]
}

export interface RequiredWorkChange {
  kind: 'job' | 'plugin-step'
  id: string
  required: boolean
}

export interface RecordUseView {
  features: FeaturesView
  defaults: RecordSwitchDefaults
}
