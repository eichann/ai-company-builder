/**
 * Approval requests (承認のお願い, milestone 4 G6, `.claude/rules/approvals.md`):
 * the API contract between the server (`routes/approvals.ts`) and the app's
 * core-drawn card (`client/src/features/chat/components/ApprovalCard.tsx`).
 * People are named by member id; the app shows their display names from its
 * own member list.
 */
import type { SendState } from '../core/send-outcome'
import type { ApproverRule } from '../core/approvals'
import type { PluginFieldValue } from './plugins'
import type { GlanceMark } from '../core/approval-glance'
import type { ViewersLabel } from '../core/viewers'

/** The request's state: the closed set of shared/core/approval-machine.ts (where it moves, and only there). */
export type { ApprovalState } from '../core/approval-machine'
import type { ApprovalState } from '../core/approval-machine'

/** One field of the fixed content, in ACB's words (labels and shown values from the record's type). */
/** A state change's shown value when the type names that state nowhere: the app puts its own word for it, if any (thing-words). */
export const STATE_UNNAMED = '（名前のない状態）'

export interface ApprovalFieldView {
  field: string
  label: string
  before: PluginFieldValue
  after: PluginFieldValue
  /** A choice by its label (「A（高）」), else the value as text. */
  beforeShown: string
  afterShown: string
  /** For two numbers with a non-zero before: the change in percent, rounded to one decimal (+25, -12.5). */
  changePercent: number | null
  /**
   * Why the card puts it on top (shared/core/approval-glance.ts): a rule asking the OK speaks of it, money, the state, a
   * link; absent or null: it folds below with the other changes (absent from an older server: nothing folds).
   */
  mark?: GlanceMark | null
  /** Money with a number before and after: the difference as money (「+150,000円」「−150,000円」); else absent. */
  diffShown?: string | null
}

/** An earlier approval of the same kind in the same department (前例), as far as the viewer may read. */
export interface ApprovalPrecedent {
  approvalId: string
  /** When it was decided (approved / sent back / …). */
  at: string
  state: ApprovalState
  fields: Array<{ label: string; beforeShown: string; afterShown: string }>
  /** The approver's (or sender-back's) reason. */
  reason: string | null
  /** What the record holds now for those fields (その後), when the viewer may read it. */
  nowShown: Array<{ label: string; shown: string }> | null
}

/** A reference shown with the request (材料), re-checked for the viewer's access every time. */
export interface ApprovalMaterial {
  kind: 'record' | 'meeting'
  recordId: string
  title: string
  /** The record's version the request was made on (record), else null. */
  version: number | null
}

/**
 * What a create prepared from a meeting is joined to (server/src/services/create-join.ts). Pending: only for who may
 * approve it now, with their own rights; `digest` goes back with the approve (`join`), and only what it stands for is
 * joined — without it (an older app, the phone, a set) the record is made and nothing is joined. Approved: whether the
 * meeting belongs to the made record now (`digest` null).
 */
export interface ApprovalJoin {
  meetingId: string
  meetingTitle: string
  /**
   * `link` — approving links it (approved: it is not linked, and the viewer may choose); `not-yours` — its own people
   * choose; `taken` — it belongs to something already; `linked` — it belongs to the made record.
   */
  meeting: 'link' | 'not-yours' | 'taken' | 'linked'
  /** The made record's kind (「案件」). */
  typeLabel: string
  /** `link`: who will read part of the meeting. */
  viewers: ViewersLabel | null
  /** The meeting's 相手, written into the new record under this label; null: left empty. */
  counterpart: { label: string; title: string } | null
  digest: string | null
}

/** Refusing an approve whose card showed another joining than the one it would do now (409 JOIN_CHANGED; nothing sent). */
export const JOIN_CHANGED_TEXT = '会議のつなぎ先か、見られる人が変わりました。もう一度確かめてから承認してください'

