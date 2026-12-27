/**
 * A record the AI names in its reply (owner decision 2026-12-17, chat-ui-and-history.md "Records named in a reply"):
 * written as a Markdown link with its own scheme, `[件名](acb-record:<id>)`. The app never shows the words in the
 * brackets: it asks the server for the record with the member's session and shows the record's title as it is now
 * (a link that opens the record), or 「見られない記録」 for anything the member cannot read — so the AI can neither
 * name a record the member may not see nor give a record a title of its own. Pure: the AI's instructions (main) and
 * the chat's Markdown (renderer) read the notation from here, so it is spelled in one place.
 */
import { RECORD_ID_RE } from '../../shared/core/records'

/** The link scheme of a record named in a reply. */
export const RECORD_MENTION_SCHEME = 'acb-record:'

/** `acb-record:<id>`: the address of a record named in a reply. */
export const recordMentionHref = (recordId: string): string => `${RECORD_MENTION_SCHEME}${recordId}`

/**
 * What a link address of a reply names: `null` = not a record (an ordinary link); `{ recordId: null }` = written as a
 * record, but no record id can be read from it (made up, cut off): shown as a record the member cannot see.
 */
export function recordMentionOf(href: unknown): { recordId: string | null } | null {
  // Any case: `ACB-RECORD:` would otherwise be a link with its address stripped, the AI's words looking like a mention.
  if (typeof href !== 'string' || href.slice(0, RECORD_MENTION_SCHEME.length).toLowerCase() !== RECORD_MENTION_SCHEME) return null
  const id = href.slice(RECORD_MENTION_SCHEME.length)
  return { recordId: RECORD_ID_RE.test(id) ? id : null }
}

/**
 * A Markdown renderer's URL check that lets a record's address through as it is (it is never put into the page: the
 * record is opened by id) and leaves every other address to `fallback` (react-markdown's own, which drops
 * `javascript:` and every other unknown scheme). Only a link's `href`: a picture's address is never a record.
 */
export function keepRecordMentions(fallback: (url: string) => string): (url: string, key: string) => string {
  return (url, key) => (key === 'href' && recordMentionOf(url) ? url : fallback(url))
}

/** What the AI is told, once, with the record tools (`client/electron/records/tools.ts`). */
export const RECORD_MENTION_INSTRUCTIONS =
  `返事の中で記録（やること・決めたこと・会議・来た連絡・返事のお願い・下書き・案件・プロジェクト・承認など）を話に出すときは、道具の答えにあった id で [件名](${RECORD_MENTION_SCHEME}<id>) の形に、バッククォートで囲まずに書いてください（例：[見積書を直す](${RECORD_MENTION_SCHEME}task-0123ab)）。` +
  'アプリはこれを、そのメンバーが見られる記録なら今の件名のリンク（押すと記録が開く）に、見られない記録なら「見られない記録」に置き換えます。かっこの中の言葉は表示されないので、件名はこの形の外に書かなくてかまいません。' +
  'id は道具の答えに出てきたものだけを使い、推測して作らないでください。この形なら id はメンバーに見えません。この形の外では、これまでどおり id を見せないでください。'
