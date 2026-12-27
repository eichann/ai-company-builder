// The new 受け箱 (notifications.md "The new 受け箱"): the app's own types and pure rules around the server's 決めること
// (`shared/types/decide-list.ts`), used by main (the read), the 受け箱 (features/decide) and the やること list (⑦'s mark).
import { AI_DONE_DAYS, AI_DONE_MAX, AI_DONE_WHYS, COME_BACKS, DECIDE_DETAILS, DECIDE_KINDS, DECIDE_MAX, type AiDoneWhy, type ComeBack } from '../../shared/core/decide-list'
import type { AiDoneAnswer, AiDoneItemView, DecideItemView, DecideListAnswer, DecideSetRef } from '../../shared/types/decide-list'
import type { NoticesState, SetToPress } from './notifications-app'
import type { InboxNeedsReplyResult } from '../../shared/types/inbox'
import { questionLine, questionsOf, questionsToAct, type ShownQuestion } from './run-questions'

/**
 * A mark on a row of the member's やること, handed in from outside the task list (AppShell: ⑦ 「戻ってきた仕事」, read from
 * the server's 決めること by record id — never a field of the record). `stopped` reads red.
 */
export interface RowMark {
  tone: 'back' | 'stopped'
  /** The one short line said after the title (「案ができました」). */
  words: string
}

/**
 * A row of 決めること as the app draws it. `accessRequestId`: not a record of the server's list but a 「サイトを使えるようにする」
 * request still waiting for the member's decision (`withAccessRows`); `recordId` is '' then. `question`: neither, but a
 * question of a waiting work (`withQuestionRows`); `recordId` is '' too.
 */
export type DecideRow = DecideItemView & { accessRequestId?: string; question?: ShownQuestion }

/**
 * What main holds of the company's 決めること for the screen (never a session or a path).
 * - `none`: nothing read yet (the switch just came on). `unreachable`: no answer yet — off line, the server failing.
 * - `ready`: the last answer the server gave, with this PC's time it came (`checkedAt`); `failed` = the reads after it did
 *   not answer, so what is shown is kept and said to be from then.
 * - `denied`: the server refused the member (signed out, not a member any more): nothing is shown.
 * - `off`: the company keeps no records, or the list is not read for the member. `unsupported`: the server has no 決めること
 *   (an older server). Both: today's 受け箱 instead, without a word.
 */
export type DecideState =
  | { status: 'none' | 'unreachable' | 'denied' | 'off' | 'unsupported' }
  | { status: 'ready'; answer: Omit<DecideListAnswer, 'items'> & { items: DecideRow[] }; checkedAt: string; failed?: true }

export const DECIDE_NONE: DecideState = { status: 'none' }

/**
 * 頼まれごと have a place in 決めること now: it answered the question (`?include=handed`). Without that answer (an older
 * server, nothing read yet) a member who turned やること off still sees the list: nothing asked of them is missed.
 */
export const decideTakesHanded = (s: DecideState): boolean => s.status === 'ready' && s.answer.handed !== undefined

/** 「12/15まで」 from a due (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`): what a 頼まれごと row says of its 期限. */
export function dueWords(due: string | null): string | null {
  const m = due ? /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(due) : null
  if (!m) return null
  const day = `${Number(m[2])}/${Number(m[3])}`
  return m[4] ? `${day} ${Number(m[4])}:${m[5]}まで` : `${day}まで`
}

/** Today's 受け箱 stands in for the new one: the server has no 決めること, or none for this member here. */
export const fallsBackToToday = (s: DecideState): boolean => s.status === 'off' || s.status === 'unsupported'

const RECORD_ID = /^[a-z][a-z0-9_]{0,39}-[0-9a-z]{6,32}$/
const RETURN_KEY = /^(v:[1-9][0-9]{0,15}|run:[A-Za-z0-9_-]{1,100}:[1-9][0-9]{0,15})$/
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 ? v.slice(0, max) : null)
const oneOf = <T extends string>(list: readonly T[], v: unknown): T | undefined => (list as readonly unknown[]).includes(v) ? v as T : undefined

