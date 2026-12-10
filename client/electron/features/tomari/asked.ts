// 「頼んだこと」 above the inbox (とまり design 2026-11-30 §2-3, §3-3, §4-5, piece T12; rules client/shared/tomari-asked.ts):
// what main hands the screen from とまり's file, the settle card's count, and 「閉じた時刻」 for 「昨日から」 (④).
//
// - Read only where T10's gate shows とまり, for the member signed in now; records by id only (titles are read again by
//   the screen with the member's permission). The handed consultation's title is the member's own, this PC's.
// - States are never decided here: every write goes through the store's `putRequest` (facts only; T1's `tomariRefreshed`).
// - A card in とまり's conversation that waits for the member's answer (a kind marked `awaitsAnswer`, app-card.ts;
//   today 「まとめて片づける案」, T9) is one 「頼んだこと」 with one card not pressed yet (`unpressedCards`, a fact of T1's
//   state). It is put when the conversation is saved with the card in it, and the member's answer on the card (pressed
//   or declined) takes the count back to 0. The card itself decides nothing here: what its press does stays its own.
// - When the app closes, the companies whose 「頼んだこと」 were shown in this run note the time (④'s 「閉じてから」).
import type { TomariMessage } from '../../../shared/tomari-file'
import { TOMARI_ID_RE } from '../../../shared/tomari-file'
import { awaitingCardName, storedCardsAwaitingAnswer } from '../../../shared/app-card-kinds'
import { tomariAskedItems, tomariFinishPressText, type TomariAskedView, type TomariFinishPressResult, type TomariFinishView, type TomariSummaryAsk } from '../../../shared/tomari-asked'
import { tomariFinishReady, tomariSummariesOffered, tomariSummaryMessageId, tomariSummaryText } from '../../../shared/tomari-handoff'
import { tomariFinishOpen, type TomariState } from '../../../shared/tomari-file'
import type { TomariFinishPress } from './handoff'
import type { OwnWords } from '../../../shared/own-words'
import { tomariMemberAskedToRemember, tomariMemoDueForDay, type TomariMemoReason } from '../../../shared/tomari-memo'
import type { TomariMemberStore, TomariStore } from './store'

export interface TomariAskedDeps {
  store: Pick<TomariStore, 'forSignedIn'>
  /** T10's gate (a member of the company with 「とまりを使う」 on). */
  shown: (companyId: string) => Promise<boolean>
  /** とまり's conversation id for the member signed in now (T10's `tomariConversationId`), or null. */
  conversationIdOf: (companyId: string) => string | null
  /** A consultation's title on this PC (null: not there any more). */
  consultationTitle: (companyId: string, sessionId: string) => string | null
  /**
   * The groups' 「全部終わった」 lines due now (handoff.ts `groupsDue`): asked at each read, so a line the app could not put
   * in before it stopped goes in when とまり is read again (once: its id is fixed).
   */
  groupsDue?: (handle: TomariMemberStore) => void
  /** A press on a group's finishing (handoff.ts `pressFinish`, stage 2a). Absent: refused. */
  pressFinish?: (handle: TomariMemberStore, groupId: string, action: 'start' | 'cancel', seen: readonly string[]) => TomariFinishPress
  /** 「とまりのメモ」 at its fixed times (memo.ts): the first look of a new day, the member's 「覚えておいて」. */
  makeMemo?: (handle: TomariMemberStore, reason: TomariMemoReason) => void
  now?: () => number
}

/** The 「頼んだこと」 of one card waiting for an answer in とまり's conversation (stored ids: `card-<card id>`). */
export const cardRequestId = (cardId: string): string | null => {
  const id = `card-${cardId}`
  return TOMARI_ID_RE.test(id) ? id : null
}

/** The card a 「頼んだこと」 stands for (`card-<card id>`), or null. */
const cardIdOf = (requestId: string): string | null => (requestId.startsWith('card-') ? requestId.slice('card-'.length) : null)

/** The cards waiting for an answer in a conversation's saved messages, of any kind: their ids, with the message each came with. */
function cardsAwaitingAnswerOf(messages: readonly TomariMessage[], companyId: string): Array<{ cardId: string; messageId: string }> {
  const out: Array<{ cardId: string; messageId: string }> = []
  for (const m of messages) {
    if (m.role !== 'assistant') continue
    for (const card of storedCardsAwaitingAnswer(m)) {
      if (card.companyId === companyId) out.push({ cardId: card.id, messageId: m.id })
    }
  }
  return out
}

/** Groups whose finishing was asked for and not cancelled (no ［まとめを聞く］ for them). */
const finishingGroups = (state: TomariState) => new Set(state.groups.filter(g => g.finish.status !== 'cancelled').map(g => g.id))

