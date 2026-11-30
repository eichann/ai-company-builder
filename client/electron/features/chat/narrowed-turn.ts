// A narrowed turn on the chat's agent connection (client/shared/turn-tools.ts; first とまり's, piece T5). General: it
// names no special conversation. Whoever narrows a conversation hands in a `TurnNarrowing` (とまり:
// features/tomari/turn.ts, composed in main.ts) — the one place that decides "this conversation is X", so the chat server
// and the records tools never branch on it.
//
// The connection is the one place every model request of a conversation passes — a first turn, a resumed one, a
// recovery's new session — so none of them can carry the tools a narrowed turn must not have: the agent's own tools are
// cut to its read tools (`ownTools: 'read'`), and 「Web で調べる」 and 「ブラウザ操作」 are dropped even if a caller built
// them. An agent that cannot honour it (registry `dropsOwnTools`) refuses the turn instead of running wider.
import type { UIMessage } from 'ai'
import type { AgentConnection } from '../../agents/connection'
import type { RecordToolProvider } from '../../records/tools'
import { AGENTS, type AgentCapabilities, type AgentId } from '../../../shared/agents/registry'
import { agentCanNarrowTo, CONSULTATION_TOOLS, type TurnTools } from '../../../shared/turn-tools'

/** One conversation's narrowed turn. */
export interface NarrowedTurn {
  tools: TurnTools
  /** Why an agent with these capabilities cannot run it (null: it can). Asked besides `agentCanNarrowTo`. */
  refusedFor(can: AgentCapabilities): string | null
  /** Read tools only this turn gets, on its record token (for the company of the turn). */
  reads?: (companyId: string) => readonly RecordToolProvider[]
  /**
   * The conversation's own settings for each model request, after the narrowing (とまり's: its compaction step, and no
   * resume when a new session is due). It may refuse by throwing.
   */
  prepare?: (request: ChatModelRequest, agent: AgentId) => ChatModelRequest
  /**
   * What the agent reads of the visible conversation this turn (asked after `prepare`); undefined = the chat's usual
   * choice. It may refuse by throwing.
   */
  inputMessages?: (conversationId: string, messages: UIMessage[]) => UIMessage[] | undefined
}

type ChatModelRequest = Parameters<AgentConnection['createChatModel']>[0]

/** Which conversations are narrowed: null = an ordinary consultation. Must not throw. */
export interface TurnNarrowing {
  turnOf(conversationId: string): NarrowedTurn | null
}

export const NARROWED_TURN_REFUSAL = 'この AI では、この相談を始められません。'

/** A conversation's tools: its narrowed turn's, else an ordinary consultation's. */
export function turnToolsOf(narrowing: TurnNarrowing | undefined, conversationId: string | null | undefined): TurnTools {
  return (conversationId ? narrowing?.turnOf(conversationId)?.tools : undefined) ?? CONSULTATION_TOOLS
}

/** The connection a chat turn uses: a narrowed conversation's requests narrowed, every other one exactly as given. */
export function narrowedConnection(connection: AgentConnection, agent: AgentId, narrowing: TurnNarrowing | undefined): AgentConnection {
  if (!narrowing) return connection
  return {
    ...connection,
    createChatModel(request) {
      const turn = request.appSessionId ? narrowing.turnOf(request.appSessionId) : null
      if (!turn) return connection.createChatModel(request)
      const can = AGENTS[agent].capabilities
      const refused = agentCanNarrowTo(turn.tools, can) ? turn.refusedFor(can) : (turn.refusedFor(can) ?? NARROWED_TURN_REFUSAL)
      if (refused) throw new Error(refused)
      const { tools } = turn
      const { webResearch, browserRequest, browserInspect, ...rest } = request
      const narrowed = {
        ...rest,
        ...(tools.webResearch && webResearch ? { webResearch } : {}),
        ...(tools.browser && browserRequest ? { browserRequest } : {}),
        ...(tools.browser && browserInspect ? { browserInspect } : {}),
        ...(tools.ownTools === 'read' ? { ownTools: 'read' as const } : {}),
      }
      // The conversation's own settings come after the narrowing and never widen it: what it may not have stays out.
      const prepared = turn.prepare ? turn.prepare(narrowed, agent) : narrowed
      return connection.createChatModel({
        ...prepared,
        ...(narrowed.ownTools ? { ownTools: narrowed.ownTools } : {}),
        ...(narrowed.webResearch ? {} : { webResearch: undefined }),
        ...(narrowed.browserRequest ? {} : { browserRequest: undefined }),
        ...(narrowed.browserInspect ? {} : { browserInspect: undefined }),
      })
    },
    inputMessages(messages, appSessionId) {
      const turn = appSessionId ? narrowing.turnOf(appSessionId) : null
      return turn?.inputMessages && appSessionId ? turn.inputMessages(appSessionId, messages) : connection.inputMessages?.(messages, appSessionId)
    },
  }
}
