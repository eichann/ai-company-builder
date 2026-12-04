// とまり's conversation and memory in the main process (features/tomari/conversation-ipc.ts, piece T10): small ports,
// each function taking its port last (default window.electronAPI). Kept in とまり's own file on this PC, never in the
// chat history; records are by id, and their titles are read again with the member's permission when shown.
import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { ChatSaveReceipt, ChatSession } from '../../../shared/chat-history'
import type { TomariOpenResult, TomariScreenView } from '../../../shared/tomari-screen'
import { topicRecordTitle, type ConsultationTopic } from '../../../shared/consultation-topics'
import type { TomariCallKey } from '../../../shared/tomari-settings'
import { tomariFinishPressText, type TomariAnswerResult, type TomariFinishPressResult, type TomariSummaryAsk, type TomariAskedView, type TomariLiveStatus } from '../../../shared/tomari-asked'
import { tomariMadeOpenText, type TomariMadeOpenResult, type TomariMadeShown } from '../../../shared/tomari-made'
import type { TomariHandedCards } from '../../../shared/tomari-handed-cards'
import type { TomariReviewResult, TomariReviewTarget } from '../../../shared/tomari-review'

export type TomariReads = ElectronPort<'openTomari' | 'getTomariSession' | 'getTomariView' | 'onTomariChanged' | 'getConsultationTopics'>
export type TomariWrites = ElectronPort<'saveTomariSession' | 'flushTomariSession' | 'setTomariMemoLine' | 'forgetTomariMemoLine' | 'forgetAllTomari' | 'continueTomari'>

/** とまり's conversation id for this member in this company, or not offered (main's one gate: a member of the company with 「とまりを使う」 on). */
export async function openTomari(companyId: string, reads: TomariReads = window.electronAPI): Promise<TomariOpenResult> {
  try { return (await reads.openTomari(companyId)) ?? { offered: false, reason: 'no-answer' } } catch { return { offered: false, reason: 'unreachable' } }
}

export const getTomariSession = (companyId: string, conversationId: string, reads: TomariReads = window.electronAPI): Promise<ChatSession | null> =>
  reads.getTomariSession(companyId, conversationId)

export const saveTomariSession = (companyId: string, session: ChatSession, writes: TomariWrites = window.electronAPI): Promise<ChatSaveReceipt> =>
  writes.saveTomariSession(companyId, session)

/** The synchronous save on unload (as the chat history's flush). */
export const flushTomariSession = (companyId: string, session: ChatSession, writes: TomariWrites = window.electronAPI): ChatSaveReceipt =>
  writes.flushTomariSession(companyId, session)

export async function getTomariView(companyId: string, reads: TomariReads = window.electronAPI): Promise<TomariScreenView | null> {
  try { return (await reads.getTomariView(companyId)) ?? null } catch { return null }
}

/** とまり's conversation is shown and in view in this company (null: not): main holds its Mac notification meanwhile (T15). */
export type TomariScreenPort = ElectronPort<'setTomariOnScreen'>

export function reportTomariOnScreen(companyId: string | null, port: TomariScreenPort = window.electronAPI): void {
  try { void port.setTomariOnScreen(companyId).catch(() => {}) } catch { /* a notification may come; nothing else changes */ }
}

/** `listener` hears when this company's とまり changed outside the screen. Unsubscribing stops it. */
export function subscribeTomari(companyId: string, listener: () => void, reads: Pick<TomariReads, 'onTomariChanged'> = window.electronAPI): () => void {
  let active = true
  const stop = reads.onTomariChanged(change => { if (active && change.companyId === companyId) listener() })
  return () => { active = false; stop?.() }
}

/** The memo's records as the member may read them now (null: not readable any more; never a title kept by とまり). */
export async function readMemoRecords(companyId: string, recordIds: string[], reads: TomariReads = window.electronAPI): Promise<Record<string, ConsultationTopic | null> | null> {
  if (!recordIds.length) return {}
  try {
    const answer = await reads.getConsultationTopics(companyId, recordIds)
    return answer?.success ? answer.topics : null
  } catch { return null }
}

const refused = async <T>(run: () => Promise<T | null>): Promise<T | null> => { try { return await run() } catch { return null } }

export const setTomariMemoLine = (companyId: string, lineId: string, text: string, writes: TomariWrites = window.electronAPI) =>
  refused(() => writes.setTomariMemoLine(companyId, lineId, text))

export const forgetTomariMemoLine = (companyId: string, lineId: string, writes: TomariWrites = window.electronAPI) =>
  refused(() => writes.forgetTomariMemoLine(companyId, lineId))

