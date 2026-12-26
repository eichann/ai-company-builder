// A narrowed turn on the chat's agent connection (client/shared/turn-tools.ts; first とまり's, piece T5). General: it
// names no special conversation. Whoever narrows a conversation hands in a `TurnNarrowing` (とまり:
// features/tomari/turn.ts, composed in main.ts) — the one place that decides "this conversation is X", so the chat server
// and the records tools never branch on it.
//
// The connection is the one place every model request of a conversation passes — a first turn, a resumed one, a
// recovery's new session — so none of them can carry the tools a narrowed turn must not have: the agent's own tools are
// cut to its read tools (`ownTools: 'read'`), and 「Web で調べる」, 「ブラウザ操作」 and 「もう一方の AI に聞く」 are dropped even
// if a caller built them. An agent that cannot honour it (registry `dropsOwnTools`) refuses the turn instead of running wider.
import type { UIMessage } from 'ai'
import type { AgentConnection } from '../../agents/connection'
import type { RecordToolProvider } from '../../records/tools'
import { AGENTS, type AgentCapabilities, type AgentId } from '../../../shared/agents/registry'
import { agentCanNarrowTo, CONSULTATION_TOOLS, type TurnTools } from '../../../shared/turn-tools'
import type { OwnWords } from '../../../shared/own-words'
import type { AppCardSink } from '../../../shared/app-card'

/** What a narrowed turn's own tools know of the turn they are made for (the chat server's, for this turn only). */
export interface NarrowedTurnContext {
  conversationId: string
  /** The person's own words of this turn (main's redeemed marks, own-words.ts); null = none this turn. */
  ownWords: OwnWords | null
  /**
   * The id of the person-side message this turn answers (the request's last message, when it is a user message): with
   * own words, the person's own message — what one turn's work is grouped by. Null when there is none. An id only: it
   * grants nothing.
   */
  memberMessageId: string | null
  /**
   * This turn may only read (`NarrowedTurn.readOnlyFor`): its record token is a read one, and the narrowed turn's own
   * tools that hand on, pass on or write refuse where they run. False for every ordinary turn.
   */
  readOnly: boolean
  /** Puts one of the app's cards into this turn's reply (app-card.ts); absent = the turn cannot show one. */
  onAppCard?: AppCardSink
  /** A tool of this turn read another consultation's words: its private-read mark comes along (private-mark.ts `moveWords`). */
  onConsultationRead?: (consultationId: string) => void
}

/** One conversation's narrowed turn. */
export interface NarrowedTurn {
  tools: TurnTools
  /** Why an agent with these capabilities cannot run it (null: it can). Asked besides `agentCanNarrowTo`. */
  refusedFor(can: AgentCapabilities): string | null
  /**
   * Whether the turn answering this person-side message may only read (とまり's summing up). Asked before the turn's
   * record token is opened; a throw counts as read only (narrower, never wider). Absent: never.
   */
  readOnlyFor?: (memberMessageId: string) => boolean
  /** Tools only this turn gets, on its record token (for the company of the turn, and what it knows of the turn). */
  reads?: (companyId: string, turn: NarrowedTurnContext) => readonly RecordToolProvider[]
  /**
   * The conversation's own settings for each model request, after the narrowing (とまり's: its compaction step, and no
   * resume when a new session is due). Only these two fields are taken from the answer, so it can neither widen nor drop
   * anything else of the request. It may refuse by throwing.
   */
  prepare?: (request: ChatModelRequest, agent: AgentId) => NarrowedTurnSettings
  /**
   * What the agent reads of the visible conversation this turn (asked after `prepare`); undefined = the chat's usual
   * choice. It may refuse by throwing.
   */
  inputMessages?: (conversationId: string, messages: UIMessage[]) => UIMessage[] | undefined
  /**
   * A turn of the conversation was refused by the provider's safety system (`AgentConnection.isSafetyRefusal`): the
   * conversation's own step so the next turn does not run into it again (とまり: a new session), and the words the member
   * reads. Undefined answer or a throw: the chat's general words.
   */
  safetyRefused?: (conversationId: string) => string | undefined
}

type ChatModelRequest = Parameters<AgentConnection['createChatModel']>[0]

/** What a narrowed conversation sets on a model request of its own (`NarrowedTurn.prepare`). */
export interface NarrowedTurnSettings {
  /** The session to resume; undefined = a new one. */
  resumeId: string | undefined
  contextCompaction?: ChatModelRequest['contextCompaction']
}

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
      // A narrowed conversation (とまり) never lists department Skills: it does not run them (plugins.md "Department Skills in a consultation").
      const { webResearch, browserRequest, browserInspect, browserSiteAsk, browserStandIn, secondOpinion, skillFolders: _skillFolders, ...rest } = request
      void _skillFolders
      const narrowed = {
        ...rest,
        ...(tools.secondOpinion && secondOpinion ? { secondOpinion } : {}),
        ...(tools.webResearch && webResearch ? { webResearch } : {}),
        ...(tools.browser && browserRequest ? { browserRequest } : {}),
        ...(tools.browser && browserInspect ? { browserInspect } : {}),
        ...(tools.browser && browserSiteAsk ? { browserSiteAsk } : {}),
        ...(tools.browser && browserStandIn ? { browserStandIn } : {}),
        ...(tools.ownTools !== 'all' ? { ownTools: tools.ownTools } : {}),
      }
      if (!turn.prepare) return connection.createChatModel(narrowed)
      // The conversation's own settings: only the session to resume and the compaction step, nothing else.
      const { resumeId: _resume, contextCompaction: _compaction, ...kept } = narrowed
      void _resume; void _compaction
      const settings = turn.prepare(narrowed, agent)
      return connection.createChatModel({
        ...kept,
        ...(settings.resumeId ? { resumeId: settings.resumeId } : {}),
        ...(settings.contextCompaction ? { contextCompaction: settings.contextCompaction } : {}),
      })
    },
    afterSafetyRefusal(appSessionId) {
      const turn = narrowing.turnOf(appSessionId)
      if (!turn) return connection.afterSafetyRefusal?.(appSessionId)
      try { return turn.safetyRefused?.(appSessionId) } catch { return undefined }
    },
    inputMessages(messages, appSessionId) {
      const turn = appSessionId ? narrowing.turnOf(appSessionId) : null
      return turn?.inputMessages && appSessionId ? turn.inputMessages(appSessionId, messages) : connection.inputMessages?.(messages, appSessionId)
    },
  }
}

/** Whether a turn of `conversationId` answering `memberMessageId` may only read (a throw: read only). */
export function narrowedReadOnly(narrowing: TurnNarrowing | undefined, conversationId: string, memberMessageId: string | null | undefined): boolean {
  if (!memberMessageId) return false
  const turn = narrowing?.turnOf(conversationId)
  if (!turn?.readOnlyFor) return false
  try { return turn.readOnlyFor(memberMessageId) } catch { return true }
}
