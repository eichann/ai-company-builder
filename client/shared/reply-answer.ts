import { RESTORED_TOOL_PART_TYPE } from './tool-display'

/**
 * An AI reply's answer and its work notes (「作業メモ」; とまり orchestrator design §4 I9, D-O4b, 2026-12-04).
 *
 * While the AI works it writes words between its tool calls — notes to itself, often English (「New request id —
 * sequential works.」 reached a member as とまり's answer). Only the words it wrote after its last tool call, once the
 * reply ended normally, are the answer; every other text is a work note. Cards, questions and other non-text parts are
 * never notes. One rule, read by the conversation (folded notes), とまり's short answer under its box and the
 * consultation list's preview. Pure and general: it knows no consultation kind (which conversation folds is the
 * caller's choice).
 *
 * What it promises, honestly: an in-between line is never the answer. An answer itself in English would still be one,
 * so an answer without a single Japanese character counts as none (D-O4b: folded with the notes, 「答えがまとまりません
 * でした」); only the app's own fixed words are guaranteed Japanese.
 */

/** A reply part as read here: its type, and its words when it is text (an `ai` UIMessage part, or a stored piece). */
export interface ReplyPart { readonly type: string; readonly text?: unknown }

/** How the reply stands: still being written, ended normally, or stopped (the member's stop, an error, a cut connection). */
export type ReplyEnd = 'streaming' | 'ended' | 'stopped'

/**
 * The split, by part index (text parts only; empty ones are neither).
 * - `working`: still being written — every text is a note (what comes after it is not known yet).
 * - `stopped`: it never finished — nothing it wrote is raised to an answer.
 * - `answered`: the texts after the last tool call; the earlier ones are notes.
 * - `noAnswer`: it ended with no words after its last tool call (`noWords`: cards or tool work only), or with words
 *   without any Japanese (`notJapanese`, D-O4b) — then those are notes too.
 */
export type ReplySplit =
  | { readonly kind: 'working' | 'stopped'; readonly notes: readonly number[] }
  | { readonly kind: 'answered'; readonly answer: readonly number[]; readonly notes: readonly number[] }
  | { readonly kind: 'noAnswer'; readonly reason: 'noWords' | 'notJapanese'; readonly notes: readonly number[] }

/** What the screen says for an ended reply whose words are all notes because none was Japanese (D-O4b). */
export const REPLY_NOT_ANSWERED_LINE = '答えがまとまりませんでした。AI が書いたものは「作業メモ」で読めます。'

const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u

/** A tool call, live (`tool-<name>`, `dynamic-tool`) or restored from history (`data-tool-call`). */
export function isToolPart(part: ReplyPart): boolean {
  return part.type === 'dynamic-tool' || part.type === RESTORED_TOOL_PART_TYPE || part.type.startsWith('tool-')
}

function wordsOf(part: ReplyPart): string | null {
  return part.type === 'text' && typeof part.text === 'string' && part.text.trim() ? part.text : null
}

export function splitReply(parts: readonly ReplyPart[], end: ReplyEnd): ReplySplit {
  const texts: number[] = []
  let lastTool = -1
  parts.forEach((part, i) => {
    if (wordsOf(part) !== null) texts.push(i)
    else if (isToolPart(part)) lastTool = i
  })
  if (end !== 'ended') return { kind: end === 'streaming' ? 'working' : 'stopped', notes: texts }
  const answer = texts.filter(i => i > lastTool)
  const notes = texts.filter(i => i < lastTool)
  if (answer.length === 0) return { kind: 'noAnswer', reason: 'noWords', notes }
  if (!answer.some(i => JAPANESE.test(wordsOf(parts[i]) ?? ''))) return { kind: 'noAnswer', reason: 'notJapanese', notes: texts }
  return { kind: 'answered', answer, notes }
}

/** The answer's words, joined as the reply wrote them ('' when the split has none). */
export function replyAnswerText(parts: readonly ReplyPart[], split: ReplySplit): string {
  return split.kind === 'answered' ? split.answer.map(i => wordsOf(parts[i]) ?? '').join('\n') : ''
}