export interface ApprovalView {
  id: string
  state: ApprovalState
  /** The approval record's version (informational; the server compares its own). */
  recordVersion: number
  pluginId: string
  operation: string
  /** The operation by its label (「案件の欄を書き換える」), else its name. */
  operationLabel: string
  /** The outside system's name (HubSpot). */
  systemLabel: string
  /** The record the request is about (null for a create of a new record). */
  recordId: string | null
  recordTitle: string | null
  changes: ApprovalFieldView[]
  /**
   * The request's content is left out because the viewer does not read its record now (the card says so; approving is
   * refused). `recordGone`: because the record is gone. Absent
   * otherwise and from an older server.
   */
  contentHidden?: true
  recordGone?: true
  /** A create: what would be made (null too when it is added to a record the viewer does not read now, as `changes` is empty). */
  create: { title: string; fields: Array<{ label: string; shown: string }> } | null
  /** A create of a record, while pending: similar records already in ACB that the viewer may read (design §6-3, plugins.md "Similar records"), so a duplicate is noticed before approving; null otherwise. */
  similar: SimilarRecords | null
  /**
   * A create of a record, while pending: other pending requests to create one that the viewer may
   * read — from the same source, or with a word of the title in common — so two requests for the
   * same new record are noticed (approvals.md "One pending create per source"); absent from an older server.
   */
  similarRequests?: SimilarRequest[] | null
  /** A create prepared from a meeting: what it is joined to; absent or null: nothing to say (and from an older server). */
  join?: ApprovalJoin | null
  /** Where the request came from: the quote of a meeting's minutes (when the viewer may read the meeting, its title too). */
  basis: { meetingId: string | null; meetingTitle: string | null; quote: string | null }
  precedents: { total: number; items: ApprovalPrecedent[] }
  materials: ApprovalMaterial[]
  /** The AI's (or requester's) proposed reason: a draft for the approver, not authority. */
  proposedReason: string | null
  /** The quote or the reason is left out: the viewer is not known to read the meeting it rests on now. Says no more. */
  reasonHidden?: true
  requestedBy: string
  /** Whether the request came from the requester's AI. */
  requestedByAi: boolean
  /** The person asked to approve (member id). */
  approver: string | null
  /** `role` (plan C3): a business role's holders approve — `approverRole` names it, the label is the role's. */
  approverRule: ApproverRule | 'role'
  approverRole?: string | null
  approverRuleLabel: string
  /** The fixed content's hash and version: the approve button sends this hash back. */
  hash: string
  version: number
  createdAt: string
  /** The viewer may approve or send back now (a person who qualifies, state pending). */
  viewerMayApprove: boolean
  /** The viewer asked for it (may withdraw while pending or sent back). */
  viewerIsRequester: boolean
  /** How it ended (state other than pending). */
  /** `onBehalfOf`: the person decided as the delegate of this absent member (「代わりに承認（本来は X）」). */
  outcome: { at: string; by: string; onBehalfOf: string | null; note: string | null; resultOperationId: string | null } | null
  /** 「管理する人に頼む」: the Skill asked to be shared (absent for a plugin's operation and from an older server). */
  skill?: SkillShareView | null
  /**
   * An OK asked for an action on a record of an ACB type (its rules with `ok_by`): each rule's own words. Approving runs
   * the action once, as the one who asked (absent for the other kinds and from an older server).
   */
  okRequest?: { says: string[] } | null
  /**
   * What the card puts on top (an OK asked for an action on a record; absent for the other kinds and from an older
   * server): the reasons are the rules' own words, each once, of the rules as written when it was asked; `rulesChanged`
   * — a rule was written otherwise since (its words are not told: they may no longer be why); `steady` — a field a rule
   * speaks of that the request does not change, with its value now (while pending), so a rule is never shown by half.
   * Empty for a viewer who does not read the record now.
   */
  glance?: {
    reasons: string[]; rulesChanged: boolean; steady: Array<{ field: string; label: string; shown: string }>
    /** false: keep every change in sight (a write to an outside system whose request also gives a rule's OK); absent: fold. */
    fold?: false
  } | null
}

