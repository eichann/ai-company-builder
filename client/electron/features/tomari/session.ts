// とまり's one conversation in the chat (とまり design 2026-11-30 §2-2, §4-2, §4-4, §5-1, piece T10; rules
// client/shared/tomari-session.ts). The one place that knows which chat conversation is とまり's: its id is made here,
// per account × company, and only ids made here for the signed-in member are とまり's (`isTomari`, handed to T5's
// narrowing by main.ts). The general chat never imports this file: main.ts hands it the parts it needs.
//
// - The screen reads and saves the conversation through `session` / `save` (the chat's history shape, kept in とまり's own
//   file, never in `chat-history/`): it cannot be closed or deleted, and its name is always とまり.
// - Each turn (`prepare`, then `inputMessages`): the member's compaction step (T14) goes to the agent with an
//   `onCompacted` that writes 「ここで覚え直しました」; the turn after a re-summary hands the open requests again, once; a turn
//   that does not resume (first, after 「忘れて」 / ［続ける］, a retired session) starts a new session with the brief only.
//   Everything a turn writes goes through the handle taken when it started (`forSignedIn`): a sign-in that changed
//   meanwhile writes nothing. Every turn with hand-offs not over yet starts with 「渡した仕事の今」 (`tomariHandedNowText`:
//   ids, the app's states, each handed consultation's title and what it asks, quoted as outside text).
// - 「忘れて」, 「全部忘れる」 and ［続ける］ retire the agent's sessions: none of them is resumed again. So does a turn the
//   provider's safety system refused (`safetyRefused`): the next turn starts afresh without the words said until then.
import { createHash } from 'crypto'
import type { UIMessage } from 'ai'
import type { AgentConnection } from '../../agents/connection'
import type { NarrowedTurnSettings } from '../chat/narrowed-turn'
import { agentInputMessages } from '../../agents/session'
import type { AgentId } from '../../../shared/agents/registry'
import type { TurnContextCompaction } from '../../../shared/agents/context-compaction'
import type { ChatSaveReceipt, ChatSession } from '../../../shared/chat-history'
import { TOMARI_LIMITS, type TomariMemoLine } from '../../../shared/tomari-file'
import {
  TOMARI_CONVERSATION_TITLE, TOMARI_HANDED_NOW_MAX, TOMARI_SAFETY_REFUSED, tomariBrief, tomariHandAgain, tomariHandedNowOf, tomariHandedNowText, tomariTurnPlan,
  type TomariHandedNow, type TomariTurnPlan,
} from '../../../shared/tomari-session'
import { tomariHandedQuestion, tomariSummaryGroupOf } from '../../../shared/tomari-handoff'
import { tomariHandedSession } from '../../../shared/tomari-asked'
import { relayMarkOf, steeredRelayMark } from '../../../shared/relay'
import { STEER_PART_TYPE } from '../../../shared/steer'
import type { TomariOpenResult, TomariScreenView } from '../../../shared/tomari-screen'
import type { TomariMemberStore, TomariStore } from './store'

type ChatModelRequest = Parameters<AgentConnection['createChatModel']>[0]

export interface TomariSessionDeps {
  store: TomariStore
  /** The signed-in member (services/session.ts); null = nobody. */
  userId: () => string | null
  /**
   * Who sees とまり (`gate.ts` `answer`: a member of the company with 「とまりを使う」 on; 'unknown' = the role could not be
   * read now, still not shown). Absent = nobody.
   */
  shown?: (companyId: string) => Promise<boolean | 'unknown'>
  /** Why the member's agent cannot run とまり now (T5's `tomariAgentRefusal`), or null. */
  agentRefusal?: () => string | null
  /** The member's 「とまりが覚え直すまでの長さ」 for a turn with this agent (T14's `forTurn`). Absent = the agent's default. */
  compaction?: (agent: AgentId) => Pick<TurnContextCompaction, 'length' | 'onSetting'>
  /** The screen should read とまり again (a re-summary was written). */
  changed?: (companyId: string) => void
  /** The conversation was saved through this handle (T12: its settle cards become 「頼んだこと」). */
  saved?: (handle: TomariMemberStore, messages: ChatSession['messages']) => void
  /** A consultation of this PC's history (a handed one's title and what it asks: 「渡した仕事の今」). Absent: none read. */
  consultation?: (companyId: string, sessionId: string) => Pick<ChatSession, 'title' | 'messages'> | null
  now?: () => number
}