/** One item as the server answered it, kept only when every part is well formed; a kind this app does not know is dropped. */
function itemOf(raw: unknown): DecideItemView | null {
  const x = raw as Record<string, unknown> | null
  if (!x || typeof x !== 'object') return null
  const kind = oneOf(DECIDE_KINDS, x.kind)
  const recordId = typeof x.recordId === 'string' && RECORD_ID.test(x.recordId) ? x.recordId : null
  const title = text(x.title, 200)
  const at = text(x.at, 40)
  const recordType = text(x.recordType, 40)
  if (!kind || !recordId || !title || !at || !recordType || typeof x.key !== 'string' || x.key !== `record:${recordId}`) return null
  const back = oneOf(COME_BACKS, x.back)
  // ⑦ without a known come-back is not drawn (an app shows nothing for a value it does not know).
  if (kind === 'came_back' && !back) return null
  const detail = oneOf(DECIDE_DETAILS, x.detail)
  const out: DecideItemView = { key: x.key, kind, recordId, recordType, title, at, due: typeof x.due === 'string' ? x.due.slice(0, 40) : null }
  if (back) out.back = back
  if (detail) out.detail = detail
  if (typeof x.returnKey === 'string' && RETURN_KEY.test(x.returnKey)) out.returnKey = x.returnKey
  if (typeof x.contactId === 'string' && RECORD_ID.test(x.contactId)) out.contactId = x.contactId
  if (kind === 'minutes_proposals' && typeof x.askMeetingId === 'string' && RECORD_ID.test(x.askMeetingId)) out.askMeetingId = x.askMeetingId
  const actingFor = text(x.actingFor, 100)
  if (actingFor) out.actingFor = actingFor
  const set = setOf(x.set)
  if (set) out.set = set
  return out
}

const SET_KEY = /^set:[A-Za-z0-9_-]{1,100}$/

/** A set ref kept only when every part is well formed (else the item is drawn as its own row, as before). */
function setOf(raw: unknown): DecideSetRef | null {
  const x = raw as Record<string, unknown> | null
  if (!x || typeof x !== 'object') return null
  const recordId = typeof x.recordId === 'string' && RECORD_ID.test(x.recordId) ? x.recordId : null
  const title = text(x.title, 200)
  const count = typeof x.count === 'number' && Number.isInteger(x.count) && x.count > 0 ? Math.min(x.count, 99) : null
  if (typeof x.key !== 'string' || !SET_KEY.test(x.key) || !recordId || !title || count === null) return null
  const correcting = oneOf(['working', 'stopped'] as const, x.correcting)
  return { key: x.key, recordId, title, count, ...(correcting ? { correcting } : {}), ...(typeof x.tellNow === 'boolean' ? { tellNow: x.tellNow } : {}) }
}

/**
 * One job, one row (16段 4回目): the items of one set still to press are drawn as one row, 「確かめて送る（N件）」 with the
 * record it was prepared on, that opens that record (its 「確かめて送る」 card), in the place of the set's first item — the
 * list's order (stopped, then due, then newest) puts the most pressing one there. What waits for someone else is in no set
 * (the server names only items ready to press): it keeps its own row. The total counts the job once.
 */
export function withSetRows(state: DecideState): DecideState {
  if (state.status !== 'ready') return state
  const items = state.answer.items
  if (!items.some(i => i.set)) return state
  const out: DecideRow[] = []
  const placed = new Set<string>()
  for (const i of items) {
    if (!i.set) { out.push(i); continue }
    if (placed.has(i.set.key)) continue
    placed.add(i.set.key)
    out.push({ ...i, key: i.set.key, recordId: i.set.recordId, title: i.set.title })
  }
  const folded = items.length - out.length
  return { ...state, answer: { ...state.answer, items: out, total: Math.max(out.length, state.answer.total - folded) } }
}

/** The 「サイトを使えるようにする」 requests the member may decide now, each once (a server's word on its notice: `browserAccess`). */
function waitingAccess(notices: NoticesState): Array<{ requestId: string; text: string; at: string }> {
  const seen = new Set<string>()
  return (notices.available ? notices.notices.items : []).flatMap(n => {
    const a = n.browserAccess
    if (a?.state !== 'pending' || seen.has(a.requestId)) return []
    seen.add(a.requestId)
    return [{ requestId: a.requestId, text: n.text, at: n.createdAt }]
  })
}

