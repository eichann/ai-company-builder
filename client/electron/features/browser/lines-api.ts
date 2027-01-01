// The server's routes of opened lines that a read-only inspection uses (agent-browser.md "The inspection in the chat";
// server/src/routes/browser-lines.ts): make the inspection's plan, report its result once, tell a shape change. The
// member's session (cookies) for every call. What is sent is the request's own line and values, the result in fixed
// words (each read's status, each check's mark) and the notice's map names and counts — never a value the site showed.
// No call retries by itself.
//
// Since PR 5c also a plan of writes (write-line-runner.ts, write-lines.ts): the draft (with the account the app read), its
// approve / claim / cancel and the person's confirm with the session; a write's permit with the session AND the execution's
// secret in its header; a write's report with the secret alone (the member may have left), never the session. The secret
// goes only in `X-ACB-Browser-Execution`, never an address or a body, and is never logged. Ids go into an address only
// in the server's own shapes (`bl_` / `bw_` + 32 hex).
//
// This PC's key (agent-browser.md "This PC's registration"; device.ts) goes in `X-ACB-Browser-Device` **only on the
// steps the server's gate asks** — a plan's creation (inspection or writes), approve, claim, every permit — and only
// while this PC has a key; never on get, cancel, confirm, the result, the notice or the report.
import type { BrowserFramePermitRequest } from '../../../../shared/types/browser-frames'
import type { BrowserFrameRequest } from '../../../../shared/core/browser-frame-match'
import type { BrowserShapeNotice } from '../../../../shared/core/browser-map'
import type { BrowserLineRef } from '../../../../shared/types/browser-lines'
import type { BrowserSuppliedValue } from '../../../../shared/core/browser-read-line'
import { BROWSER_COMPANY_ID_RE } from '../../../shared/browser-plans'
import { BROWSER_LINE_PLAN_ID_RE } from '../../../shared/browser-inspection'
import type { BrowserInspectionReport, BrowserLineReporter } from './read-line-runner'
import { BROWSER_EXECUTION_HEADER } from './plans-api'
import { BROWSER_DEVICE_HEADER } from '../../../../shared/core/browser-device'
import { processLeftBehind, type LeftBehind } from './left-behind'
import type { BrowserResult } from '../../../../shared/core/browser-result'
import { BROWSER_RUN_ID_RE } from '../../../../shared/core/browser-run-log'
import type { BrowserRunFinish } from '../../../../shared/types/browser-runs'
import type { BrowserPermitCheck, BrowserRunPromiseAddition, BrowserRunPromiseInput } from '../../../../shared/core/browser-run-promise'
import { BROWSER_PRESS_FINGERPRINT_RE } from '../../../../shared/core/browser-press'
import { BROWSER_TRIAL_STOPS, type BrowserTrialStop } from '../../../../shared/core/browser-trial'

/** A server answer (the same three kinds as the plans' client; this module never imports the old path's runner). */
export type BrowserLinesAnswer =
  | { kind: 'ok'; value: unknown }
  /** `freeAt`: on a busy refusal, the latest the holder can keep the domain (the server's ISO time; absent from an older server). */
  | { kind: 'refused'; code: string | null; freeAt?: string }
  | { kind: 'no-answer' }

const CODE_RE = /^[A-Z][A-Z0-9_]{0,63}$/
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const EXEC_ID_RE = /^bw_[0-9a-f]{32}$/
const SECRET_RE = /^[A-Za-z0-9_-]{32,200}$/
const HASH_RE = /^sha256:[0-9a-f]{64}$/

export interface BrowserLinesHttpDeps {
  baseUrl: () => string
  cookies: () => string[]
  fetch?: typeof fetch
  /** This PC's key header value (device.ts), or null when this PC has none: sent on the gated steps only. */
  deviceKey?: () => string | null
  /** Each call's own limit (default 15 s). */
  timeoutMs?: number
  /** Tests only: the app uses the process's one (left-behind.ts). */
  leftBehind?: LeftBehind
}

export interface BrowserLinesHttp extends BrowserLineReporter {
  /** `POST /browser-line-plans { line, values, conversationId? }`: an inspection's plan (the server's gate decides). */
  createInspection(companyId: string, body: { line: BrowserLineRef; values: Record<string, BrowserSuppliedValue>; conversationId?: string }): Promise<BrowserLinesAnswer>
}

