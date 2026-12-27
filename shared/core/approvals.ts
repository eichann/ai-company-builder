/**
 * Approval requests with fixed content (design 節目4 §3-4, N7): the one copy
 * of who may approve and of the content an approval fixes, for the server
 * (approvals service), the app (the core-drawn card) and the admin console.
 *
 * - Approving is a person's act through their session only; an AI, a rule,
 *   an admin-API key or Slack has no way in (design §4-3). That is the
 *   server's routes; this module only says who qualifies.
 * - A reason is required (judgement §3.1: the third tier needs a reason).
 * - The approval fixes a payload (`ApprovalPayload`), hashed by the server
 *   over `canonicalJson` (fixed-content.ts). It is used once.
 */
import { canonicalJson } from './fixed-content'
import type { LedgerValue } from './record-ledger'
import { readOkBy } from './type-rules'

/** Who approves (design §9 q3): the member the request is for, a manager of the record's department, or an owner / admin. */
export const APPROVER_RULES = ['self', 'dept_manager', 'admin'] as const
export type ApproverRule = typeof APPROVER_RULES[number]

/**
 * Who approves, as a mapping's `approval_by` says it or a request carries it
 * (plan C3): one of the core rules, or `role:<name>` — a role the business
 * plugin declares, held by the members the company assigned
 * (shared/core/plugin-roles.ts). Stored on the approval record as
 * `approver_rule: role` + `approver_role: <name>` (approval version 5).
 */
export type ApproverSpec = ApproverRule | `role:${string}`

const isRole = (s: ApproverSpec): s is `role:${string}` => s.startsWith('role:')
/** self < dept_manager < a plugin role < admin. */
const strictness = (s: ApproverSpec): number => (isRole(s) ? 2 : s === 'admin' ? 3 : s === 'dept_manager' ? 1 : 0)

/**
 * The stricter of two (self < dept_manager < a role < admin); two different
 * roles in one request need an owner / admin (neither role holder alone).
 */
export function stricterApprover(a: ApproverSpec, b: ApproverSpec): ApproverSpec {
  if (isRole(a) && isRole(b) && a !== b) return 'admin'
  return strictness(a) >= strictness(b) ? a : b
}

/**
 * Whether a person qualifies to approve under `rule`. An owner / admin
 * qualifies for anything; a department manager for `dept_manager` and for a
 * `self` request of their department; a role is met only by its holders
 * (`holdsRole`, resolved by the server for the request's plugin and bundle),
 * not by a department manager. The caller must already have established that
 * this is a person (session), not an AI.
 */
export function mayApprove(rule: ApproverSpec, who: { isRequester: boolean; isDeptManager: boolean; isAdmin: boolean; holdsRole?: boolean }): boolean {
  if (who.isAdmin) return true
  if (rule === 'admin') return false
  if (isRole(rule)) return who.holdsRole === true
  if (who.isDeptManager) return true
  return rule === 'self' && who.isRequester
}

export const APPROVER_LABELS: Record<ApproverRule, string> = {
  self: '本人',
  dept_manager: '部署の管理役',
  admin: '管理者',
}

export const APPROVAL_REASON_MAX = 2000

/** Why a reason is not acceptable, or null. Approving and sending back both need one. */
export function approvalReasonProblem(reason: unknown): string | null {
  if (typeof reason !== 'string' || reason.trim() === '') return '理由を書いてください'
  if (reason.length > APPROVAL_REASON_MAX) return `理由は ${APPROVAL_REASON_MAX} 文字までです`
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(reason)) return '理由に使えない文字が入っています'
  return null
}

/** One field of an update the approval fixes: ACB value and the raw outside value, before and after. */
export interface ApprovalFieldChange {
  field: string
  /** The outside property written. */
  property: string
  before: string | number | boolean | null
  after: string | number | boolean | null
  /** Raw outside values (HubSpot: strings); `rawBefore` is what must still be there when the write happens. */
  rawBefore: string | null
  rawAfter: string
}

/**
 * What an approval fixes for a connector plugin's operation (version 1).
 * Everything the write depends on is inside, so a later change of mapping,
 * package, connection or record makes the hash differ or the request stale.
 */
export interface PluginApprovalPayload {
  v: 1
  kind: 'plugin_operation'
  plugin: { id: string; version: string; fingerprint: string }
  mappingVersion: number
  connectionId: string
  accountId: string
  operation: string
  /** The record the operation is on (update) or attached to; null when it creates a record. */
  record: { id: string; version: number } | null
  object: string
  externalId: string | null
  /** update: each field before → after. */
  changes: ApprovalFieldChange[]
  /** create: the title and the raw outside properties to send (create_deal). */
  create: { title: string; properties: Record<string, string> } | null
  /** Where the request came from (a meeting record and the quoted sentence of its minutes), for the card; not authority. */
  basis: { meetingId: string | null; quote: string | null }
  /**
   * The `ok_by` rules the write needed when asked (the approver's press gives their OK): name, who says it, and the rule
   * as written (`ruleHash`). Any other set needed at the press or right before the send makes the request stale.
   * Absent on a request made before it was recorded (and where the record has no ACB type): nothing is compared.
   */
  rules?: Array<{ rule: string; by: string; hash: string }>
  /**
   * Where one of `rules` takes no asker's own OK (`other:`): its askers that neither the request's history nor the
   * record's says — whom a new record is for, and a second absent member its requester stood in for.
   */
  askers?: string[]
}