/**
 * The requests as rows of 決めること, counted: they wait for a person like an approval, but are kept as their own table and
 * told by a notice, not a record — so the app joins the two lists it already has. In the list's order (stopped, then due,
 * then newest). Nothing to join while there is no list on screen: お知らせ keeps the row then (`decideRecordIds`).
 */
export function withAccessRows(state: DecideState, notices: NoticesState): DecideState {
  const waiting = state.status === 'ready' ? waitingAccess(notices) : []
  if (state.status !== 'ready' || waiting.length === 0) return state
  return joined(state, waiting.map(w => ({ key: `access:${w.requestId}`, kind: 'approval', recordId: '', recordType: '', title: w.text, at: w.at, due: null, accessRequestId: w.requestId })))
}

/** Rows the server's list does not hold, in the list's order and counted. */
function joined(state: Extract<DecideState, { status: 'ready' }>, rows: DecideRow[]): DecideState {
  const items = [...state.answer.items]
  for (const row of rows) {
    const later = items.findIndex(i => i.back !== 'stopped' && i.due === null && i.at < row.at)
    items.splice(later < 0 ? items.length : later, 0, row)
  }
  return { ...state, answer: { ...state.answer, items, total: state.answer.total + rows.length } }
}

/** The questions the member acts on now (`questionsToAct`) as rows of 決めること, counted; the server answers them beside its list. */
export function withQuestionRows(state: DecideState): DecideState {
  const act = state.status === 'ready' && state.answer.questions ? questionsToAct(state.answer.questions) : []
  if (state.status !== 'ready' || act.length === 0) return state
  return joined(state, act.map(question => ({
    key: `question:${question.q.id}`, kind: 'asked', recordId: '', recordType: '', due: null, question,
    title: question.q.question ?? (question.side === 'waiting' ? question.q.workTitle : ''),
    at: question.side === 'asked' ? question.q.sentAt : question.q.createdAt,
  })))
}

/** 決めること as the member has it: the server's list, one row a set, with the questions and the requests it does not hold. The one list, drawn (the 受け箱) or told (`records_my_turn`). */
export const decideShown = (read: DecideState, notices: NoticesState): DecideState => withAccessRows(withQuestionRows(withSetRows(read)), notices)

/** The server's answer read strictly (null: not the shape of an answer at all). */
export function decideAnswerOf(data: unknown): DecideListAnswer | null {
  const x = data as Record<string, unknown> | null
  if (!x || typeof x !== 'object' || typeof x.available !== 'boolean' || !Array.isArray(x.items) || typeof x.total !== 'number' || typeof x.checkedAt !== 'string') return null
  const items = x.items.slice(0, DECIDE_MAX).map(itemOf).filter((i): i is DecideItemView => i !== null)
  const coverage = Array.isArray(x.coverage) && x.coverage.includes('items_cap') ? ['items_cap' as const] : []
  // `handed` only from a server that knows the question (`?include=handed`): its absence says 頼まれごと are not here.
  const handed = x.handed as { total?: unknown } | undefined
  const questions = questionsOf(x.questions)
  const handedTotal = handed && typeof handed === 'object' && typeof handed.total === 'number' && handed.total >= 0 ? Math.floor(handed.total) : null
  return {
    available: x.available, items, total: Math.max(items.length, Math.floor(x.total)), coverage, checkedAt: x.checkedAt.slice(0, 40),
    ...(handedTotal !== null ? { handed: { total: handedTotal } } : {}),
    ...(questions ? { questions } : {}),
  }
}

/** What one read gave (null: no answer at all — off line, no session, a time-out). */
export type DecideRead = { status: number; json: { data?: unknown; code?: unknown } | null } | null

/**
 * The state after one read, from the one before (Codex review 2 #8: each answer by its status and code).
 * - 200 with an answer → `ready` (`available: false` → `off`).
 * - 404 `NOT_FOUND` (the server's answer for a path it does not have) → `unsupported`; 404 `RECORDS_DISABLED` → `off`.
 * - 401, 403, any other 404 (not a member: no code) → `denied`: nothing of the last answer is kept.
 * - No answer, 5xx, another status or a body that is no answer → what was shown stays, marked `failed` (before any answer:
 *   `unreachable`). A failure never switches to today's 受け箱.
 */
