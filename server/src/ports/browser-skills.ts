import type { BrowserSkillStepFile } from '../../shared/core/browser-skill-steps'

/**
 * 「Skill の承認」 (agent-browser.md "A Skill's browser declaration and its approval"). Two ports:
 *
 * - `BrowserSkillApprovalRepository`, from the company handle (`CompanyData`): every method limited to that company.
 * - `BrowserSkillSource`: the company's own copy of its Skills — the shared branch of the company repository for a
 *   company with the shared folder, the Skill shelf for one without. **Never what an app sent.** Rules:
 *   services/browser-skills.ts.
 */
export interface BrowserSkillApprovalRow {
  seq: number
  skillPath: string
  declarationHash: string
  /** shared/types/browser-skills.ts `BrowserSkillApprovalMode` (ports import no API shapes). */
  mode: 'per_run' | 'pre_approved'
  how: 'approved' | 'edited'
  approvedBy: string
  approvedAt: string
  filesSeen: string | null
  /** The folder's fingerprint at the approval itself (null: a row made before it was kept; `filesSeen` stands in). */
  approvedFiles: string | null
  revokedAt: string | null
  revokedBy: string | null
}

export type BrowserSkillApprovalInsert = Omit<BrowserSkillApprovalRow, 'seq' | 'revokedAt' | 'revokedBy'> & {
  /** The step files the approval saw (kept for the admin page), or null when they could not be read. */
  steps: BrowserSkillStepFile[] | null
}

/** Who landed one folder version of a Skill, and whether they were an owner / admin at that time. */
/**
 * Whose text a folder version holds (review of #1653): only owners / admins' (on top of the approved text), only one
 * member's (`user:<id>`: their changes, possibly with owners / admins' on top), or several people's (`mixed`).
 */
export type BrowserSkillTextOf = 'admins' | 'mixed' | `user:${string}`

export interface BrowserSkillTextEditor {
  /** Who landed this version, and whether they were an owner / admin then (the admin page shows them). */
  userId: string
  byAdmin: boolean
  at: string
  /** Whose text the version holds, from the version before it (a run's card asks this). */
  textOf: BrowserSkillTextOf
}

/** An owner / admin's 「表で見て、まとめて押してよい」 for one write a person sends, of one approval. */
export interface BrowserSendMarkRow {
  approvalSeq: number
  /** The write's place in the approved declaration, from 1 (`FrameRow.idx`). */
  frameIdx: number
  /** Where such a send is taken back, in the admin's words. */
  undoWords: string
  markedBy: string
  markedAt: string
}

export interface BrowserSkillApprovalRepository {
  /** The mark not ended of this write of this approval, or null (whether the approval is in force is the caller's to ask). */
  sendMark(approvalSeq: number, frameIdx: number): BrowserSendMarkRow | null
  /** Kept with the admin's word that it reaches nobody outside and is no contract (`in_house`). False: this write has one already. */
  insertSendMark(row: BrowserSendMarkRow): boolean
  /** End the mark not ended yet; false when there is none. */
  endSendMark(approvalSeq: number, frameIdx: number, at: string, by: string): boolean
  /** The skill's latest row, or null. */
  latest(skillPath: string): BrowserSkillApprovalRow | null
  insert(row: BrowserSkillApprovalInsert): BrowserSkillApprovalRow
  /** Revoke row `seq` when it is still the skill's latest and not revoked; false otherwise. */
  revoke(seq: number, at: string, by: string): boolean
  setFilesSeen(seq: number, files: string): void
  /** Was a declaration of this hash ever approved and taken back, at any path of the company? */
  everRevoked(declarationHash: string): boolean
  /** The step files approval `seq` saw, or null (not kept: an approval made before they were). */
  approvedSteps(seq: number): BrowserSkillStepFile[] | null
  /** Keep who landed this folder version (the first landing of a version is kept). */
  noteTextEditor(skillPath: string, files: string, editor: BrowserSkillTextEditor): void
  /** Who landed this folder version, or null (not known: counted as somebody else). */
  textEditor(skillPath: string, files: string): BrowserSkillTextEditor | null
  /** The member pressed a run's card for this folder version (once; a second press changes nothing). */
  markTextSeen(skillPath: string, files: string, userId: string, at: string): void
  /** Did this member press a run's card for this folder version? */
  textSeen(skillPath: string, files: string, userId: string): boolean
}

