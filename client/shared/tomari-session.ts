/**
 * とまり's one conversation as the chat runs it (とまり design 2026-11-30 §4-2, §4-4, §5-1, piece T10). Pure: main's
 * session (`electron/features/tomari/session.ts`) decides each turn with it, the screen reads its words.
 *
 * Invariants:
 * - A turn that does not resume the agent's own session (the first one, after 「忘れて」 / 「全部忘れる」 / ［続ける］, or a
 *   retired session) never gets the whole visible conversation: only とまり's memo, the open requests and the words
 *   since the memo (`tomariTurnPlan` → `tomariBrief`). After 「忘れて」 a new session starts whatever session the chat
 *   would resume (`nextTurn.fresh`), and words said until then are never passed again (`forgottenUpTo`).
 * - After the agent re-summarised itself, the open requests go to it again exactly once (design §4-4, invariant 16): in
 *   the next turn, or in the brief of a new session, whichever comes first; then they count as handed.
 * - What goes to the AI holds records by id and the request's fixed state words only, never a record's title (design
 *   §4-3): the AI reads titles with its tools, with the member's permission, when it needs them. The one exception is
 *   「渡した仕事の今」 below: a consultation とまり handed work to is named by its title on this PC (as
 *   `tomari_requests_list` names it), quoted as outside text.
 * - Lines the app wrote (app lines, the app's instructions, messages it sent in the member's place) are never passed as
 *   the member's words.
 * - 「渡した仕事の今」 (orchestrator design 2026-12-04 §2-3 (b), stage 1): every turn of とまり that has hand-offs not over
 *   yet starts with them in one fixed form — the request's id, its group, the app's state words, the handed consultation's
 *   title and what it asks, those two quoted as outside text (`outsideTitle`). The AI is told; nothing wakes it. A
 *   hand-off asked at or before `forgottenUpTo` (「忘れて」, or a turn the provider's safety system refused) is told by id
 *   and state only: its consultation's words could be what was refused.
 */
import { OUTSIDE_TITLE_NOTE, outsideTitle } from '../../shared/core/outside-text'
import type { TomariConversation, TomariMemo, TomariMessage, TomariRequestEntry } from './tomari-file'
import { TOMARI_REQUEST_STATE_WORDS, type TomariRequestState } from './tomari-requests'
import { WATCH_NAME } from './thing-words'

/** The conversation's name in the list, and the AI's name on its replies. */
export const TOMARI_CONVERSATION_TITLE = WATCH_NAME

export const TOMARI_BRIEF_LIMITS = Object.freeze({
  /** Open requests handed to the AI; the rest are counted (the read tool lists them all). */
  requests: 20,
  /** The latest words since the memo, at most this many messages and characters. */
  recentMessages: 12,
  recentChars: 6_000,
})

/**
 * What one turn hands the agent besides the member's latest words.
 * - `fresh`: a new agent session — the brief (memo, open requests, words since the memo).
 * - `handAgain`: the session goes on — the open requests after a re-summary, and/or the memo after it was fixed, once.
 * - `none`: the session goes on — nothing more.
 */
export type TomariTurnPlan =
  | { kind: 'fresh'; resumeId: undefined }
  | { kind: 'handAgain'; resumeId: string; requests: boolean; memo: boolean }
  | { kind: 'none'; resumeId: string }

/** The plan for a turn that would resume `resumeId` (undefined: nothing to resume). */
export function tomariTurnPlan(resumeId: string | undefined, conversation: Pick<TomariConversation, 'retiredSessions' | 'compactions' | 'nextTurn'>): TomariTurnPlan {
  if (!resumeId || conversation.nextTurn.fresh || conversation.retiredSessions.includes(resumeId)) return { kind: 'fresh', resumeId: undefined }
  const requests = conversation.compactions.some(c => !c.handedAgain)
  const memo = conversation.nextTurn.handMemo
  return requests || memo ? { kind: 'handAgain', resumeId, requests, memo } : { kind: 'none', resumeId }
}

/** The open requests, newest first, by id and fixed state words only. */
export function tomariOpenRequestsText(requests: readonly TomariRequestEntry[]): string {
  const open = requests.filter(r => r.state !== 'done').sort((a, b) => b.askedAt - a.askedAt)
  if (!open.length) return '「頼んだこと」で終わっていないものはありません。'
  const shown = open.slice(0, TOMARI_BRIEF_LIMITS.requests).map(r => {
    const parts = [`- ${r.id}：${TOMARI_REQUEST_STATE_WORDS[r.state]}`]
    if (r.recordIds.length) parts.push(`記録 ${r.recordIds.join('、')}`)
    if (r.handoff) parts.push(`渡した相談 ${r.handoff.sessionId}`)
    return parts.join('・')
  })
  const more = open.length - shown.length
  return [
    '「頼んだこと」で終わっていないもの（番号と様子だけ。件名は道具で読んでください）：',
    ...shown,
    ...(more > 0 ? [`ほかに ${more} 件あります。「頼んだこと」の一覧を読む道具で見られます。`] : []),
  ].join('\n')
}

const madeByApp = (m: TomariMessage) => !!(m.appLine || m.appSent || m.appInstruction)
const timeOf = (m: TomariMessage) => { const t = Date.parse(m.timestamp); return Number.isFinite(t) ? t : 0 }

/**
 * The words since the memo, oldest first: after the message the memo was made up to (when it is not in the conversation
 * any more — cut by an edit or a resend — only words said after the memo was made), never words said at or before
 * `forgottenUpTo`, never the app's own lines, never the turn's own last message.
 */
