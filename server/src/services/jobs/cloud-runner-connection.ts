/**
 * 「自分の契約をつなぐ」 (クラウド実行): the member connects their own AI subscription to their own cloud runner. ACB hands
 * them a one-time page of the runner (their login goes there only, sealed in the runner's storage — ACB never sees, stores
 * or logs it) and shows whether it is connected. Only the member themselves; the stop of their unattended runs refuses the
 * link (a stopped member's runner takes nothing anyway). It ends when they leave the company or disconnect it: their runner's record is removed
 * (./runner-removals.ts).
 */
import { aiStopCovers } from '../../../shared/core/agent-stop'
import type { AgentStopPolicy } from '../../../shared/types/agent-stop'
import type { CloudRunnerConnections, CloudRunnerConnectionView } from '../../ports/cloud-runner'
import { logCode, logId, type SafeLog } from '../../lib/error-log'
import type { Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import { atMost, createRunnerRemovals, PRESS_WAIT_MS, type RunnerRemovalsDeps } from './runner-removals'

export interface CloudRunnerConnectionDeps {
  /** Null: cloud runs are not set up on this server. */
  connections: CloudRunnerConnections | null
  aiStops: (member: Member) => AgentStopPolicy
  /**
   * The member's status read connected (their settings, after ［クラウドに自分の契約をつなぐ］): works the cloud refused for
   * not being connected are asked again at the next sweep (services/works/works.ts `cloudConnected`).
   */
  connectedNow?: (companyId: string, userId: string) => void
  /** The runners of members who left (ports/member-runners.ts). */
  removals: Omit<RunnerRemovalsDeps, 'log'>
  log: SafeLog
}

const NOT_SET_UP = () => refuse('unavailable', 'この会社では、まだクラウドで動かせません。', { code: 'CLOUD_NOT_SET_UP' })

export function createCloudRunnerConnection(deps: CloudRunnerConnectionDeps) {
  const removals = createRunnerRemovals({ ...deps.removals, log: deps.log })
  return {
    /** POST /me/cloud-runner/connect — the page to connect on (15 minutes, once). `label`: the member's name as shown there. */
    async connectLink(member: Member, label: string): Promise<Outcome<{ url: string }>> {
      if (!deps.connections) return NOT_SET_UP()
      if (aiStopCovers(deps.aiStops(member), 'cloud-run')) return refuse('unavailable', '管理者が AI の動きを止めています。再開されるまで使えません。', { code: 'AI_STOPPED' })
      const url = await deps.connections.connectLink(member.companyId, member.userId, label)
      deps.log.info('cloud-runner', 'connect link made', { company: logId(member.companyId) })
      return ok({ url })
    },

    /**
     * GET /me/cloud-runner — whether the member's subscription is connected (never the login). `removing`: one they
     * disconnected is not confirmed as removed yet.
     */
    async status(member: Member): Promise<Outcome<CloudRunnerConnectionView & { setUp: true; removing: boolean } | { setUp: false }>> {
      if (!deps.connections) return ok({ setUp: false })
      const s = await atMost(PRESS_WAIT_MS, deps.connections.status(member.companyId, member.userId), null)
      if (!s) {
        deps.log.warn('cloud-runner', 'status not answered', { company: logId(member.companyId), code: logCode('NO_ANSWER') })
        return refuse('unavailable', 'いまは確かめられませんでした。少し待ってから開き直してください。', { code: 'RUNNER_NOT_ANSWERED' })
      }
      if (s.connected) deps.connectedNow?.(member.companyId, member.userId)
      return ok({ setUp: true, ...s, removing: deps.removals.runners.removing(member.companyId, member.userId) })
    },

    /**
     * DELETE /me/cloud-runner — the member disconnects: no work of theirs starts in the cloud from now on, what runs there now is
     * refused (their runner's number is over), and its record is removed. `removed`: the runner confirmed it; false: not yet,
     * asked again every minute. Also while an admin stopped the AI: taking one's own login away is always allowed.
     */
    async disconnect(member: Member): Promise<Outcome<{ removed: boolean }>> {
      if (!deps.connections) return NOT_SET_UP()
      const removed = await removals.disconnect(member.companyId, member.userId)
      deps.log.info('cloud-runner', 'disconnected by the member', { company: logId(member.companyId) })
      return ok({ removed })
    },

    /** The server's own clock, every minute: remove the runner records of members who left or disconnected. */
    removeLeft: () => removals.sweep(),
  }
}

export type CloudRunnerConnection = ReturnType<typeof createCloudRunnerConnection>
