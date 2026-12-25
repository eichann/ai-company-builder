/**
 * API shapes of 「会社で使えるようにする」: a member's own Skill draft made from their recordings becomes a company Skill
 * (`.claude/skills/<name>` with `SKILL.md` and `browser.yaml`). Rules: server/src/services/browser-skill-requests.ts.
 *
 *   POST /browser-skill-drafts/:draftId/company  { expectedVersion } → BrowserSkillRequestView
 *        An owner / admin's press is the approval: the server writes the Skill and approves it now (state `approved`).
 *        Anyone else's sends one request to the owners and admins (state `pending`).
 *   GET  /browser-skill-requests                 → BrowserSkillRequestsView (owners / admins: every request; others: their own)
 *   GET  /browser-skill-requests/:requestId      → BrowserSkillRequestView (its sender, or an owner / admin)
 *   POST /browser-skill-requests/:requestId/approve  { mode } (owner / admin) → BrowserSkillRequestView
 *   POST /browser-skill-requests/:requestId/decline  {} (owner / admin) → BrowserSkillRequestView
 */
import type { BrowserSkillApprovalMode } from './browser-skills'

/**
 * - `pending`: waiting for an owner / admin.
 * - `writing`: an owner / admin pressed and the server is writing it (a short moment; one left behind is pending again).
 * - `approved`: the company Skill is written and approved.
 * - `declined`: an owner / admin said no (nothing was written).
 * - `replaced`: its sender asked again for the same name (the newer one is the one that counts).
 */
export const BROWSER_SKILL_REQUEST_STATES = ['pending', 'writing', 'approved', 'declined', 'replaced'] as const
export type BrowserSkillRequestState = typeof BROWSER_SKILL_REQUEST_STATES[number]

export interface BrowserSkillRequestPerson {
  userId: string
  /** As the company shows them now; null when they are no longer a member. */
  name: string | null
}

export interface BrowserSkillRequestView {
  id: string
  /** The sender's draft it was made from (the sender's app finds its card's request by it). */
  draftId: string
  /** The draft's version it was made from (absent: a server before 2026-12-25). */
  version?: string
  /** The Skill's name: it becomes `.claude/skills/<name>`. */
  name: string
  /** The site it writes to. */
  domain: string
  /** The company's path of the Skill once written (`.claude/skills/<name>`). */
  skillPath: string
  state: BrowserSkillRequestState
  requestedBy: BrowserSkillRequestPerson
  requestedAt: string
  /**
   * What it asks to write, as 「Skill の承認」 shows a declaration: one plain line per write (the core's
   * `browserSkillWriteLine`; where the sender's own recording stopped a write of it before it left, that is said beside it),
   * the addresses it never reads, those read again after a write, the account's marker. These
   * and the texts below only while it waits for a decision (empty once decided).
   */
  writes: string[]
  neverRead: string[]
  afterRead: string[]
  accountMarker: string | null
  /** `browser.yaml` and `SKILL.md` exactly as they will be written. */
  declaration: string
  steps: string
  /** The site is in the company's list now (else it cannot be approved until it is added). */
  domainRegistered: boolean
  decidedBy: BrowserSkillRequestPerson | null
  decidedAt: string | null
  /** The approval's mode once approved. */
  mode: BrowserSkillApprovalMode | null
  /** The request is the reader's own. */
  mine: boolean
  /** While it waits: it is this sender's earlier approved Skill put right, to take that one's place (absent: a new one). */
  replaces?: true
}

export interface BrowserSkillRequestsView {
  requests: BrowserSkillRequestView[]
}
