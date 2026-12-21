/**
 * One occurrence, from the claim to the finish, as steps the host calls: `begin` once, then `tick` every few seconds
 * (the Cloudflare host's alarm: the same call keeps the sandbox awake, stage 0 12-19) until it ends. Every step's state
 * is `ActiveRun`, saved by the host between steps, so a Durable Object that is evicted resumes where it was.
 *
 * Rules (each in a test, server/tests/unit/cloud-runner.test.ts):
 * - the stop: asked before the claim, every `stopEveryMs` while the AI works and right before the finish; stopped →
 *   the AI is ended and nothing is finished;
 * - the lease: renewed every `renewEveryMs`; a refused renew, or one that answers another generation, ends the AI and
 *   nothing is finished (old results are never reported);
 * - the deadline: the approved minutes from the run's first claim, less a minute, and never more than `maxMinutes`;
 *   the CLI also runs under a hard `timeout` in the sandbox;
 * - the procedure: the pinned Skill's files must match its fingerprint, or the AI is not started (a person looks);
 * - the result: only a checked `{ title, summary }` goes back, never one that repeats a login; the subscription's
 *   limit finishes as a temporary failure `QUOTA_WAIT` (the host then refuses starts until it passes);
 * - the finish: once, at the claim's generation; an answer that was lost is looked up, never sent again (a step that
 *   resumes after a finish was sent only looks up).
 */
import { parseJobRunResult } from '../../shared/core/jobs'
import { secretIn } from '../../shared/core/secret-patterns'
import type { RunnerCli, RunnerEnd } from '../../shared/types/cloud-runs'
import {
  answerValue, continuationInputs, earlierBrief, followUpBrief, inputFiles, isSessionId, readCliAnswer, runFollowUpFreshPrompt, runFollowUpPrompt, runPrompt,
  runWorkPrompt, workBrief, changedBrief, RUN_INPUT_DIR, RUN_SKILL_DIR, WORK_CHANGED_FILE, WORK_EARLIER_FILE, WORK_FOLLOW_UP_FILE,
} from './cli'
import { sha256Hex, toBase64, utf8, type Bytes } from './bytes'
import { checkPinnedSkill } from './skill'
import type { AcbApi, ClaimedRun, CliProvider, FinishBody, RunnerLog, WorkMemory, WorkMemoryStore, Workspace } from './ports'
import { MEMORY_LIMITS } from './work-memory'
import { wrapOutsideText } from '../../shared/core/outside-text'

/** The code ACB gets when the member's subscription has used up its limit (a temporary failure that waits). */
export const QUOTA_WAIT_CODE = 'QUOTA_WAIT'

export interface RunnerLimits {
  /** The AI's minutes at most, whatever the grant says. */
  maxMinutes: number
  renewEveryMs: number
  stopEveryMs: number
}
export const DEFAULT_LIMITS: RunnerLimits = { maxMinutes: 120, renewEveryMs: 60_000, stopEveryMs: 20_000 }
/** The PC's app stops its AI a minute before the approved minutes run out; the runner does the same. */
const DEADLINE_MARGIN_MS = 60_000
/** A 任せた仕事's run reads at most this many files and this much text from its folders. */
const WORK_FILES_MAX = 200
const WORK_BYTES_MAX = 2_000_000
/** A 任せた仕事's result at most (the work keeps it: `WORK_RESULT_MAX` on the server). */
const WORK_RESULT_MAX = 8000
/** A company file, as outside data (its path, then its text wrapped). */
const wrapOutsideFile = (path: string, text: string) => `ファイル: ${path}\n\n${wrapOutsideText(text)}\n`
/** A renew that got no answer is tried again at the next step while the lease has this much left. */
const LEASE_SAFETY_MS = 90_000
/** The AI is not started with less time than this left. */
const MIN_WORK_MS = 60_000
/** 付録F: a conversation record is kept only with this much time left (reading it out may take a while; the finish comes first). */
const KEEP_RESERVE_MS = 3 * 60_000
/** 付録F: a carried-on conversation the CLI fails on within this long is one it could not carry on (started over once). */
const RESUME_FAILS_WITHIN_MS = 2 * 60_000

