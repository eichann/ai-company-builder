/**
 * What the runner's core (run-machine.ts) is given. The core knows no platform: not Electron, not Node, not
 * Cloudflare. The Cloudflare host (runner/cloudflare/) gives it a container as its `Workspace`, its Durable Object's
 * storage for its state and the alarm as its clock; a test gives it fakes.
 */
import type { JobProcedure } from '../../shared/core/jobs'
import type { WorkContinuity } from '../../shared/core/works'
import type { CloudWorkFollowUp } from '../../shared/types/cloud-runner'
import type { RunnerCli } from '../../shared/types/cloud-runs'
import type { Bytes } from './bytes'

/** An answer of ACB. `null` from a call: no answer (it may or may not have arrived). */
export interface AcbAnswer<T = unknown> { status: number; code: string | null; data: T | null }

/** The pinned procedure's files, as ACB handed them (bytes, path inside the Skill folder). */
export interface SkillFile { path: string; bytes: Bytes }

/** One input the run may read: what the server chose for this occurrence and nothing else. */
export interface RunInput {
  id: string
  title: string
  at: string | null
  /** The input's text as outside data; null when the contract hands titles only. */
  text: string | null
}

export interface ClaimedRun {
  runId: string
  generation: number
  /** ISO: when the run was first claimed (the approved minutes count from here). */
  createdAt: string
  claimExpiresAt: string | null
  /** The approved minutes (the grant's limit). */
  minutes: number
  procedure: JobProcedure | null
  inputs: RunInput[]
  /**
   * クラウド実行 Level 2–3: the steps an earlier holder of this run (the PC) confirmed on ACB — one meeting's note each. Those
   * meetings are not read again; the notes are the AI's input instead. Empty on a first run.
   */
  confirmed?: Array<{ key: string; note: string }>
  /**
   * A 任せた仕事 (#1348) instead of a job's occurrence: what it is for, when it is done, the company folders it may read (read
   * through `workFiles` / `workFile`, as its member reads them now) and what was saved so far. Absent: an occurrence.
   */
  work?: {
    workId: string; title: string; goal: string; doneWhen: string; inputs: string[]; progress: unknown
    /** Which turn (クラウド実行 付録F): 1, or a follow-up's (then `followUp` says what was added). */
    turn: number
    followUp: CloudWorkFollowUp | null
  }
}

export type FinishBody =
  | { outcome: 'done'; jobResult: 'nothing' | { title: string; summary: string | null } }
  /**
   * A 任せた仕事's end: what the cloud made (plain text, kept on the work — never written into the company folder), the turn
   * it answers and how (付録F: `attempt` is this try's id — ACB keeps the one it takes, and the next turn carries on only that
   * try's conversation record; `from` from turn 2 on).
   */
  | { outcome: 'done'; result: string; turn?: number; continuity?: { from?: WorkContinuity; attempt: string } }
  | { outcome: 'failed'; failure: { class: 'temporary' | 'bad-input'; code: string } }

/**
 * ACB as the runner sees it: the few calls a run needs and nothing else (not 「もう一度」, a reconciliation, the key
 * broker or a record token). One adapter speaks today's routes (acb-http.ts).
 */
export interface AcbApi {
  /** Whether the stop in force covers an unattended run. A policy that cannot be read counts as stopped. */
  stopped(): Promise<boolean>
  claim(occurrenceId: string, deviceId: string): Promise<AcbAnswer<ClaimedRun>>
  renew(runId: string, generation: number): Promise<AcbAnswer<{ generation: number; claimExpiresAt: string | null }> | null>
  finish(runId: string, generation: number, body: FinishBody): Promise<AcbAnswer | null>
  /** A finish whose answer was lost, looked up (never sent again). */
  lookup(runId: string): Promise<AcbAnswer<{ state: string; generation: number }> | null>
  /** The pinned procedure's files at its version (null: this contract cannot hand that kind). */
  skillFiles(procedure: JobProcedure): Promise<SkillFile[] | null>
  /** One meeting's minutes the turn named, read now (null: not read). Absent: the inputs carry their text already. */
  minutes?(meetingId: string): Promise<string | null>
  /** A 任せた仕事's folder: the files under it as its member reads them now (company paths), or null when not read. */
  workFiles?(path: string): Promise<string[] | null>
  /** One file's text (null: not read; `binary`: not text). */
  workFile?(path: string): Promise<{ text: string; binary: boolean } | null>
}

