/**
 * How many times people pressed (段0 of 「慣れた仕事は、押さずに任せる」): counts of what is already recorded, for the
 * operator's read-only command (`cli/press-counts.ts`) alone — on no company handle, so nothing the server runs can reach
 * these whole-table reads. Totals only: `people` says how many different people a count is of, and **no person, record,
 * site, address or value leaves an adapter**. Who may see a count is services/press-counts.ts (a count of one person is
 * that person's own).
 */

/** A count and how many different people it is of. */
export interface PressCount { count: number; people: number }

/** Changes people made to records, per operation. Owner-only and members-only records are left out. */
export interface ScreenPressRow extends PressCount {
  /** The business plugin whose screen it came through; null: not marked (ACB's own screens, or before the mark existed). */
  plugin: string | null
  type: string
  action: string
  /** Those that confirmed what an AI had proposed, as the ledger marked them. */
  onProposal: PressCount
}

/** Which Skill, as the counts name it: its path and the first approval on record (a number that says no folder). */
export interface PressedSkill { path: string; firstApproval: number | null }

/** One write target of one version of a Skill: its place in the declaration (from 1). */
export interface PressedSend { skill: PressedSkill; declaration: string; send: number }

/** Presses of a send the person makes from ACB (`confirm: person`), with how they fell on people's days. */
export interface SendPressRow extends PressedSend, PressCount {
  /** Days × people with exactly one press of this send, and with more than one. */
  singleDays: number
  severalDays: number
}

export interface SendPressDayRow extends PressedSend, PressCount { day: string }

/** The card before a run starts, approved by a person. `skill` null: work without a Skill. */
export interface StartCardRow extends PressCount { skill: PressedSkill | null }

/** Presses that cover whole applications (1–5 on a card, or a list's rest). */
export interface ApplicationPressRow extends PressCount {
  /** The Skill whose run sent it; null: none did (pressed, never sent). */
  skill: PressedSkill | null
  list: boolean
  applications: number
}

export interface ScreenPressCounts {
  screens(companyId: string, since: string): ScreenPressRow[]
}

export interface BrowserPressCounts {
  sends(companyId: string, since: string): SendPressRow[]
  sendDays(companyId: string, since: string): SendPressDayRow[]
  startCards(companyId: string, since: string): StartCardRow[]
  applications(companyId: string, since: string): ApplicationPressRow[]
}
