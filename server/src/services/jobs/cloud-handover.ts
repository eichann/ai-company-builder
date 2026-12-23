// これを外すと起きる事故：PC とクラウドの実行係が同じ回を同時に進め、やることが2つできたり、古い PC の結果で上書きされたりする（クラウド実行 Level 2）
/**
 * 「クラウドで続ける」 (クラウド実行 Level 2, owner decision 12/20; the design: ACB開発 inbox 12-20 「クラウド実行 Level2_3 設計」).
 * The member's PC hands its running `auto` job's run over to their own cloud runner:
 *
 * 1. progress is already on ACB (the run's confirmed steps); the PC stopped its AI before asking (whatever was unconfirmed is
 *    done again by the cloud);
 * 2. the PC proves it holds the run (its generation); a member's session reaches no run a cloud runner holds (`ai-runs.ts`
 *    `reachableBy`);
 * 3. in one transaction the run returns its lease (the run machine's `hand_over`) and the continuation's delivery is made
 *    (`cloud-dispatch.ts` `reserveContinuation`: the stop, the member, the quota wait, the company's limits, time left) — any
 *    refusal rolls both back and the PC's run goes on;
 * 4. the start is asked at once (not at the clock's next pass); the runner's claim raises the generation, so nothing the PC
 *    still sends is taken.
 *
 * Also here: the company's cloud limits (one settings place, owner decision 12/20): read by everyone's judgements, written by
 * owners / admins only, today's values by default.
 */
import { aiStopCovers } from '../../../shared/core/agent-stop'
import { parseCloudLimits, type CloudLimits } from '../../../shared/core/cloud-run-limits'
import { continueLine, type ContinueWhere } from '../../../shared/core/cloud-continue'
import type { AgentStopPolicy } from '../../../shared/types/agent-stop'
import type { AiRunView } from '../../../shared/types/ai-runs'
import type { Clock } from '../../ports/clock'
import type { CloudDeliveryRepository } from '../../ports/cloud-runner'
import type { AiRunRow } from '../../ports/ai-runs'
import { logCode, logId, type SafeLog } from '../../lib/error-log'
import type { Member } from '../access'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import type { CloudDispatch } from './cloud-dispatch'
import type { JobRuns, JobRunStepView } from '../job-runs'

export interface CloudHandoverDeps {
  runs: { handOver(member: Member, runId: string, body: unknown, reserve: (run: AiRunRow, at: string) => Refusal | null): Outcome<{ run: AiRunView }> }
  dispatch: Pick<CloudDispatch, 'reserveContinuation' | 'reserveWorkContinuation' | 'startReserved' | 'enabled'>
  /**
   * A 任せた仕事's run handed over (概念の棚卸し 12-21 2-1): the work waits again for the cloud's run (services/works `runGaveBack`), in
   * the hand-over's transaction. Absent → a work's run is not handed over.
   */
  works?: { runGaveBack(companyId: string, workId: string): boolean }
  deliveries: Pick<CloudDeliveryRepository, 'limits' | 'setLimits'>
  jobRuns: Pick<JobRuns, 'writeStep' | 'progress'>
  aiStops: (member: Member) => AgentStopPolicy
  clock: Clock
  log: SafeLog
}

/** Why the cloud did not take the run, in the member's words (the PC's run goes on). */
const NOT_HANDED: Record<string, string> = {
  CLOUD_NOT_SET_UP: 'クラウドの実行係がまだ使えるようになっていません。このまま PC で進めます。',
  NOT_CONNECTED: 'クラウドに、あなたの AI の契約がつながっていません。このまま PC で進めます。',
  AI_STOPPED: '管理者が AI の動きを止めています。再開されるまで使えません。',
  QUOTA_WAIT: 'クラウドで使える量が尽きているため、このまま PC で進めます。',
  NIGHT_LIMIT: '今日クラウドで動かせる回数か時間の上限に達しています。このまま PC で進めます。',
  MEMBER_BUSY: 'あなたのクラウドの実行係は別の仕事を進めています。このまま PC で進めます。',
  COMPANY_BUSY: '会社でいまクラウドで動かせる数がいっぱいです。このまま PC で進めます。',
  TOO_LATE: '承認された時間が残り少ないため、クラウドには渡しません。このまま PC で進めます。',
  NOT_CLOUD: 'この仕事は「自動」ではないため、クラウドでは続けられません。',
  OWNER_LEFT: 'この仕事の責任者が会社にいないため、クラウドでは続けられません。',
  TRIES_USED: 'この回は、クラウドで続ける試みを使い切りました。このまま PC で進めます。',
}
/** A refusal's short code for the log: why the cloud did not take it (`reason`), else the refusal's own code. */
function refusalCode(r: Refusal): string | null {
  const detail = r.body.reason ?? r.body.code
  return typeof detail === 'string' ? detail : null
}
const notHanded = (code: string): Refusal =>
  refuse('conflict', NOT_HANDED[code] ?? 'いまはクラウドで続けられません。このまま PC で進めます。', { code: 'HANDOVER_REFUSED', reason: code })

/**
 * A company's cloud limits now: what it stored over today's defaults (a stored value no longer valid falls back to its
 * default, never to "no limit"). The one reader every judgement uses (cloud-dispatch.ts `limitsOf`).
 */
export function companyCloudLimits(deliveries: Pick<CloudDeliveryRepository, 'limits'>, companyId: string): CloudLimits {
  const raw = deliveries.limits(companyId)
  let stored: unknown = null
  try { stored = raw ? JSON.parse(raw) : null } catch { stored = null }
  return parseCloudLimits(stored).limits
}