/** A command the workspace runs in the background, under a hard time limit. */
export interface CliCommand {
  argv: string[]
  /** Only this command's environment (the login, never the runner's pass to ACB). */
  env: Record<string, string>
  timeoutS: number
  /** Where the command writes its final answer (relative to the run folder), when the CLI writes one. */
  answerFile: string | null
}

export type WorkState =
  | { state: 'running' }
  | { state: 'exited'; exitCode: number; stdout: string; answer: string | null; stderrHead: string }
  /** The work is gone (the sandbox slept or was replaced): nothing can be read. */
  | { state: 'lost' }

/** Files under the sandbox's home (the CLI's own conversation record), as text, by path relative to the home. */
export type HomeFiles = Array<{ path: string; text: string }>

/** The run's folder in the sandbox: fresh for each run, holds only the Skill and the inputs. */
export interface Workspace {
  prepare(files: Array<{ path: string; bytes: Bytes }>): Promise<void>
  /** Starts the command (what an earlier command of the run left — its exit, its answer — is cleared first). */
  start(command: CliCommand): Promise<void>
  /**
   * The home's files matching `patterns` (relative; `*` within one name), each a regular file, all together at most
   * `maxBytes`: `MISSING` when none, `TOO_LARGE`, `FAILED`. Absent: this workspace keeps no conversation (付録F).
   */
  readHome?(patterns: string[], maxBytes: number): Promise<{ ok: true; files: HomeFiles } | { ok: false; code: 'MISSING' | 'TOO_LARGE' | 'FAILED' }>
  /** Puts the files back under the home (each path checked again: under the CLI's own folders only). */
  writeHome?(files: HomeFiles): Promise<void>
  poll(): Promise<WorkState>
  /** Ends the work now (its whole process group). */
  stop(): Promise<void>
}

/**
 * A CLI conversation the command starts or carries on (付録F): `id` the session's (Claude: chosen by the runner; Codex: read
 * from its first run's output, null until then), `resume` whether it carries an earlier one on.
 */
export interface CliSession { id: string | null; resume: boolean }

/** What runs the member's subscription: the command for a run, and the logins' values a result must never repeat. */
export interface CliProvider {
  cli: RunnerCli
  command(prompt: string, timeoutS: number, session?: CliSession): CliCommand
  secrets(): string[]
  /**
   * The CLI's conversation record (付録F): a new session's id when the runner chooses it (null: the CLI does), the id a
   * finished command's output names, and the home's files that hold that session's record.
   */
  conversation?: {
    newId(): string | null
    idOf(stdout: string): string | null
    files(id: string): string[]
  }
}

/** What a turn's conversation record is (付録F): the CLI's own files for it, and what the AI read then. */
export interface WorkMemory {
  /** The try that made it (the runner's id; ACB keeps the one it takes). */
  attempt: string
  turn: number
  cli: RunnerCli
  session: string
  files: HomeFiles
  /** The company files the AI was given, by path, with their text's sha256 (to tell what changed or went away). */
  read: Record<string, string>
}

/**
 * Where a member's conversation records are kept between runs (the host's: sealed, in the member's own runner only — never
 * ACB). `load` answers the record of that try or why not (a code for the log); `keep` answers `KEPT` or why not.
 */
export interface WorkMemoryStore {
  load(workId: string, attempt: string): Promise<{ ok: true; memory: WorkMemory } | { ok: false; code: string }>
  keep(workId: string, memory: WorkMemory): Promise<string>
  /** Every record of the work but `attempt`'s (tries ACB did not take) is dropped. */
  forgetOthers(workId: string, attempt: string | null): Promise<void>
}

/** Log-safe lines: a fixed event and fields of ids and codes (log.ts makes them). */
export interface RunnerLog {
  line(event: string, fields?: Record<string, string | number | null>): void
}
