/**
 * The policy a member's app follows (`GET /me/agent-policy`): the AI sandbox
 * (agent-sandbox.ts), the emergency stop (agent-stops.ts), whether the other AI
 * may be asked (second-opinion-setting.ts), 「ブラウザ操作」 (agent-browser.ts) and the business
 * plugins' packages the app keeps (plan C2, plugin-distribution.ts) in one
 * answer, with one version (also its ETag). `announce` sends a company's
 * members their new version over the push channel (push-channel.ts).
 *
 * The plugin part is the same for every member of a company and is read
 * asynchronously (the operator's stop file), so it is read once per answer /
 * announcement. Its source is bound by the plugins lane's wiring
 * (composition/plugins.ts); unbound, the answer has no `plugins` (an app then
 * leaves what it keeps as it is).
 */
import { browserSettingsWire } from '../../shared/core/browser-operation'
import type { AgentPolicy, BrowserSiteLevel } from '../../shared/types/agent-sandbox'
import type { DistributedPlugin } from '../../shared/types/plugins'
import type { TokenDigest } from '../ports/key-broker'
import type { AgentBrowserService } from './agent-browser'
import type { AgentSandboxService } from './agent-sandbox'
import type { AgentStopService } from './agent-stops'
import type { Member } from './access'
import type { PushChannel } from './push-channel'
import type { SecondOpinionSettingService } from './second-opinion-setting'
import { logErrorName, logId, safeLog, type SafeLog } from '../lib/error-log'

export interface AgentPolicyDeps {
  agentSandbox: Pick<AgentSandboxService, 'policyFor'>
  agentBrowser: Pick<AgentBrowserService, 'policyFor'> & Partial<Pick<AgentBrowserService, 'sitePartsFor' | 'signInsFor' | 'readSendsFor'>>
  agentStops: Pick<AgentStopService, 'policyFor'>
  secondOpinion: Pick<SecondOpinionSettingService, 'allowedFor'>
  /**
   * The member's own level on each registered domain while their browser part is on (browser-site-grants.ts
   * `levelsFor`); the app keeps a login on disk only for a level other than 使わない (agent-browser.md "Keeping a
   * login on disk"). Absent: the answer has no `browserLevels` (the app then keeps nothing on disk).
   */
  browserLevels?: (member: Pick<Member, 'companyId' | 'userId'>) => BrowserSiteLevel[]
  digest: TokenDigest
  push: Pick<PushChannel, 'announce'>
  log?: Pick<SafeLog, 'warn'>
}

/** The packages a company's apps keep (services/plugins/plugin-distribution.ts). */
export interface PolicyPluginSource {
  pluginsFor(companyId: string): Promise<DistributedPlugin[]>
}

/** The marker of a company's plugin trust documents (services/plugins/plugin-trust.ts; plugin-trust.md "P2"). */
export interface PolicyTrustSource {
  digestFor(companyId: string): Promise<string | null>
}

export function createAgentPolicyService(deps: AgentPolicyDeps) {
  let pluginSource: PolicyPluginSource | null = null
  let trustSource: PolicyTrustSource | null = null
  const log = deps.log ?? safeLog

  interface CompanyParts { plugins: DistributedPlugin[] | undefined; pluginTrust: string | null }
  function compose(member: Pick<Member, 'companyId' | 'userId'>, { plugins, pluginTrust }: CompanyParts): AgentPolicy {
    const as: Member = { ...member, role: 'member' }
    const sandbox = deps.agentSandbox.policyFor(as)
    const stop = deps.agentStops.policyFor(as)
    const secondOpinion = { allowed: deps.secondOpinion.allowedFor(member.companyId) }
    // A site with a limit in a list of its own: an app from before it must not open the whole host (`browserSettingsWire`).
    const browser = browserSettingsWire(deps.agentBrowser.policyFor(member))
    // A registered domain's 「詳しい設定」 (redesign step ②): a field of its own, only when there is one, so
    // the `browser` part released apps validate keeps its shape (and its answer and version stay as before).
    const browserParts = deps.agentBrowser.sitePartsFor?.(member) ?? []
    // A registered domain's sign-in providers: a field of its own too (never inside `browserParts`, whose shape released
    // apps validate strictly), only when there is one, so a company not using it keeps its answer and version.
    const browserSignIns = deps.agentBrowser.signInsFor?.(member) ?? []
    // The member's own kept sends for reading: a field of its own, only when there is one.
    const browserReadSends = deps.agentBrowser.readSendsFor?.(member) ?? []
    // The member's own level per registered domain (agent-browser.md "Keeping a login on disk"): likewise a field of
    // its own, only while their browser part is on (`levelsFor`), so a company not using it keeps its answer and version.
    const browserLevels = deps.browserLevels?.(member) ?? []
    const parts = {
      sandbox, stop, secondOpinion, browser,
      ...(browserParts.length > 0 ? { browserParts } : {}),
      ...(browserSignIns.length > 0 ? { browserSignIns } : {}),
      ...(browserReadSends.length > 0 ? { browserReadSends } : {}),
      ...(browserLevels.length > 0 ? { browserLevels } : {}),
      ...(plugins ? { plugins } : {}),
      ...(pluginTrust ? { pluginTrust } : {}),
    }
    const version = deps.digest.digest(JSON.stringify(parts)).slice(0, 32)
    return { version, ...parts }
  }
  const pluginsOf = (companyId: string): Promise<DistributedPlugin[] | undefined> =>
    pluginSource ? pluginSource.pluginsFor(companyId) : Promise.resolve(undefined)
  /** The plugin trust marker; a source that fails leaves the marker out (the app keeps what it has). */
  const trustOf = (companyId: string): Promise<string | null> =>
    trustSource ? trustSource.digestFor(companyId).catch(() => null) : Promise.resolve(null)
  const companyParts = async (companyId: string): Promise<CompanyParts> => {
    const [plugins, pluginTrust] = await Promise.all([pluginsOf(companyId), trustOf(companyId)])
    return { plugins, pluginTrust }
  }

  return {
    async policyFor(member: Pick<Member, 'companyId' | 'userId'>): Promise<AgentPolicy> {
      return compose(member, await companyParts(member.companyId))
    },
    /** After any change to a company's sandbox, browser operation, stops, second-opinion setting or plugins. */
    announce(companyId: string): void {
      companyParts(companyId)
        .then(parts => deps.push.announce(companyId, userId => compose({ companyId, userId }, parts).version))
        .catch((error: unknown) => log.warn('agent-policy', 'announcing failed', { company: logId(companyId), error: logErrorName(error) }))
    },
    /** Bound once by the plugins lane's wiring (composition/plugins.ts). */
    usePlugins(source: PolicyPluginSource): void {
      pluginSource = source
    },
    /** Bound once by the plugins lane's wiring (composition/plugins.ts): plugin trust P2. */
    usePluginTrust(source: PolicyTrustSource): void {
      trustSource = source
    },
  }
}

export type AgentPolicyService = ReturnType<typeof createAgentPolicyService>