/** The finishings not decided yet, for the screen (the member's own words; members by id). */
function finishViews(state: TomariState): Record<string, TomariFinishView> {
  const out: Record<string, TomariFinishView> = {}
  for (const g of state.groups) {
    const f = g.finish
    if (!tomariFinishOpen(f.status) || f.status === 'handed' || f.status === 'cancelled') continue
    const members = f.members.length > 0 ? f.members : state.requests.filter(r => r.messageId === g.id && r.handoff && !r.id.startsWith('fin-')).map(r => r.id)
    out[g.id] = { status: f.status, words: f.words, count: members.length, finished: tomariFinishReady(members, state.requests).finished }
  }
  return out
}

export function createTomariAsked(deps: TomariAskedDeps) {
  const now = deps.now ?? (() => Date.now())
  /** Account × company whose 「頼んだこと」 were read in this run (their 「閉じた時刻」 is noted when the app closes). */
  const shownIn = new Map<string, { userId: string; companyId: string }>()
  /** Cards the member answered in this run, by account × company × card (a save may come after the answer). */
  const answered = new Set<string>()
  const cardKey = (handle: Pick<TomariMemberStore, 'userId' | 'companyId'>, cardId: string) => `${handle.userId}\u0000${handle.companyId}\u0000${cardId}`
  /** The day a 「new day」 memo was asked for, per account × company (once a day, whatever its outcome: no retry loop). */
  const dayAsked = new Map<string, string>()
  /** The member's messages whose 「覚えておいて」 asked for a memo already (once each). */
  const rememberAsked = new Set<string>()
  const dayOf = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` }

  return {
    /** The member's 「頼んだこと」 (null: とまり not shown, nobody signed in, or its file did not read). */
    async view(companyId: string): Promise<TomariAskedView | null> {
      if (!(await deps.shown(companyId).catch(() => false))) return null
      const conversationId = deps.conversationIdOf(companyId)
      const handle = deps.store.forSignedIn(companyId)
      if (handle && conversationId) { try { deps.groupsDue?.(handle) } catch { /* the line comes at the next look */ } }
      const view = handle?.read()
      if (!handle || !view || !conversationId) return null
      const key = `${handle.userId}\u0000${companyId}`
      shownIn.set(key, { userId: handle.userId, companyId })
      // The first look of a new day (once a day): the memo is made again from what was said since it.
      const today = dayOf(now())
      if (deps.makeMemo && !view.readOnly && dayAsked.get(key) !== today && tomariMemoDueForDay(view.state.memo.madeAt, now())) {
        dayAsked.set(key, today)
        deps.makeMemo(handle, 'newDay')
      }
      // A card's kind is named from the reply that brought it (the app's fixed words; the card's contents are never read out).
      const byId = new Map(view.messages.map(m => [m.id, m]))
      const cardName = ({ id, messageId }: { id: string; messageId: string | null }) => {
        const cardId = cardIdOf(id)
        const message = messageId ? byId.get(messageId) : undefined
        return cardId && message?.role === 'assistant' ? awaitingCardName(message, cardId) : null
      }
      return {
        conversationId,
        items: tomariAskedItems(view.state, sessionId => deps.consultationTitle(companyId, sessionId), cardName),
        lastClosedAt: view.state.lastClosedAt,
        summaries: tomariSummariesOffered(view.state.requests, new Set(view.messages.map(m => m.id)), finishingGroups(view.state)),
        finishes: finishViews(view.state),
      }
    },

    /**
     * A press on a group's finishing line (stage 2a): ［仕上げる］／［ある分で仕上げる］ with the finished members the screen
     * showed, or ［やめる］ — only with the member's real press (`redeem`, the press's mark for exactly these words in
     * とまり's conversation; used up whatever happens). What it does is the queue's (`pressFinish`).
     */
    async pressFinish(companyId: string, groupId: string, action: 'start' | 'cancel', seen: readonly string[], redeem: (conversationId: string, text: string) => OwnWords | null): Promise<TomariFinishPressResult> {
      if (!(await deps.shown(companyId).catch(() => false))) return { ok: false, reason: 'not-shown' }
      const conversationId = deps.conversationIdOf(companyId)
      const handle = deps.store.forSignedIn(companyId)
      if (!handle || !conversationId || !deps.pressFinish) return { ok: false, reason: 'not-shown' }
      if (!redeem(conversationId, tomariFinishPressText(groupId, action))) return { ok: false, reason: 'not-pressed' }
      return deps.pressFinish(handle, groupId, action, seen)
    },

    /**
     * ［まとめを聞く］ (stage 1b, D-O6): offered for the group now (its 「全部終わった」 line in, one finished, its message not
     * in the conversation yet), and the member's real press (`redeem`: the press's mark for exactly the app's words, in とまり's
     * conversation; used up whatever happens). The answer is the message the screen sends as とまり's next turn: the app's
     * words (`appSent`, never the member's own), with the id that makes that turn read only.
     */
    async askSummary(companyId: string, groupId: string, redeem: (conversationId: string, text: string) => OwnWords | null): Promise<TomariSummaryAsk> {
      if (!(await deps.shown(companyId).catch(() => false))) return { ok: false, reason: 'not-shown' }
      const conversationId = deps.conversationIdOf(companyId)
      const handle = deps.store.forSignedIn(companyId)
      const view = handle?.read()
      if (!handle || !view || !conversationId) return { ok: false, reason: 'not-shown' }
      const count = tomariSummariesOffered(view.state.requests, new Set(view.messages.map(m => m.id)))[groupId]
      const messageId = tomariSummaryMessageId(groupId)
      if (!count || !messageId) return { ok: false, reason: 'not-offered' }
      const text = tomariSummaryText(count, groupId)
      if (!redeem(conversationId, text)) return { ok: false, reason: 'not-pressed' }
      // Once: its message, sent with this id, ends the offer (the chat refuses a second message of that id).
      return { ok: true, messageId, text }
    },

    /**
     * とまり's conversation was saved (T10's save, through the handle taken for it): each card waiting for an answer in it that is not a
     * 「頼んだこと」 yet becomes one with one card to press. Only adds: an answered card is never asked again.
     */
    conversationSaved(handle: TomariMemberStore, messages: readonly TomariMessage[]): void {
      const view = handle.read()
      if (!view || view.readOnly) return
      // 「覚えておいて」 in the member's own latest message (never a line the app wrote): a memo, once for that message.
      const latest = [...messages].reverse().find(m => m.role === 'user' && !(m.appLine || m.appSent || m.appInstruction))
      const remember = latest ? `${handle.userId}\u0000${handle.companyId}\u0000${latest.id}` : null
      if (latest && remember && deps.makeMemo && !rememberAsked.has(remember) && tomariMemberAskedToRemember(latest.content)) {
        rememberAsked.add(remember)
        deps.makeMemo(handle, 'asked')
      }
      for (const { cardId, messageId } of cardsAwaitingAnswerOf(messages, handle.companyId)) {
        const id = cardRequestId(cardId)
        if (!id || view.state.requests.some(r => r.id === id)) continue
        // Answered before this save wrote it (the conversation saves every few seconds): nothing left to press.
        const unpressedCards = answered.has(cardKey(handle, cardId)) ? 0 : 1
        handle.putRequest({ id, askedAt: now(), messageId: TOMARI_ID_RE.test(messageId) ? messageId : null, handoff: null, records: [], unpressedCards })
      }
    },

    /**
     * The member answered a card (pressed or declined): its 「まだ押していないカード」 is 0 — now, or when the save that
     * brings the card comes. False: とまり not shown, or not a card of theirs (yet).
     */
    async cardAnswered(companyId: string, cardId: string): Promise<boolean> {
      if (!(await deps.shown(companyId).catch(() => false))) return false
      const handle = deps.store.forSignedIn(companyId)
      const id = cardRequestId(cardId)
      if (!handle || !id) return false
      answered.add(cardKey(handle, cardId))
      const entry = handle.read()?.state.requests.find(r => r.id === id)
      if (!entry) return false
      if (entry.unpressedCards === 0) return true
      return handle.putRequest({
        id: entry.id, askedAt: entry.askedAt, messageId: entry.messageId, handoff: entry.handoff,
        records: entry.recordIds.map((rid, i) => ({ id: rid, status: entry.recordStates[i] })), unpressedCards: 0,
      })
    },

    /** The member put a row away (［確認した］, opening a 済みました, ［片づける］). False: とまり not shown, or its state may not be. */
    async clear(companyId: string, requestId: string): Promise<boolean> {
      if (typeof requestId !== 'string' || !(await deps.shown(companyId).catch(() => false))) return false
      const handle = deps.store.forSignedIn(companyId)
      return handle?.putAway(requestId) ?? false
    },

    /** The app is closing: 「閉じた時刻」 for each company shown in this run (the member signed in now). */
    closing(): void {
      for (const { userId, companyId } of shownIn.values()) {
        const handle = deps.store.forSignedIn(companyId)
        // Only the account signed in now, for what it was shown (another account's time is not this one's).
        if (handle?.userId === userId) handle.setLastClosed()
      }
    },
  }
}

export type TomariAsked = ReturnType<typeof createTomariAsked>
