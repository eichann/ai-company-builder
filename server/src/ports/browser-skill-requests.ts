/**
 * One company's requests to make a member's Skill draft a company Skill (「会社で使えるようにする」) — from its handle
 * (`CompanyData`), every method limited to that company. Rules: services/browser-skill-requests.ts.
 */
import type { Role } from '../../shared/core/roles'

/** What a member's own recordings say of one write's place: the app stopped a write of it, nobody can tell, or nothing (null). */
export type BrowserStoppedAnswer = 'stopped' | 'unknown' | null

export interface BrowserSkillRequestRow {
  id: string
  userId: string
  draftId: string
  name: string
  domain: string
  declaration: string
  steps: string
  version: string
  state: 'pending' | 'writing' | 'approved' | 'declined' | 'replaced'
  requestedAt: string
  writingAt: string | null
  decidedBy: string | null
  decidedAt: string | null
  mode: 'per_run' | 'pre_approved' | null
  closedAt: string | null
  /** Per write of `declaration`, as it stood when it was asked (null: nothing to say, or a server before 2026-12-25). */
  stopped: BrowserStoppedAnswer[] | null
}

export interface BrowserSkillRequestRepository {
  insert(row: BrowserSkillRequestRow): void
  byId(id: string): BrowserSkillRequestRow | null
  /** The open ones (pending, writing) first, then the rest; newest first within each; at most `limit`; only `userId`'s when given. */
  list(limit: number, userId?: string): BrowserSkillRequestRow[]
  /**
   * The requests an admin decided (approved or declined) among the sender's requests made from any of these drafts, oldest
   * decision first (by `decidedAt`). An open one (pending, writing) or a replaced one is never among them.
   */
  decidedOf(userId: string, draftIds: readonly string[]): BrowserSkillRequestRow[]
  /** The sender's open request (pending or writing) of this name. */
  openOf(userId: string, name: string): BrowserSkillRequestRow | null
  /** How many open requests the sender has. */
  openCount(userId: string): number
  /** pending → replaced at `at`; true when it was pending. */
  replace(id: string, at: string): boolean
  /**
   * pending → writing at `at` (or writing since before `staleBefore` → writing at `at`: a write left behind); true for the
   * one caller that moved it.
   */
  claim(id: string, at: string, staleBefore: string): boolean
  /** writing (since `writingAt`) → pending: the write did not happen. */
  release(id: string, writingAt: string): boolean
  /** writing (since `writingAt`) → approved. */
  approve(id: string, writingAt: string, by: string, at: string, mode: 'per_run' | 'pre_approved'): boolean
  /** pending → declined. */
  decline(id: string, by: string, at: string): boolean
  /** Declined or replaced before `closedBefore` with texts still there: emptied; how many. */
  clearClosedTexts(closedBefore: string): number
}

/** The two files of a company Skill made from a draft, exactly as the request holds them. */
export interface BrowserSkillFiles {
  name: string
  /** `SKILL.md`. */
  steps: string
  /** `browser.yaml`. */
  declaration: string
}

/**
 * - `written`: the company's `.claude/skills/<name>` now holds exactly these two files (nothing else was there, or exactly
 *   the `earlier` ones).
 * - `same`: they were already there exactly (a write done before, e.g. by a press that stopped halfway).
 * - `taken`: something else stands there: nothing written.
 */
export type BrowserSkillWriteResult = 'written' | 'same' | 'taken'

/**
 * Writes a company Skill where the company keeps its Skills (the company repository's shared branch through the push
 * checker, or the Skill shelf for a company without the shared folder). Writes over nothing but `earlier`: the two files the
 * same draft's last approved request put there, still exactly so. Throws when it could not write or could not tell.
 */
export interface BrowserSkillWriter {
  /** `approver`: the owner / admin whose press this is, as the route read them (the shelf publishes with their authority). */
  writeCompanySkill(approver: { companyId: string; userId: string; role: Role }, files: BrowserSkillFiles, earlier?: BrowserSkillFiles | null): Promise<BrowserSkillWriteResult>
  /** Something other than exactly `earlier` stands at the company's `.claude/skills/<name>` now; null when it cannot be told. */
  companySkillTaken(companyId: string, name: string, earlier?: BrowserSkillFiles | null): Promise<boolean | null>
}