export const forgetAllTomari = (companyId: string, conversationId: string, writes: TomariWrites = window.electronAPI) =>
  refused(() => writes.forgetAllTomari(companyId, conversationId))

/** Reading the member's key that calls とまり (T14 keeps it in main per account). */
export type TomariKeyReads = ElectronPort<'getTomariSettings'>

/** The member's chosen call key; null = none chosen (the platform's default) or not readable now. */
export async function readTomariCallKey(reads: TomariKeyReads = window.electronAPI): Promise<TomariCallKey | null> {
  try { return (await reads.getTomariSettings())?.settings.callKey ?? null } catch { return null }
}

export async function continueTomari(companyId: string, conversationId: string, writes: TomariWrites = window.electronAPI): Promise<boolean> {
  try { return await writes.continueTomari(companyId, conversationId) } catch { return false }
}

// 「頼んだこと」 above the inbox (piece T12, features/tomari/asked-ipc.ts): main window only, where とまり is shown.
export type TomariAskedReads = ElectronPort<'getTomariAsked' | 'onTomariChanged' | 'getConsultationTopics' | 'getHandedConsultations' | 'getTomariHandedCards' | 'onChatHistoryChanged' | 'getTomariMade'>
export type TomariAskedWrites = ElectronPort<'markOwnWords' | 'answerTomariAsked' | 'askTomariSummary' | 'pressTomariFinish' | 'openTomariMade' | 'tomariCardAnswered' | 'tomariClearAsked' | 'observeTomariHandoff'>

/** The member's 「頼んだこと」 in this company (null: とまり not shown, or not readable now). */
export async function getTomariAsked(companyId: string, reads: TomariAskedReads = window.electronAPI): Promise<TomariAskedView | null> {
  try { return (await reads.getTomariAsked(companyId)) ?? null } catch { return null }
}

/** ⑥ The consultations とまり started for the member (ids only, T7's hand-off record; none while とまり is not shown). */
export async function getHandedConsultations(companyId: string, reads: TomariAskedReads = window.electronAPI): Promise<string[]> {
  try { return (await reads.getHandedConsultations(companyId)) ?? [] } catch { return [] }
}

/**
 * Each linked record's own title as the member may read it now (null: cannot read it now); null when nothing could be
 * asked (offline). Never a title kept by とまり.
 */
export async function readAskedRecordTitles(companyId: string, recordIds: readonly string[], reads: TomariAskedReads = window.electronAPI): Promise<Record<string, string | null> | null> {
  if (!recordIds.length) return {}
  try {
    const answer = await reads.getConsultationTopics(companyId, [...recordIds])
    if (!answer?.success) return null
    const out: Record<string, string | null> = {}
    for (const id of recordIds) {
      if (!(id in answer.topics)) continue
      out[id] = topicRecordTitle(answer.topics[id])
    }
    return out
  } catch { return null }
}

/**
 * ① ［伝える］ on a 「あなたの番です」 row: a mark for exactly these words at this real press, in とまり's conversation
 * (`chat:markOwnWords`), then main hands them to the consultation's next turn. Without a mark nothing is sent.
 */
export async function answerTomariAsked(companyId: string, conversationId: string, requestId: string, words: string, writes: TomariAskedWrites = window.electronAPI): Promise<TomariAnswerResult> {
  try {
    const mark = (await writes.markOwnWords(companyId, conversationId, words)).mark
    if (!mark) return { ok: false, reason: 'not-pressed' }
    return await writes.answerTomariAsked(companyId, requestId, words, mark)
  } catch { return { ok: false, reason: 'failed' } }
}

/**
 * ［まとめを聞く］ (stage 1b): a mark for exactly the app's words at this real press, in とまり's conversation, then main
 * says whether the group may be summed up now and gives the message to send (the app's words, its id naming the group).
 */
export async function askTomariSummary(companyId: string, conversationId: string, groupId: string, text: string, writes: TomariAskedWrites = window.electronAPI): Promise<TomariSummaryAsk> {
  try {
    const mark = (await writes.markOwnWords(companyId, conversationId, text)).mark
    if (!mark) return { ok: false, reason: 'not-pressed' }
    return await writes.askTomariSummary(companyId, groupId, mark)
  } catch { return { ok: false, reason: 'not-pressed' } }
}

/** A consultation of this company saved or was deleted (its history): the session's id, for the cards handed consultations show. */
export function subscribeConsultationSaves(companyId: string, listener: (sessionId: string) => void, reads: Pick<TomariAskedReads, 'onChatHistoryChanged'> = window.electronAPI): () => void {
  let active = true
  const stop = reads.onChatHistoryChanged(change => {
    const id = change.sessionId ?? change.deletedSessionId
    if (active && change.companyId === companyId && id) listener(id)
  })
  return () => { active = false; stop?.() }
}

