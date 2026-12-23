/**
 * A browser flow's approval page (server/src/services/browser-flows.ts; design 12-23 §3-2): the flow as the server reads it
 * now and each step's Skill approval, which the approver sends back as seen (`POST /browser-skill-approvals` with `flow`).
 */
export interface BrowserFlowStepView {
  /** The step's Skill by its path. */
  skill: string
  /** Its approved `browser.yaml` hash and that approval's number now; null while the step's Skill is not approved. */
  declarationHash: string | null
  approval: number | null
}

export interface BrowserFlowView {
  /** The flow's Skill folder path. */
  flow: string
  /** `flow.yaml`'s hash now (send it back to approve); null when the file is too large to read. */
  flowHash: string | null
  steps: BrowserFlowStepView[]
  /** Why it cannot be approved now, in plain Japanese; null when it can. */
  problem: string | null
  /** Approved and in force now (this file, over exactly these steps' approvals). */
  approved: boolean
  approvedAt: string | null
}
