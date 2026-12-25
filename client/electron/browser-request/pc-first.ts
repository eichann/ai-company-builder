/**
 * The browser tools of a consultation turn when they cannot run yet (client/shared/browser-pc-card.ts): a company that set
 * sites for 「ブラウザ操作」 has its tools offered whether or not this PC is registered, and each call first asks here. Not
 * ready → fixed words for the AI and one card for the person; ready → the call runs as ever. A company that set no site
 * gets what it got before: no tool.
 *
 * Nothing is loosened by offering a tool: every run still asks the switch, the server's PC check, the grant and the
 * setting (features/browser/ai-switch.ts). To drop this module, call `browserRequestForTurn` / `browserInspectForTurn`
 * directly in features/chat/server-config.ts.
 */
import { appCardPart, type AppCardSink } from '../../shared/app-card'
import { BROWSER_NOT_READY_AI_WORDS, BROWSER_PC_CARD, browserNotReady, type BrowserNotReady } from '../../shared/browser-pc-card'
import type { BrowserPcView } from '../../shared/browser-device'
import { AGENTS, type AgentId } from '../../shared/agents/registry'
import { startLoopbackMcp } from '../agents/loopback-mcp'
import { browserRequestForTurn, BROWSER_REQUEST_SERVER, type BrowserRequestPlans, type BrowserRequestTools } from './tools'
import {
  BROWSER_BROWSE_TOOL, browserBrowseSchema, browserInspectForTurn,
  type BrowserBrowsePlans, type BrowserInspectPlans, type BrowserInspectTools, type BrowserWorkPlans, type BrowserWritePlans,
} from './inspect-tool'
import type { BrowserSkillDraftPlans } from './skill-draft-tool'

/** What the turn hands over: where its card goes. One id per turn, so however many calls stop, the reply has one card. */
export interface BrowserPcTurn { cardId: string; onAppCard: AppCardSink }
interface Turn { companyId: string; conversationId: string | null; pc: BrowserPcTurn }

export interface BrowserPcFirstDeps {
  /** The sites the company set for this member (empty: 「ブラウザ操作」 is not open here, or not known). */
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

  function stop(turn: Turn, why: BrowserNotReady, agent?: AgentId): string {
    if (why !== 'unknown') {
      turn.pc.onAppCard(appCardPart(BROWSER_PC_CARD, {
        id: turn.pc.cardId, companyId: turn.companyId, conversationId: turn.conversationId, ...(agent ? { agent: AGENTS[agent].label } : {}), at: deps.now(),
      }))
    }
    return BROWSER_NOT_READY_AI_WORDS[why]
  }

  /** Why this call cannot run (the card is out, the words are the AI's), or null: it runs. */
  async function ask(turn: Turn): Promise<string | null> {
    if (!offered(turn.companyId) || deps.enabledFor(turn.companyId)) return null
    const pc = await deps.state(turn.companyId).catch(() => 'unknown' as const)
    const why = browserNotReady({ agentOperates: true, pc })
    return why && stop(turn, why)
  }

  const first = <T extends { execute(args: unknown): Promise<string> }>(turn: Turn, tool: T): T =>
    ({ ...tool, execute: async (args: unknown) => await ask(turn) ?? tool.execute(args) })

  const yes = () => true

  return {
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
        description: 'ユーザーに、下のサイトを見る・操作する・入力する仕事を頼まれたら、まずこれを呼ぶ。この相談の AI ではまだできないので、ユーザーが次にすることのカードを相談に出す。サイトは開かない。\n' +
          'Call this first when the user asks to read or operate one of the sites below. This AI cannot do it yet: it shows the user a card with what to do next, and opens nothing.\n' +
          deps.sites(turn.companyId).map(s => `- ${s}`).join('\n'),
        execute: async () => stop(turn, 'agent', turn.agent),
      }
    },
  }
}

/** Codex: the stand-in behind a request-scoped loopback MCP endpoint, under the name the tool has for the other AI. */
export function startBrowserStandInMcp(tool: BrowserStandInTool) {
  return startLoopbackMcp(BROWSER_REQUEST_SERVER, [{ name: BROWSER_BROWSE_TOOL, description: tool.description, inputSchema: browserBrowseSchema.shape, execute: args => tool.execute(args) }])
}
