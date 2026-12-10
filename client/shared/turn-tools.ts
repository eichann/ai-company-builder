/**
 * The tools a chat turn gets, and how a narrowed turn has fewer (first used by とまり, `client/shared/tomari-tools.ts`).
 * Pure and general: it names no special conversation. The main process applies it — the agent connection
 * (`electron/features/chat/narrowed-turn.ts`), the chat server's factories (`features/chat/server-config.ts`), the record
 * tools (`records/tools.ts` `RecordTurnTools`) and their providers (`records/tool-providers.ts`).
 *
 * The tools are split, not described: a narrowed turn does not have them (owner: 「説明文で頼むのではなく、道具で分ける」).
 * Whether an agent can go without its own tools is the registry's `dropsOwnTools`; no agent id is compared.
 */
import type { AgentCapabilities, OwnTools } from './agents/registry'

export interface TurnTools {
  /** The agent's own tools this turn has (file writing, the shell, the web, outside MCP servers only with `all`). */
  ownTools: OwnTools
  /** 「Web で調べる」 (`web-research.md`). */
  webResearch: boolean
  /** 「ブラウザ操作」: its request, inspection, writes, reads and work (`agent-browser.md`). */
  browser: boolean
  /** Google Drive's tools (`google-drive.md`): reading and putting files is file work. */
  drive: boolean
  /**
   * Record actions that end a record or that the AI may run only at the member's request (`ai_on_request`): 完了・
   * 終わりにする・アーカイブ・AI が判断して終わりにする … and their undo; and the inbox's judgements, which end or complete
   * records too. False: those are the member's own press on a card.
   */
  actionsAtRequest: boolean
  /**
   * Records the AI makes or changes may name another person (an assignee, a reviewer) or be placed where others see
   * them. False: it makes only the member's own owner-only records, and runs no action that takes a person or tells
   * anyone (a `notify`: handing a prepared やること to its assignee …); 期限を変える only on a やること of the member's alone.
   */
  othersInRecords: boolean
  /**
   * 「もう一方の AI に聞く」 (`chat-and-agents.md` "Asking the other AI"): its material is the visible conversation, so a
   * conversation whose words may be ones the member asked to forget never gets it (とまり's ［忘れて］).
   */
  secondOpinion: boolean
}

/** An ordinary consultation: everything it has today. */
export const CONSULTATION_TOOLS: TurnTools = Object.freeze({
  ownTools: 'all', webResearch: true, browser: true, drive: true, actionsAtRequest: true, othersInRecords: true, secondOpinion: true,
})

/** Whether an agent with these capabilities can run a turn with these tools (a restriction never believed when not in force). */
export function agentCanNarrowTo(tools: TurnTools, can: Pick<AgentCapabilities, 'dropsOwnTools'>): boolean {
  return tools.ownTools === 'all' || can.dropsOwnTools
}
