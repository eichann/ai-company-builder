/**
 * What one kind of 「AI の番」 declares (`.claude/rules/ai-turns.md` "Steps"): which records it
 * runs, how main claims and settles them, the consultation it opens and the ONLY tools the
 * unattended run gets. One kind per file in this folder, listed in `registry.ts`. Pure.
 */
import type { CompanyFeatures } from '../../../shared/core/features'

/** A record waiting for the member's AI, as the runner queues it. */
export interface AiTurnCandidate {
  id: string
  title: string
  version: number
  /** When it is due (ISO), if the record has a due date. */
  dueAt?: string | null
  /** The meeting's time (ISO) for minutes. */
  meetingAt?: string | null
  /**
   * A business plugin's step (`<pluginId>__<step>`, `plugin.ts`): the record runs that step,
   * whatever its type (the server listed it at the step's state). Absent for the static kinds.
   */
  pluginStep?: `${string}__${string}`
  /**
   * A scheduled job's occurrence run on this PC (`job.ts`, jobs.md): `id` is the occurrence's id, the run's
   * step `job-procedure`, its first message made by main's claim. Absent for records.
   */
  job?: true
  /**
   * An outside work run on this PC (`outside-work.ts`, server outside-works.md "The responsible member's PC"): `id` is
   * `ow:<work id>`, the run's step `outside-work`, its first message made by main's claim. Always with `job` (ordered and
   * counted like a job). Absent for everything else.
   */
  outsideWork?: true
  /**
   * ［AI に直してもらう］ (`correction.ts`): `id` is `fix:<run id>`, `pluginStep` the step it corrects, its first message made
   * by main's claim. Counted like a job, but started before everything else: the member waits for it.
   */
  correction?: { words: string; run: string | null }
  /**
   * What today's attempts are counted under (`aiTurns.ts`), when not `id`: a job's occurrence sent back by an owner /
   * admin's 「もう一度」 is a new try (`<occurrence id>#<retries>`), not one more of the attempts it already used up. A new
   * key is a new turn altogether: nothing the runner remembers of the one before it (taken, handed over) holds it.
   */
  attemptKey?: string
  /** Its state when queued: picks the step when one kind of record has several (a meeting's reading, its まとまり's part). */
  state?: string | null
  /**
   * The member asked for it themselves (［AI に読ませる］ on a meeting, or their own 「次から自動で読む」
   * series): it runs even while 「自動で進める」 is off — the press is the start (minutes.md).
   */
  asked?: true
  /**
   * The member's own press put it at its step (the server says so from the record's ledger, never the AI or the plugin):
   * it starts without waiting for the pass cap of automatic turns (`AI_TURN_PASS_CAP`), and counts toward it.
   */
  pressed?: true
  /**
   * Its due is not what the AI's turn is racing (`AiTurnStepDefinition.dueIsTheAisTurn`): it is
   * never handed to the person early for being due soon (the runner's `handUrgent`).
   */
  notUrgent?: true
}

/**
 * An unattended step (owner decision 2026-11-01): the automatic run gets ONLY the tools its step
 * declares — the app's record tools named here, and Claude Code's built-in tools listed in
 * `builtinTools`. The member's own settings, MCP servers, hooks and plugins are not loaded.
 */
export interface AiTurnStepTools {
  /** Record tools (acb_records) by exact name. */
  recordTools: readonly string[]
  /** Record tools by name ending: a business plugin's operations (`<plugin>__update_deal`). */
  recordToolEndings: readonly string[]
  /** Claude Code built-in tools the step declares ([] = none at all). */
  builtinTools: readonly string[]
}

export interface AiTurnStepDefinition<Step extends string = string> {
  /** The step's name: the server's execution run is per record and step (S10b). */
  step: Step
  /** The record ids this step runs (a kind may have several steps: the record's state picks one, `aiTurnStepForRecord`). */
  recordId: RegExp
  /**
   * Where the runner's queue gets these records: `minutes` = main's received minutes
   * (`minutes:notices`, only while Google may read them); `ai-turn` = the task list's 「AI の番」
   * (the server's `aiTurn`).
   */
  listedBy: 'minutes' | 'ai-turn'
  /**
   * Only a record the server clock put in this state because its wait was over (the task list's
   * `waitOver`; the server's claim checks the same, `enteredByWaitOver`). A record that reached the
   * state another way (a consultation created a task in 準備中 and prepares it) is never queued.
   */
  onlyWaitOver?: true
  /**
   * Whether the record's due is what this turn races, so that a record due soon is handed to the
   * person rather than waiting for the AI (the runner's `handUrgent`). Absent = always. A 返事のお願い's
   * due is the reply's: it counts while the AI drafts the first reply, not when the AI checks a reply
   * already sent or drafts a nudge after the wait (owner report 2026-11-05: a 確かめ中 request past
   * its due was handed at once and sat in 「AI が確かめている」 with nothing for anyone to do).
   */
  dueIsTheAisTurn?: (record: { state: string; waitOver: boolean }) => boolean
  /**
   * The type's first AI action, run by main at the version read just before, and the state it
   * starts from. `action: null`: the type has no start mark (an interaction in 届いた) — the
   * server's execution run alone decides which PC runs it, and the run's own writes are compared
   * at the version the claim read. `from` may name several AI-turn states (a 返事のお願い: 準備中 and
   * 確かめ中) only with `action: null`.
   */
  claim: { action: string | null; from: string | readonly string[] }
  /**
   * The record's state after the run (main's `aiTurns:settle`): `done` = finished; `couldNot` =
   * the AI said it could not (a person looks); `closed` = a person ended it meanwhile; `working` =
   * still in progress, put back with `putBack` when the server's run finish did not (null: the
   * working state is the claim's own from-state, nothing to put back).
   */
  settle: { done: readonly string[]; couldNot: readonly string[]; closed: readonly string[]; working: string; putBack: string | null }
  tools: AiTurnStepTools
  /** The hidden consultation: its title, and whether it is linked to the minutes (chat history `minutesId`). */
  consultationTitle(candidate: AiTurnCandidate): string
  linksMinutes: boolean
  /**
   * The first message, with the record's version after the claim (null when the server did not
   * say) and the company's 「使う機能」 (records.md "Features on and off": a feature that is off is
   * not asked for, the same as the manual start).
   */
  firstMessage(candidate: AiTurnCandidate, version: number | null, features: CompanyFeatures): string
}

/** The states a step's claim starts from (one or several). */
export function claimStates(step: Pick<AiTurnStepDefinition, 'claim'>): readonly string[] {
  return typeof step.claim.from === 'string' ? [step.claim.from] : step.claim.from
}