/** One existing record that looks like the one a create would make (never one the viewer cannot read). */
export interface SimilarRecord {
  recordId: string
  title: string
  /** The declared status field's label (`similar.status`, e.g. the stage), else the record's state; null when unknown. */
  status: string | null
  /** The record's `assignee` (member id), when its type has one. */
  assignee: string | null
  /** When it last changed (ISO). */
  updatedAt: string
  /** Why it is shown: the same 相手 (名寄せ), the title's words, or the outside system's search. */
  matchedBy: 'counterpart' | 'name' | 'outside'
}

export interface SimilarRecords {
  /** At most `SIMILAR_MAX`, the same 相手 first. */
  items: SimilarRecord[]
  /** The record type's label (「案件」), for 「これと同じ案件です（作らない）」. */
  typeLabel: string
  /** Whether the outside system was asked too: `unavailable` = it could not be asked now (only ACB's records are shown). */
  outside: 'checked' | 'not-asked' | 'unavailable'
}

/** At most this many similar records are shown. */
export const SIMILAR_MAX = 5

/** Another pending request to create a record (never one the viewer cannot read). */
export interface SimilarRequest {
  approvalId: string
  /** What it would make (the create's title). */
  title: string
  /** Who asked (member id). */
  requestedBy: string
  createdAt: string
  /** From the same meeting (the same source) as this request. */
  sameSource: boolean
}

/** What 「これと同じ…です（作らない）」 answers (POST …/approvals/:id/same-as). */
export interface SameAsResult {
  approval: ApprovalView
  /** The request's meeting now belongs to that record (`linked`), could not be (`not-linked`: not a まとまり, or not the viewer's to choose), or was not asked. */
  meeting: 'linked' | 'not-linked' | 'not-asked'
}

export interface ApprovalListItem {
  id: string
  state: ApprovalState
  operationLabel: string
  recordTitle: string | null
  /** One line: 「金額 120万円 → 150万円」. */
  summary: string
  requestedBy: string
  approver: string | null
  createdAt: string
  viewerMayApprove: boolean
}

/** The answer of a plugin operation that needed approval: the request was made (202). */
export interface ApprovalRequested {
  outcome: 'approval-requested'
  approval: ApprovalView
  /** true when an identical pending request already existed (nothing new was made). */
  existing: boolean
  /**
   * Someone else's pending request on the same source answered instead (one pending create per
   * source, among people who can read it): who asked (member id), and the sentence
   * 「すでに〇〇さんがお願いを出しています」.
   */
  alreadyRequestedBy?: string
  note?: string
}

/** 「すでに〇〇さんがお願いを出しています」 (`name` null: 「ほかの人」). */
export function alreadyRequestedText(name: string | null): string {
  return `すでに${name ? `${name}さん` : 'ほかの人'}がお願いを出しています。新しいお願いは作らず、そのお願いにまとめました。`
}


/** The words the card shows when the fixed content changed before approving (409 CONTENT_CHANGED). */
export const CONTENT_CHANGED_TEXT = '内容が変わりました。もう一度確かめてください'

/** The Skill a 「管理する人に頼む」 request fixes, as the card shows it (approvals.md "Skills asked to be shared"). */
export interface SkillShareView {
  /** The department folder it goes to, null = the company's top. */
  place: string | null
  name: string
  /** The listing's sha256 (`shelfListing`): what the approver's app checks the files against. */
  version: string
  /** Every file in full, as fixed (a Skill whose files cannot all be shown is never asked: `skillShareShowProblem`). */
  files: Array<{ path: string; size: number; text: string }>
  /** The approver's app placed it (the ledger's `skill_placed`). */
  placed: boolean
  /** A newer request for the same place and name was approved: this one is never placed again. */
  superseded: boolean
  /** Approved, not placed, not superseded, and the viewer may place it: the card offers ［もう一度置く］. */
  viewerMayPlace: boolean
}

/**
 * The header an app sends to say which kinds of approval cards it can show (`APPROVAL_KIND_SKILL_SHARE`): a request
 * of another kind is not offered to an app that does not say it (an older app would approve without placing).
 */
