// とまり's turn, handed to the chat as a narrowed turn (とまり design 2026-11-30 §3-1, §4-5, §5-2, piece T5): the one
// place that says "this conversation is とまり's" and what that turn gets. The general parts (the agent connection, the
// chat server, the record tools) know only `TurnNarrowing` (features/chat/narrowed-turn.ts); the composition root builds
// this one with とまり's conversation (T10) and its reads — 気づき (features/insights/tool.ts `insightsListProvider`) and
// 「頼んだこと」 (`tomariRequestsProvider`) — and 「伝える」 (`relay-tool.ts`), and hands it in. The dependency points from
// とまり to the general parts only. It is also the one place that says "とまり handed work to this consultation" (T8, D7):
// such a turn keeps today's tools but none that names or tells another person, and gets the 「頼む案」 card instead.
import type { UIMessage } from 'ai'
import { WATCH_NAME } from '../../../shared/thing-words'
import type { NarrowedTurn, NarrowedTurnContext, TurnNarrowing } from '../chat/narrowed-turn'
import type { RecordToolProvider } from '../../records/tools'
import { TOMARI_FINISHING_TOOLS, TOMARI_HANDED_TOOLS, TOMARI_TOOLS, tomariAgentRefusal } from '../../../shared/tomari-tools'
import { askProposalProvider } from '../../records/ask-proposal-tool'
import { isTomariShapedId } from './session'
import { tomariSummaryGroupOf } from '../../../shared/tomari-handoff'
import { tomariRelayTool, type TomariRelayToolDeps } from './relay-tool'
import { tomariHandoffTool, type TomariHandoffToolDeps } from './handoff-tool'
import { tomariHandedResultsProvider, type TomariHandedResultsDeps } from './handed-results-tool'
import { nudgeTextProvider } from './nudge-tool'
import { nudgeProposalProvider } from './nudge-proposal-tool'

export interface TomariTurnDeps {
  /** Whether the conversation is とまり's (T10's answer). A throw counts as とまり's (narrower, never wider). */
  isTomari: (conversationId: string) => boolean
  /**
   * Whether とまり started the conversation for the member signed in now (T7's handoff, `TomariStore.startedByTomariAnywhere`).
   * A throw counts as handed (narrower, never wider). Required: a composition that forgot it would let those
   * consultations create for others.
   */
  isHanded: (conversationId: string) => boolean
  /**
   * The handed consultation is a finishing started without a press (stage 2a, D-N5): it gets `TOMARI_FINISHING_TOOLS`.
   * A throw counts as one (narrower). Absent: none is.
   */
  isHeldFinishing?: (conversationId: string) => boolean
  /** とまり's read tools for a company (気づき, 「頼んだこと」), riding on the turn's record token. */
  reads: (companyId: string) => readonly RecordToolProvider[]
  /** 「伝える」 (relay-tool.ts, T6): とまり's one tool that passes words on, made per turn with its own words. Absent = none. */
  relay?: TomariRelayToolDeps
  /** 「相談に渡す」 (handoff-tool.ts, T7): made per turn with its own words. Absent = none. */
  handoff?: TomariHandoffToolDeps
  /** 「渡した相談の結果を読む」 (handed-results-tool.ts, stage 0-C): its own budget each turn. Absent = none. */
  handedResults?: TomariHandedResultsDeps
  /** 「仕事の説明」の small offer (features/work-stories, handed in by the composition root): its note is the app's. Absent = none. */
  workStoryOffer?: (companyId: string, turn: NarrowedTurnContext) => RecordToolProvider
  /** とまり's session (T10, `features/tomari/session.ts`): each model request, and what the agent reads this turn. */
  prepare?: NarrowedTurn['prepare']
  inputMessages?: NarrowedTurn['inputMessages']
  /** A turn refused by the provider's safety system (T10's `safetyRefused`): the next one starts a new session. */
  safetyRefused?: NarrowedTurn['safetyRefused']
}

