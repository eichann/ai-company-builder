// とまり's turn, handed to the chat as a narrowed turn (とまり design 2026-11-30 §3-1, §4-5, §5-2, piece T5): the one
// place that says "this conversation is とまり's" and what that turn gets. The general parts (the agent connection, the
// chat server, the record tools) know only `TurnNarrowing` (features/chat/narrowed-turn.ts); the composition root builds
// this one with とまり's conversation (T10) and its reads — 気づき (features/insights/tool.ts `insightsListProvider`) and
// 「頼んだこと」 (`tomariRequestsProvider`) — and 「伝える」 (`relay-tool.ts`), and hands it in. The dependency points from
// とまり to the general parts only.
import type { NarrowedTurn, NarrowedTurnContext, TurnNarrowing } from '../chat/narrowed-turn'
import type { RecordToolProvider } from '../../records/tools'
import { TOMARI_TOOLS, tomariAgentRefusal } from '../../../shared/tomari-tools'
import { isTomariShapedId } from './session'
import { tomariRelayTool, type TomariRelayToolDeps } from './relay-tool'
import { tomariHandoffTool, type TomariHandoffToolDeps } from './handoff-tool'

export interface TomariTurnDeps {
  /** Whether the conversation is とまり's (T10's answer). A throw counts as とまり's (narrower, never wider). */
  isTomari: (conversationId: string) => boolean
  /** とまり's read tools for a company (気づき, 「頼んだこと」), riding on the turn's record token. */
  reads: (companyId: string) => readonly RecordToolProvider[]
  /** 「伝える」 (relay-tool.ts, T6): とまり's one tool that passes words on, made per turn with its own words. Absent = none. */
  relay?: TomariRelayToolDeps
  /** 「相談に渡す」 (handoff-tool.ts, T7): made per turn with its own words. Absent = none. */
  handoff?: TomariHandoffToolDeps
  /** とまり's session (T10, `features/tomari/session.ts`): each model request, and what the agent reads this turn. */
  prepare?: NarrowedTurn['prepare']
  inputMessages?: NarrowedTurn['inputMessages']
}

export function tomariTurnNarrowing(deps: TomariTurnDeps): TurnNarrowing {
  const turn: NarrowedTurn = {
    tools: TOMARI_TOOLS, refusedFor: tomariAgentRefusal,
    reads: (companyId: string, context: NarrowedTurnContext) => [
      ...deps.reads(companyId),
      ...(deps.relay ? [tomariRelayTool(deps.relay, companyId, context)] : []),
      ...(deps.handoff ? [tomariHandoffTool(deps.handoff, companyId, context)] : []),
    ],
    ...(deps.prepare ? { prepare: deps.prepare } : {}), ...(deps.inputMessages ? { inputMessages: deps.inputMessages } : {}),
  }
  return {
    // An id of とまり's shape is narrowed whoever's it is (another account signed in, an old tab): its `prepare` refuses it.
    turnOf: conversationId => {
      try { return deps.isTomari(conversationId) || isTomariShapedId(conversationId) ? turn : null } catch { return turn }
    },
  }
}
