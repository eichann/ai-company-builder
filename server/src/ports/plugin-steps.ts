/**
 * A business plugin's steps (plan C5, `.claude/rules/plugin-steps.md`) behind
 * the company handle: every method is limited to the handle's company.
 */
import type { PluginStepProcedurePin } from '../../shared/core/plugins'

export interface PluginStepPinRow {
  recordId: string
  pluginId: string
  step: string
  pin: PluginStepProcedurePin
  pinnedAt: string
  updatedAt: string
}

/** How the company runs a step (plugin-steps.md "Starting by itself"); absent = the button, the folder from the step's label. */
export interface PluginStepSettingRow {
  autoStart: boolean
  deliverableFolder: string | null
}

export interface PluginStepRepository {
  /** The work's pin for a step, or null (never run). */
  pin(recordId: string, pluginId: string, step: string): PluginStepPinRow | null
  /**
   * Pin a work's step at its first run: false when a pin is already there
   * (another PC's first run won; read it back), nothing changed.
   */
  insertPin(row: PluginStepPinRow): boolean
  /** Move a pinned work to another pin (an `upgrade.at` point), only from `from` (compare-and-set). */
  movePin(recordId: string, pluginId: string, step: string, from: PluginStepProcedurePin, to: PluginStepProcedurePin, at: string): boolean
  /** Every plugin-version pin of a plugin (the shelf keeps those versions while their work is open). */
  pluginPins(pluginId: string): Array<{ recordId: string; version: string; fingerprint: string }>
  /** The company's Skill for each overridable step of a plugin: step → Skill name. */
  stepSkills(pluginId: string): Record<string, string>
  /** Set (a Skill name) or remove (null) the company's Skill for a step. */
  setStepSkill(pluginId: string, step: string, skill: string | null, at: string, by: string): void
  /** The step a member's consultation was started from (a `start: person` step), or null. */
  consultationStep(userId: string, conversationId: string): { recordId: string; pluginId: string; step: string } | null
  /** A member's consultations bound to a plugin's steps on a record, newest first (at most `limit`). */
  consultationsOn(userId: string, recordId: string, pluginId: string, limit: number): Array<{ conversationId: string; step: string }>
  /** Bind a member's consultation to a step for good: false when it is bound already (nothing changed). */
  bindConsultation(row: { userId: string; conversationId: string; recordId: string; pluginId: string; step: string; at: string }): boolean
  /** The company's settings of a plugin's steps: step → setting (steps never set are absent). */
  stepSettings(pluginId: string): Record<string, PluginStepSettingRow>
  /** Store a step's setting (both values). */
  setStepSetting(pluginId: string, step: string, setting: PluginStepSettingRow, at: string, by: string): void
  /** Ask for a step's automatic run on a record (again: a done request is opened anew). */
  request(row: { recordId: string; pluginId: string; step: string; at: string; meetingId: string | null }): void
  /**
   * A meeting asked for a step whose Skill a set watch takes over (4b-4 §3 ④, PR4): the request is written already closed by
   * that job (`done_by_job`, 「自動の仕事が受け持つため」) — kept as the record that the meeting asked, never anyone's turn.
   */
  requestTakenByJob(row: { recordId: string; pluginId: string; step: string; at: string; meetingId: string | null; jobId: string }): void
  /** The record's open request for a step (not answered by a finished run), or null. */
  openRequest(recordId: string, pluginId: string, step: string): { requestedAt: string; meetingId: string | null } | null
  /**
   * The meeting that asked for the run of a step started at `startedAt` — the request that run answered (asked at or before it
   * started, answered at or after), unless a later meeting has asked again since (its row then names that one: null), a set
   * watch closed it, or it named no meeting. Null: not known.
   */
  meetingOfRun(recordId: string, pluginId: string, step: string, startedAt: string): string | null
  /** Records with an open request for a step. */
  openRequests(pluginId: string, step: string): string[]
  /** A finished run answers the request made at or before `startedAt` (a later request stays open). */
  answerRequest(recordId: string, pluginId: string, step: string, startedAt: string, at: string): void
  /** The steps (of any plugin) whose company Skill setting names one of `skills` now. */
  stepsWithSkill(skills: readonly string[]): Array<{ pluginId: string; step: string }>
  /**
   * Close every open request whose work's pin of that step is a company Skill named in `skills` (pinned by an earlier
   * setting: the setting itself naming one refuses the approval first, `stepsWithSkill`), whenever it was asked — no time
   * condition, so a request a later meeting opened again after its run began is closed too — marking `jobId` as who closed
   * it (4b-4 §3 ③). The number closed.
   */
  closeRequestsForSkills(skills: readonly string[], jobId: string, at: string): number
  /**
   * Whether a step that runs one of `skills` (its work's pin, or the company's setting now) is busy with the まとまり `recordId`
   * for the meeting `meetingId` (4b-4 PR2, §3 ②): an open request naming that meeting, or a run of the step on that record
   * going on at `at` (`running` with its lease live — 4b-4 PR4: any other run of such a step is never claimed again while the
   * job takes the Skill over, so counting it would leave the まとまり's meetings to nobody). A set watch's scan then leaves that
   * meeting alone (the step makes the proposal).
   */
  stepBusyWithSkills(recordId: string, meetingId: string, skills: readonly string[], at: string): boolean
}