/** The routes a plan of writes uses (PR 5c). */
export interface BrowserLineWritesApi {
  /** `POST /browser-line-plans { line, values, account, conversationId? }`: a draft (the server's gate and the values' sources). */
  createWrites(companyId: string, body: { line: BrowserLineRef; values: Record<string, BrowserSuppliedValue>; account: string; conversationId?: string }): Promise<BrowserLinesAnswer>
  get(companyId: string, planId: string): Promise<BrowserLinesAnswer>
  approve(companyId: string, planId: string, contentHash: string): Promise<BrowserLinesAnswer>
  claim(companyId: string, planId: string): Promise<BrowserLinesAnswer>
  cancel(companyId: string, planId: string): Promise<BrowserLinesAnswer>
  /** One write's permit: the session and the secret in its header; `signal` aborts it (the app gave up waiting). */
  permit(companyId: string, executionId: string, secret: string, index: number, signal: AbortSignal): Promise<BrowserLinesAnswer>
  /** One write's report: the secret alone (no session). */
  report(secret: string, body: { index: number; result: 'done' | 'not_sent' | 'unknown'; reason?: string; createdId?: string }): Promise<BrowserLinesAnswer>
  confirm(companyId: string, executionId: string, index: number, result: 'done' | 'not_done'): Promise<BrowserLinesAnswer>
}

/** The operator's runs (agent-browser.md "The operator's window tools"; server routes/browser-runs.ts). */
export interface BrowserRunsApi {
  /** `POST /browser-runs { host, conversationId?, frameRunId? }` + this PC's key: the server's gate and the company × domain lock. */
  runStart(companyId: string, body: { host: string; conversationId?: string; frameRunId?: string; write?: true }): Promise<BrowserLinesAnswer>
  /** `POST /browser-runs/:runId/continue` + this PC's key: the gate again before a step; the lease renewed. */
  /** Before each step (a step of the budget); `wait`: while the person answers a card (the lease only, no step). */
  runContinue(companyId: string, runId: string, opts?: { wait: true }): Promise<BrowserLinesAnswer>
  /** `POST /browser-runs/:runId/finish { outcome, reason?, steps }`: the log (no value) and the lock released. */
  runFinish(companyId: string, runId: string, body: BrowserRunFinish): Promise<BrowserLinesAnswer>
}

/** The member is away from a run's sign-in (login-wait.ts). */
export interface BrowserLoginWaitApi {
  /** `POST /browser-runs/:runId/login-wait` (no more than the run's id): the member has not come back to its sign-in (login-wait.ts). */
  runLoginWait(companyId: string, runId: string): Promise<BrowserLinesAnswer>
}

const refusedLocally: BrowserLinesAnswer = { kind: 'refused', code: null }

/**
 * A write run's frames (agent-browser.md "Writes within frames"; server routes/browser-frames.ts): start, approve, permit
 * and a sure report carry this PC's key; get and end are the member's session alone. The one-time approval value goes only
 * in the approve body, from main's memory (never an AI tool's answer).
 */
