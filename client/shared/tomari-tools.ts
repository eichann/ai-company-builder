/**
 * とまり's tools (とまり design 2026-11-30 §3-1, §5-2, D7, piece T5), in the general terms of `turn-tools.ts`. The
 * とまり feature hands them to the chat as a narrowed turn (`electron/features/tomari/turn.ts`); the general parts never
 * import this file (`architecture-boundaries.test.ts`). The screen (T10) asks `tomariAgentRefusal` before offering とまり.
 *
 * とまり itself only reads how things stand, asks back, prepares cards, hands work on and passes words on. Work on
 * files, the Web and the browser goes to an ordinary consultation.
 *
 * Invariants:
 * - とまり never gets: any of the agent's own tools but its read and question tools (no file writing, shell or web),
 *   nor an MCP server the app did not start; 「Web で調べる」; 「ブラウザ操作」; Google Drive; the record actions that end
 *   a record or run only at the member's request, and the inbox's judgements (T9's card the member presses, D19);
 *   anything that takes or tells another person (T8's 頼む案 card, D7) — it makes only the member's own records
 *   (and changes 期限 only of a やること the member asked for and holds, which tells nobody else: owner, 2026-12-10);
 *   「もう一方の AI に聞く」 (owner decision 2026-11-30: after ［忘れて］ its material — the visible conversation — could
 *   carry words from before the forget to the other vendor's AI).
 * - It runs only on an agent that can go without its own tools and has the company map's tools, where its reads ride
 *   (`tomariAgentRefusal`): a restriction that is not in force is never believed to be.
 */
import type { AgentCapabilities } from './agents/registry'
import { agentCanNarrowTo, CONSULTATION_TOOLS, type TurnTools } from './turn-tools'

export const TOMARI_TOOLS: TurnTools = Object.freeze({
  ownTools: 'read', webResearch: false, browser: false, drive: false, actionsAtRequest: false, othersInRecords: false,
  secondOpinion: false,
})

/**
 * A consultation とまり handed work to (T7, design §5-2, D7, piece T8): an ordinary consultation's tools, except that it
 * makes no record naming another person and runs no record action that takes or tells anyone — asking someone is the
 * 「頼む案」 card the member presses (`ask-proposals.ts`). Its other tools are an ordinary consultation's (plugin writes,
 * 決めたこと, job proposals, 「ブラウザ操作」 stay: the owner's call). It stays so after the member writes in it (the tools
 * follow who started the consultation, never the turn). An ordinary consultation keeps `CONSULTATION_TOOLS` (U4: stage 2).
 */
export const TOMARI_HANDED_TOOLS: TurnTools = Object.freeze({ ...CONSULTATION_TOOLS, othersInRecords: false })

/**
 * A finishing とまり started without the member's press (orchestrator design 2026-12-04 stage 2a, D-N5, I16b): a handed
 * consultation's tools, held to its folder — its own tools only read and write files (`files`: no shell, which the write
 * guard cannot hold), and nothing that acts on a site or sends the materials out (「ブラウザ操作」, Google Drive, 「もう一方の
 * AI に聞く」). 「Web で調べる」 stays (it reads). Its folder is the chat's write area (main.ts `stepWriteArea`).
 */
export const TOMARI_FINISHING_TOOLS: TurnTools = Object.freeze({ ...TOMARI_HANDED_TOOLS, ownTools: 'files', browser: false, drive: false, secondOpinion: false })

export const TOMARI_AGENT_REFUSAL = 'この AI では、とまりをまだ使えません。とまりは Claude Code で使えます。'

/** Why とまり cannot run on an agent with these capabilities, or null. */
export function tomariAgentRefusal(can: Pick<AgentCapabilities, 'dropsOwnTools' | 'recordsMcp'>): string | null {
  return agentCanNarrowTo(TOMARI_TOOLS, can) && can.recordsMcp ? null : TOMARI_AGENT_REFUSAL
}
