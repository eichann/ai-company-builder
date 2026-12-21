/**
 * ACB over HTTP, as the member's runner calls it: the runner's own route only (shared/types/cloud-runner.ts, the one
 * contract both sides read) — never a member's session or route.
 *
 *   POST /api/cloud-runner/claim                 the reserved delivery, once, with its one-time pass → the run's own pass
 *   GET  /api/cloud-runner/stop                  the server's judgement (stopped?)
 *   POST /api/cloud-runner/renew                 keep the lease
 *   GET  /api/cloud-runner/skill                 the pinned Skill's files at its version
 *   GET  /api/cloud-runner/minutes/:meetingId    a meeting its turn named, read now with the member's own permission
 *   POST /api/cloud-runner/finish                the checked result, once, at the claim's generation
 *   GET  /api/cloud-runner/run                   a finish whose answer was lost, looked up
 *
 * Every call carries the deployment's runner key (the Worker's secret: never in the sandbox the AI reads), the runner's id
 * and a pass: the delivery's one-time pass for the claim, then the run's own pass the claim answered. Bodies are never
 * logged; the caller sees statuses and codes.
 */
import { CLOUD_RUNNER_BASE, CLOUD_RUNNER_HEADERS, type CloudWorkFollowUp } from '../../shared/types/cloud-runner'
import type { JobProcedure } from '../../shared/core/jobs'
import { fromBase64 } from './bytes'
import type { AcbAnswer, AcbApi, ClaimedRun, FinishBody, SkillFile } from './ports'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const CALL_TIMEOUT_MS = 20_000
/** A 任せた仕事 has no approved minutes of its own: this long at most (the runner's ceiling may be lower). */
const WORK_MINUTES = 60
/** A meeting's minutes can take longer to read (the member's own Google permission, read now). */
const MINUTES_TIMEOUT_MS = 60_000

export interface AcbHttpOptions {
  /** ACB's origin (the one the runner was set up with). */
  origin: string
  /** The deployment's runner key (`X-ACB-Runner-Key`). */
  runnerKey: string
  /** This runner's id (`X-ACB-Runner-Id`): the one the start named. */
  runnerId: string
  /** The pass the runner holds now: the delivery's one-time pass until the claim, then the run's own. */
  pass: string
  fetch: typeof fetch
}

