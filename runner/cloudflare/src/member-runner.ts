/**
 * One member's runner: a Durable Object named by the runner id, owning at most one container (so at most one sandbox
 * per member) and running at most one occurrence at a time. It holds the member's login sealed in its own storage
 * (credentials.ts: a key derived from RUNNER_CREDENTIAL_ROOT, which ACB never holds) and restores it into the sandbox
 * only for the run: the Claude token into the one CLI command's environment, the Codex login file into the sandbox's
 * home (written back after the run: Codex renews it).
 *
 * The alarm is the runner's clock: every 20 s while a run works (the poll keeps the container awake — without a call
 * it sleeps after ~3 minutes and everything in it is lost, stage 0 12-19), and nothing when idle (the container is
 * destroyed at a run's end; an idle one sleeps after 3 minutes).
 *
 * 付録F 「計算は使い捨て、会話は続く」: a 任せた仕事's conversation record (the CLI's own files) is kept here between runs, sealed
 * with its own key from the same root (runner/src/work-memory.ts) — never sent to ACB — and put back into the next turn's
 * fresh sandbox. While idle, the alarm wakes only when the next record expires; a revoke forgets them all.
 */
import { DurableObject } from 'cloudflare:workers'
import type { RunnerCli, RunnerConnection, RunnerEnd, RunnerStartAnswer } from '../../../shared/types/cloud-runs'
import type { RunnerTokenPurpose } from '../../../shared/core/cloud-runs'
import { createAcbHttp } from '../../src/acb-http'
import { sha256Hex, sameSecret, toBase64Url, utf8 } from '../../src/bytes'
import { claudeProvider, codexProvider } from '../../src/cli'
import { openLogin, sealLogin, type SealedLogin } from '../../src/credentials'
import { createRunnerLog } from '../../src/log'
import { createRunMachine, DEFAULT_LIMITS, type ActiveRun, type Step } from '../../src/run-machine'
import { importAcbPublicKey, verifyRunnerToken, type TokenCheck } from '../../src/token'
import { createMemoryStore } from '../../src/work-memory'
import { containerWorkspace, hostExec, readFile, readWholeFile, writeFile } from './container-workspace'
import { intVar, type RunnerEnv } from './env'

const TICK_MS = 20_000
const LOGIN_TICK_MS = 60_000
const CODEX_LOGIN_WINDOW_MS = 15 * 60_000
const INACTIVITY_MS = 3 * 60_000
const BEGIN_ATTEMPTS = 3
const CLEANING_ATTEMPTS = 3
/** A start's reservation older than this was interrupted: dropped. */
const RESERVATION_MS = 60_000
const CODEX_AUTH = '/root/.codex/auth.json'
const CODEX_AUTH_CAP = 64 * 1024
const CLAUDE_TOKEN_LIFE_MS = 365 * 24 * 60 * 60_000
const LOGIN_RE = /^[\x21-\x7e]{20,4096}$/
/** A delivery's one-time pass, as ACB makes it (`newToken`). */
const PASS_RE = /^[A-Za-z0-9_-]{32,200}$/

interface RunRecord {
  occurrenceId: string
  company: string
  /** The pass the runner calls ACB's runner route with: the delivery's one-time pass, then the run's own (never logged). */
  pass: string
  cli: RunnerCli
  acceptedMs: number
  /** false while the account-wide slot is asked (a reservation): never run until true. */
  accepted: boolean
  /** null until the claim (the alarm begins it). */
  active: ActiveRun | null
  beginAttempts: number
  /** Set when the run ended: only its cleaning is left (tried again until it is done). */
  cleaning?: { end: RunnerEnd; quota: boolean; attempts: number }
}
interface DayCount { day: string; runs: number; minutes: number }
interface CodexLoginPending { idHash: string; startedMs: number }

type Answer = { ok: true } | { ok: false; code: string }

export class MemberRunner extends DurableObject<RunnerEnv> {
  readonly #c: Container
  readonly #log = createRunnerLog(line => console.log(line))