export function nextDecideState(prev: DecideState, read: DecideRead, now: string): DecideState {
  const keep = (): DecideState => prev.status === 'ready' ? { ...prev, failed: true } : prev.status === 'none' || prev.status === 'unreachable' ? { status: 'unreachable' } : prev
  if (!read) return keep()
  const code = read.json?.code
  if (read.status === 200) {
    const answer = decideAnswerOf(read.json?.data)
    if (!answer) return keep()
    return answer.available ? { status: 'ready', answer, checkedAt: now } : { status: 'off' }
  }
  if (read.status === 404 && code === 'NOT_FOUND') return { status: 'unsupported' }
  if (read.status === 404 && code === 'RECORDS_DISABLED') return { status: 'off' }
  if (read.status === 401 || read.status === 403 || read.status === 404) return { status: 'denied' }
  return keep()
}

/**
 * The records 決めること shows now — each item's record and the contact it opens — for today's 受け箱 under 「お知らせ」 to
 * leave out (one thing in one place). Undefined unless there is an answer to show: a fallback shows today's 受け箱 whole.
 */
export function decideRecordIds(state: DecideState): ReadonlySet<string> | undefined {
  if (state.status !== 'ready') return undefined
  const { asked = [], waiting = [] } = state.answer.questions ?? {}
  const ids = new Set<string>([...asked, ...waiting].map(q => q.id))
  for (const i of state.answer.items) {
    if (i.accessRequestId) { ids.add(i.accessRequestId); continue }
    // A set's own row (a mail draft only, on its 案件) shows the set, not the 案件: the 案件's notices stay in お知らせ.
    // (The 案件's own 「止まりました」, of the same correction, is the 案件's row as before.)
    if (i.set && i.set.recordId === i.recordId && i.back !== 'stopped') continue
    ids.add(i.recordId)
    if (i.contactId) ids.add(i.contactId)
  }
  return ids
}

/** The meetings whose question a 決めること row asks: お知らせ keeps their rows without asking it a second time. */
export const meetingsAskedOn = (state: DecideState): ReadonlySet<string> =>
  new Set(state.status === 'ready' ? state.answer.items.flatMap(i => i.askMeetingId ?? []) : [])

/** ⑦'s words on a row (the 受け箱's line, the やること row's mark). */
export const COME_BACK_WORDS: Record<ComeBack, string> = {
  draft_ready: '案ができました',
  from_person: 'あなたの番に戻ってきました',
  stopped: '止まりました',
}

/** ⑦'s marks on the やること list, by record id — only from the server's answer, never from the record's own fields. */
export function rowMarksOf(state: DecideState): Map<string, RowMark> {
  const out = new Map<string, RowMark>()
  if (state.status !== 'ready') return out
  for (const i of state.answer.items) {
    if (i.kind !== 'came_back' || !i.back) continue
    out.set(i.recordId, { tone: i.back === 'stopped' ? 'stopped' : 'back', words: i.set?.correcting ? decideLine(i) : COME_BACK_WORDS[i.back] })
  }
  return out
}

/** The 決めること line of a row: what to decide, in the member's words. */
export function decideLine(i: DecideRow): string {
  if (i.accessRequestId) return '確かめて決める'
  if (i.question) return questionLine(i.question)
  if (i.set?.correcting) return i.set.correcting === 'working' ? 'AI が直しています' : '直しが途中で止まっています'
  if (i.set) return `確かめて送る（${i.set.count}件）`
  const base = (() => {
    switch (i.kind) {
      case 'reply_needed': return '返事が要ります'
      case 'unsorted': return i.detail === 'department' ? '部署あての連絡です。まだだれも引き受けていません' : '仕分けできませんでした。確かめてください'
      case 'asked': return i.detail === 'review' ? '確かめてください' : i.detail === 'handed' ? '頼まれています' : '引き受けるか決めてください'
      case 'approval': return i.detail === 'sent_back' ? '差し戻されました' : '承認のお願いです'
      case 'minutes_proposals': return '議事録の宿題の案があります'
      case 'came_back': return i.back ? COME_BACK_WORDS[i.back] : ''
    }
  })()
  return i.actingFor ? `${base}（${i.actingFor}さんの代わり）` : base
}