/**
 * 「管理する人に頼む」 (a company with the shared folder, design 「左レールと記録のオンオフ」 §3-4 / §7 row 10):
 * a member who may not share a Skill at a place asks those who may to put it there. Every file's
 * bytes are inside, so the hash covers exactly what will be placed and the approver's app places
 * nothing else. `place` is the department folder (NFC), null for the company's top.
 */
export interface SkillShareApprovalPayload {
  v: 1
  kind: 'skill_share'
  place: string | null
  name: string
  /** The shelf listing's sha256 (`shelfListing`): the app checks what it places against it. */
  version: string
  files: Array<{ path: string; sha256: string; size: number; base64: string }>
}

/**
 * An OK asked for an action on a record of an ACB type (a type's rule with `ok_by`, shared/core/type-rules.ts), from
 * the screen of the business plugin that owns the type. Everything the write depends on is inside: the record's
 * version (any later change of the record makes the request stale), the type's version, the plugin as installed, the
 * action with its arguments, the values it writes, and each rule whose OK it asks with the rule's own content.
 */
export interface RecordActionApprovalPayload {
  v: 1
  kind: 'record_action'
  plugin: { id: string; version: string; fingerprint: string }
  record: { id: string; version: number; type: string; typeVersion: number | null }
  action: string
  /** The action's arguments and note as asked (`expectedVersion` is `record.version`). */
  args: Record<string, LedgerValue>
  note: string
  /** What the action writes: each field (or `state`, `links.<name>`) before → after. */
  changes: Array<{ field: string; before: LedgerValue; after: LedgerValue }>
  /** The rules whose OK is asked: name, who says it, and the rule as written (`ruleHash`). */
  rules: Array<{ rule: string; by: string; hash: string }>
  /**
   * The files the record links, each at the version it had when the OK was asked (as the one who asked opened it): the
   * press gives the OK only while each is still that version. One whose version could not be told then is not here, and
   * the card says so; absent altogether on a request made before files were kept (the card says the same).
   */
  files?: FixedFile[]
}

/**
 * A file at one version: a company file by its git blob id, a Drive file by its revision and the sha256 of its content
 * (null: ACB reads no content of its kind — Excel, Word, an image; its revision alone says which version it is). A
 * Google document's revision is no number here: it moves by itself, and its content alone is compared.
 */
export type FixedFile = { path: string; blob: string } | { kind: 'drive'; fileId: string; revisionId: string; sha256: string | null }

export type ApprovalPayload = PluginApprovalPayload | SkillShareApprovalPayload | RecordActionApprovalPayload

/** A connector plugin's operation (the kind every approval had before the others). */
export const isPluginOperationPayload = (p: ApprovalPayload | null | undefined): p is PluginApprovalPayload =>
  !!p && (p as { kind?: unknown }).kind === 'plugin_operation'

export const isRecordActionPayload = (p: ApprovalPayload | null | undefined): p is RecordActionApprovalPayload =>
  !!p && (p as { kind?: unknown }).kind === 'record_action'

/**
 * Who says the OK of an action needing several (`ok_by` of each rule): the one when they are all the same, else an
 * owner / admin — never the stricter of two, since a holder of one role is not the one the other names.
 * Whether the asker's own counts (`other:`) is each rule's own, read from the request's rules (`notAskersOk`), never from this one answer.
 */
export function okApprover(bys: readonly string[]): ApproverSpec {
  const distinct = [...new Set(bys.map(by => readOkBy(by).who))]
  if (distinct.length !== 1) return 'admin'
  const [by] = distinct
  return by === 'admin' || by === 'dept_manager' || by.startsWith('role:') ? by as ApproverSpec : 'admin'
}

/**
 * Whom to ask for a write whose company rule names `asked` and whose `ok_by` rules need `bys`: someone who may say both,
 * else an owner / admin — never one whose press the rules would refuse.
 */
export function okApproverWith(asked: ApproverSpec, bys: readonly string[]): ApproverSpec {
  const ok = okApprover(bys)
  return stricterApprover(asked, ok) === ok ? ok : 'admin'
}

/** Whether the OK asked is one the asker may not give (`other:` on any of the request's rules). */
export const notAskersOk = (p: ApprovalPayload | null | undefined): boolean =>
  (isRecordActionPayload(p) || isPluginOperationPayload(p)) && (p.rules ?? []).some(r => readOkBy(r.by).notAsker)