/** `pass()`: the pass in use now (the host keeps it with the run, so a resumed step goes on with it). */
export function createAcbHttp(opts: AcbHttpOptions): AcbApi & { pass(): string; minutes(meetingId: string): Promise<string | null> } {
  const base = `${opts.origin.replace(/\/+$/, '')}${CLOUD_RUNNER_BASE}`
  let pass = opts.pass

  /** One call; null when no answer came (it may or may not have arrived). */
  async function call(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = CALL_TIMEOUT_MS): Promise<{ status: number; json: Record<string, unknown> } | null> {
    try {
      const res = await opts.fetch(`${base}${path}`, {
        method,
        headers: {
          [CLOUD_RUNNER_HEADERS.key]: opts.runnerKey,
          [CLOUD_RUNNER_HEADERS.runner]: opts.runnerId,
          [CLOUD_RUNNER_HEADERS.authorization]: `Bearer ${pass}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const json = await res.json().catch(() => null)
      return { status: res.status, json: isObj(json) ? json : {} }
    } catch {
      return null
    }
  }
  const dataOf = (j: Record<string, unknown>): Record<string, unknown> => (isObj(j.data) ? j.data : {})
  const codeOf = (j: Record<string, unknown>): string | null => (typeof j.code === 'string' ? j.code : null)
  const answer = <T>(a: { status: number; json: Record<string, unknown> }, data: T | null): AcbAnswer<T> => ({ status: a.status, code: codeOf(a.json), data })

  /** A follow-up turn as the claim answered it (付録F), or null when it is not one (the shape checked, the texts kept as data). */
  function followUpOf(raw: unknown): CloudWorkFollowUp | null {
    if (!isObj(raw) || typeof raw.request !== 'string' || raw.request.length === 0) return null
    const earlier = Array.isArray(raw.earlier)
      ? raw.earlier.filter(isObj).filter(e => Number.isInteger(e.turn) && typeof e.request === 'string').map(e => ({ turn: e.turn as number, request: e.request as string })).slice(0, 10)
      : []
    return {
      request: raw.request, earlier,
      previous: typeof raw.previous === 'string' ? raw.previous : null,
      previousAttempt: typeof raw.previousAttempt === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(raw.previousAttempt) ? raw.previousAttempt : null,
    }
  }

  function runOf(d: Record<string, unknown>): { generation: number; claimExpiresAt: string | null; state: string } | null {
    const r = d.run
    if (!isObj(r) || !Number.isInteger(r.generation)) return null
    return { generation: r.generation as number, claimExpiresAt: typeof r.claimExpiresAt === 'string' ? r.claimExpiresAt : null, state: String(r.state ?? '') }
  }

  return {
    pass: () => pass,

    async stopped() {
      const a = await call('GET', '/stop')
      // Not answered, or refused (the delivery is over, the runner unknown): stopped (fail closed).
      if (!a || a.status !== 200) return true
      return dataOf(a.json).stopped !== false
    },

    async claim() {
      const a = await call('POST', '/claim', {})
      if (!a) return { status: 0, code: 'NO_ANSWER', data: null }
      const d = dataOf(a.json)
      const run = isObj(d.run) ? d.run : null
      const turn = isObj(d.turn) ? d.turn : null
      if ((a.status !== 200 && a.status !== 201) || !run || typeof run.id !== 'string' || !Number.isInteger(run.generation)) return answer<ClaimedRun>(a, null)
      // The claim's pass is spent: every later call uses the run's own.
      if (typeof d.runToken === 'string' && d.runToken.length > 0) pass = d.runToken
      // A 任せた仕事 (#1348): its words and folders; it has no approved minutes (the runner's own ceiling applies).
      if (d.kind === 'work' && isObj(d.work)) {
        const w = d.work
        const work: ClaimedRun = {
          runId: run.id, generation: run.generation as number, createdAt: String(run.createdAt ?? ''),
          claimExpiresAt: typeof run.claimExpiresAt === 'string' ? run.claimExpiresAt : null, minutes: WORK_MINUTES, procedure: null, inputs: [],
          work: {
            workId: String(w.workId ?? ''), title: String(w.title ?? ''), goal: String(w.goal ?? ''), doneWhen: String(w.doneWhen ?? ''),
            inputs: Array.isArray(w.inputs) ? w.inputs.filter((p): p is string => typeof p === 'string').slice(0, 20) : [], progress: w.progress ?? null,
            // 付録F: which turn, and a follow-up's request, the earlier ones, the previous result and the try ACB took for it.
            turn: Number.isInteger(w.turn) && (w.turn as number) >= 1 ? w.turn as number : 1,
            followUp: followUpOf(w.followUp),
          },
        }
        return answer(a, work)
      }
      if (!turn) return { status: 409, code: 'NOT_A_TURN', data: null }
      const grant = isObj(turn.grant) ? turn.grant : {}
      const limits = isObj(grant.limits) ? grant.limits : {}
      const meetings = Array.isArray(turn.meetings) ? turn.meetings.filter(isObj) : []
      const claimed: ClaimedRun = {
        runId: run.id,
        generation: run.generation as number,
        createdAt: String(run.createdAt ?? ''),
        claimExpiresAt: typeof run.claimExpiresAt === 'string' ? run.claimExpiresAt : null,
        minutes: typeof limits.minutes === 'number' ? limits.minutes : 0,
        procedure: isObj(turn.procedure) ? turn.procedure as unknown as JobProcedure : null,
        confirmed: Array.isArray(turn.confirmed)
          ? turn.confirmed.filter(isObj).filter(s => typeof s.key === 'string' && typeof s.note === 'string').map(s => ({ key: s.key as string, note: s.note as string })).slice(0, 50)
          : [],
        // The minutes are read one by one after the claim (`minutes`): never handed in the claim's answer.
        inputs: meetings.map(m => ({ id: String(m.id ?? ''), title: String(m.title ?? ''), at: typeof m.at === 'string' ? m.at : null, text: null })),
      }
      return answer(a, claimed)
    },

    async renew(_runId, generation) {
      const a = await call('POST', '/renew', { generation })
      if (!a) return null
      const r = runOf(dataOf(a.json))
      return answer(a, r ? { generation: r.generation, claimExpiresAt: r.claimExpiresAt } : null)
    },

    async finish(_runId, generation, body: FinishBody) {
      const a = await call('POST', '/finish', { generation, ...body })
      return a ? answer(a, null) : null
    },

    async lookup() {
      const a = await call('GET', '/run')
      if (!a) return null
      const r = runOf(dataOf(a.json))
      return answer(a, r ? { state: r.state, generation: r.generation } : null)
    },

    async skillFiles(procedure): Promise<SkillFile[] | null> {
      if (procedure.source !== 'shelf_skill') return null
      const a = await call('GET', '/skill')
      if (!a || a.status !== 200) return null
      const files = dataOf(a.json).files
      if (!Array.isArray(files)) return null
      const out: SkillFile[] = []
      for (const f of files) {
        if (!isObj(f) || typeof f.path !== 'string' || typeof f.base64 !== 'string') return null
        const bytes = fromBase64(f.base64)
        if (!bytes) return null
        out.push({ path: f.path, bytes })
      }
      return out
    },

    /** A work's folder: the files under it (only within the work's folders, as its member reads them now), or null. */
    async workFiles(path: string): Promise<string[] | null> {
      const a = await call('GET', `/files?path=${encodeURIComponent(path)}&depth=5`)
      if (!a || a.status !== 200) return null
      const entries = dataOf(a.json).entries
      if (!Array.isArray(entries)) return null
      return entries.filter(isObj).filter(e => e.type === 'file' && typeof e.path === 'string').map(e => e.path as string)
    },

    /** One file's text from the start (the server's page: at most its size). */
    async workFile(path: string): Promise<{ text: string; binary: boolean } | null> {
      const a = await call('GET', `/file?path=${encodeURIComponent(path)}&offset=1`)
      if (!a || a.status !== 200) return null
      const d = dataOf(a.json)
      if (d.binary === true) return { text: '', binary: true }
      // The member's view's reading (shared/types/company-files.ts `CompanyFileContent`): the text in `content`.
      if (typeof d.content !== 'string') return null
      const text = d.content
      return { text: d.hasMore === true || d.truncated === true ? `${text}\n\n（このファイルは長いため、ここまでです）` : text, binary: false }
    },

    /** One meeting's minutes (only one the turn named), or null when they could not be read now. */
    async minutes(meetingId: string): Promise<string | null> {
      const a = await call('GET', `/minutes/${encodeURIComponent(meetingId)}`, undefined, MINUTES_TIMEOUT_MS)
      if (!a || a.status !== 200) return null
      const d = dataOf(a.json)
      if (typeof d.text !== 'string') return null
      return d.truncated === true ? `${d.text}\n\n（議事録が長いため、ここまでしか渡されていません。この先の内容は分かりません）` : d.text
    },
  }
}