/** The cards handed consultations show now (stage 2c); {} when none or not readable. */
export async function getTomariHandedCards(companyId: string, reads: TomariAskedReads = window.electronAPI): Promise<Record<string, TomariHandedCards>> {
  try { return (await reads.getTomariHandedCards(companyId)) ?? {} } catch { return {} }
}

/** What handed consultations made, as main may show it now (stage 2b); {} when nothing or not readable. */
export async function getTomariMade(companyId: string, root: string, reads: TomariAskedReads = window.electronAPI): Promise<Record<string, TomariMadeShown>> {
  try { return (await reads.getTomariMade(companyId, root)) ?? {} } catch { return {} }
}

/** ［開く］ on one made item: marked as the member's real press, then main reads the record again and opens it. */
export async function openTomariMade(companyId: string, conversationId: string, root: string, requestId: string, itemId: string, writes: TomariAskedWrites = window.electronAPI): Promise<TomariMadeOpenResult> {
  try {
    const mark = (await writes.markOwnWords(companyId, conversationId, tomariMadeOpenText(requestId, itemId))).mark
    if (!mark) return { ok: false, reason: 'not-shown' }
    return await writes.openTomariMade(companyId, root, requestId, itemId, mark)
  } catch { return { ok: false, reason: 'failed' } }
}

/**
 * A press on a group's finishing (stage 2a): marked as the member's real press for the app's own text, then main does it
 * with the finished members the screen showed (`seen`).
 */
export async function pressTomariFinish(companyId: string, conversationId: string, groupId: string, action: 'start' | 'cancel', seen: string[], writes: TomariAskedWrites = window.electronAPI): Promise<TomariFinishPressResult> {
  try {
    const mark = (await writes.markOwnWords(companyId, conversationId, tomariFinishPressText(groupId, action))).mark
    if (!mark) return { ok: false, reason: 'not-pressed' }
    return await writes.pressTomariFinish(companyId, groupId, action, seen, mark)
  } catch { return { ok: false, reason: 'not-pressed' } }
}

/** Today's status (state and kind, no words) of a handed consultation open in a tab とまり did not start (main translates it). */
export async function observeTomariHandoff(companyId: string, sessionId: string, status: { state: TomariLiveStatus['state']; kind?: TomariLiveStatus['kind'] }, writes: TomariAskedWrites = window.electronAPI): Promise<void> {
  try { await writes.observeTomariHandoff(companyId, sessionId, status) } catch { /* the next change tells it again */ }
}

// ③ The choice after ［レビュー完了］ (piece T13, features/tomari/review-ipc.ts): main window only, where とまり is shown.
export type TomariReviewPort = ElectronPort<'getTomariReviewTarget' | 'markOwnWords' | 'handTomariReview'>

/** Where 「AI に直してもらう」 would go; null: とまり not shown (no choice: the review ends as it always did) or unknown. */
export async function getTomariReviewTarget(companyId: string, document: string, port: TomariReviewPort = window.electronAPI): Promise<TomariReviewTarget | null> {
  try { return (await port.getTomariReviewTarget(companyId, document)) ?? null } catch { return null }
}

/**
 * 「AI に直してもらう」: a mark for exactly these words at this real press, in とまり's conversation (`chat:markOwnWords`),
 * then main hands them on. Without a mark nothing is sent.
 */
export async function handTomariReview(companyId: string, conversationId: string, document: string, words: string, port: TomariReviewPort = window.electronAPI): Promise<TomariReviewResult> {
  try {
    const mark = (await port.markOwnWords(companyId, conversationId, words)).mark
    if (!mark) return { ok: false, reason: 'not-pressed' }
    return await port.handTomariReview(companyId, document, words, mark)
  } catch { return { ok: false, reason: 'failed' } }
}

/** A settle card in とまり's conversation was pressed or declined (bookkeeping: its 「まだ押していないカード」). */
export async function tomariCardAnswered(companyId: string, cardId: string, writes: TomariAskedWrites = window.electronAPI): Promise<void> {
  try { await writes.tomariCardAnswered(companyId, cardId) } catch { /* the count catches up with the next answer */ }
}

/** A 済みました 「頼んだこと」 put away (［確認した］, or opened): false when main did not take it (the row then stays). */
export async function clearTomariAsked(companyId: string, requestId: string, writes: TomariAskedWrites = window.electronAPI): Promise<boolean> {
  try { return await writes.tomariClearAsked(companyId, requestId) } catch { return false }
}