/** The one line that tells とまり's AI its name, before the member's words of every turn (a name only: no instructions). */
export const TOMARI_NAME_LINE = `【アプリより】あなたの名前は「${WATCH_NAME}」です。`

/** The session's input with the name line first in the turn's latest message (undefined: the chat's usual choice). */
function withName(messages: UIMessage[] | undefined): UIMessage[] | undefined {
  const last = messages?.at(-1)
  if (!messages || !last) return messages
  return [...messages.slice(0, -1), { ...last, parts: [{ type: 'text', text: TOMARI_NAME_LINE }, ...last.parts] }]
}

export function tomariTurnNarrowing(deps: TomariTurnDeps): TurnNarrowing {
  const inputMessages = deps.inputMessages
  const turn: NarrowedTurn = {
    tools: TOMARI_TOOLS, refusedFor: tomariAgentRefusal,
    // ［まとめを聞く］'s turn (stage 1b): read only — its token is a read one, and handing on and passing on refuse.
    readOnlyFor: memberMessageId => tomariSummaryGroupOf(memberMessageId) !== null,
    reads: (companyId: string, context: NarrowedTurnContext) => [
      ...deps.reads(companyId),
      ...(deps.relay ? [tomariRelayTool(deps.relay, companyId, context)] : []),
      ...(deps.handoff ? [tomariHandoffTool(deps.handoff, companyId, context)] : []),
      ...(deps.handedResults ? [tomariHandedResultsProvider(deps.handedResults)(companyId, context.onConsultationRead)] : []),
      // T8: asking another person is the member's press on a card; a 催促 is words the member copies (D8 stage 1).
      // ［まとめを聞く］'s turn only reads: no card that proposes asking or telling anyone either.
      ...(context.readOnly ? [] : [
        askProposalProvider(companyId, context),
        nudgeTextProvider(companyId, context),
        // U2 (N9): a 催促 inside ACB is the member's press on the 「知らせる案」 card.
        nudgeProposalProvider(companyId, context),
        ...(deps.workStoryOffer ? [deps.workStoryOffer(companyId, context)] : []),
      ]),
    ],
    ...(deps.prepare ? { prepare: deps.prepare } : {}),
    ...(deps.safetyRefused ? { safetyRefused: deps.safetyRefused } : {}),
    ...(inputMessages ? { inputMessages: (conversationId: string, messages: UIMessage[]) => withName(inputMessages(conversationId, messages)) } : {}),
  }
  // A consultation とまり handed work to (T8, D7): today's tools but none that names or tells another person; asking
  // someone is the 「頼む案」 card. Nothing else of its turn changes (its session, its words, its agent).
  const handed: NarrowedTurn = {
    tools: TOMARI_HANDED_TOOLS, refusedFor: () => null,
    reads: (companyId: string, context: NarrowedTurnContext) => [askProposalProvider(companyId, context)],
  }
  // A finishing started without a press (D-N5): held to its folder — an agent that cannot drop its shell refuses the turn
  // (`agentCanNarrowTo`) rather than run wider.
  const finishing: NarrowedTurn = { ...handed, tools: TOMARI_FINISHING_TOOLS }
  const heldFinishing = (conversationId: string): boolean => {
    if (!deps.isHeldFinishing) return false
    try { return deps.isHeldFinishing(conversationId) } catch { return true }
  }
  return {
    // An id of とまり's shape is narrowed whoever's it is (another account signed in, an old tab): its `prepare` refuses it.
    turnOf: conversationId => {
      try { if (deps.isTomari(conversationId) || isTomariShapedId(conversationId)) return turn } catch { return turn }
      // とまり's file not readable: handed, as before (a broken file never takes the shell from every consultation).
      try { if (!deps.isHanded(conversationId)) return null } catch { return handed }
      return heldFinishing(conversationId) ? finishing : handed
    },
  }
}
