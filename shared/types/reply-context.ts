/**
 * 「返事の下調べ」 (owner decision 2026-12-18): what the member's AI reads about the counterpart and the topic before it
 * writes a reply draft — read on the server (`server/src/services/reply-context.ts`), only rows the member reads in full,
 * in a fixed order and a fixed amount. Contract of `GET /api/records-ai/inbox/reply-context/:recordId`.
 *
 * Everything here is 「社外に出さない」 by default: the AI uses it to decide what it can and cannot say, never as text for
 * the mail. A draft's body may state only what was already said with the counterpart in the same thread and facts about
 * the counterpart itself (`sayable`); anything uncertain is 「確かめてから」 (`outside: 'confirm'`).
 */

/** Limits of one look-up: items and characters (titles and facts together). */
export const REPLY_CONTEXT_LIMITS = { items: 20, chars: 8000 } as const

/** What an item is. The order of a look-up's answer follows this list. */
export const REPLY_CONTEXT_KINDS = ['counterpart', 'bundle', 'task', 'decision', 'meeting', 'exchange'] as const
export type ReplyContextKind = typeof REPLY_CONTEXT_KINDS[number]

/**
 * How an item may be used in a mail:
 * - `keep` 「社外に出さない」 (the default): read to decide, never written;
 * - `confirm` 「確かめてから」: uncertain (a 決めたこと not confirmed, a record not changed for a long time) — not written,
 *   and the member is told so on the draft's card;
 * - `say`: the counterpart's own name only.
 */
export type ReplyContextOutside = 'say' | 'keep' | 'confirm'

export interface ReplyContextItem {
  /** The record's id: the AI names it in the draft's `basis.sources`, never in the body. */
  ref: string
  kind: ReplyContextKind
  title: string
  /** Short lines (状態・期限・日付…). */
  facts: string[]
  /** The facts about the counterpart itself that the body may state (a meeting's date with them). */
  sayable: string[]
  outside: ReplyContextOutside
  /** Why it is `keep` / `confirm`, in plain words (absent for an ordinary `keep`). */
  why?: string
}

export interface ReplyContextView {
  /** The record the look-up started from (the AI turn's own record). */
  about: string
  items: ReplyContextItem[]
  /** 確かめられなかったこと: what could not be looked up (no counterpart found, cut at the limits…). */
  notConfirmed: string[]
  /** Cut at `REPLY_CONTEXT_LIMITS`. */
  truncated: boolean
  /** The one rule the AI follows with this answer (ACB's own words). */
  rule: string
}