/** A turn of とまり's, from `prepare` to the end of the reply. */
interface Turn {
  handle: TomariMemberStore
  companyId: string
  plan: TomariTurnPlan
  /** The member's message this turn answers (where 「ここで覚え直しました」 goes). */
  latestId: string | null
}

const ID_PREFIX = 'tomari-'

/** A conversation id of とまり's shape (whoever's): the narrowing treats it as とまり's, never as an ordinary one. */
export const isTomariShapedId = (conversationId: string) => conversationId.startsWith(ID_PREFIX)

const TOMARI_NOT_OPEN = 'とまりの会話を開き直してください。'

/** とまり's conversation id for one account × company: stable, and names neither. */
export function tomariConversationId(userId: string, companyId: string): string {
  return ID_PREFIX + createHash('sha256').update(`${userId}\u0000${companyId}`).digest('hex').slice(0, 32)
}

/** Words とまり relayed are in this history: a relayed message (`relayMarkOf`) or one pushed into a running turn (`data-steer`). */
function relayedFromTomari(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false
  return messages.some((m: { id?: unknown; role?: unknown; parts?: unknown } | null) => !!m && (relayMarkOf(m)?.from === 'tomari'
    || (Array.isArray(m.parts) && m.parts.some((p: { type?: unknown; data?: unknown } | null) => !!p && p.type === STEER_PART_TYPE && steeredRelayMark((p.data ?? {}) as { id?: unknown })?.from === 'tomari'))))
}