export function createCloudHandover(deps: CloudHandoverDeps) {
  const limitsOf = (companyId: string): CloudLimits => companyCloudLimits(deps.deliveries, companyId)

  return {
    /** POST /job-runs/:runId/handover { generation } — the PC's ［クラウドで続ける］. */
    handOver(member: Member, runId: string, body: unknown): Outcome<{ run: AiRunView }> {
      if (aiStopCovers(deps.aiStops(member), 'cloud-handover')) return refuse('unavailable', NOT_HANDED.AI_STOPPED, { code: 'AI_STOPPED' })
      if (!deps.dispatch.enabled()) return notHanded('CLOUD_NOT_SET_UP')
      let reserved = ''
      const handed = deps.runs.handOver(member, runId, body, (run, at) => {
        // A 任せた仕事's run: the work waits again, then its delivery is made as a continuation (the same judgement as an offer's).
        if (run.subject.kind === 'work') {
          if (!deps.works?.runGaveBack(member.companyId, run.subject.id)) return notHanded('NOT_CLOUD')
          const code = deps.dispatch.reserveWorkContinuation(member.companyId, member.userId, run.subject.id, Date.parse(at))
          if (code !== null) return notHanded(code)
          reserved = run.subject.id
          return null
        }
        if (run.subject.kind !== 'occurrence') return notHanded('NOT_CLOUD')
        const code = deps.dispatch.reserveContinuation(member.companyId, run.subject.id, 'handover', Date.parse(at))
        if (code !== null) return notHanded(code)
        reserved = run.subject.id
        return null
      })
      if (!handed.ok) {
        const code = refusalCode(handed)
        deps.log.info('cloud-handover', 'not handed over', { company: logId(member.companyId), run: logId(runId), code: logCode(code) })
        return handed
      }
      deps.log.info('cloud-handover', 'handed over', { company: logId(member.companyId), run: logId(runId), occurrence: logId(reserved) })
      // The start now, not at the clock's next pass (never awaited here; it never rejects).
      void deps.dispatch.startReserved(member.companyId)
      return handed
    },

    limitsOf,

    /**
     * POST /job-runs/:runId/steps { generation, key, note } — the PC's run confirms one step (one meeting's note). Part of an
     * unattended run: whatever stops one stops this (the step is not kept; the PC's AI is stopped by its renew).
     */
    writeStep(member: Member, runId: string, body: unknown): Outcome<{ step: JobRunStepView; created: boolean }> {
      if (aiStopCovers(deps.aiStops(member), 'job-step')) return refuse('unavailable', NOT_HANDED.AI_STOPPED, { code: 'AI_STOPPED' })
      return deps.jobRuns.writeStep(member, runId, body, 'member')
    },

    /** GET /me/job-occurrences/:occurrenceId/progress — where an `auto` job's occurrence stands, with its one line. */
    progress(member: Member, occurrenceId: string): Outcome<{ confirmed: number; total: number; where: string; line: string }> {
      const p = deps.jobRuns.progress(member, occurrenceId)
      if (!p) return refuse('not-found', '自動の仕事が見つかりません。', { code: 'JOB_NOT_FOUND' })
      const where: ContinueWhere = p.where === 'waiting' ? 'pc' : p.where
      return ok({ ...p, line: continueLine(where, p.confirmed, p.total) })
    },

    /** GET /cloud-limits — owners / admins: the company's limits now and today's defaults. */
    viewLimits(member: Member): Outcome<{ limits: CloudLimits; defaults: CloudLimits }> {
      if (member.role !== 'owner' && member.role !== 'admin') return refuse('forbidden', '管理者だけが見られます。', { code: 'FORBIDDEN' })
      return ok({ limits: limitsOf(member.companyId), defaults: parseCloudLimits(null).limits })
    },

    /**
     * PUT /cloud-limits { …what changes } — owners / admins: the keys given replace the company's values (each checked against
     * its bounds; any problem refuses the whole write). `null` for a key goes back to its default.
     */
    setLimits(member: Member, body: unknown): Outcome<{ limits: CloudLimits }> {
      if (member.role !== 'owner' && member.role !== 'admin') return refuse('forbidden', '管理者だけが変えられます。', { code: 'FORBIDDEN' })
      if (typeof body !== 'object' || body === null || Array.isArray(body)) return refuse('bad-request', 'Body is an object of limits', { code: 'BAD_REQUEST' })
      const raw = deps.deliveries.limits(member.companyId)
      let before: Record<string, unknown> = {}
      try { before = raw ? JSON.parse(raw) as Record<string, unknown> : {} } catch { before = {} }
      const next: Record<string, unknown> = { ...before }
      for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
        if (v === null) delete next[k]
        else next[k] = v
      }
      const parsed = parseCloudLimits(next)
      if (parsed.problems.length > 0) return refuse('bad-request', 'Some limits are not valid', { code: 'BAD_REQUEST', problems: parsed.problems })
      deps.deliveries.setLimits(member.companyId, JSON.stringify(next), member.userId, deps.clock.now())
      const changed = Object.keys(next).length
      deps.log.info('cloud-handover', 'cloud limits changed', { company: logId(member.companyId), set: changed })
      return ok({ limits: parsed.limits })
    },
  }
}

export type CloudHandover = ReturnType<typeof createCloudHandover>