/** The approval record's `operation` for 「管理する人に頼む」 (a plugin's is `<plugin>.<operation>`). */
export const SKILL_SHARE_OPERATION = 'skill.share'

export const isSkillSharePayload = (p: ApprovalPayload | null | undefined): p is SkillShareApprovalPayload =>
  !!p && (p as { kind?: unknown }).kind === 'skill_share'

/**
 * Who checks a Skill asked to be shared (owner decision 2026-12-12): one at a department's top →
 * that department's 管理役 (`dept_manager`: owners / admins too, and the server falls back to them
 * when the department has none); one at the company's top → 管理者 (owner / admin) only.
 */
export function skillShareApproverRule(place: string | null): ApproverRule {
  return place === null ? 'admin' : 'dept_manager'
}

/**
 * The fixed payload of a Skill asked to be shared, built one way by the server (fixing it) and the approver's app
 * (hashing again what it downloaded, so the files it places are bound to the hash the card showed): files in path
 * order (code units), each with its sha256, size and base64 as given.
 */
export function skillSharePayload(p: { place: string | null; name: string; version: string; files: SkillShareApprovalPayload['files'] }): SkillShareApprovalPayload {
  const files = [...p.files].map(f => ({ path: f.path, sha256: f.sha256, size: f.size, base64: f.base64 }))
    .sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))
  return { v: 1, kind: 'skill_share', place: p.place, name: p.name, version: p.version, files }
}

/**
 * What the approval card shows of a Skill asked to be shared must be all that is placed (approvals.md "Skills asked
 * to be shared"): every file is UTF-8 text without NUL, shown in full, and all of them together at most
 * `SKILL_SHARE_SHOWN_BYTES`. A Skill holding anything else (an image, a binary tool) is not asked about: the ask
 * button says why, and the server refuses it.
 */
/**
 * Where a Skill asked to be shared lands, as one key (the approval's `skill_destination` field): the company-relative
 * folder `<place>/.claude/skills/<name>` (`.claude/skills/<name>` at the company root). Requests for the same key
 * replace each other (approvals.md "Skills asked to be shared": an older content never replaces a newer one).
 */
export function skillShareDestination(p: { place: string | null; name: string }): string {
  return p.place === null ? `.claude/skills/${p.name}` : `${p.place}/.claude/skills/${p.name}`
}

export const SKILL_SHARE_SHOWN_BYTES = 1024 * 1024

export type SkillShareShowProblem = { code: 'SKILL_ASK_NOT_TEXT'; paths: string[] } | { code: 'SKILL_ASK_TOO_LONG' }

/** The file's text as the card shows it, or null when it cannot be shown in full (not UTF-8, or holds NUL). */
export function skillShareText(bytes: Uint8Array): string | null {
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) } catch { return null }
  return text.includes('\u0000') ? null : text
}

export function skillShareShowProblem(files: ReadonlyArray<{ path: string; bytes: Uint8Array }>): SkillShareShowProblem | null {
  const paths = files.filter(f => skillShareText(f.bytes) === null).map(f => f.path)
  if (paths.length > 0) return { code: 'SKILL_ASK_NOT_TEXT', paths }
  if (files.reduce((n, f) => n + f.bytes.length, 0) > SKILL_SHARE_SHOWN_BYTES) return { code: 'SKILL_ASK_TOO_LONG' }
  return null
}

/** Why such a Skill cannot be asked about, in the member's words (the ask button and the server's refusal). */
export function skillShareShowText(problem: SkillShareShowProblem): string {
  if (problem.code === 'SKILL_ASK_TOO_LONG') {
    return `中身が長すぎて、確かめる人が画面で全部を読めません（全部で ${SKILL_SHARE_SHOWN_BYTES / 1024 / 1024} MB まで）。分けるか短くしてから頼んでください。`
  }
  const shown = problem.paths.slice(0, 5).join('、') + (problem.paths.length > 5 ? ' ほか' : '')
  return `文字でないファイル（画像やプログラムなど）が入っているため、確かめる人が画面で中身を読めません（${shown}）。外してから頼むか、Skill を直せる人に置いてもらってください。`
}

/** The ledger action that records a Skill asked to be shared as placed by the approver's app (no state change). */
export const SKILL_PLACED_ACTION = 'skill_placed'

/** The canonical text the server hashes for an approval payload. */
export function approvalPayloadCanonical(p: ApprovalPayload): string {
  return canonicalJson(p)
}

/**
 * Whether a person's reason is the request's draft left as it was (spacing aside). Such words are the draft's still, not
 * the person's own: they follow the draft's rule wherever they are kept.
 */
export function isDraftReason(reason: unknown, draft: unknown): boolean {
  if (typeof reason !== 'string' || typeof draft !== 'string') return false
  const plain = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim()
  return plain(draft) !== '' && plain(reason) === plain(draft)
}

/** The first app whose approval card shows the reasons an OK (`ok_by`) is asked for (`okRequest`, `glance`): only its press gives one. */
export const OK_REASONS_APP_VERSION = '0.9.0'