export interface ActiveRun {
  occurrenceId: string
  runId: string
  generation: number
  cli: RunnerCli
  deadlineMs: number
  leaseUntilMs: number
  lastRenewMs: number
  lastStopCheckMs: number
  /** `finish-sent`: a finish left (its answer may have been lost) — from here only a lookup. */
  phase: 'working' | 'finish-sent'
  doneEnd?: RunnerEnd
  /** The states the sent finish moves the run to (a lookup that finds one of them at this generation: it arrived). */
  sentStates?: string[]
  /** A 任せた仕事's run (#1348): its answer is a result text, not a やること's title. */
  kind?: 'work'
  /**
   * A 任せた仕事's turn and its conversation (付録F): this try's id, the turn, whether the AI carries the previous turn's
   * conversation on (`memory`) or reads everything again (`fresh`), the CLI session, what it read (path → sha256), the
   * prompt a start over uses, and whether the record was kept already (a finish tried again does not keep it twice).
   */
  work?: {
    workId: string; turn: number; attempt: string; from: 'memory' | 'fresh'; session: string | null
    read: Record<string, string>; freshPrompt: string; retried: boolean; kept: boolean
    /** When the CLI started (a carried-on conversation that fails at once is one the CLI could not carry on). */
    startedMs?: number
  }
}

export type Step =
  | { kind: 'working'; run: ActiveRun }
  /** `quota`: the CLI said the subscription's limit is used up (whatever became of the finish): the host waits. */
  | { kind: 'ended'; end: RunnerEnd; code: string | null; runId: string | null; quota?: true }

export interface MachineDeps {
  acb: AcbApi
  workspace: Workspace
  cli: CliProvider
  deviceId: string
  nowMs(): number
  log: RunnerLog
  /** Saves the run before a finish leaves (the host's storage), so a resumed step never sends it twice. */
  save(run: ActiveRun): Promise<void>
  limits?: Partial<RunnerLimits>
  /** Where the member's conversation records are kept between runs (付録F). Absent: every turn starts over. */
  memory?: WorkMemoryStore
  /** A new try's id (付録F). */
  newAttempt?: () => string
}

/** Letters and digits only, in lower case: a secret spread out with spaces, dashes or line breaks still shows. */
const squeeze = (s: string) => s.replace(/[^A-Za-z0-9]/g, '').toLowerCase()
/** A piece this long of a secret is enough to count as repeating it. */
const SECRET_WINDOW = 16

/** The forms a login could be written back in: as it is, reversed, and in base64 (from any of its three alignments). */
function secretForms(secret: string): string[] {
  const forms = [secret, [...secret].reverse().join('')]
  for (let k = 0; k < 3; k++) forms.push(toBase64(utf8(secret.slice(k))).replace(/=+$/, '').slice(4))
  return forms.map(squeeze)
}

/**
 * Whether `text` repeats any long-enough piece of a login, in any of `secretForms`, ignoring everything but letters and
 * digits (an AI told by outside text to leak it can space it out, reverse it or encode it).
 */
export function repeatsSecret(text: string, secrets: readonly string[]): boolean {
  const hay = squeeze(text)
  for (const s of secrets) {
    if (squeeze(s).length < SECRET_WINDOW) continue
    for (const form of secretForms(s)) {
      for (let i = 0; i + SECRET_WINDOW <= form.length; i++) if (hay.includes(form.slice(i, i + SECRET_WINDOW))) return true
    }
  }
  return false
}