export const APPROVAL_KINDS_HEADER = 'X-ACB-Approval-Kinds'
export const APPROVAL_KIND_SKILL_SHARE = 'skill-share'
/**
 * Sent by the phone page (server/src/phone/) on an approve whose card it drew with the OK's reasons (`okRequest.says`)
 * above the button: that press may give the OK, as an app from `OK_REASONS_APP_VERSION` on. Never sent by a page that
 * did not draw them (a cached page from before has no such word: refused as before).
 */
export const APPROVAL_KIND_OK_REASONS = 'ok-reasons'

/** The kinds an `APPROVAL_KINDS_HEADER` value names (comma separated; unknown ones ignored). */
export function approvalKindsOf(header: string | undefined | null): { skillShare: boolean; okReasons: boolean } {
  const kinds = (header ?? '').split(',').map(k => k.trim())
  return { skillShare: kinds.includes(APPROVAL_KIND_SKILL_SHARE), okReasons: kinds.includes(APPROVAL_KIND_OK_REASONS) }
}

/** GET …/skill-asks/:approvalId/files: the fixed files, for whoever may approve (to place them). */
export interface SkillShareFiles {
  approvalId: string
  hash: string
  /** pending (to approve, then place) or approved (placing again after a placement that failed). */
  state: 'pending' | 'approved'
  place: string | null
  name: string
  version: string
  files: Array<{ path: string; sha256: string; base64: string }>
}

/** One of the member's own 「管理する人に頼む」 (the newest per place and name): its state on the Skill screen. */
export interface MySkillAsk {
  approvalId: string
  place: string | null
  name: string
  version: string
  state: ApprovalState
  /** The approver's reason when sent back (「断る」), else null. */
  reason: string | null
  at: string
}

/**
 * 「見込みの金額はまとめて承認」 (shared/core/money-batch.ts; services/approval-batches.ts): the small money changes waiting
 * for the viewer, one card per window (a day, a week). Each item is an ordinary approval request; the card only lets the
 * approver decide several at once with one reason.
 *   GET  /approval-batches                         the viewer's cards
 *   POST /approval-batches/:key/approve   { items: [{ id, hash }], reason }   approve all or some (each its own hash)
 *   POST /approval-batches/:key/send-back { ids, reason }                     send some back
 */
export interface ApprovalBatchItem {
  approvalId: string
  /** The hash the card shows: approving sends it back, so only what was shown is approved. */
  hash: string
  recordId: string | null
  recordTitle: string | null
  changes: ApprovalFieldView[]
  requestedBy: string
  requestedByAi: boolean
  /** The requester's (or their AI's) reason, as written. */
  proposedReason: string | null
  /** As the card's (`ApprovalView`): whom to ask is said instead. */
  reasonHidden?: true
  createdAt: string
}

export interface ApprovalBatchCard {
  /** `day:2026-12-20` / `week:2026-12-14` (the window and its first day). */
  key: string
  /** 「12月20日の分」. */
  title: string
  /** The oldest 50 (one press decides at most 50); `total` says how many are waiting in all. */
  items: ApprovalBatchItem[]
  total: number
}

/** What happened to one item of a batch: approved and sent, or why not. `send`: 送れた / 送れていない / 分からない. */
export interface ApprovalBatchResult {
  approvalId: string
  /**
   * approved — approved, and it went out; failed — approved, but it did not go out or it is not known whether it did (never
   * sent again by ACB); stale — what was approved no longer matched (nothing sent); not-in-batch — no longer small enough or
   * not this card's (nothing done: approve it on its own); refused — nothing done (the reason in `error`, still pending
   * when it was); sent-back — sent back to the requester.
   */
  result: 'approved' | 'failed' | 'stale' | 'not-in-batch' | 'refused' | 'sent-back'
  /** Not settled by this press and still waiting: 分からない (another approval of it may be sending), never 送れていない. */
  send: SendState
  error: string | null
}
