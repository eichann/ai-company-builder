/**
 * ACB over HTTP, as the runner calls it: the PC's run contract that PR #1311's mock runner proved, and nothing more —
 *
 *   GET  /me/agent-policy                       the stop in force (`aiStopCovers(…, 'unattended-run')`)
 *   POST /job-run-claims                        claim the ONE reserved occurrence
 *   POST /ai-runs/:runId/renew                  keep the lease
 *   POST /ai-runs/:runId/finish                 hand back the checked result at the claim's generation
 *   GET  /ai-runs/:runId                        look a finish up when its answer was lost
 *   GET  /skill-shelf/:item/versions/:version   the pinned Skill's files at its version
 *
 * PROVISIONAL (shared/types/cloud-runs.ts): the runner's own routes and identity are written on the server side
 * separately; when they land, this adapter is the one file that changes. A claim's answer may carry `runToken` (a
 * credential for this run only): the adapter then uses it for every later call instead of the one it started with.
 * Bodies are never logged; the caller sees statuses and codes.
 */
import { aiStopCovers, type AiStopPolicyLike } from '../../shared/core/agent-stop'
import type { JobProcedure } from '../../shared/core/jobs'
import { fromBase64 } from './bytes'
import type { AcbAnswer, AcbApi, ClaimedRun, FinishBody, SkillFile } from './ports'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const CALL_TIMEOUT_MS = 20_000

export interface AcbHttpOptions {
  /** ACB's origin (checked against the start token). */
  origin: string
  companyId: string
  /** The credential the runner starts with (`Bearer …`). */
  authorization: string
  fetch: typeof fetch
}

/** `authorization()`: the credential in use now (the host keeps it with the run, so a resumed step goes on with it). */
export function createAcbHttp(opts: AcbHttpOptions): AcbApi & { authorization(): string } {
  const base = `${opts.origin}/api/companies/${encodeURIComponent(opts.companyId)}`
  let authorization = opts.authorization

  /** One call; null when no answer came (it may or may not have arrived). */
  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> } | null> {
    try {
      const res = await opts.fetch(`${base}${path}`, {
        method,
        headers: { Authorization: authorization, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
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

  function runOf(d: Record<string, unknown>): { generation: number; claimExpiresAt: string | null; state: string } | null {
    const r = d.run
    if (!isObj(r) || !Number.isInteger(r.generation)) return null
    return { generation: r.generation as number, claimExpiresAt: typeof r.claimExpiresAt === 'string' ? r.claimExpiresAt : null, state: String(r.state ?? '') }
  }

  return {
    authorization: () => authorization,

    async stopped() {
      const a = await call('GET', '/me/agent-policy')
      const stop = a ? dataOf(a.json).stop : undefined
      if (!a || a.status !== 200 || !isObj(stop)) return true
      return aiStopCovers(stop as unknown as AiStopPolicyLike, 'unattended-run')
    },

    async claim(occurrenceId, deviceId) {
      const a = await call('POST', '/job-run-claims', { occurrenceId, deviceId, conversationId: `cloud-${deviceId}`, checks: ['new_meetings'] })
      if (!a) return { status: 0, code: 'NO_ANSWER', data: null }
      const d = dataOf(a.json)
      const run = isObj(d.run) ? d.run : null
      const turn = isObj(d.turn) ? d.turn : null
      if ((a.status !== 200 && a.status !== 201) || !run || !turn || typeof run.id !== 'string' || !Number.isInteger(run.generation)) return answer<ClaimedRun>(a, null)
      if (typeof d.runToken === 'string' && d.runToken.length > 0) authorization = `Bearer ${d.runToken}`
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
        inputs: meetings.map(m => ({
          id: String(m.id ?? ''), title: String(m.title ?? ''), at: typeof m.at === 'string' ? m.at : null,
          text: typeof m.text === 'string' ? m.text : null,
        })),
      }
      return answer(a, claimed)
    },

    async renew(runId, generation) {
      const a = await call('POST', `/ai-runs/${encodeURIComponent(runId)}/renew`, { generation })
      if (!a) return null
      const r = runOf(dataOf(a.json))
      return answer(a, r ? { generation: r.generation, claimExpiresAt: r.claimExpiresAt } : null)
    },

    async finish(runId, generation, body: FinishBody) {
      const a = await call('POST', `/ai-runs/${encodeURIComponent(runId)}/finish`, { generation, ...body })
      return a ? answer(a, null) : null
    },

    async lookup(runId) {
      const a = await call('GET', `/ai-runs/${encodeURIComponent(runId)}`)
      if (!a) return null
      const r = runOf(dataOf(a.json))
      return answer(a, r ? { state: r.state, generation: r.generation } : null)
    },

    async skillFiles(procedure): Promise<SkillFile[] | null> {
      if (procedure.source !== 'shelf_skill') return null
      const a = await call('GET', `/skill-shelf/${encodeURIComponent(procedure.item)}/versions/${encodeURIComponent(procedure.fingerprint)}`)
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
  }
}