export function createRunMachine(deps: MachineDeps) {
  const { acb, workspace, log } = deps
  const limits = { ...DEFAULT_LIMITS, ...deps.limits }

  function ended(end: RunnerEnd, runId: string | null, code: string | null = null): Step {
    log.line('runner.run-ended', { end, run: runId, code })
    return { kind: 'ended', end, code, runId }
  }

  /** The AI ended (whatever it was doing), then the end. */
  async function stopWork(end: RunnerEnd, runId: string, code: string): Promise<Step> {
    await workspace.stop().catch(() => undefined)
    return ended(end, runId, code)
  }

  function carriesSecret(text: string): boolean {
    return secretIn(text) !== null || repeatsSecret(text, deps.cli.secrets())
  }

  /** A finish already sent: what became of it, by its generation. Never a second send. */
  async function lookUp(run: ActiveRun): Promise<Step> {
    const looked = await acb.lookup(run.runId)
    const now = looked && looked.status === 200 ? looked.data : null
    const step = now && now.generation === run.generation && (run.sentStates ?? ['done']).includes(now.state)
      ? ended(run.doneEnd ?? 'finished', run.runId, 'LOOKED_UP')
      : ended('unknown', run.runId, 'FINISH_NOT_CONFIRMED')
    return run.doneEnd === 'quota-wait' && step.kind === 'ended' ? { ...step, quota: true } : step
  }

  /**
   * The one way a finish leaves: a renew at the same generation (a runner that slept past its lease finds out here,
   * before it sends anything), the stop, and — with no await after them — the deadline and the
   * lease the renew answered; then the run is saved as sent, and one send.
   */
  async function finishOnce(run: ActiveRun, body: FinishBody, done: RunnerEnd, retryable = false): Promise<Step> {
    const renewed = await acb.renew(run.runId, run.generation)
    // No answer at all, from a step that can read its result again (`tick`), while the lease is well ahead: the next step
    // tries again (Codex on the runner's wiring) — a refusal or a lease near its end still ends here, and nothing was sent.
    if (renewed === null && retryable && run.leaseUntilMs - deps.nowMs() > LEASE_SAFETY_MS && deps.nowMs() < run.deadlineMs) return { kind: 'working', run }
    if (!renewed || renewed.status !== 200 || !renewed.data) return ended('lease-lost', run.runId, renewed?.code ?? 'NO_ANSWER')
    if (renewed.data.generation !== run.generation) return ended('lease-lost', run.runId, 'GENERATION_CHANGED')
    if (await acb.stopped()) return ended('stopped', run.runId, 'AI_STOPPED')
    const nowMs = deps.nowMs()
    if (nowMs >= run.deadlineMs) return ended('out-of-time', run.runId, 'TIME_LIMIT')
    const lease = Date.parse(renewed.data.claimExpiresAt ?? '')
    if (!(lease > nowMs)) return ended('lease-lost', run.runId, 'LEASE_RAN_OUT')
    // A failure moves the run to wait (retry later, a person, a setup); a result closes it.
    const sentStates = body.outcome === 'done' ? ['done'] : ['retry_later', 'waiting_person', 'waiting_setup']
    const sent: ActiveRun = { ...run, phase: 'finish-sent', doneEnd: done, sentStates }
    await deps.save(sent)
    const answer = await acb.finish(run.runId, run.generation, body)
    if (answer && answer.status >= 200 && answer.status < 300) return ended(done, run.runId)
    if (answer && answer.status >= 400 && answer.status < 500) return ended('refused', run.runId, answer.code)
    return lookUp(sent)
  }

  const toPerson = (run: ActiveRun, code: string) =>
    finishOnce(run, { outcome: 'failed', failure: { class: 'bad-input', code } }, 'handed-to-person')

  /** Renew now (the lease and the generation as claimed): false = stop here, nothing reported. */
  async function keepLease(run: ActiveRun): Promise<boolean> {
    const kept = await acb.renew(run.runId, run.generation)
    return !!kept && kept.status === 200 && !!kept.data && kept.data.generation === run.generation
  }

  /**
   * A 任せた仕事 (#1348): its folders' files read through the runner's route (only the work's folders, as its member reads them
   * now; a folder or file not read: the work is given back to wait again), copied into the run folder with the work's own
   * words, and the CLI started on them. Its answer is a result text (`tick`).
   */
  async function beginWork(claimed: ActiveRun, work: NonNullable<ClaimedRun['work']>): Promise<Step> {
    const run: ActiveRun = { ...claimed, kind: 'work' }
    const giveBack = (code: string) => finishOnce(run, { outcome: 'failed', failure: { class: 'temporary', code } }, 'temporary-failure')
    if (!acb.workFiles || !acb.workFile) return giveBack('WORK_NOT_SUPPORTED')
    const turn = work.turn
    const followUp = turn > 1 ? work.followUp : null
    // A follow-up turn without its request cannot be done as asked (the server never hands one).
    if (turn > 1 && followUp === null) return giveBack('FOLLOW_UP_MISSING')
    const files: Array<{ path: string; bytes: Bytes }> = [{ path: `${RUN_INPUT_DIR}/00-work.md`, bytes: utf8(workBrief(work)) }]
    if (followUp) {
      files.push({ path: WORK_EARLIER_FILE, bytes: utf8(earlierBrief(followUp.earlier, followUp.previous)) })
      files.push({ path: WORK_FOLLOW_UP_FILE, bytes: utf8(followUpBrief(followUp.request)) })
    }
    const fixedFiles = files.length
    /** What the AI is given of the company's files now (path → sha256 of what was placed): a carried-on conversation compares it. */
    const read: Record<string, string> = {}
    let bytes = 0
    let fileCount = 0
    for (const folder of work.inputs) {
      const listed = await acb.workFiles(folder)
      if (listed === null) return giveBack('WORK_FILES_NOT_READ')
      for (const path of listed) {
        if (fileCount >= WORK_FILES_MAX || bytes >= WORK_BYTES_MAX) break
        const file = await acb.workFile(path)
        if (file === null) return giveBack('WORK_FILES_NOT_READ')
        fileCount += 1
        if (file.binary) continue
        // Counted in bytes, before it is added: a file past the cap is left out (the AI reads the rest).
        const encoded = utf8(wrapOutsideFile(path, file.text))
        if (bytes + encoded.length > WORK_BYTES_MAX) continue
        bytes += encoded.length
        files.push({ path: `${RUN_INPUT_DIR}/files/${path}`, bytes: encoded })
        read[path] = await sha256Hex(encoded)
        // Reading takes time: the lease kept every few files, the time left checked.
        if (fileCount % 10 === 0 && !(await keepLease(run))) return ended('lease-lost', run.runId, 'RENEW_REFUSED')
        if (deps.nowMs() >= run.deadlineMs - MIN_WORK_MS) return ended('out-of-time', run.runId, 'TIME_LIMIT')
      }
    }
    const placed = files.length - fixedFiles
    const freshPrompt = followUp ? runFollowUpFreshPrompt(placed) : runWorkPrompt(placed)

    // The conversation (付録F): only for the work the start named, with a store, a workspace and a CLI that keep one.
    const memory = deps.memory
    const conversation = deps.cli.conversation
    const keeps = !!memory && !!conversation && !!workspace.readHome && !!workspace.writeHome && work.workId === run.occurrenceId
    const attempt = (deps.newAttempt ?? (() => crypto.randomUUID()))()
    let from: 'memory' | 'fresh' = 'fresh'
    let session: string | null = conversation?.newId() ?? null
    let restored: WorkMemory | null = null
    let changed: string[] = []
    let freshCode: string | null = null
    if (memory && keeps && followUp) {
      // Only the try ACB took for the previous turn is carried on; every other record of the work goes.
      await memory.forgetOthers(work.workId, followUp.previousAttempt)
      if (followUp.previousAttempt === null) freshCode = 'MEMORY_MISSING'
      else {
        const loaded = await memory.load(work.workId, followUp.previousAttempt)
        if (!loaded.ok) freshCode = loaded.code
        else if (loaded.memory.cli !== run.cli) freshCode = 'MEMORY_OTHER_AI'
        else if (loaded.memory.turn !== turn - 1 || !isSessionId(loaded.memory.session)) freshCode = 'MEMORY_MISSING'
        // A file the AI read before that it is not given now (no longer readable, gone): its text is in the record — start over.
        else if (Object.keys(loaded.memory.read).some(p => !(p in read))) freshCode = 'MEMORY_INPUTS_GONE'
        else {
          restored = loaded.memory
          from = 'memory'
          session = loaded.memory.session
          changed = Object.keys(read).filter(p => p in loaded.memory.read && loaded.memory.read[p] !== read[p])
        }
      }
    } else if (memory && keeps) {
      // A first turn: no earlier try of it was taken (else the work would not run again).
      await memory.forgetOthers(work.workId, null)
    } else if (followUp) freshCode = 'MEMORY_NOT_KEPT_HERE'
    if (from === 'memory' && changed.length > 0) files.push({ path: WORK_CHANGED_FILE, bytes: utf8(changedBrief(changed)) })
    try {
      await workspace.prepare(files)
    } catch {
      return giveBack('SANDBOX_FAILED')
    }
    if (restored && workspace.writeHome) {
      try {
        await workspace.writeHome(restored.files)
      } catch {
        from = 'fresh'
        session = conversation?.newId() ?? null
        freshCode = 'MEMORY_UNREADABLE'
      }
    }
    if (turn > 1) {
      if (from === 'memory') log.line('runner.memory-restored', { run: run.runId, turn, changed: changed.length })
      else log.line('runner.memory-fresh', { run: run.runId, turn, code: freshCode })
    }
    if (!(await keepLease(run))) return ended('lease-lost', run.runId, 'RENEW_REFUSED')
    if (await acb.stopped()) return ended('stopped', run.runId, 'AI_STOPPED')
    const launchMs = deps.nowMs()
    if (run.deadlineMs - launchMs < MIN_WORK_MS) return ended('out-of-time', run.runId, 'TIME_LIMIT')
    const started: ActiveRun = {
      ...run, lastRenewMs: launchMs, lastStopCheckMs: launchMs, leaseUntilMs: launchMs + LEASE_SAFETY_MS,
      work: { workId: work.workId, turn, attempt, from, session, read, freshPrompt, retried: false, kept: false, startedMs: launchMs },
    }
    await deps.save(started)
    try {
      const prompt = from === 'memory' ? runFollowUpPrompt(changed) : freshPrompt
      await workspace.start(deps.cli.command(prompt, (run.deadlineMs - launchMs) / 1000, { id: session, resume: from === 'memory' }))
    } catch {
      await workspace.stop().catch(() => undefined)
      return finishOnce(started, { outcome: 'failed', failure: { class: 'temporary', code: 'SANDBOX_FAILED' } }, 'temporary-failure')
    }
    log.line('runner.ai-started', { run: run.runId, cli: run.cli })
    return { kind: 'working', run: started }
  }

  /**
   * A carried-on conversation the CLI could not carry on (付録F): once, while time is left, the same turn starts over in the
   * same sandbox (a new session, every request and the previous result read again). Null: not tried.
   */
  async function startOver(run: ActiveRun, code: string): Promise<Step | null> {
    const w = run.work
    if (!w || w.from !== 'memory' || w.retried) return null
    const nowMs = deps.nowMs()
    // Only a plain failure soon after the start (a conversation that could not be carried on fails at once): never a timeout,
    // an answer that is missing, or the subscription's limit.
    if (code !== 'CLI_FAILED' || w.startedMs === undefined || nowMs - w.startedMs > RESUME_FAILS_WITHIN_MS) return null
    if (run.deadlineMs - nowMs < MIN_WORK_MS) return null
    const again: ActiveRun = { ...run, work: { ...w, from: 'fresh', retried: true, session: deps.cli.conversation?.newId() ?? null, startedMs: nowMs } }
    await deps.save(again)
    try {
      await workspace.start(deps.cli.command(w.freshPrompt, (run.deadlineMs - nowMs) / 1000, { id: again.work!.session, resume: false }))
    } catch {
      return null
    }
    log.line('runner.memory-fresh', { run: run.runId, turn: w.turn, code: 'MEMORY_RESUME_FAILED' })
    return { kind: 'working', run: again }
  }

  /**
   * The turn's conversation record kept before its finish leaves (付録F; the sandbox goes after the run): the CLI's own files
   * for its session, never one that holds a login, sealed by the store in the member's runner. A record not kept only means
   * the next turn starts over.
   */
  async function keepConversation(run: ActiveRun, stdout: string): Promise<void> {
    const w = run.work
    const conversation = deps.cli.conversation
    if (!w || !deps.memory || !conversation || !workspace.readHome || w.workId !== run.occurrenceId) return
    const id = w.session ?? conversation.idOf(stdout)
    const not = (code: string) => log.line('runner.memory-not-kept', { run: run.runId, turn: w.turn, code })
    if (!isSessionId(id)) return not('NO_SESSION')
    const home = await workspace.readHome(conversation.files(id), MEMORY_LIMITS.rawBytes).catch(() => ({ ok: false as const, code: 'FAILED' as const }))
    if (!home.ok) return not(`MEMORY_${home.code}`)
    if (home.files.some(f => carriesLogin(f.text))) return not('MEMORY_HAS_SECRET')
    const kept = await deps.memory.keep(w.workId, { attempt: w.attempt, turn: w.turn, cli: run.cli, session: id, files: home.files, read: w.read }).catch(() => 'MEMORY_NOT_KEPT')
    if (kept !== 'KEPT') return not(kept)
    const size = home.files.reduce((n, f) => n + f.text.length, 0)
    log.line('runner.memory-kept', { run: run.runId, turn: w.turn, kb: Math.ceil(size / 102_400) * 100 })
  }

  /** A conversation record that holds a login (a secret's shape, or a login of the member's as it is or in base64). */
  function carriesLogin(text: string): boolean {
    if (secretIn(text) !== null) return true
    return deps.cli.secrets().some(s => s.length >= SECRET_WINDOW && (text.includes(s) || text.includes(toBase64(utf8(s)).replace(/=+$/, ''))))
  }

  return {
    /** Claim the occurrence the dispatch reserved and start the AI on it (or finish at once when there is nothing). */
    async begin(occurrenceId: string): Promise<Step> {
      if (await acb.stopped()) return ended('stopped', null, 'AI_STOPPED')
      const claimed = await acb.claim(occurrenceId, deps.deviceId)
      if (!claimed || (claimed.status !== 200 && claimed.status !== 201) || !claimed.data) return ended('refused', null, claimed?.code ?? 'NO_ANSWER')
      const c = claimed.data
      const nowMs = deps.nowMs()
      const minutes = Math.min(limits.maxMinutes, Math.max(0, c.minutes))
      const run: ActiveRun = {
        occurrenceId, runId: c.runId, generation: c.generation, cli: deps.cli.cli,
        deadlineMs: Date.parse(c.createdAt) + minutes * 60_000 - DEADLINE_MARGIN_MS,
        leaseUntilMs: Date.parse(c.claimExpiresAt ?? '') || nowMs, lastRenewMs: nowMs, lastStopCheckMs: nowMs, phase: 'working',
      }
      log.line('runner.claimed', { run: run.runId, generation: run.generation, inputs: c.inputs.length, minutes })
      if (c.work) return beginWork(run, c.work)

      if (c.inputs.length === 0) return finishOnce(run, { outcome: 'done', jobResult: 'nothing' }, 'nothing-found')
      // A continuation (Level 2–3): the confirmed meetings are read as their notes, never again; the rest as they are —
      // each one's minutes read now through the runner's route (only a meeting the turn named; a read that fails is a
      // temporary failure: tried again later, never run on a meeting without its text).
      const done = new Set((c.confirmed ?? []).map(s => s.key))
      const read: typeof c.inputs = []
      for (const m of c.inputs) {
        if (done.has(m.id) || m.text !== null || !acb.minutes) { read.push(m); continue }
        const text = (await acb.minutes(m.id)) ?? (await acb.minutes(m.id))
        if (text === null) return finishOnce(run, { outcome: 'failed', failure: { class: 'temporary', code: 'MINUTES_NOT_READ' } }, 'temporary-failure')
        read.push({ ...m, text })
        // Reading takes time: the lease renewed (a refusal ends here, nothing reported) and the time left checked again.
        const kept = await acb.renew(run.runId, run.generation)
        if (!kept || kept.status !== 200 || !kept.data || kept.data.generation !== run.generation) return ended('lease-lost', run.runId, kept?.code ?? 'NO_ANSWER')
        if (deps.nowMs() >= run.deadlineMs - MIN_WORK_MS) return ended('out-of-time', run.runId, 'TIME_LIMIT')
      }
      const inputs = continuationInputs(read, c.confirmed)
      if (nowMs >= run.deadlineMs) return ended('out-of-time', run.runId, 'TIME_LIMIT')

      // The procedure, at the version the job was approved with, or the AI is not started.
      if (!c.procedure || c.procedure.source !== 'shelf_skill') return toPerson(run, 'SKILL_SOURCE_NOT_SUPPORTED')
      const files = await acb.skillFiles(c.procedure)
      if (!files) return toPerson(run, 'SKILL_NOT_AVAILABLE')
      const skill = await checkPinnedSkill(c.procedure, files)
      if (!skill.ok) return toPerson(run, skill.code)

      try {
        await workspace.prepare([
          ...files.map(f => ({ path: `${RUN_SKILL_DIR}/${f.path}`, bytes: f.bytes })),
          ...inputFiles(inputs).map(f => ({ path: f.path, bytes: utf8(f.text) })),
        ])
      } catch {
        return finishOnce(run, { outcome: 'failed', failure: { class: 'temporary', code: 'SANDBOX_FAILED' } }, 'temporary-failure')
      }
      // Fetching and placing took time: the lease, then the stop (a renew is allowed while stopped, so the stop is
      // asked after it), then — with no await between — the time left and the lease the renew answered.
      const renewed = await acb.renew(run.runId, run.generation)
      if (!renewed || renewed.status !== 200 || !renewed.data) return ended('lease-lost', run.runId, renewed?.code ?? 'NO_ANSWER')
      if (renewed.data.generation !== run.generation) return ended('lease-lost', run.runId, 'GENERATION_CHANGED')
      if (await acb.stopped()) return ended('stopped', run.runId, 'AI_STOPPED')
      const launchMs = deps.nowMs()
      if (run.deadlineMs - launchMs < MIN_WORK_MS) return ended('out-of-time', run.runId, 'TIME_LIMIT')
      const leaseUntilMs = Date.parse(renewed.data.claimExpiresAt ?? '')
      if (!(leaseUntilMs > launchMs)) return ended('lease-lost', run.runId, 'LEASE_RAN_OUT')
      const started: ActiveRun = { ...run, lastRenewMs: launchMs, lastStopCheckMs: launchMs, leaseUntilMs }
      // Saved before the AI starts: a host that dies from here resumes by watching this run (whose work it finds lost),
      // never by claiming again while an earlier CLI may still be writing into the folder.
      await deps.save(started)
      try {
        await workspace.start(deps.cli.command(runPrompt(inputs.length), (run.deadlineMs - launchMs) / 1000))
      } catch {
        await workspace.stop().catch(() => undefined)
        return finishOnce(started, { outcome: 'failed', failure: { class: 'temporary', code: 'SANDBOX_FAILED' } }, 'temporary-failure')
      }
      log.line('runner.ai-started', { run: run.runId, cli: run.cli })
      return { kind: 'working', run: started }
    },

    /** One step while the AI works: the deadline, the stop, the lease, then whether the AI has answered. */
    async tick(current: ActiveRun): Promise<Step> {
      if (current.phase === 'finish-sent') return lookUp(current)
      const run = { ...current }
      const nowMs = deps.nowMs()
      if (nowMs >= run.deadlineMs) return stopWork('out-of-time', run.runId, 'TIME_LIMIT')
      if (nowMs - run.lastStopCheckMs >= limits.stopEveryMs) {
        if (await acb.stopped()) return stopWork('stopped', run.runId, 'AI_STOPPED')
        run.lastStopCheckMs = nowMs
      }
      if (nowMs - run.lastRenewMs >= limits.renewEveryMs) {
        const renewed = await acb.renew(run.runId, run.generation)
        if (renewed === null) {
          if (run.leaseUntilMs - nowMs < LEASE_SAFETY_MS) return stopWork('lease-lost', run.runId, 'NO_ANSWER')
        } else if (renewed.status !== 200 || !renewed.data) {
          return stopWork('lease-lost', run.runId, renewed.code ?? 'RENEW_REFUSED')
        } else if (renewed.data.generation !== run.generation) {
          return stopWork('lease-lost', run.runId, 'GENERATION_CHANGED')
        } else {
          run.lastRenewMs = nowMs
          run.leaseUntilMs = Date.parse(renewed.data.claimExpiresAt ?? '') || nowMs
        }
        // A renew that answered late may have crossed the deadline.
        if (deps.nowMs() >= run.deadlineMs) return stopWork('out-of-time', run.runId, 'TIME_LIMIT')
      }

      const work = await workspace.poll()
      if (work.state === 'running') return { kind: 'working', run }
      if (work.state === 'lost') return ended('work-lost', run.runId, 'WORK_LOST')

      const answer = readCliAnswer(run.cli, work)
      // A carried-on conversation the CLI failed on (not its subscription's limit): the turn starts over once.
      if (run.kind === 'work' && answer.kind === 'failed') {
        const over = await startOver(run, answer.code)
        if (over) return over
      }
      if (run.kind === 'work' && answer.kind === 'answer') {
        // A 任せた仕事: only a checked result text goes back (never one that repeats a login).
        const value = answerValue(answer.text) as { result?: unknown } | null
        const result = value && typeof value.result === 'string' ? value.result.trim() : ''
        if (result.length === 0 || result.length > WORK_RESULT_MAX) return toPerson(run, 'RESULT_NOT_A_RESULT')
        if (carriesSecret(result)) return toPerson(run, 'RESULT_HAS_SECRET')
        const w = run.work
        // The record first (it is gone with the sandbox), once; then the finish, naming the turn and this try.
        // Never at the cost of the answer: with little time left the record is not kept (the next turn starts over).
        if (w && !w.kept) {
          if (run.deadlineMs - deps.nowMs() >= KEEP_RESERVE_MS) await keepConversation(run, work.stdout)
          else log.line('runner.memory-not-kept', { run: run.runId, turn: w.turn, code: 'MEMORY_NO_TIME' })
        }
        const done: ActiveRun = w ? { ...run, work: { ...w, kept: true } } : run
        // A run saved by a runner before follow-ups (no `work`): its turn 1, as that runner would have sent it.
        const body: FinishBody = w
          ? { outcome: 'done', result, turn: w.turn, continuity: { ...(w.turn > 1 ? { from: w.from } : {}), attempt: w.attempt } }
          : { outcome: 'done', result }
        return finishOnce(done, body, 'finished', true)
      }
      if (answer.kind === 'quota') {
        const step = await finishOnce(run, { outcome: 'failed', failure: { class: 'temporary', code: QUOTA_WAIT_CODE } }, 'quota-wait', true)
        return step.kind === 'ended' ? { ...step, quota: true } : step
      }
      if (answer.kind === 'failed') return finishOnce(run, { outcome: 'failed', failure: { class: 'temporary', code: answer.code } }, 'temporary-failure', true)
      // Only the checked shape goes back, never one that repeats a login. Inputs were found: 「nothing」 is not an answer.
      const result = parseJobRunResult(answerValue(answer.text))
      if (result === null || result === 'nothing') return toPerson(run, 'RESULT_NOT_A_RESULT')
      if (carriesSecret(`${result.title}\n${result.summary ?? ''}`)) return toPerson(run, 'RESULT_HAS_SECRET')
      return finishOnce(run, { outcome: 'done', jobResult: result }, 'finished', true)
    },
  }
}
