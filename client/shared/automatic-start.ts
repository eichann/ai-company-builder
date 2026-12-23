/**
 * The first message of a consultation the app started by itself (an automatic 「AI の番」 or a scheduled job,
 * `ai-turns.md`): its first line says so, and the message is the app's instructions to the AI — never the member's
 * words. The history, the list and the transcript read it from here (one copy of the words): the list groups a
 * consultation the member never wrote in, the transcript draws one quiet line instead of the instructions (owner FB
 * 2026-12-01 #54, #55). Pure: main (the history summary), the renderer and tests use it.
 */

/** The first line of an automatic 「AI の番」's first message (every built-in step and a business plugin's step). */
export const AI_TURN_START_LINE = '（アプリが AI の番として自動で始めた相談です。私はいま画面を見ていません。）'
/** The first line of a scheduled job's first message. */
export const JOB_START_LINE = '（アプリが自動の仕事として自動で始めた相談です。私はいま画面を見ていません。）'
/** The same line as apps before the 2026-12-23 rename wrote it: consultations kept on PCs still start with it. */
const JOB_START_LINE_BEFORE_RENAME = '（アプリが定期の仕事として自動で始めた相談です。私はいま画面を見ていません。）'

/** The words of the app's automatic start (only when the app sent it: `appSent`; a member typing them is the member's). */
export function isAutomaticStartText(text: string): boolean {
  const head = text.trimStart()
  return head.startsWith(AI_TURN_START_LINE) || head.startsWith(JOB_START_LINE) || head.startsWith(JOB_START_LINE_BEFORE_RENAME)
}

const ID = '([a-z][a-z0-9_]{0,39}-[0-9a-z]{6,32})'
// Where each step names its record, on the line that quotes its title (the steps' firstMessage; `automatic-start.test.ts`
// holds every step to one of these): a title quoted by outsideTitle never holds 」 (it becomes 』), so what follows its
// closing 」 is the app's — 「（id）」 or minutes' 「（会議：id）」.
const RECORD_PLACES = [
  // A plugin's label is the company's own words and may hold 」: its line is read first, up to its last 「」を、記録」.
  new RegExp(`^手順「[^\n]*」を、記録 ${ID} について`, 'm'),
  new RegExp(`^[^\n「」]*「[^」\n]*」[^\n「」]*（(?:会議：)?${ID}）`, 'm'),
]

/** The record an automatic 「AI の番」's first message is about (a job's has none); null when it is not one. */
export function automaticStartRecordId(text: string): string | null {
  if (!text.trimStart().startsWith(AI_TURN_START_LINE)) return null
  for (const place of RECORD_PLACES) {
    const found = place.exec(text)
    if (found) return found[1]
  }
  return null
}

/** One line in the transcript where the app's automatic first message was (its instructions are not shown). */
export const AUTOMATIC_START_SHOWN = 'アプリが自動で始めた相談です'