// ── 「AI が済ませたもの」 (`GET /me/decide/ai-done`; decide-list.md "What the AI dealt with by itself") ─────────────

/**
 * What main read of 「AI が済ませたもの」: `ready` with the answer, or `none` — not read, off line, refused, an older server
 * (404), records or the inbox off. `none` hides the entry: nothing about it is ever shown from a failure.
 */
export type AiDoneState = { status: 'none' } | { status: 'ready'; answer: AiDoneAnswer }
export const AI_DONE_NONE: AiDoneState = { status: 'none' }

/** One item as the server answered it, kept only when every part is well formed; a reason this app does not know is dropped. */
function aiDoneItemOf(raw: unknown): AiDoneItemView | null {
  const x = raw as Record<string, unknown> | null
  if (!x || typeof x !== 'object') return null
  const recordId = typeof x.recordId === 'string' && RECORD_ID.test(x.recordId) ? x.recordId : null
  const why = oneOf(AI_DONE_WHYS, x.why)
  const title = text(x.title, 200)
  const at = text(x.at, 40)
  const version = typeof x.version === 'number' && Number.isInteger(x.version) && x.version > 0 ? x.version : null
  if (!recordId || !why || !title || !at || version === null || x.key !== `record:${recordId}`) return null
  const out: AiDoneItemView = { key: `record:${recordId}`, recordId, title, why, at, version }
  // Only what this app knows how to send (a newer server may add one: the row then shows without a button).
  if (x.putBack === 'take_up' || x.putBack === 'needs_reply') out.putBack = x.putBack
  return out
}

/** The server's answer read strictly (null: not the shape of an answer at all). */
export function aiDoneAnswerOf(data: unknown): AiDoneAnswer | null {
  const x = data as Record<string, unknown> | null
  if (!x || typeof x !== 'object' || typeof x.available !== 'boolean' || !Array.isArray(x.items) || typeof x.total !== 'number' || typeof x.checkedAt !== 'string') return null
  const items = x.items.slice(0, AI_DONE_MAX).map(aiDoneItemOf).filter((i): i is AiDoneItemView => i !== null)
  const days = typeof x.days === 'number' && Number.isInteger(x.days) && x.days > 0 ? x.days : AI_DONE_DAYS
  return { available: x.available, items, total: Math.max(items.length, Math.floor(x.total)), days, checkedAt: x.checkedAt.slice(0, 40) }
}

/** The state after one read: only a 200 with an available answer shows anything (an older server's 404 hides the entry). */
export function aiDoneStateOf(read: DecideRead): AiDoneState {
  if (!read || read.status !== 200) return AI_DONE_NONE
  const answer = aiDoneAnswerOf(read.json?.data)
  return answer && answer.available ? { status: 'ready', answer } : AI_DONE_NONE
}

/** Why, in the member's words (one short line on the row). */
export const AI_DONE_WORDS: Record<AiDoneWhy, string> = {
  bulk: 'メルマガ・一斉送信',
  automated: '自動で送られたもの',
  set_aside: 'やることにしないと判断',
  no_reply: '返事は要らないと判断',
  source_gone: '元の連絡が見つかりませんでした',
}

/** The button of a row, by what it sends. */
export const AI_DONE_PUT_BACK_LABELS: Record<NonNullable<AiDoneItemView['putBack']>, string> = {
  take_up: 'やることに戻す',
  needs_reply: '返事が要る',
}

// ── 「返事が要る」 (`POST …/inbox/items/:id/needs-reply`; inbox.md "返事が要る") ──────────────────────────────────────

/** What main answers for a press: the 返事のお願い made, or the server's refusal (its `code`; `replyRequestId` only on ALREADY_MADE). */
export type NeedsReplyAnswer =
  | { success: true; result: InboxNeedsReplyResult }
  | { success: false; offline: boolean; code: string | null; error: string; replyRequestId?: string }