export function createTomariSession(deps: TomariSessionDeps) {
  const now = deps.now ?? (() => Date.now())

  /** 「渡した仕事の今」 (stage 1): the hand-offs not over yet, each consultation's title and question read now; null: none. */
  function handedNow(companyId: string, requests: Parameters<typeof tomariHandedNowOf>[0], group: string | null, forgottenUpTo: number | null): string | null {
    const open = tomariHandedNowOf(requests, group)
    const items: TomariHandedNow[] = open.slice(0, TOMARI_HANDED_NOW_MAX).map(r => {
      const sessionId = tomariHandedSession(r.handoff)
      let session: Pick<ChatSession, 'title' | 'messages'> | null = null
      // Handed at or before 「忘れて」 or a refused turn (`forgottenUpTo`): ids and states only, no words of its consultation
      // (they may be what the provider refused; the AI reads them with its tools when it needs them).
      const quiet = forgottenUpTo !== null && r.askedAt <= forgottenUpTo
      try { session = sessionId && !quiet ? deps.consultation?.(companyId, sessionId) ?? null : null } catch { session = null }
      return { requestId: r.id, groupId: r.messageId, state: r.state, title: session?.title ?? null, question: tomariHandedQuestion(session?.messages) }
    })
    return tomariHandedNowText(items, open.length)
  }
  /** The ids made in this app run, with whose and which company's they are. */
  const issued = new Map<string, { userId: string; companyId: string }>()
  const turns = new Map<string, Turn>()
  /** 「全部忘れる」: a save from a view older than this revision is of a conversation that is gone. */
  const forgottenAt = new Map<string, number>()

  /** The conversation's place, only for the member signed in now. */
  function placeOf(conversationId: string | null | undefined): { userId: string; companyId: string } | null {
    const at = conversationId ? issued.get(conversationId) : undefined
    return at && at.userId === deps.userId() ? at : null
  }

  function idFor(companyId: string): string | null {
    const userId = deps.userId()
    return userId ? tomariConversationId(userId, companyId) : null
  }

  /** The member's handle on とまり of this company, only once the screen opened it for them (`open`). */
  function opened(companyId: string): TomariMemberStore | null {
    return placeOf(idFor(companyId)) ? deps.store.forSignedIn(companyId) : null
  }

  function screenView(handle: TomariMemberStore): TomariScreenView | null {
    const view = handle.read()
    if (!view) return null
    return {
      memo: view.state.memo.lines.map(l => ({ id: l.id, text: l.text, recordIds: [...l.recordIds] })),
      compactions: view.conversation.compactions.map(c => ({ afterMessageId: c.afterMessageId, at: c.at })),
      health: view.health,
      readOnly: view.readOnly,
      revision: view.revision,
    }
  }

  return {
    /**
     * The consultations whose words the app put into this conversation outside a tool (chat-server.ts `wordsFrom`, the
     * private-read mark they carry): for とまり's own, every consultation it handed work to (「渡した仕事の今」 quotes their
     * titles and questions); for any other, the とまり of each company that handed it work or relayed words to it. Throws
     * when とまり's file cannot be read (the caller counts that as words from a consultation not known).
     */
    wordsFrom(companyId: string, conversationId: string, messages?: unknown): string[] {
      const at = placeOf(conversationId)
      if (at) {
        const view = deps.store.forSignedIn(at.companyId)?.read()
        if (!view) throw new Error('とまりの記録を読めません。')
        return [...new Set(view.state.requests.map(r => r.handoff?.sessionId).filter((id): id is string => !!id))]
      }
      const userId = deps.userId()
      if (!userId) return []
      // The conversation's own history says a relay came here (its message's id, or a steering record's, keeps the mark
      // whatever とまり's file still holds: its relays are capped, 「全部忘れる」 empties it).
      const relayed = relayedFromTomari(messages) ? [tomariConversationId(userId, companyId)] : []
      let writers: string[]
      try { writers = deps.store.writersInto(conversationId).map(c => tomariConversationId(userId, c)) } catch (e) {
        if (relayed.length === 0) throw e
        writers = []
      }
      return [...new Set([...relayed, ...writers])]
    },

    /** Whether the conversation is the signed-in member's とまり. */
    isTomari: (conversationId: string): boolean => placeOf(conversationId) !== null,

    /** The company of the signed-in member's とまり with this id (null: not theirs, or not opened in this run). */
    companyOf: (conversationId: string): string | null => placeOf(conversationId)?.companyId ?? null,

    /**
     * 「とまりを使う」 turned off: every id opened in this app run is closed, so a screen that still holds one can neither
     * run a turn (`prepare` refuses) nor read or save it; `open` gives it again once the gate shows とまり.
     */
    closeAll(): void { issued.clear() },

    /** とまり for the screen: its conversation id, or why it is not there. */
    async open(companyId: string): Promise<TomariOpenResult> {
      const userId = deps.userId()
      if (!userId || !deps.store.forSignedIn(companyId)) return { offered: false, reason: 'signed-out' }
      // The one gate: anyone else gets no id, so no turn of theirs is ever とまり's.
      const shown = deps.shown ? await deps.shown(companyId).catch(() => 'unknown' as const) : false
      // Not known now (the role read failed or timed out): still no id, and the screen asks again (`tomariOpenMayAskAgain`).
      if (shown === 'unknown') return { offered: false, reason: 'unknown' }
      if (shown !== true) return { offered: false, reason: 'not-shown' }
      if (deps.agentRefusal?.()) return { offered: false, reason: 'agent' }
      // The sign-in may have changed while the gate was asked.
      if (deps.userId() !== userId) return { offered: false, reason: 'signed-out' }
      const conversationId = tomariConversationId(userId, companyId)
      issued.set(conversationId, { userId, companyId })
      return { offered: true, conversationId }
    },

    /** The conversation in the chat's history shape (null: not this member's とまり, or the file could not be read). */
    session(companyId: string, conversationId: string): ChatSession | null {
      if (idFor(companyId) !== conversationId || !placeOf(conversationId)) return null
      const view = deps.store.forSignedIn(companyId)?.read()
      if (!view) return null
      const { messages, draft, agentSession, plainReplies } = view.conversation
      const first = messages[0]?.timestamp ?? new Date(0).toISOString()
      return {
        id: conversationId, companyId, title: TOMARI_CONVERSATION_TITLE, titleAutoGenerated: false,
        messages, draftInput: draft, createdAt: first, updatedAt: messages.at(-1)?.timestamp ?? first, revision: view.revision,
        // The chat resumes from `agentSession` (the older `claudeSessionId` is not needed).
        ...(agentSession ? { agentSession } : {}),
        // 「返事の形」: リッチ unless the member switched to ふつう here (a file from before kept no choice: リッチ).
        ...(plainReplies ? {} : { replyStyle: 'rich' as const }),
      }
    },

    /**
     * The screen's save: its words, draft and agent session (a retired one is stored as none). Refused: not this
     * member's とまり, or a view from before 「全部忘れる」 (that conversation is gone: 'deleted').
     */
    save(companyId: string, session: ChatSession): ChatSaveReceipt {
      if (!session || idFor(companyId) !== session.id || !placeOf(session.id)) throw new Error('とまりの会話ではありません。')
      const revision = typeof session.revision === 'number' && Number.isFinite(session.revision) ? session.revision : 0
      if (revision < (forgottenAt.get(session.id) ?? 0)) return { status: 'deleted' }
      const handle = deps.store.forSignedIn(companyId)
      const saved = handle?.saveConversation({ messages: session.messages, draft: session.draftInput ?? '', agentSession: session.agentSession ?? null, plainReplies: session.replyStyle !== 'rich' })
      if (!handle || !saved) throw new Error('とまりの会話を保存できませんでした。')
      try { deps.saved?.(handle, session.messages) } catch { /* the save stands; its 「頼んだこと」 come with the next one */ }
      return { status: 'saved', revision: handle.read()?.revision ?? 0 }
    },

    /** 「とまりが覚えていること」 and 「ここで覚え直しました」 for the screen (null: not this member's, or unreadable). */
    view(companyId: string): TomariScreenView | null {
      const handle = opened(companyId)
      return handle ? screenView(handle) : null
    },

    /**
     * One line of the memo fixed in place (null: refused, or the line is gone meanwhile). Judged by the line, not by the
     * file's revision: the conversation's autosave changes that all the time, and a fix of a line still there is safe.
     * The session goes on and is handed the fixed memo once, with the next turn.
     */
    setMemoLine(companyId: string, lineId: string, text: string): TomariScreenView | null {
      const handle = opened(companyId)
      const view = handle?.read()
      if (!handle || !view || typeof text !== 'string') return null
      const trimmed = text.trim()
      if (!trimmed || trimmed.length > TOMARI_LIMITS.memoLineChars) return null
      const lines = view.state.memo.lines
      if (!lines.some(l => l.id === lineId)) return null
      const next = lines.map(l => (l.id === lineId ? { ...l, text: trimmed } : l))
      if (!handle.setMemo(next, view.state.memo.madeUpTo, view.revision)) return null
      handle.handMemoNext()
      return screenView(handle)
    },

    /**
     * 「忘れて」 (design §4-2): the line leaves the memo, and the AI's head forgets too — the next turn is a new session
     * whatever the chat would resume, given only the memo and the open requests; what was said until now is never passed
     * again. The new session comes first: if only that is written, nothing forgotten can come back (the line stays).
     */
    forgetMemoLine(companyId: string, lineId: string): TomariScreenView | null {
      const handle = opened(companyId)
      const view = handle?.read()
      if (!handle || !view) return null
      const lines: TomariMemoLine[] = view.state.memo.lines.filter(l => l.id !== lineId)
      if (lines.length === view.state.memo.lines.length) return null
      if (!handle.startFresh({ forgetUpTo: now() })) return null
      const after = handle.read()
      if (!after || !handle.setMemo(lines, view.state.memo.madeUpTo, after.revision)) return null
      return screenView(handle)
    },

    /** 「全部忘れる」: the conversation, the memo and the requests go; the records on the server stay (design §4-2). */
    forgetAll(companyId: string, conversationId: string): TomariScreenView | null {
      const handle = opened(companyId)
      const before = handle?.read()
      if (!handle || !before || idFor(companyId) !== conversationId || !handle.forgetAll(before.revision)) return null
      const after = handle.read()
      // Any copy of the old conversation still on a screen is gone: its saves are refused.
      if (after) forgottenAt.set(conversationId, after.revision)
      return screenView(handle)
    },

    /** ［続ける］ after 止まりました (design §4-4): a new AI session with the memo, the requests and the words since. */
    continueFresh(companyId: string, conversationId: string): boolean {
      const handle = opened(companyId)
      return !!handle && idFor(companyId) === conversationId && handle.startFresh()
    },

    /**
     * A turn the provider's safety system refused (`AgentConnection.isSafetyRefusal`). The refused words stay in the agent's
     * session and in what was said, so resuming it — or a brief that hands them again — is refused every time. The next
     * turn (a new message, or ［続ける］) starts a new session whatever the chat would resume, given the memo and the open
     * requests, and nothing said until now is passed again (as 「忘れて」, `forgottenUpTo`); the screen keeps every word.
     * Undefined: not a turn of this member's とまり (the chat's general words).
     */
    safetyRefused(conversationId: string): string | undefined {
      const turn = turns.get(conversationId)
      if (!turn || !placeOf(conversationId)) return undefined
      const resumed = turn.plan.kind === 'fresh' ? null : turn.plan.resumeId
      return turn.handle.startFresh({ forgetUpTo: now(), alsoRetire: resumed }) ? TOMARI_SAFETY_REFUSED : undefined
    },

    /**
     * A とまり turn's model request (the narrowing's `prepare`, T5): the compaction step and its 「ここで覚え直しました」, and
     * no resume of a retired session, nor of any session once a new one is due (the one it would have resumed is retired
     * then too: the chat may hold a session とまり's file never saw). Any other conversation's request comes back as it was.
     */
    prepare(request: ChatModelRequest, agent: AgentId): NarrowedTurnSettings {
      const conversationId = request.appSessionId
      const at = placeOf(conversationId)
      // A とまり id not opened for the member signed in now (another account signed in, an old tab): never run.
      if (!conversationId || !at) throw new Error(TOMARI_NOT_OPEN)
      const handle = deps.store.forSignedIn(at.companyId)
      const view = handle?.read()
      // とまり without its file would answer without its memory: the turn is refused rather than run blind.
      if (!handle || !view || view.readOnly) throw new Error('とまりの覚えていることを読めないため、いまは話せません。')
      const plan = tomariTurnPlan(request.resumeId, view.conversation)
      if (plan.kind === 'fresh' && request.resumeId && !view.conversation.retiredSessions.includes(request.resumeId)) {
        if (!handle.startFresh({ alsoRetire: request.resumeId })) throw new Error('とまりの覚えていることを読めないため、いまは話せません。')
      }
      const turn: Turn = { handle, companyId: at.companyId, plan, latestId: null }
      turns.set(conversationId, turn)
      const setting = deps.compaction?.(agent)
      const contextCompaction: TurnContextCompaction | undefined = setting && {
        ...setting,
        onCompacted: () => {
          if (turn.handle.addCompaction(turn.latestId)) deps.changed?.(turn.companyId)
        },
      }
      return { resumeId: plan.resumeId, ...(contextCompaction ? { contextCompaction } : {}) }
    },

    /**
     * What the agent reads of the visible conversation this turn (the narrowing's `inputMessages`): the member's latest
     * words, after the brief (a new session) or what is owed once (the open requests after a re-summary, the memo after
     * it was fixed). Marked handed only here, where the words are really made for the agent. Undefined: not とまり's.
     */
    inputMessages(conversationId: string | undefined, messages: UIMessage[]): UIMessage[] | undefined {
      const turn = conversationId ? turns.get(conversationId) : undefined
      if (!turn || !placeOf(conversationId)) return undefined
      const latest = agentInputMessages(messages, 'latest-only')
      const last = latest[0]
      turn.latestId = last?.id ?? null
      if (!last) return latest
      const view = turn.handle.read()
      if (!view) throw new Error('とまりの覚えていることを読めないため、いまは話せません。')
      // ［まとめを聞く］'s turn (its message names the group): every hand-off of that group is told, to be summed up.
      const handed = handedNow(turn.companyId, view.state.requests, tomariSummaryGroupOf(last.id), view.conversation.forgottenUpTo)
      const { plan } = turn
      if (plan.kind === 'none') return handed ? [{ ...last, parts: [{ type: 'text', text: handed }, ...last.parts] }] : latest
      const text = plan.kind === 'fresh'
        ? tomariBrief({ memo: view.state.memo, requests: view.state.requests, messages: view.messages, forgottenUpTo: view.conversation.forgottenUpTo, latestId: last.id })
        : tomariHandAgain({ requests: plan.requests ? view.state.requests : null, memo: plan.memo ? view.state.memo : null })
      // The brief holds the requests and the memo too: after it, nothing is owed (exactly once, design §4-4).
      if (!turn.handle.turnHanded()) throw new Error('とまりの覚えていることを読めないため、いまは話せません。')
      return [{ ...last, parts: [{ type: 'text', text }, ...(handed ? [{ type: 'text' as const, text: handed }] : []), ...last.parts] }]
    },
  }
}

export type TomariSession = ReturnType<typeof createTomariSession>
