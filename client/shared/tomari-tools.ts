/**
 * The tools a chat turn gets, and how とまり's differ (とまり design 2026-11-30 §3-1, §5-2, D7, piece T5).
 * Pure: the main process applies it (`electron/features/chat/tomari-turn.ts`, `server-config.ts`,
 * `records/tools.ts`, `records/tool-providers.ts`); the screen (T10) asks `tomariAgentRefusal` before offering とまり.
 *
 * とまり itself only reads how things stand, asks back, prepares cards, hands work on and passes words on. Work on
 * files, the Web and the browser goes to an ordinary consultation, and so the tools are split, not described: とまり's
 * turn does not have them (owner: 「説明文で頼むのではなく、道具で分ける」, memory 「AI には説明文でなく仕組みで守らせる」).
 *
 * Invariants:
 * - とまり never gets: any of the agent's own tools but its read and question tools (no file writing, shell or
 *   web), nor an MCP server the app did not start (the member's connectors, a plugin's); 「Web で調べる」; 「ブラウザ操作」; Google
 *   Drive's tools (file work); the record actions the AI runs only at the member's request (完了・終わりにする・
 *   もう返した・アーカイブ・引き受ける・済んだ …: those become T9's card the member presses, D19); anything that makes or
 *   changes a record naming another person (an assignee, a reviewer: T8's 頼む案 card, D7).
 * - The selection is a function of one input, whether the turn is とまり's (`turnTools`); it never branches on an agent
 *   id. Whether an agent can go without its own tools is the registry's `dropsOwnTools`.
 * - An agent that cannot go without its own tools never runs とまり (`tomariAgentRefusal`): a restriction that is not
 *   in force is never believed to be.
 */
import type { AgentCapabilities } from './agents/registry'

/**
 * Which of the agent's own tools a turn has: `all` (an ordinary consultation), or `read` — only its own read and
 * question tools, and no MCP server but the app's. An allowlist, not a list of what is taken away: a tool a newer CLI
 * adds is not given to とまり by default. Each agent maps it (Claude Code: `tools` + `strictMcpConfig` + a deny).
 */
export type OwnTools = 'all' | 'read'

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
   * records too. False: those are the member's own press on a card (T9).
   */
  actionsAtRequest: boolean
  /**
   * Records the AI makes or changes may name another person (an assignee, a reviewer) or be placed where others see
   * them. False: it makes only the member's own owner-only records, and runs no action that takes a person or tells
   * anyone (a `notify`: handing a prepared やること to its assignee, 期限を変える …).
   */
  othersInRecords: boolean
  /** とまり's read tools: 気づき (`insights_list`) and 「頼んだこと」 (`tomari_requests_list`). */
  tomariReads: boolean
}

/** An ordinary consultation: everything it has today, nothing of とまり's. */
export const CONSULTATION_TOOLS: TurnTools = Object.freeze({
  ownTools: 'all',
  webResearch: true, browser: true, drive: true, actionsAtRequest: true, othersInRecords: true, tomariReads: false,
})

/** とまり's turn (design §3-1). */
export const TOMARI_TOOLS: TurnTools = Object.freeze({
  ownTools: 'read',
  webResearch: false, browser: false, drive: false, actionsAtRequest: false, othersInRecords: false, tomariReads: true,
})

/** The turn's tools: とまり's when the turn is とまり's (T10 says which conversation that is). */
export function turnTools(turn: { tomari: boolean }): TurnTools {
  return turn.tomari ? TOMARI_TOOLS : CONSULTATION_TOOLS
}

export const TOMARI_AGENT_REFUSAL = 'この AI では、とまりをまだ使えません。とまりは Claude Code で使えます。'

/**
 * Why とまり cannot run on an agent with these capabilities, or null. It needs the agent to go without its own tools
 * (`dropsOwnTools`) and the company map's tools, where its read tools ride (`recordsMcp`).
 */
export function tomariAgentRefusal(can: Pick<AgentCapabilities, 'dropsOwnTools' | 'recordsMcp'>): string | null {
  return can.dropsOwnTools && can.recordsMcp ? null : TOMARI_AGENT_REFUSAL
}