  constructor(ctx: DurableObjectState, env: RunnerEnv) {
    super(ctx, env)
    const c = ctx.container
    if (!c) throw new Error('Container attachment is unavailable')
    this.#c = c
    // Each instance sets its own inactivity timeout (it is not inherited).
    if (c.running) void ctx.blockConcurrencyWhile(() => c.setInactivityTimeout(INACTIVITY_MS))
  }

  // ---- storage ---------------------------------------------------------------------------------------------------
  #get<T>(key: string): T | undefined { return this.ctx.storage.kv.get(key) as T | undefined }
  #put(key: string, value: unknown): void { this.ctx.storage.kv.put(key, value) }
  #del(key: string): void { this.ctx.storage.kv.delete(key) }

  #day(nowMs: number): DayCount {
    const day = new Date(nowMs).toISOString().slice(0, 10)
    const d = this.#get<DayCount>('day')
    return d && d.day === day ? d : { day, runs: 0, minutes: 0 }
  }

  /** The member's conversation records (付録F), or null where the root is not set. */
  #memory(runner: string) {
    const root = this.env.RUNNER_CREDENTIAL_ROOT
    if (!root) return null
    const kv = { get: (k: string) => this.ctx.storage.kv.get(k), put: (k: string, v: unknown) => this.ctx.storage.kv.put(k, v), delete: (k: string) => { this.ctx.storage.kv.delete(k) } }
    // Nothing is kept once the runner was revoked (its records were forgotten with the logins).
    return createMemoryStore({ kv, root, runner, nowMs: () => Date.now(), alive: () => !this.#get<boolean>('revoked') })
  }

  /** Nothing runs: the records that expired go, and the alarm waits for the next one to expire (none: no alarm). */
  async #idleAlarm(runner: string | undefined): Promise<void> {
    // Read now (after the caller's awaits): a run or a login accepted meanwhile owns the one alarm.
    if (this.#get<RunRecord>('run') || this.#get<CodexLoginPending>('codexLogin')) return
    const next = runner ? this.#memory(runner)?.sweep() ?? null : null
    if (next === null) await this.ctx.storage.deleteAlarm()
    else await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000))
  }

  #login(kind: RunnerCli): SealedLogin | undefined { return this.#get<SealedLogin>(`login:${kind}`) }

  /** Claude when connected, else Codex (the member connects the one they use). */
  #pickCli(): RunnerCli | null {
    if (this.#login('claude')) return 'claude'
    if (this.#login('codex')) return 'codex'
    return null
  }

  // ---- tokens ----------------------------------------------------------------------------------------------------
  async #verify(token: unknown, purpose: RunnerTokenPurpose, runner: string): Promise<TokenCheck> {
    const key = await importAcbPublicKey(this.env.ACB_PUBLIC_KEY ?? '')
    if (!key) return { ok: false, code: 'RUNNER_NOT_SET_UP' }
    const once = {
      consume: async (jti: string, expS: number) => {
        const nowS = Math.floor(Date.now() / 1000)
        const seen = Object.fromEntries(Object.entries(this.#get<Record<string, number>>('jtis') ?? {}).filter(([, exp]) => exp + 120 > nowS))
        if (jti in seen) return false
        seen[jti] = expS
        this.#put('jtis', seen)
        return true
      },
    }
    const checked = await verifyRunnerToken(token, { purpose, acbOrigin: this.env.ACB_ORIGIN, runner, nowS: Math.floor(Date.now() / 1000) }, key, once)
    if (checked.ok && !this.#get<string>('runner')) this.#put('runner', runner)
    if (!checked.ok) this.#log.line('runner.token-refused', { purpose, code: checked.code })
    return checked
  }

  // ---- ACB's calls -----------------------------------------------------------------------------------------------
  /**
   * `start`: accept ONE occurrence now, or say why not. The claim happens in the alarm (the dispatch does not wait).
   * The run is recorded before the first await after the checks, so two starts at once cannot both be accepted.
   */
  async start(runner: string, token: string, pass: unknown): Promise<RunnerStartAnswer> {
    if (typeof pass !== 'string' || !PASS_RE.test(pass)) return { accepted: false, code: 'BAD_REQUEST' }
    if (!this.env.CLOUD_RUNNER_KEY) return { accepted: false, code: 'RUNNER_NOT_SET_UP' }
    const v = await this.#verify(token, 'start', runner)
    if (!v.ok) return { accepted: false, code: v.code }
    const nowMs = Date.now()
    if (this.#get<boolean>('revoked')) return { accepted: false, code: 'REVOKED' }
    if (this.#get<RunRecord>('run') || this.#get<CodexLoginPending>('codexLogin')) return { accepted: false, code: 'BUSY' }
    const quota = this.#get<string>('quotaWaitUntil')
    if (quota && Date.parse(quota) > nowMs) return { accepted: false, code: 'QUOTA_WAIT', quotaWaitUntil: quota }
    const cli = this.#pickCli()
    if (!cli) return { accepted: false, code: 'NOT_CONNECTED' }
    if (!this.env.RUNNER_CREDENTIAL_ROOT) return { accepted: false, code: 'RUNNER_NOT_SET_UP' }
    const day = this.#day(nowMs)
    if (day.runs >= intVar(this.env.RUNNER_DAILY_RUNS, 10) || day.minutes >= intVar(this.env.RUNNER_DAILY_MINUTES, 120)) {
      return { accepted: false, code: 'DAILY_LIMIT' }
    }
    // Reserved (not yet accepted) while the account-wide slot is asked: a reservation an interruption left behind is
    // dropped by the alarm set here, never run.
    const run: RunRecord = {
      occurrenceId: v.claims.occurrence as string, company: v.claims.company, pass,
      cli, acceptedMs: nowMs, accepted: false, active: null, beginAttempts: 0,
    }
    this.#put('run', run)
    await this.ctx.storage.setAlarm(nowMs + RESERVATION_MS)
    let slot = false
    try {
      slot = await this.env.CAPS.getByName('global').acquire(runner, nowMs + (DEFAULT_LIMITS.maxMinutes + 10) * 60_000)
    } finally {
      if (!slot && this.#isCurrent(run)) this.#del('run')
    }
    if (!slot) return { accepted: false, code: 'CAPACITY' }
    if (!this.#isCurrent(run)) return { accepted: false, code: 'REVOKED' }
    this.#put('run', { ...run, accepted: true })
    this.#put('day', { ...day, runs: day.runs + 1 })
    await this.ctx.storage.setAlarm(Date.now())
    this.#log.line('runner.accepted', { runner, cli })
    return { accepted: true, code: null }
  }

  /** `status`: what ACB may record — connected or not, until when; never the login. */
  async status(runner: string, token: string): Promise<RunnerConnection | { code: string }> {
    const v = await this.#verify(token, 'status', runner)
    if (!v.ok) return { code: v.code }
    const entry = (kind: RunnerCli) => {
      const s = this.#login(kind)
      return { connected: !!s, connectedAt: s?.savedAt ?? null, expiresAt: s?.expiresAt ?? null }
    }
    return {
      runner, logins: { claude: entry('claude'), codex: entry('codex') },
      quotaWaitUntil: this.#get<string>('quotaWaitUntil') ?? null, lastRunAt: this.#get<string>('lastRunAt') ?? null,
      revoked: this.#get<boolean>('revoked') ?? false,
    }
  }

  /**
   * `revoke` (leaving, moving, stopped): marked first, so a step in flight sees it and neither saves, finishes nor
   * schedules again; then the logins are forgotten and the sandbox destroyed (its work ends unreported).
   */
  async revoke(runner: string, token: string): Promise<Answer> {
    const v = await this.#verify(token, 'revoke', runner)
    if (!v.ok) return v
    this.#put('revoked', true)
    for (const k of ['login:claude', 'login:codex', 'run', 'codexLogin', 'quotaWaitUntil']) this.#del(k)
    // The conversation records go with the logins (付録F).
    this.#memory(runner)?.forgetAll()
    await this.ctx.storage.deleteAlarm()
    if (this.#c.running) {
      await containerWorkspace(this.#c).stop().catch(() => undefined)
      await this.#c.destroy().catch(() => undefined)
    }
    await this.env.CAPS.getByName('global').release(runner).catch(() => undefined)
    this.#log.line('runner.revoked', { runner })
    return { ok: true }
  }

  // ---- the member's connection (their browser, never through ACB) -----------------------------------------------
  async connectClaude(runner: string, token: string, login: unknown): Promise<Answer> {
    if (typeof login !== 'string' || !LOGIN_RE.test(login.trim())) return { ok: false, code: 'LOGIN_SHAPE' }
    const v = await this.#verify(token, 'connect', runner)
    if (!v.ok) return v
    if (this.#get<boolean>('revoked')) return { ok: false, code: 'REVOKED' }
    const root = this.env.RUNNER_CREDENTIAL_ROOT
    if (!root) return { ok: false, code: 'RUNNER_NOT_SET_UP' }
    const nowMs = Date.now()
    const sealed = await sealLogin(root, runner, 'claude', login.trim(), nowMs, new Date(nowMs + CLAUDE_TOKEN_LIFE_MS).toISOString())
    if (this.#get<boolean>('revoked')) return { ok: false, code: 'REVOKED' }
    this.#put('login:claude', sealed)
    this.#log.line('runner.connected', { runner, cli: 'claude' })
    return { ok: true }
  }

  /**
   * Codex: device login inside the member's own sandbox. Answers the page to open and the code to type there. The
   * login is reserved before any container work: no start is accepted while it is pending.
   */
  async codexLoginStart(runner: string, token: string): Promise<({ ok: true; loginId: string; url: string; userCode: string }) | { ok: false; code: string }> {
    const v = await this.#verify(token, 'connect', runner)
    if (!v.ok) return v
    if (!this.env.RUNNER_CREDENTIAL_ROOT) return { ok: false, code: 'RUNNER_NOT_SET_UP' }
    const loginId = toBase64Url(crypto.getRandomValues(new Uint8Array(32)))
    const pending: CodexLoginPending = { idHash: await sha256Hex(loginId), startedMs: Date.now() }
    if (this.#get<boolean>('revoked')) return { ok: false, code: 'REVOKED' }
    if (this.#get<RunRecord>('run') || this.#get<CodexLoginPending>('codexLogin')) return { ok: false, code: 'BUSY' }
    this.#put('codexLogin', pending)
    await this.ctx.storage.setAlarm(Date.now() + LOGIN_TICK_MS)
    const fail = async (code: string) => {
      if (this.#get<CodexLoginPending>('codexLogin')?.idHash === pending.idHash) this.#del('codexLogin')
      if (this.#c.running) await this.#c.destroy().catch(() => undefined)
      return { ok: false as const, code }
    }
    try {
      await this.#ensureContainer()
      const log = '/workspace/codex-login.log'
      await hostExec(this.#c, ['bash', '-c', `rm -f ${log}`])
      await this.#c.exec(['setsid', 'bash', '-c', `timeout ${CODEX_LOGIN_WINDOW_MS / 1000} codex login --device-auth > ${log} 2>&1 < /dev/null`], {
        cwd: '/workspace', env: { HOME: '/root' }, stdout: 'ignore', stderr: 'ignore',
      })
      let url: string | null = null
      let userCode: string | null = null
      for (let i = 0; i < 10 && !(url && userCode); i++) {
        await new Promise(r => setTimeout(r, 1500))
        const text = (await readFile(this.#c, log, 8_000)) ?? ''
        url = /https:\/\/[^\s"'<>]+/.exec(text)?.[0] ?? null
        userCode = /\b[A-Z0-9]{4,5}-[A-Z0-9]{4,5}\b/.exec(text)?.[0] ?? null
      }
      if (!url || !userCode) return fail('LOGIN_NOT_READY')
      return { ok: true, loginId, url, userCode }
    } catch {
      return fail('LOGIN_NOT_READY')
    }
  }

  async codexLoginFinish(runner: string, loginId: unknown): Promise<({ ok: true; connected: boolean }) | { ok: false; code: string }> {
    const pending = this.#get<CodexLoginPending>('codexLogin')
    if (!pending || typeof loginId !== 'string' || Date.now() - pending.startedMs > CODEX_LOGIN_WINDOW_MS
      || !(await sameSecret(await sha256Hex(loginId), pending.idHash))) return { ok: false, code: 'LOGIN_EXPIRED' }
    const root = this.env.RUNNER_CREDENTIAL_ROOT
    if (!root) return { ok: false, code: 'RUNNER_NOT_SET_UP' }
    if (!this.#c.running) {
      this.#del('codexLogin')
      return { ok: false, code: 'LOGIN_LOST' }
    }
    const status = await hostExec(this.#c, ['bash', '-c', 'codex login status 2>&1 < /dev/null'])
    if (!/logged in/i.test(status.stdout) || /not logged in/i.test(status.stdout)) return { ok: true, connected: false }
    const file = await readWholeFile(this.#c, CODEX_AUTH, CODEX_AUTH_CAP)
    if (!file.ok || !isJson(file.text)) return { ok: true, connected: false }
    const sealed = await sealLogin(root, runner, 'codex', file.text, Date.now(), null)
    if (this.#get<boolean>('revoked') || this.#get<CodexLoginPending>('codexLogin')?.idHash !== pending.idHash) return { ok: false, code: 'LOGIN_EXPIRED' }
    this.#put('login:codex', sealed)
    this.#del('codexLogin')
    await this.#c.destroy().catch(() => undefined)
    this.#log.line('runner.connected', { runner, cli: 'codex' })
    return { ok: true, connected: true }
  }

  // ---- the clock -------------------------------------------------------------------------------------------------
  /** The run is still the one stored, and the runner was not revoked meanwhile (a step checks after every await). */
  #isCurrent(run: RunRecord): boolean {
    const now = this.#get<RunRecord>('run')
    return !this.#get<boolean>('revoked') && now !== undefined && now.acceptedMs === run.acceptedMs && now.occurrenceId === run.occurrenceId
  }

  async alarm(): Promise<void> {
    const nowMs = Date.now()
    const pending = this.#get<CodexLoginPending>('codexLogin')
    if (pending) {
      if (nowMs - pending.startedMs > CODEX_LOGIN_WINDOW_MS) {
        this.#del('codexLogin')
        if (this.#c.running) await this.#c.destroy().catch(() => undefined)
        return this.#idleAlarm(this.#get<string>('runner'))
      }
      // Keeps the container awake while the member types the code (it sleeps without a call).
      if (this.#c.running) await hostExec(this.#c, ['true']).catch(() => undefined)
      // Read again after the await: a login that finished meanwhile (and a run accepted after it) owns the clock now.
      if (this.#get<CodexLoginPending>('codexLogin')?.idHash === pending.idHash) await this.ctx.storage.setAlarm(nowMs + LOGIN_TICK_MS)
      return
    }
    const run = this.#get<RunRecord>('run')
    const runner = this.#get<string>('runner')
    if (!run || !runner) return this.#idleAlarm(runner)
    if (!run.accepted) {
      if (nowMs - run.acceptedMs < RESERVATION_MS) await this.ctx.storage.setAlarm(run.acceptedMs + RESERVATION_MS)
      else {
        this.#del('run')
        await this.env.CAPS.getByName('global').release(runner).catch(() => undefined)
        await this.#idleAlarm(runner)
      }
      return
    }
    if (run.cleaning) return this.#endRun(runner, run, run.cleaning)
    let step: Step
    let pass = run.pass
    try {
      const made = await this.#machine(runner, run)
      if (made === null) {
        // The login is gone or does not open (revoked, a changed root): the work ends unreported.
        step = { kind: 'ended', end: 'refused', code: 'NOT_CONNECTED', runId: run.active?.runId ?? null }
      } else if (run.active) {
        step = await made.machine.tick(run.active)
      } else {
        // A claim always starts in a fresh sandbox: nothing of an earlier, interrupted start may write into this run. It is
        // started when the run's files are put into it (`#machine`'s workspace), not before the claim: reading the minutes
        // takes time, and an idle sandbox sleeps.
        if (this.#c.running) await this.#c.destroy()
        if (!this.#isCurrent(run)) return
        step = await made.machine.begin(run.occurrenceId)
      }
      if (made) pass = made.pass()
    } catch (cause) {
      if (!this.#isCurrent(run)) return
      this.#log.line('runner.step-failed', { runner, error: cause instanceof Error ? cause.name : 'unknown' })
      const latest = this.#get<RunRecord>('run') as RunRecord
      if (!latest.active && latest.beginAttempts + 1 >= BEGIN_ATTEMPTS) {
        step = { kind: 'ended', end: 'refused', code: 'BEGIN_FAILED', runId: null }
      } else {
        this.#put('run', { ...latest, beginAttempts: latest.beginAttempts + (latest.active ? 0 : 1) })
        await this.ctx.storage.setAlarm(Date.now() + TICK_MS)
        return
      }
    }
    // Revoked (or replaced) while the step ran: the revoke cleaned up; nothing is saved or scheduled again.
    if (!this.#isCurrent(run)) {
      if (this.#c.running) await this.#c.destroy().catch(() => undefined)
      return
    }
    if (step.kind === 'working') {
      this.#put('run', { ...(this.#get<RunRecord>('run') as RunRecord), active: step.run, pass })
      await this.ctx.storage.setAlarm(Date.now() + TICK_MS)
      return
    }
    await this.#endRun(runner, this.#get<RunRecord>('run') as RunRecord, { end: step.end, quota: step.quota === true })
  }

  async #ensureContainer(): Promise<void> {
    if (!this.#c.running) this.#c.start({ image: this.#c.images.sandbox, instance: 'basic', enableInternet: true })
    await this.#c.setInactivityTimeout(INACTIVITY_MS)
  }

  async #machine(runner: string, run: RunRecord) {
    const root = this.env.RUNNER_CREDENTIAL_ROOT
    const sealed = this.#login(run.cli)
    if (!root || !sealed) return null
    const login = await openLogin(root, runner, run.cli, sealed)
    if (login === null) return null
    const acb = createAcbHttp({ origin: this.env.ACB_ORIGIN, runnerKey: this.env.CLOUD_RUNNER_KEY ?? '', runnerId: runner, pass: run.pass, fetch: (i, init) => fetch(i, init) })
    const machine = createRunMachine({
      acb,
      workspace: this.#freshWorkspace(runner, run),
      cli: run.cli === 'claude' ? claudeProvider(login) : codexProvider(login),
      deviceId: runner,
      nowMs: () => Date.now(),
      log: this.#log,
      memory: this.#memory(runner) ?? undefined,
      // Throws when the run was revoked meanwhile: nothing is started or finished after a revoke.
      save: async active => {
        if (!this.#isCurrent(run)) throw new Error('RUN_REVOKED')
        this.#put('run', { ...(this.#get<RunRecord>('run') as RunRecord), active, pass: acb.pass() })
      },
    })
    return { machine, pass: () => acb.pass() }
  }

  /** The container's workspace, its sandbox started (and Codex's login restored) right before the run's files go in. */
  #freshWorkspace(runner: string, run: RunRecord) {
    const inner = containerWorkspace(this.#c)
    return {
      ...inner,
      prepare: async (files: Parameters<typeof inner.prepare>[0]) => {
        await this.#ensureContainer()
        if (run.cli === 'codex') await this.#restoreCodex(runner)
        return inner.prepare(files)
      },
    }
  }

  async #restoreCodex(runner: string): Promise<void> {
    const sealed = this.#login('codex')
    const root = this.env.RUNNER_CREDENTIAL_ROOT
    const file = sealed && root ? await openLogin(root, runner, 'codex', sealed) : null
    if (file === null) throw new Error('CODEX_LOGIN_UNREADABLE')
    await writeFile(this.#c, CODEX_AUTH, utf8(file), true)
  }

  /**
   * A run's end: Codex's renewed login kept, the sandbox destroyed (nothing of the run outlives it), the slot freed. Its
   * state is `cleaning` until done, so a failure here is tried again by the next alarm, never by running the run again.
   */
  async #endRun(runner: string, run: RunRecord, ended: { end: RunnerEnd; quota: boolean; attempts?: number }): Promise<void> {
    const cleaning = { end: ended.end, quota: ended.quota, attempts: (ended.attempts ?? 0) + 1 }
    this.#put('run', { ...run, cleaning })
    try {
      // After a few failed reads the sandbox goes anyway (the stored login stays as it was).
      if (run.cli === 'codex' && this.#c.running && cleaning.attempts <= CLEANING_ATTEMPTS) await this.#keepCodexLogin(runner)
      // Past a few attempts the cleaning finishes anyway: the container sleeps on its own, the slot expires.
      const lastTry = cleaning.attempts > CLEANING_ATTEMPTS
      if (this.#c.running) await this.#c.destroy().catch(e => { if (!lastTry) throw e })
      await this.env.CAPS.getByName('global').release(runner).catch(e => { if (!lastTry) throw e })
    } catch (cause) {
      this.#log.line('runner.cleaning-failed', { runner, error: cause instanceof Error ? cause.name : 'unknown' })
      await this.ctx.storage.setAlarm(Date.now() + TICK_MS)
      return
    }
    if (!this.#isCurrent(run)) return
    const nowMs = Date.now()
    const day = this.#day(nowMs)
    this.#put('day', { ...day, minutes: day.minutes + Math.ceil((nowMs - run.acceptedMs) / 60_000) })
    this.#put('lastRunAt', new Date(nowMs).toISOString())
    // The subscription's limit was reached: wait, whatever became of the finish's answer.
    if (cleaning.quota || cleaning.end === 'quota-wait') {
      this.#put('quotaWaitUntil', new Date(nowMs + intVar(this.env.RUNNER_QUOTA_WAIT_MINUTES, 60) * 60_000).toISOString())
    }
    this.#del('run')
    await this.#idleAlarm(runner)
    this.#log.line('runner.cleaned', { runner, end: cleaning.end })
  }

  /**
   * Codex renews its login file during a run: the whole file is kept (never one cut at the cap). A read that failed is
   * tried again (the cleaning throws and the next alarm retries before the sandbox goes); a file missing, too large or
   * not JSON leaves the stored one as it was.
   */
  async #keepCodexLogin(runner: string): Promise<void> {
    const root = this.env.RUNNER_CREDENTIAL_ROOT
    if (!root || this.#get<boolean>('revoked')) return
    const file = await readWholeFile(this.#c, CODEX_AUTH, CODEX_AUTH_CAP)
    if (!file.ok) {
      if (file.why === 'failed') throw new Error('CODEX_LOGIN_NOT_READ')
      this.#log.line('runner.codex-login-not-kept', { runner, code: file.why })
      return
    }
    if (!isJson(file.text)) return
    const sealed = await sealLogin(root, runner, 'codex', file.text, Date.now(), null)
    if (!this.#get<boolean>('revoked')) this.#put('login:codex', sealed)
  }
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}