export interface BrowserFramesApi {
  /** How the work of a run marked for a business step's record ended (`on_result`; for-record.ts). */
  stepResult(companyId: string, body: { conversationId: string; runId: string; result: BrowserResult }): Promise<BrowserLinesAnswer>
  frameStart(companyId: string, body: { skill: string; conversationId?: string; press?: 1 | 2; trial?: 1; forStep?: { record: string; list?: { id: string; row: number } } } | { draft: { id: string; version: string }; conversationId?: string; press?: 1 | 2; attach?: 1 } | { plan: { domain: string; writes: unknown[] }; conversationId?: string; press?: 1 | 2; attach?: 1 }): Promise<BrowserLinesAnswer>
  frameApprove(companyId: string, runId: string, body: { planHash: string; approvalToken: string }): Promise<BrowserLinesAnswer>
  framePermit(companyId: string, runId: string, body: { frame: number; request: { method: string; path: string; fields: Record<string, string> }; check?: BrowserPermitCheck; press?: { seq: number; fingerprint: string }
    /** A write carrying files: the sha256 of each, by field (the server checks the frame declares each field). */
    files?: Record<string, string>
    /** A write that is one page of an application the run was admitted to send (a list's row): the part the app holds now. */
    application?: { id: string; page: number; part: string } }): Promise<BrowserLinesAnswer>
  /**
   * A held write of a `confirm: person` frame, registered for the person's press; this PC's key. Its answer's one-time
   * `pressToken` stays in the work wiring's memory for the card (never an AI tool's answer or a log).
   */
  framePressRegister?(companyId: string, runId: string, body: { frame: number; fingerprint: string; /** This write was sent before: ask to send it again. */ resend?: { request: BrowserFramePermitRequest } }): Promise<BrowserLinesAnswer>
  /** The person's ［申請する］ on the card (the work wiring's card only; no AI tool reaches it); this PC's key. */
  framePress?(companyId: string, runId: string, press: number, body: { pressToken: string; fingerprint: string }): Promise<BrowserLinesAnswer>
  frameReport(companyId: string, runId: string, body: { write: number; result: 'done' | 'not_sent' | 'unknown' | 'refused'; reason?: string; created?: string; checked?: 'unchanged' }): Promise<BrowserLinesAnswer>
  /** The run's promise (agent-browser.md "The run's promise"), once, before its first permit; this PC's key. */
  framePromise?(companyId: string, runId: string, body: BrowserRunPromiseInput): Promise<BrowserLinesAnswer>
  /** The person's 「書いてよい」 on the card for one held write (the work wiring's card only; no AI tool reaches it); this PC's key. */
  framePromiseAdd?(companyId: string, runId: string, body: BrowserRunPromiseAddition): Promise<BrowserLinesAnswer>
  /** One more target of a one-off plan's open run, as the app saw the page send to it: nothing goes there without the person's press; this PC's key. */
  frameAdd?(companyId: string, runId: string, body: BrowserFrameRequest): Promise<BrowserLinesAnswer>
  /** `stop`: how a run under test (事前テスト) ended before any write fit a frame (its result keeps it). */
  frameEnd(companyId: string, runId: string, body?: { stop: BrowserTrialStop }): Promise<BrowserLinesAnswer>
  /**
   * 事前テスト: the first write of a run under test that fits a frame, judged by the server as a permit would be and never
   * permitted (the same request a permit carries: the frame's declared fields as sent, and the check's digests); this PC's
   * key. Its answer is the run's one result (codes and headings, never a value).
   */
  frameTrialCheck?(companyId: string, runId: string, body: { frame: number; request: { method: string; path: string; fields: Record<string, string> }; check?: BrowserPermitCheck }): Promise<BrowserLinesAnswer>
  /**
   * The person's answer about a write in doubt, from the card's ［済んでいた］／［されていなかった］ only (the work wiring's
   * `confirm`, reached from the main window's card IPC; no AI tool calls it). This PC's key: bound like a sure report.
   */
  frameConfirm(companyId: string, runId: string, body: { write: number; answer: 'done' | 'not_done' }): Promise<BrowserLinesAnswer>
  /** `GET /browser-frame-runs/:runId` (the member's session): the run as the server holds it, for the card's write in doubt. */
  frameGet(companyId: string, runId: string): Promise<BrowserLinesAnswer>
}

/**
 * Applications the member presses for, one or many together (server/src/services/browser-requests.ts; a list's rows). The
 * registration's one-time `pressToken` stays with its caller for the member's own press: no AI tool reaches these.
 */
export interface BrowserRequestsApi {
  /** Digests only, never a value. */
  requestDraft(companyId: string, body: { origin: string; capability: string; item: string; host: string; pages: number; payload: string; parts: string[] }): Promise<BrowserLinesAnswer>
  requestPressRegister(companyId: string, body: { requests: Array<{ id: string; version: number }>; list?: true }): Promise<BrowserLinesAnswer>
  requestPress(companyId: string, body: { pressToken: string; requests: Array<{ id: string; version: number }> }): Promise<BrowserLinesAnswer>
  /** Right before a run sends an application: once, within its press's time. */
  requestAdmit(companyId: string, runId: string, requestId: string): Promise<BrowserLinesAnswer>
}

const REQUEST_ID_RE = /^br_[0-9a-f]{32}$/
const FRAME_RUN_ID_RE = /^bf_[0-9a-f]{32}$/
const APPROVAL_TOKEN_RE = /^[0-9a-f]{64}$/
const PRESS_TOKEN_RE = /^[0-9a-f]{64}$/

