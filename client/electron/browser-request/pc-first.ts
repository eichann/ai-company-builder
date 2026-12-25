/**
 * The browser tools of a consultation turn when they cannot run yet (client/shared/browser-not-ready.ts): a company that set
 * sites for 「ブラウザ操作」 has its tools offered whether or not this PC is registered, and each call first asks here. Not
 * ready → fixed words for the AI and one card for the person; ready → the call runs as ever. A company that set no site
 * gets what it got before: no tool.
 *
 * Nothing is loosened by offering a tool: every run still asks the switch, the server's PC check, the grant and the
 * setting (features/browser/ai-switch.ts). To drop this module, call `browserRequestForTurn` / `browserInspectForTurn`
 * directly in features/chat/server-config.ts.
 */
import { appCardPart, type AppCardSink } from '../../shared/app-card'
import { BROWSER_NOT_READY_AI_WORDS, browserNotReady, type BrowserNotReady } from '../../shared/browser-not-ready'
import { BROWSER_PC_CARD } from '../../shared/browser-pc-card'
import type { BrowserPcView } from '../../shared/browser-device'
import { AGENTS, type AgentId } from '../../shared/agents/registry'
import { browserRequestForTurn, type BrowserRequestPlans, type BrowserRequestTools } from './tools'
import {
  browserInspectForTurn,
  type BrowserBrowsePlans, type BrowserInspectPlans, type BrowserInspectTools, type BrowserWorkPlans, type BrowserWritePlans,
} from './inspect-tool'
import type { BrowserSkillDraftPlans } from './skill-draft-tool'

/** What the turn hands over: where its card goes. One id per turn, so however many calls stop, the reply has one card. */
export interface BrowserPcTurn { cardId: string; onAppCard: AppCardSink }
interface Turn { companyId: string; conversationId: string | null; pc: BrowserPcTurn }

export interface BrowserPcFirstDeps {
  /** The sites the company set that this member may use (empty: 「ブラウザ操作」 is not open here, or not known). */
  sites: (companyId: string) => string[]
  /** This PC as last heard, without asking (features/browser/device.ts `enabledFor`). */
  enabledFor: (companyId: string) => boolean
  /** This PC as the server says now. */
  state: (companyId: string) => Promise<BrowserPcView['state']>
  now: () => string
}

export interface BrowserStandInTool { description: string; execute(args: unknown): Promise<string> }

export type BrowserPcFirst = ReturnType<typeof createBrowserPcFirst>

export function createBrowserPcFirst(deps: BrowserPcFirstDeps) {
  const offered = (companyId: string) => deps.sites(companyId).length > 0

  /** `agent`: the consultation's AI when it cannot operate a site itself. */
  function stop(turn: Turn, why: BrowserNotReady, agent?: AgentId): string {
    if (why !== 'unknown') {
      turn.pc.onAppCard(appCardPart(BROWSER_PC_CARD, {
        id: turn.pc.cardId, companyId: turn.companyId, conversationId: turn.conversationId, at: deps.now(),
        ...(why === 'agent' ? { why, agent: agent ? AGENTS[agent].label : '' } : { why }),
      }))
    }
    return BROWSER_NOT_READY_AI_WORDS[why]
  }

  /** Why this call cannot run (the card is out, the words are the AI's), or null: it runs. */
  async function ask(turn: Turn, agent?: AgentId): Promise<string | null> {
    if (!agent && (!offered(turn.companyId) || deps.enabledFor(turn.companyId))) return null
    const pc = await deps.state(turn.companyId).catch(() => 'unknown' as const)
    const why = browserNotReady({ agentOperates: !agent, pc })
    return why && stop(turn, why, agent)
  }

  const first = <T extends { execute(args: unknown): Promise<string> }>(turn: Turn, tool: T): T =>
    ({ ...tool, execute: async (args: unknown) => await ask(turn) ?? tool.execute(args) })

  const yes = () => true

  return {
    /** Whether ACB's browser opens the site for this member on this PC now: only then is another tool kept from it, so nothing is left without a way on. */
    opensHere: (companyId: string, host: string): boolean => deps.enabledFor(companyId) && deps.sites(companyId).includes(host),

    request(plans: BrowserRequestPlans | undefined, turn: Turn & Parameters<typeof browserRequestForTurn>[1]): BrowserRequestTools | undefined {
      const tools = browserRequestForTurn(plans && offered(turn.companyId) ? { ...plans, requestAvailable: yes } : plans, turn)
      return tools && first(turn, tools)
    },

    inspect(
      plans: { inspections?: BrowserInspectPlans; writes?: BrowserWritePlans; browses?: BrowserBrowsePlans; works?: BrowserWorkPlans; drafts?: BrowserSkillDraftPlans },
      turn: Turn & Parameters<typeof browserInspectForTurn>[1],
    ): BrowserInspectTools | undefined {
      const { inspections: i, writes: w, browses: b, works: k, drafts: d } = plans
      const tools = offered(turn.companyId)
        ? browserInspectForTurn(i && { ...i, inspectAvailable: yes }, turn, w && { ...w, writeAvailable: yes }, b && { ...b, available: yes }, k && { ...k, available: yes }, d && { ...d, available: yes })
        : browserInspectForTurn(i, turn, w, b, k, d)
      if (!tools) return undefined
      return {
        ...first(turn, tools),
        ...(tools.write ? { write: first(turn, tools.write) } : {}),
        ...(tools.browse ? { browse: first(turn, tools.browse) } : {}),
        ...(tools.work ? { work: first(turn, tools.work) } : {}),
        ...(tools.draft ? { draft: first(turn, tools.draft) } : {}),
      }
    },

    /** The one tool of an AI without the operator: it runs nothing, and says which AI can (words and card). */
    standIn(turn: Turn & { agent: AgentId }): BrowserStandInTool | undefined {
      if (!offered(turn.companyId)) return undefined
      return {
        description: 'ユーザーに、下のサイトを見る・操作する・入力する仕事を頼まれたら、まずこれを呼ぶ。この相談の AI ではできないので、ユーザーが次にすることのカードを相談に出す。サイトは開かない。\n' +
          'Call this first when the user asks to read or operate one of the sites below. This AI cannot do it: it shows the user a card with what to do next, and opens nothing.\n' +
          deps.sites(turn.companyId).map(s => `- ${s}`).join('\n'),
        execute: async () => await ask(turn, turn.agent) ?? BROWSER_NOT_READY_AI_WORDS.agent,
      }
    },
  }
}