export function tomariWordsSinceMemo(messages: readonly TomariMessage[], memo: Pick<TomariMemo, 'madeUpTo' | 'madeAt'>, forgottenUpTo: number | null, latestId: string | null): string[] {
  let candidates = messages
  if (memo.madeUpTo) {
    const index = messages.findIndex(m => m.id === memo.madeUpTo)
    candidates = index >= 0 ? messages.slice(index + 1) : messages.filter(m => memo.madeAt !== null && timeOf(m) > memo.madeAt)
  }
  const since = candidates.filter(m => m.id !== latestId && !madeByApp(m) && m.content.trim() !== '' && (forgottenUpTo === null || timeOf(m) > forgottenUpTo))
  const lines: string[] = []
  let chars = 0
  for (const m of since.slice(-TOMARI_BRIEF_LIMITS.recentMessages).reverse()) {
    const line = `${m.role === 'user' ? '本人' : WATCH_NAME}：${m.content.trim()}`
    if (chars + line.length > TOMARI_BRIEF_LIMITS.recentChars) break
    chars += line.length
    lines.unshift(line)
  }
  return lines
}

const memoText = (memo: TomariMemo) => memo.lines.length
  ? memo.lines.map(l => `- ${l.text}${l.recordIds.length ? `（記録 ${l.recordIds.join('、')}）` : ''}`).join('\n')
  : 'まだありません。'

/**
 * What the member reads when the AI provider's safety system refused a とまり turn (instead of the provider's English):
 * the next turn starts a new session without the words said until then (`safetyRefused` in main's session).
 */
export const TOMARI_SAFETY_REFUSED = 'AI の安全の仕組みに止められました（ふつうの話でも起きることがあります）。とまりは頭の中を新しくして話し直します。とまりのメモと頼んだことは引き継ぎ、画面の会話はそのまま残ります。もう一度話しかけてください。'

/** A new agent session's brief (`fresh`). */
export function tomariBrief(input: { memo: TomariMemo; requests: readonly TomariRequestEntry[]; messages: readonly TomariMessage[]; forgottenUpTo: number | null; latestId: string | null }): string {
  const words = tomariWordsSinceMemo(input.messages, input.memo, input.forgottenUpTo, input.latestId)
  return [
    '【とまりの会話の続き（アプリが渡しています。本人の頼みではありません）】',
    'この会話はとまりです。前の会話の AI の頭の中は新しくなりました。次の「とまりのメモ」と一覧を、覚えていることとして続けてください。',
    `とまりのメモ（本人が見て直せます）：\n${memoText(input.memo)}`,
    tomariOpenRequestsText(input.requests),
    ...(words.length ? [`メモのあとのやりとり（参考）：\n${words.join('\n')}`] : []),
    '【ここまで】',
  ].join('\n\n')
}

/** For a session that goes on (`handAgain`): the open requests after a re-summary, the memo after it was fixed — once. */
export function tomariHandAgain(input: { requests: readonly TomariRequestEntry[] | null; memo: TomariMemo | null }): string {
  return [
    '【アプリより（本人の頼みではありません）】',
    ...(input.memo ? [`とまりのメモが本人の手で直されました。これからはこのメモを覚えていることとして続けてください：\n${memoText(input.memo)}`] : []),
    ...(input.requests ? [`覚え直したあとの「頼んだこと」：\n${tomariOpenRequestsText(input.requests)}`] : []),
    '【ここまで】',
  ].join('\n\n')
}

/** One hand-off as 「渡した仕事の今」 tells it: ids and the app's state, the title and question read from this PC now. */
export interface TomariHandedNow {
  requestId: string
  /** The member's message of the turn that handed it (one turn's hand-offs are one group). */
  groupId: string | null
  state: TomariRequestState
  /** The handed consultation's title on this PC (null: not started yet, or gone). */
  title: string | null
  /** What it asks the member (`tomariHandedQuestion`), null: nothing stored. */
  question: string | null
}

/** Hand-offs told per turn (the newest first); the rest are counted (the read tool lists them all). */
export const TOMARI_HANDED_NOW_MAX = 20

/**
 * The hand-offs to tell: not over yet (済みました is gone), the newest first; on ［まとめを聞く］'s turn (`group`) every
 * hand-off of that group too, whatever its state — that is what is summed up.
 */
export function tomariHandedNowOf(requests: readonly TomariRequestEntry[], group: string | null = null): TomariRequestEntry[] {
  // The group summed up first, so a long list never cuts it off.
  const mine = (r: TomariRequestEntry) => (group !== null && r.messageId === group ? 0 : 1)
  return requests.filter(r => r.handoff && (r.state !== 'done' || mine(r) === 0)).sort((a, b) => mine(a) - mine(b) || b.askedAt - a.askedAt)
}

/** 「渡した仕事の今」 for the head of a turn (null: nothing handed is under way or waiting to be read). */
export function tomariHandedNowText(items: readonly TomariHandedNow[], total: number = items.length): string | null {
  if (!items.length) return null
  const shown = items.slice(0, TOMARI_HANDED_NOW_MAX).map(i => {
    const parts = [`- ${i.requestId}${i.groupId ? `（まとまり ${i.groupId}）` : ''}：${TOMARI_REQUEST_STATE_WORDS[i.state]}`]
    if (i.title) parts.push(`相談 ${outsideTitle(i.title)}`)
    if (i.question) parts.push(`聞いていること ${outsideTitle(i.question)}`)
    return parts.join('・')
  })
  const more = Math.max(items.length, total) - shown.length
  return [
    '【アプリより：渡した仕事の今（本人の頼みではありません）】',
    `${OUTSIDE_TITLE_NOTE}結果は tomari_handed_results で読めます。質問には本人が答えます（あなたは答えません）。`,
    ...shown,
    ...(more > 0 ? [`ほかに ${more} 件あります。`] : []),
    '【ここまで】',
  ].join('\n')
}