export function createBrowserLinesHttp(deps: BrowserLinesHttpDeps): BrowserLinesHttp & BrowserLineWritesApi & BrowserRunsApi & BrowserLoginWaitApi & BrowserFramesApi & BrowserRequestsApi {
  const doFetch = deps.fetch ?? fetch

  /** 2xx with `data` → ok; 4xx → refused (the server's code); anything else → no answer. */
  async function post(path: string, body: unknown, opts: { method?: 'GET' | 'POST'; session?: boolean; secret?: string; signal?: AbortSignal; device?: true } = {}): Promise<BrowserLinesAnswer> {
    const base = deps.baseUrl().replace(/\/+$/, '')
    const session = opts.session ?? true
    const cookies = session ? deps.cookies() : []
    if (!base || (session && cookies.length === 0)) return { kind: 'no-answer' }
    const method = opts.method ?? 'POST'
    const headers: Record<string, string> = method === 'POST' ? { 'Content-Type': 'application/json' } : {}
    if (session) headers.Cookie = cookies.join('; ')
    if (opts.secret !== undefined) headers[BROWSER_EXECUTION_HEADER] = opts.secret
    if (opts.device) {
      const key = deps.deviceKey?.() ?? null
      if (key) headers[BROWSER_DEVICE_HEADER] = key
    }
    const timeout = AbortSignal.timeout(deps.timeoutMs ?? 15_000)
    try {
      const res = await doFetch(`${base}${path}`, {
        method, redirect: 'error', cache: 'no-store', headers,
        ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
        signal: opts.signal ? AbortSignal.any([timeout, opts.signal]) : timeout,
      })
      const json = await res.json().catch(() => null) as Record<string, unknown> | null
      if (res.status >= 200 && res.status < 300 && json && json.data !== undefined) return { kind: 'ok', value: json.data }
      if (res.status >= 400 && res.status < 500) {
        const code = typeof json?.code === 'string' && CODE_RE.test(json.code) ? json.code : null
        // Only a time in the server's own shape (never any other text of the answer).
        const freeAt = typeof json?.freeAt === 'string' && ISO_RE.test(json.freeAt) ? json.freeAt : undefined
        return { kind: 'refused', code, ...(freeAt ? { freeAt } : {}) }
      }
      return { kind: 'no-answer' }
    } catch {
      return { kind: 'no-answer' }
    }
  }

  const company = (companyId: string) => `/api/companies/${companyId}`
  const companyOk = (companyId: string) => BROWSER_COMPANY_ID_RE.test(companyId)

  /** A run's start, only after what a dead app of this PC left is ended (left-behind.ts): no start goes before its mark. */
  async function start(companyId: string, path: string, body: unknown): Promise<BrowserLinesAnswer> {
    const ready = await (deps.leftBehind ?? processLeftBehind).release(deps.baseUrl(), companyId, (method, route, sent) =>
      post(`${company(companyId)}${route}`, sent, { method, ...(method === 'GET' ? { device: true as const } : {}) }))
    return ready ? post(`${company(companyId)}${path}`, body, { device: true }) : { kind: 'no-answer' }
  }

  const planOk = (companyId: string, planId: string) => companyOk(companyId) && BROWSER_LINE_PLAN_ID_RE.test(planId)
  const execOk = (companyId: string, executionId: string) => companyOk(companyId) && EXEC_ID_RE.test(executionId)

  const frameOk = (companyId: string, runId: string) => companyOk(companyId) && FRAME_RUN_ID_RE.test(runId)

  return {
    stepResult: async (companyId, body) => frameOk(companyId, body.runId) ? post(`${company(companyId)}/me/plugin-steps/results`, body) : refusedLocally,
    frameStart: async (companyId, body) => companyOk(companyId) ? start(companyId, '/browser-frame-runs', body) : refusedLocally,
    frameApprove: async (companyId, runId, body) => frameOk(companyId, runId) && HASH_RE.test(body.planHash) && APPROVAL_TOKEN_RE.test(body.approvalToken)
      ? post(`${company(companyId)}/browser-frame-runs/${runId}/approve`, { planHash: body.planHash, approvalToken: body.approvalToken }, { device: true }) : refusedLocally,
    framePermit: async (companyId, runId, body) => frameOk(companyId, runId) && Number.isSafeInteger(body.frame) && body.frame >= 1
      ? post(`${company(companyId)}/browser-frame-runs/${runId}/permit`, { frame: body.frame, request: body.request, ...(body.check ? { check: body.check } : {}), ...(body.press ? { press: { seq: body.press.seq, fingerprint: body.press.fingerprint } } : {}), ...(body.files ? { files: { ...body.files } } : {}), ...(body.application ? { application: { id: body.application.id, page: body.application.page, part: body.application.part } } : {}) }, { device: true }) : refusedLocally,
    framePressRegister: async (companyId, runId, body) => frameOk(companyId, runId) && Number.isSafeInteger(body.frame) && body.frame >= 1 && BROWSER_PRESS_FINGERPRINT_RE.test(body.fingerprint)
      ? post(`${company(companyId)}/browser-frame-runs/${runId}/presses`, { frame: body.frame, fingerprint: body.fingerprint, ...(body.resend ? { resend: body.resend } : {}) }, { device: true }) : refusedLocally,
    framePress: async (companyId, runId, press, body) => frameOk(companyId, runId) && Number.isSafeInteger(press) && press >= 1 && PRESS_TOKEN_RE.test(body.pressToken) && BROWSER_PRESS_FINGERPRINT_RE.test(body.fingerprint)
      ? post(`${company(companyId)}/browser-frame-runs/${runId}/presses/${press}/press`, { pressToken: body.pressToken, fingerprint: body.fingerprint }, { device: true }) : refusedLocally,
    requestDraft: async (companyId, body) => companyOk(companyId) ? post(`${company(companyId)}/browser-requests`, body) : refusedLocally,
    requestPressRegister: async (companyId, body) => companyOk(companyId) ? post(`${company(companyId)}/browser-request-presses`, body, { device: true }) : refusedLocally,
    requestPress: async (companyId, body) => companyOk(companyId) && PRESS_TOKEN_RE.test(body.pressToken)
      ? post(`${company(companyId)}/browser-request-presses/press`, body, { device: true }) : refusedLocally,
    requestAdmit: async (companyId, runId, requestId) => frameOk(companyId, runId) && REQUEST_ID_RE.test(requestId)
      ? post(`${company(companyId)}/browser-frame-runs/${runId}/requests/${requestId}/admit`, {}, { device: true }) : refusedLocally,
    framePromise: async (companyId, runId, body) => frameOk(companyId, runId) ? post(`${company(companyId)}/browser-frame-runs/${runId}/promise`, body, { device: true }) : refusedLocally,
    framePromiseAdd: async (companyId, runId, body) => frameOk(companyId, runId) && Number.isSafeInteger(body.frame) && body.frame >= 1
      ? post(`${company(companyId)}/browser-frame-runs/${runId}/promise-add`, body, { device: true }) : refusedLocally,
    frameAdd: async (companyId, runId, body) => frameOk(companyId, runId) ? post(`${company(companyId)}/browser-frame-runs/${runId}/frame-add`, body, { device: true }) : refusedLocally,
    // A sure answer (done / not_sent) counts only from the run's own PC: the key goes with every report.
    frameReport: async (companyId, runId, body) => frameOk(companyId, runId) && Number.isSafeInteger(body.write) && body.write >= 1
      ? post(`${company(companyId)}/browser-frame-runs/${runId}/report`, body, { device: true }) : refusedLocally,
    frameEnd: async (companyId, runId, body) => frameOk(companyId, runId)
      ? post(`${company(companyId)}/browser-frame-runs/${runId}/end`, body && (BROWSER_TRIAL_STOPS as readonly string[]).includes(body.stop) ? { stop: body.stop } : {}) : refusedLocally,
    frameTrialCheck: async (companyId, runId, body) => frameOk(companyId, runId) && Number.isSafeInteger(body.frame) && body.frame >= 1
      ? post(`${company(companyId)}/browser-frame-runs/${runId}/trial-check`, { frame: body.frame, request: body.request, ...(body.check ? { check: body.check } : {}) }, { device: true }) : refusedLocally,
    frameGet: async (companyId, runId) => frameOk(companyId, runId) ? post(`${company(companyId)}/browser-frame-runs/${runId}`, null, { method: 'GET' }) : refusedLocally,
    frameConfirm: async (companyId, runId, body) => frameOk(companyId, runId) && Number.isSafeInteger(body.write) && body.write >= 1 && (body.answer === 'done' || body.answer === 'not_done')
      ? post(`${company(companyId)}/browser-frame-runs/${runId}/confirm`, { write: body.write, answer: body.answer }, { device: true }) : refusedLocally,
    createWrites: async (companyId, body) => companyOk(companyId) && typeof body.account === 'string'
      ? post(`${company(companyId)}/browser-line-plans`, body, { device: true }) : refusedLocally,
    get: async (companyId, planId) => planOk(companyId, planId) ? post(`${company(companyId)}/browser-line-plans/${planId}`, null, { method: 'GET' }) : refusedLocally,
    approve: async (companyId, planId, contentHash) => planOk(companyId, planId) && HASH_RE.test(contentHash)
      ? post(`${company(companyId)}/browser-line-plans/${planId}/approve`, { contentHash }, { device: true }) : refusedLocally,
    claim: async (companyId, planId) => planOk(companyId, planId) ? post(`${company(companyId)}/browser-line-plans/${planId}/claim`, {}, { device: true }) : refusedLocally,
    cancel: async (companyId, planId) => planOk(companyId, planId) ? post(`${company(companyId)}/browser-line-plans/${planId}/cancel`, {}) : refusedLocally,
    permit: async (companyId, executionId, secret, index, signal) => execOk(companyId, executionId) && SECRET_RE.test(secret) && Number.isSafeInteger(index) && index >= 1
      ? post(`${company(companyId)}/browser-line-executions/${executionId}/permit`, { index }, { secret, signal, device: true }) : refusedLocally,
    // The secret alone proves it (server `ownCredential`): no session goes with it.
    report: async (secret, body) => SECRET_RE.test(secret)
      ? post('/api/browser-line-executions/report', body, { session: false, secret }) : refusedLocally,
    confirm: async (companyId, executionId, index, result) => execOk(companyId, executionId) && Number.isSafeInteger(index) && index >= 1
      ? post(`${company(companyId)}/browser-line-executions/${executionId}/confirm`, { index, result }) : refusedLocally,
    // The operator's runs (agent-browser.md "The operator's window tools"): the start and every continue are gated (this PC's
    // key); the finish is clean-up (the log and the lock), never gated.
    runStart: async (companyId, body) => companyOk(companyId) ? start(companyId, '/browser-runs', body) : refusedLocally,
    runContinue: async (companyId, runId, opts) => companyOk(companyId) && BROWSER_RUN_ID_RE.test(runId)
      ? post(`${company(companyId)}/browser-runs/${runId}/continue`, opts?.wait ? { wait: true } : {}, { device: true }) : refusedLocally,
    runFinish: async (companyId, runId, body) => companyOk(companyId) && BROWSER_RUN_ID_RE.test(runId)
      ? post(`${company(companyId)}/browser-runs/${runId}/finish`, body) : refusedLocally,
    runLoginWait: async (companyId, runId) => companyOk(companyId) && BROWSER_RUN_ID_RE.test(runId)
      ? post(`${company(companyId)}/browser-runs/${runId}/login-wait`, {}) : refusedLocally,
    createInspection: async (companyId, body) => companyOk(companyId) ? post(`${company(companyId)}/browser-line-plans`, body, { device: true }) : refusedLocally,
    // The result: exactly { reads, checks } (fixed words), once per plan; the runner calls it only for a judged run.
    result: async (companyId: string, planId: string, report: BrowserInspectionReport) => companyOk(companyId) && BROWSER_LINE_PLAN_ID_RE.test(planId)
      ? post(`${company(companyId)}/browser-line-plans/${planId}/result`, { reads: report.reads, checks: report.checks }) : refusedLocally,
    // The notice: exactly the server's five keys, rebuilt here too (no key name can ride along).
    notice: async (companyId: string, n: BrowserShapeNotice) => companyOk(companyId)
      ? post(`${company(companyId)}/browser-shape-notices`, { site: n.site, mapVersion: n.mapVersion, thing: n.thing, change: n.change, count: n.count }) : refusedLocally,
  }
}