/** One Skill as the server's own copy holds it. */
export interface BrowserSkillContent {
  /**
   * Its identity: `.claude/skills/<name>` (the company's) or `<department>/.claude/skills/<name>` (a department's),
   * shared/core/browser-skill.ts `parseBrowserSkillPath`; as the server's copy spells it (the department folder as stored).
   */
  path: string
  /** `browser.yaml`'s text, or `too-large` (never read whole). */
  declaration: string | 'too-large'
  /** The whole folder's fingerprint (`git:<tree id>` / `shelf:<version>`): moves when any file of the Skill changes. */
  files: string
}

/** A Skill as one change left it, and whether that change touched `browser.yaml` (added or changed it). */
export interface BrowserSkillLanded extends BrowserSkillContent {
  declarationChanged: boolean
  /** `browser.yaml` right before this change (null: there was none; `too-large`: never read whole). */
  previousDeclaration: string | null
  /** The folder's fingerprint right before this change (null: the Skill was new here). */
  previousFiles: string | null
  /**
   * For a declaration new at this path (`previousDeclaration` null): the other Skill paths that held exactly the same
   * `browser.yaml` right before or right after this change — where it was moved or copied from (`complete` false: not every
   * place could be looked into). An owner / admin's change approves a new path only when each of them is approved for it.
   */
  sameElsewhere: { paths: string[]; complete: boolean }
}

/** Paths, and whether every place was looked into (false: too many folders or Skills, or a folder name not read). */
export interface BrowserSkillPaths {
  paths: string[]
  complete: boolean
}

export interface BrowserSkillSource {
  /**
   * The company's and its departments' Skills that carry `browser.yaml`, by path (sorted, bounded) — never one inside a
   * private folder (its own repository; its name must not leak).
   */
  list(companyId: string): Promise<BrowserSkillPaths>
  /**
   * Every Skill folder of this name — the company's and each department's, **with or without `browser.yaml`** (the AI sees
   * both) —, not bounded like `list` (`resolve` must see them all to refuse a name two share).
   */
  /** `unseen`: a Skill folder of this name stands, or may stand, where it was not looked into. */
  withName(companyId: string, name: string): Promise<BrowserSkillPaths & { unseen: boolean }>
  /** One Skill now, by its path (null: no such Skill, no `browser.yaml` in it, not a Skill path, or a private folder's). */
  read(companyId: string, path: string): Promise<BrowserSkillContent | null>
  /**
   * What one accepted push to the company repository changed (`<old> <new> <ref>` lines the push checker accepted): the
   * company's and departments' Skills with `browser.yaml` that it touched, each read **at the pushed commit** (not the
   * tip, which may already be someone else's).
   */
  pushed(companyId: string, refUpdates: string): Promise<BrowserSkillLanded[]>
  /**
   * A shelf Skill (the company's, `departmentId` null, or a department's) at exactly the version one publish wrote,
   * against the version current before it (null: none).
   */
  shelfLanded(companyId: string, item: { departmentId: string | null; name: string }, versions: { before: string | null; written: string }): Promise<BrowserSkillLanded | null>
  /**
   * The Skill's step files (`SKILL.md`, `site-notes.md`: shared/core/browser-skill-steps.ts) at exactly the folder version
   * `content.files` names (`git:<tree>` / `shelf:<version>`), each as its text or too large to read whole (over
   * `BROWSER_SKILL_STEPS_LIMITS.fileBytes`); a file not there is left out. Null when that version cannot be read.
   */
  stepFiles(companyId: string, content: Pick<BrowserSkillContent, 'path' | 'files'>): Promise<BrowserSkillStepFile[] | null>
  /** `browser.yaml`'s text at exactly the folder version `content.files` names. Null when it cannot be read. */
  declarationAt(companyId: string, content: Pick<BrowserSkillContent, 'path' | 'files'>): Promise<string | null>
}
