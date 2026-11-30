// とまり's turn on the chat's agent connection (とまり design 2026-11-30 §3-1, piece T5; client/shared/tomari-tools.ts).
// The one place every model request of a とまり conversation passes — a first turn, a resumed one, a recovery's new
// session — so none of them can carry the tools とまり must not have: the agent's own file-writing, shell and web tools
// are taken away (`ownTools: 'read'`: only its own read tools, no outside MCP server), and 「Web で調べる」 and 「ブラウザ操作」 are dropped even if a caller built them.
// An agent that cannot go without its own tools (registry `dropsOwnTools`) refuses the turn instead of running wider.
// Which conversation is とまり's is T10's answer (`isTomari`); without it every turn is an ordinary consultation's.
import type { AgentConnection } from '../../agents/connection'
import { AGENTS, type AgentId } from '../../../shared/agents/registry'
import { tomariAgentRefusal, turnTools } from '../../../shared/tomari-tools'

/** The connection a chat turn uses: とまり's requests narrowed, every other one exactly as given. */
export function tomariNarrowedConnection(connection: AgentConnection, agent: AgentId, isTomari: ((conversationId: string) => boolean) | undefined): AgentConnection {
  if (!isTomari) return connection
  return {
    ...connection,
    createChatModel(request) {
      const tomari = !!request.appSessionId && isTomari(request.appSessionId)
      if (!tomari) return connection.createChatModel(request)
      const refused = tomariAgentRefusal(AGENTS[agent].capabilities)
      if (refused) throw new Error(refused)
      const tools = turnTools({ tomari })
      const { webResearch, browserRequest, browserInspect, ...rest } = request
      return connection.createChatModel({
        ...rest,
        ...(tools.webResearch && webResearch ? { webResearch } : {}),
        ...(tools.browser && browserRequest ? { browserRequest } : {}),
        ...(tools.browser && browserInspect ? { browserInspect } : {}),
        ownTools: tools.ownTools,
      })
    },
  }
}
