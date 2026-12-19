/**
 * Sub-agents in a chat turn (chat-and-agents.md "Sub-agents", owner 2026-12-17): the AI may split independent reading —
 * several records or files, options to compare, a long document — into helpers that run side by side, and report the
 * merged result. Pure: what the AI is told, by the turn's own tools. Which tools a sub-agent really has is the agent's
 * (`electron/agents/claude-subagents.ts`); these words never grant anything.
 *
 * - An ordinary consultation (and one とまり handed work to): its sub-agents have the turn's tools and guards.
 * - A turn with only its read tools (`read`, とまり's): only the read-only helper `READER_SUBAGENT`.
 * - A turn held to its files (`files`, a held finishing): none (a sub-agent there is refused, so it is not mentioned).
 */
import type { OwnTools } from './registry'

/** The read-only helper a `read` turn may start (its tools: the agent's file reads and the app's pure reads). */
export const READER_SUBAGENT = 'acb-reader'

/**
 * Sub-agents running at once in one consultation (owner 2026-12-17: as many as とまり's hand-offs at once). The agent
 * refuses the next launch while this many run (`electron/agents/claude-subagents.ts` `subagentSlots`).
 */
export const SUBAGENTS_AT_ONCE = 4

const WHEN =
  '互いに関係のない読み取りや検索がいくつもあるとき（いくつもの記録やファイルを読む、選択肢を比べる、長い資料を読み分ける）は、' +
  'サブエージェント（Agent ツール）に分けて同時に進め、その結果をまとめてから答えてください。' +
  '1 か所を見るだけ、すぐ済む調べものには使いません。'
const NO_WRITES =
  '書き込み・送信・記録の変更・カードの提案はサブエージェントに任せず、あなた自身が行います（メンバーの承認が要るものは承認のあとで）。'
const AT_ONCE = `同時に動かせるサブエージェントは${SUBAGENTS_AT_ONCE}つまでです。それより多いときは、終わるのを待ってから次を始めてください。`
const MERGE = 'メンバーには、サブエージェントごとではなく、まとめた結果を伝えてください。'

/** The standing paragraph about sub-agents for a turn with these tools; undefined when the turn has none. */
export function subagentInstruction(ownTools: OwnTools): string | undefined {
  if (ownTools === 'files') return undefined
  const which = ownTools === 'read'
    ? `この会話で使えるのは、読むだけの手伝い「${READER_SUBAGENT}」（subagent_type: "${READER_SUBAGENT}"）だけです。`
    : ''
  return `\n\n【手分けして調べる（サブエージェント）】\n${WHEN}${which}${AT_ONCE}${NO_WRITES}${MERGE}`
}