/** The server's answer read strictly (null: not its shape). */
export function needsReplyResultOf(data: unknown): InboxNeedsReplyResult | null {
  const x = data as Record<string, unknown> | null
  if (!x || typeof x !== 'object') return null
  if (typeof x.interactionId !== 'string' || !RECORD_ID.test(x.interactionId)) return null
  if (typeof x.replyRequestId !== 'string' || !RECORD_ID.test(x.replyRequestId)) return null
  if (x.state !== 'preparing' && x.state !== 'open') return null
  if (typeof x.version !== 'number' || !Number.isInteger(x.version) || x.version < 1) return null
  return { interactionId: x.interactionId, replyRequestId: x.replyRequestId, state: x.state, version: x.version }
}

/** The note of ［取り消す］ after 「返事が要る」 (the 返事のお願い's 返事をしない, whose note its type requires). */
export const NEEDS_REPLY_UNDO_NOTE = '返事が要るを取り消しました'

/**
 * What the list says after 「やることに戻す」 (the type's `take_up`: back to 届いた, the AI's turn). Whether the AI looks
 * again is said from the member's 「自動で進める」 as main reads it (`aiTurns:settings`: the company's switch and theirs;
 * unreadable is off) — never promised when it will not run. 決めること is not where it goes: 届いた is the AI's turn.
 */
export function takeUpWords(aiRunsByItself: boolean): string {
  return aiRunsByItself
    ? 'やることに戻しました。AI の番です。'
    : 'やることに戻しました。AI が見るのは「自動で進める」がオンのときです。'
}

/** What the list says after 「返事が要る」 made one: who writes the reply now. */
export function needsReplyMadeWords(state: InboxNeedsReplyResult['state']): string {
  return state === 'preparing' ? '返事のお願いにしました。AI が下書きを用意します。' : '返事のお願いにしました。決めることから返事を書けます。'
}

/** Where a row opens: the inbox's own card (an approval, a 連絡) or the record's card in the middle. */
export type DecideOpen = { card: 'approval' | 'contact' | 'browserAccess' | 'question'; id: string } | { record: string }

/** What a clicked Mac notification about a record opens: what 決めること has for it now (its set, its meeting), else its own card. */
export function noticeOpenOf(state: DecideState, recordId: string): DecideOpen {
  const item = state.status === 'ready' ? state.answer.items.find(i => i.recordId === recordId) : undefined
  if (item) return decideOpenOf(item)
  if (recordId.startsWith('approval-')) return { card: 'approval', id: recordId }
  if (recordId.startsWith('interaction-')) return { card: 'contact', id: recordId }
  return { record: recordId }
}

/** The sets to press in an answer, each with the record it was prepared on and its items there. */
export function setsToPress(state: DecideState): SetToPress[] {
  const sets = new Map<string, SetToPress>()
  for (const i of state.status === 'ready' ? state.answer.items : []) {
    // One being corrected is nothing to press yet: it is news when the correction ends.
    if (!i.set || i.set.correcting) continue
    const set = sets.get(i.set.key) ?? { key: i.set.key, recordId: i.set.recordId, itemIds: [], ...(i.set.tellNow !== undefined ? { tellNow: i.set.tellNow } : {}) }
    set.itemIds.push(i.recordId)
    sets.set(i.set.key, set)
  }
  return [...sets.values()]
}

/** The Mac notification of a set made ready: never a name or an amount (the lock screen shows it). */
export const SET_READY_NOTICE = { title: '確かめて送るものができました', body: '押すと、内容を確かめられます' } as const

export function decideOpenOf(i: DecideRow): DecideOpen {
  if (i.accessRequestId) return { card: 'browserAccess', id: i.accessRequestId }
  // The member's own work: its page has the question at its top. One asked of them: they may not read the work at all.
  if (i.question) return i.question.side === 'waiting' ? { record: i.question.q.recordId } : { card: 'question', id: i.question.q.id }
  // A set's row: the record it was prepared on, where its one press is (never one item's own card).
  if (i.set) return { record: i.set.recordId }
  // Its meeting still asks which 〇〇 it is of: the meeting's own card, which holds the question, its thanks and the same 案.
  if (i.askMeetingId) return { record: i.askMeetingId }
  if (i.kind === 'approval') return { card: 'approval', id: i.recordId }
  if (i.kind === 'reply_needed' && i.contactId) return { card: 'contact', id: i.contactId }
  if (i.kind === 'unsorted' && i.recordType === 'interaction') return { card: 'contact', id: i.recordId }
  return { record: i.recordId }
}
