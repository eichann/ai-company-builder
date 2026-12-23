/**
 * 「OK を省く」 (design 「承認から自動へ」 12/23; shared/core/ok-waivers.ts): the contract between the server
 * (`routes/approvals.ts`, services/ok-waivers.ts) and the app's card after an OK and its list 「OK を省いている決まり」.
 * Session only: the AI, a plugin's screen and a key never reach these.
 */
import type { OkRange } from '../core/ok-waivers'

/** A field a range bounds, in ACB's words (a choice's options by their labels). */
export interface OkRangeField {
  field: string
  label: string
  kind: 'number' | 'date' | 'choice'
  money: boolean
  /** A choice's options and their labels (only those the declaration lets be skipped). */
  options?: Array<{ value: string; label: string }>
}

/** Asked right after the person gave this rule's OK (the approve's answer carries it): what the past OKs were. */
export interface OkWaiverAskView {
  type: string
  /** The type's name for people (「見積」). */
  typeLabel: string
  rule: string
  /** The rule's own words (「15% を超える割引」). */
  say: string
  count: number
  firstAt: string
  lastAt: string
  /** How many people asked for those OKs. */
  requesters: number
  /** The proposed range (the highest value OK'd per field) and the most OKs on one day. */
  range: OkRange
  perDay: number
  /** The widest the declaration allows (a number may be changed within it, on the spot). */
  upTo: OkRange
  perDayMax: number
  fields: OkRangeField[]
}

/** One write that skipped the OK, as the viewer reads it now (a record they cannot read is left out, uncounted). */
export interface OkWaiverUseView {
  recordId: string
  /** The version that write made, and the record's version now (［元に戻す］ sends both). */
  version: number
  versionNow: number
  title: string
  at: string
  /** The range's fields as that record holds them now. */
  values: Record<string, string | number | boolean | null>
  undone: boolean
}

export interface OkWaiverView {
  id: string
  type: string
  typeLabel: string
  rule: string
  say: string
  range: OkRange
  perDay: number
  upTo: OkRange
  perDayMax: number
  fields: OkRangeField[]
  grantedAt: string
  /** Member id; the app shows the name from its member list. */
  grantedBy: string
  mine: boolean
  grantedHow: 'card' | 'list' | 'setup'
  endedAt: string | null
  /** Why it ended, as a plain sentence (null while in force). */
  endedText: string | null
  /** Writes of the last 7 days that skipped the OK through it, newest first. */
  uses: OkWaiverUseView[]
}

export interface OkWaiverList {
  waivers: OkWaiverView[]
  /** An owner / admin: may stop every waiver of the company at once. */
  mayStopAll: boolean
}
