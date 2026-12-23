/**
 * What the runner's core (run-machine.ts) is given. The core knows no platform: not Electron, not Node, not
 * Cloudflare. The Cloudflare host (runner/cloudflare/) gives it a container as its `Workspace`, its Durable Object's
 * storage for its state and the alarm as its clock; a test gives it fakes.
 */
import type { JobProcedure } from '../../shared/core/jobs'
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
  work?: { workId: string; title: string; goal: string; doneWhen: string; inputs: string[]; progress: unknown }
}

export type FinishBody =
  | { outcome: 'done'; jobResult: 'nothing' | { title: string; summary: string | null } }
  /** A 任せた仕事's end: what the cloud made (plain text, kept on the work — never written into the company folder). */
  | { outcome: 'done'; result: string }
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
  /**
   * A 任せた仕事's folder: the files under it as its member reads them now (company paths), or null when not read. `cut`: more
   * exist than are listed.
   */
  workFiles?(path: string): Promise<{ paths: string[]; cut: boolean } | null>
  /** One file's text (null: not read; `binary`: not text; `cut`: only its start). */
  workFile?(path: string): Promise<{ text: string; binary: boolean; cut: boolean } | null>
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

/** The run's folder in the sandbox: fresh for each run, holds only the Skill and the inputs. */
export interface Workspace {
  prepare(files: Array<{ path: string; bytes: Bytes }>): Promise<void>
  start(command: CliCommand): Promise<void>
  poll(): Promise<WorkState>
  /** Ends the work now (its whole process group). */
  stop(): Promise<void>
}

/** What runs the member's subscription: the command for a run, and the logins' values a result must never repeat. */
export interface CliProvider {
  cli: RunnerCli
  command(prompt: string, timeoutS: number): CliCommand
  secrets(): string[]
}

/** Log-safe lines: a fixed event and fields of ids and codes (log.ts makes them). */
export interface RunnerLog {
  line(event: string, fields?: Record<string, string | number | null>): void
}
