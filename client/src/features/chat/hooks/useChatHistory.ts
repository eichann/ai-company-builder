import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react'
import type { UIMessage } from 'ai'
import type { ChatSaveReceipt, ChatSession, ChatSessionSummary } from '../../../../shared/chat-history'
import { linksOf, summaryLinks } from '../../../../shared/consultation-links'
import { linkedRecordIds } from '../conversationRows'
import { NEW_CONSULTATION_REPLY_STYLE, replyStyleOf, type ReplyStyle } from '../../../../shared/reply-style'
import type { ChatServerClient } from '../chatServerClient'
import { AUTOSAVE_INTERVAL_MS, greetingMessages, messageText, sameSaveInputs, saveFingerprint, sessionMessageFor, sessionMessageToUIMessage } from '../chatSessionMessages'
import type { ChatInputApi } from './useChatDraft'
import type { Conversation } from './useConversation'
import { flushChatSession, getChatSession, onChatHistoryChanged, saveChatSession } from '../api'
import { chatSummaries } from '../chatSummariesStore'
import { useInterval } from '../../../shared/hooks/useInterval'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'

const NO_LINKS: readonly string[] = []

/** The records a conversation links besides its main topic: from the stored copy (made right as the store reads it) or a summary. */
function otherLinksOf(conversation: ChatSession | ChatSessionSummary): readonly string[] {
  const links = 'messages' in conversation ? summaryLinks(linksOf(conversation)) : conversation.links
  const ids = linkedRecordIds({ topicRecordId: conversation.topicRecordId, links }).filter(id => id !== conversation.topicRecordId)
  return ids.length ? ids : NO_LINKS
}

/**
 * Where a conversation is kept when it is not in the chat history (a pinned conversation, kept by its own feature):
 * read, saved and flushed (on unload) in the history's shape. It is never replaced by a new chat in its tab, and its
 * title is its own (no summaries are read for it).
 */
export interface KeptConversationStore {
  get(companyId: string, conversationId: string): Promise<ChatSession | null>
  save(companyId: string, session: ChatSession): Promise<ChatSaveReceipt>
  flush(companyId: string, session: ChatSession): ChatSaveReceipt
}

export interface ChatHistoryOptions {
  conversation: Conversation
  /** A conversation kept elsewhere (`KeptConversationStore`); absent = the chat history. */
  store?: KeptConversationStore
  /** The conversation this tab was opened with (null: a new chat). */
  initialSessionId: string | null | undefined
  /** A new conversation's topic from the start (「AIに相談する」 while a record is open in the middle); the member may take it off. */
  initialTopicRecordId?: string
  companyId: string | undefined
  /** The greeting of a new conversation, and the title of one without a user message yet. */
  greeting: string
  newChatTitle: string
  isShown: boolean
  messages: UIMessage[]
  setMessages: (messages: UIMessage[]) => void
  status: string
  stop: () => void
  chatServer: ChatServerClient
  draftRef: MutableRefObject<string>
  inputApiRef: MutableRefObject<ChatInputApi | null>
  messageImages: Map<string, string[]>
  messageReferenceFiles: Map<string, string[]>
  setMessageImages: (images: Map<string, string[]>) => void
  setMessageReferenceFiles: (files: Map<string, string[]>) => void
  onTitleChange?: (title: string) => void
  onSessionIdChange?: (sessionId: string | null) => void
  /** 「返事の形」 the transport reads per request: restored with the conversation, stored with it. */
  replyStyleRef: MutableRefObject<ReplyStyle>
}

/**
 * The tab's conversation in the history store (shared/chat-history.ts):
 * restored once on mount, saved on every finished turn, every
 * AUTOSAVE_INTERVAL_MS while anything changed, synchronously when the tab is
 * left, the window unloads or the tab closes; and replaced by a fresh one in
 * startNewChat.
 *
 * Save bookkeeping (revision, writer, write sequence, fingerprints) lives in
 * refs: it changes on every save, and saves run from timers and unload
 * handlers that must see the latest values without re-rendering the chat.
 * `saveCurrentSession` is a plain function of the latest render (it reads that
 * render's attachments and title); everything outside the render calls it
 * through `conversation.saveRef`.
 */
export function useChatHistory(o: ChatHistoryOptions) {
  const { conversation, initialSessionId, companyId, isShown, messages, setMessages, status, stop, chatServer, draftRef, inputApiRef, messageImages, messageReferenceFiles, onTitleChange, onSessionIdChange } = o
  const { appSessionIdRef, claudeSessionIdRef, agentSessionRef, setHistoryError, currentSessionId, setCurrentSessionId, timestampsRef, saveRef } = conversation

  const lastNotifiedTitleRef = useRef<string | null>(null)
  const revisionRef = useRef(0)
  const writerIdRef = useRef(crypto.randomUUID())
  const writeSequenceRef = useRef(0)
  const createdAtRef = useRef(new Date().toISOString())
  const historyReadyRef = useRef(false)
  const deletedRef = useRef(false)
  const savedFingerprintRef = useRef('')
  /** What a restore handed the panel's state, until that state holds it (see saveCurrentSession). */
  const restoredAttachmentsRef = useRef<{ images: Map<string, string[]>; referenceFiles: Map<string, string[]>; before: { images: Map<string, string[]>; referenceFiles: Map<string, string[]> } } | null>(null)
  // The objects the last acknowledged save was built from (sameSaveInputs).
  const savedInputsRef = useRef<unknown[] | null>(null)
  const pendingFingerprintRef = useRef('')
  const acknowledgedSequenceRef = useRef(0)
  const syncSaveFailedRef = useRef(false)
  const messagesRef = useRef(messages)
  messagesRef.current = messages
  // Tracks whether title auto-generation has been attempted/completed for the current session
  const titleGenerationDoneRef = useRef(false)
  // Holds an explicit title (auto-generated or user-edited) for the current session.
  // When null, saveCurrentSession falls back to deriving from the first user message.
  const customTitleRef = useRef<{ title: string; auto: boolean } | null>(null)
  // The minutes record a 「<件名> のあと」 consultation was started from (stored with it).
  const minutesIdRef = useRef<string | null>(null)
  // The record 「相談する」 started this consultation about (its main topic, stored with it).
  const topicRecordIdRef = useRef<string | null>(null)
  // The tab was closed: an await that resumes after it must not go on (a send preparing images).
  const unmountedRef = useRef(false)
  // The same, for the topic chip: the AI may give the consultation its task, the member may take it off.
  const [topicRecordId, setTopicState] = useState<string | null>(null)
  // The starting topic (「AIに相談する」 while a record is open) links the consultation only once the member sends their first
  // message (decision 8 of 2026-11-28): a draft saved before that carries no topic, so no row is marked for words not sent.
  // It is saved with the draft (`startTopicRecordId`, not a topic or a link), so a restart before that send keeps it waiting.
  const startTopicWaitsRef = useRef(false)
  // The starting topic a restored draft brought back: its chip sits above the input as before the restart.
  const [restoredStartTopic, setRestoredStartTopic] = useState<string | null>(null)
  const setTopic = useCallback((id: string | null) => { startTopicWaitsRef.current = false; topicRecordIdRef.current = id; setTopicState(id) }, [])
  // The other records it is linked to (つながり besides the main topic), for the chip's 「ほか N 件」; changed only by a
  // patch (consultation-links.ts), so read at restore and on this conversation's patches like the topic.
  const [otherLinkIds, setOtherLinkIdsState] = useState<readonly string[]>(NO_LINKS)
  const setOtherLinkIds = useCallback((ids: readonly string[]) => setOtherLinkIdsState(prev => (prev.join('\n') === ids.join('\n') ? prev : ids)), [])
  // 「返事の形」 for the model switch; the ref is what requests and saves read.
  const { replyStyleRef } = o
  const [replyStyle, setReplyStyleState] = useState<ReplyStyle>(replyStyleRef.current)
  const setReplyStyle = useCallback((style: ReplyStyle) => { replyStyleRef.current = style; setReplyStyleState(style) }, [replyStyleRef])

  // Shows a spinner over the message list while the persisted session for
  // this tab is being loaded — replaces the brief greeting→messages flicker.
  const [isRestoringSession, setIsRestoringSession] = useState(true)

  // Restore once. The stable ID is retained throughout restoration.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        await loadSessions()
        const session = initialSessionId && companyId
          ? await (o.store ? o.store.get(companyId, initialSessionId) : getChatSession(companyId, initialSessionId)) : null
        if (cancelled) return
        // A kept conversation that cannot be read is not replaced by a new one under another id.
        if (!session && o.store) throw new Error('会話を読み込めませんでした。')
        if (session) {
          revisionRef.current = session.revision ?? 0
          createdAtRef.current = session.createdAt
          claudeSessionIdRef.current = session.claudeSessionId ?? null
          agentSessionRef.current = session.agentSession
          for (const msg of session.messages) timestampsRef.current.set(msg.id, new Date(msg.timestamp))
          // A kept conversation may have no message yet: it opens with the greeting like a new one.
          setMessages(session.messages.length ? session.messages.map(sessionMessageToUIMessage) : greetingMessages(o.greeting))
          const restoredImages = new Map(session.messages.filter(m => m.images).map(m => [m.id, m.images!]))
          const restoredReferenceFiles = new Map(session.messages.filter(m => m.referenceFiles).map(m => [m.id, m.referenceFiles!]))
          // Kept with the maps the state held before (this mount's), so a save sees the restored ones only until the state moved on.
          restoredAttachmentsRef.current = { images: restoredImages, referenceFiles: restoredReferenceFiles, before: { images: o.messageImages, referenceFiles: o.messageReferenceFiles } }
          o.setMessageImages(restoredImages)
          o.setMessageReferenceFiles(restoredReferenceFiles)
          draftRef.current = session.draftInput ?? ''
          inputApiRef.current?.setValue(draftRef.current)
          titleGenerationDoneRef.current = session.titleAutoGenerated !== undefined
          customTitleRef.current = session.titleAutoGenerated !== undefined || session.messages.some(m => m.role === 'user')
            ? { title: session.title, auto: session.titleAutoGenerated ?? false } : null
          minutesIdRef.current = session.minutesId ?? null
          setTopic(session.topicRecordId ?? null)
          if (!session.topicRecordId && !session.topicDetached && session.startTopicRecordId && !session.messages.some(m => m.role === 'user')) {
            setTopic(session.startTopicRecordId)
            startTopicWaitsRef.current = true
            setRestoredStartTopic(session.startTopicRecordId)
          }
          setOtherLinkIds(otherLinksOf(session))
          setReplyStyle(replyStyleOf(session.replyStyle))
          onTitleChange?.(session.title)
          // What is on disk is what the tab now holds: its first autosave builds the same fingerprint and is skipped
          // (chatSessionMessages.ts `saveFingerprint`). A conversation that converts differently is saved as before.
          if (session.messages.length) savedFingerprintRef.current = saveFingerprint(session)
        } else {
          // Missing/deleted history must never reuse an old tombstoned ID.
          if (initialSessionId) {
            appSessionIdRef.current = crypto.randomUUID()
            setCurrentSessionId(appSessionIdRef.current)
          } else if (o.initialTopicRecordId) {
            setTopic(o.initialTopicRecordId)
            startTopicWaitsRef.current = true
          }
          setMessages(greetingMessages(o.greeting))
        }
        historyReadyRef.current = true
      } catch (e) {
        setHistoryError(e instanceof Error ? e.message : '相談の復元に失敗しました。')
      } finally {
        if (!cancelled) setIsRestoringSession(false)
      }
    })()
    return () => { cancelled = true }
    // This instance owns one conversation; opening history is handled by the parent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (currentSessionId) onSessionIdChange?.(currentSessionId)
  }, [currentSessionId, onSessionIdChange])

  // Persist drafts immediately when leaving a conversation, including clearing an old draft.
  useEffect(() => {
    if (!isShown) void saveRef.current(undefined, true)
  }, [isShown, saveRef])

  // Checkpoint during streaming too. A trailing debounce alone would never fire
  // while tokens keep arriving. Unload and leaving the tab flush synchronously,
  // so the interval only bounds what a crash can lose; typing in the input is
  // picked up by the next tick, not saved per keystroke.
  useInterval(() => { void saveRef.current() }, AUTOSAVE_INTERVAL_MS)
  useEffect(() => {
    if (status === 'ready' || status === 'error') void saveRef.current()
  }, [status, messages, saveRef])

  // Subscribe to cross-tab chat history changes so each tab keeps its sessions cache in sync.
  // Without this, an action in one tab (pin toggle, rename, delete, auto-save) would not
  // be reflected in another tab's history dropdown until that tab triggers its own reload.
  useIpcEvent(onChatHistoryChanged, (data) => {
    if (data.companyId !== companyId) return
    if (data.deletedSessionId === appSessionIdRef.current) {
      deletedRef.current = true
      stop()
    }
    // Only a metadata change of this tab's own conversation (title from the
    // sidebar or the AI) concerns it; saves come from the tab itself.
    if (data.sessionId && (data.sessionId !== appSessionIdRef.current || data.kind !== 'patch')) return
    void loadSessions(true).catch(() => {})
  }, !!companyId && !o.store)

  // Session functions
  async function loadSessions(changedElsewhere = false) {
    // A kept conversation has no summary in the history: its title and topic are its own.
    if (!companyId || o.store) return
    try {
      // Summaries only: this tab needs its own title, never the other conversations' bodies. Read through the window's
      // one reader (chatSummariesStore.ts): every open tab restoring at startup shares one request; after a change of
      // this tab's conversation elsewhere, an answer from a request that started after it.
      const loadedSessions = await (changedElsewhere ? chatSummaries.readFresh(companyId) : chatSummaries.read(companyId))
      const current = loadedSessions.find(session => session.id === appSessionIdRef.current)
      // Main set or took off the topic (consultation-task.ts): the chip and the next save follow it.
      // A starting topic still waiting for the first message is not stored yet: a stored copy without one (a pin, a rename
      // of the draft) is not a take-off. One another screen set is taken.
      const waitingStart = startTopicWaitsRef.current && !current?.topicRecordId
      if (current && historyReadyRef.current && !waitingStart && (current.topicRecordId ?? null) !== topicRecordIdRef.current) setTopic(current.topicRecordId ?? null)
      if (current && historyReadyRef.current) setOtherLinkIds(otherLinksOf(current))
      if (current && historyReadyRef.current && current.titleAutoGenerated !== undefined) {
        customTitleRef.current = { title: current.title, auto: current.titleAutoGenerated }
        onTitleChange?.(current.title)
      }
    } catch (e) {
      setHistoryError(e instanceof Error ? e.message : '相談一覧を読み込めません。')
      throw e
    }
  }

  async function saveCurrentSession(override?: UIMessage[], sync = false, clearDraft = false): Promise<boolean> {
    if (sync) syncSaveFailedRef.current = false
    if (!companyId || !historyReadyRef.current || deletedRef.current) return false
    const snapshot = override ?? messagesRef.current
    const draftInput = clearDraft ? '' : draftRef.current
    if (!snapshot.some(m => m.role === 'user') && !draftInput.trim() && !initialSessionId && revisionRef.current === 0 && !pendingFingerprintRef.current) return true
    const sessionId = appSessionIdRef.current!
    // The restored images and file references until the panel's state holds them: the first tick after a restore runs
    // before they reach this render, and saved the conversation without them (then again with them).
    // Any change of the state after that (the restored maps arriving, a new attachment) is the state's to say.
    const restored = restoredAttachmentsRef.current
    if (restored && messageImages !== restored.before.images && messageReferenceFiles !== restored.before.referenceFiles) restoredAttachmentsRef.current = null
    const images = restored && messageImages === restored.before.images ? restored.images : messageImages
    const referenceFiles = restored && messageReferenceFiles === restored.before.referenceFiles ? restored.referenceFiles : messageReferenceFiles
    // Nothing the fingerprint is built from changed since the last acknowledged
    // save (same objects): skip converting and serialising the whole
    // conversation. Every open tab runs the autosave, idle ones included.
    const inputs = [sessionId, snapshot, draftInput, images, referenceFiles, claudeSessionIdRef.current, agentSessionRef.current, replyStyleRef.current]
    if (!override && !pendingFingerprintRef.current && savedFingerprintRef.current && sameSaveInputs(savedInputsRef.current, inputs)) return true
    const firstUser = snapshot.find(m => m.role === 'user')
    if (firstUser) startTopicWaitsRef.current = false
    const topicToSave = startTopicWaitsRef.current ? null : topicRecordIdRef.current
    const startTopicToSave = startTopicWaitsRef.current ? topicRecordIdRef.current : null
    const title = customTitleRef.current?.title || (firstUser ? messageText(firstUser).slice(0, 60) : o.newChatTitle)
    const session: ChatSession = {
      id: sessionId, companyId, title,
      messages: snapshot.map(m => sessionMessageFor(m, timestampsRef.current.get(m.id) || new Date(), images.get(m.id), referenceFiles.get(m.id))),
      draftInput,
      createdAt: createdAtRef.current, updatedAt: new Date().toISOString(),
      revision: revisionRef.current,
      writerId: writerIdRef.current,
      writeSequence: ++writeSequenceRef.current,
      ...(agentSessionRef.current !== undefined ? { agentSession: agentSessionRef.current } : {}),
      ...(claudeSessionIdRef.current ? { claudeSessionId: claudeSessionIdRef.current } : {}),
      ...(customTitleRef.current ? { titleAutoGenerated: customTitleRef.current.auto } : {}),
      ...(minutesIdRef.current ? { minutesId: minutesIdRef.current } : {}),
      ...(topicToSave ? { topicRecordId: topicToSave } : {}),
      ...(startTopicToSave ? { startTopicRecordId: startTopicToSave } : {}),
      ...(replyStyleRef.current === 'rich' ? { replyStyle: 'rich' as const } : {}),
    }
    const fingerprint = saveFingerprint(session)
    if (!override && fingerprint === savedFingerprintRef.current && !pendingFingerprintRef.current) {
      // These inputs are what is on disk (a restored conversation the first time): the next ticks skip at the cheap check.
      savedInputsRef.current = inputs
      return true
    }
    if (!sync && !override && fingerprint === pendingFingerprintRef.current) return true
    pendingFingerprintRef.current = fingerprint
    try {
      const result = sync
        ? (o.store ? o.store.flush(companyId, session) : flushChatSession(companyId, session))
        : await (o.store ? o.store.save(companyId, session) : saveChatSession(companyId, session))
      if (appSessionIdRef.current !== sessionId) return true
      if (result.status === 'deleted') {
        deletedRef.current = true
        return false
      }
      if (result.status === 'conflict') throw new Error('別の画面で相談が更新されました。上書きを止めています。未保存の文章をコピーしてから開き直してください。')
      revisionRef.current = Math.max(revisionRef.current, result.revision)
      if (session.writeSequence! >= acknowledgedSequenceRef.current) {
        acknowledgedSequenceRef.current = session.writeSequence!
        savedFingerprintRef.current = fingerprint
        savedInputsRef.current = inputs
      }
      if (pendingFingerprintRef.current === fingerprint) pendingFingerprintRef.current = ''
      setHistoryError(null)
      if (title !== lastNotifiedTitleRef.current) {
        lastNotifiedTitleRef.current = title
        onTitleChange?.(title)
      }
      return true
    } catch (e) {
      if (sync) syncSaveFailedRef.current = true
      if (appSessionIdRef.current === sessionId) {
        savedFingerprintRef.current = ''
        pendingFingerprintRef.current = ''
        setHistoryError(e instanceof Error ? e.message : '相談を保存できませんでした。')
      }
      return false
    }
  }
  saveRef.current = saveCurrentSession

  async function startNewChat(options?: { skipSave?: boolean }) {
    // A kept conversation is never replaced in its tab (a new consultation opens a tab of its own).
    if (o.store) return false
    // Stop any in-flight stream so a partial assistant response is captured before saving
    if (status === 'streaming' || status === 'submitted') {
      stop()
      await new Promise(r => setTimeout(r, 150))
    }
    // Save current session (including draft input) before starting a new one.
    // Skipped when invoked right after deleting the active session, so the
    // deleted session is not re-persisted from the still-populated state.
    if (!options?.skipSave) {
      if (!await saveCurrentSession()) return false
    }
    // Clear Claude CLI session mapping on the server
    if (appSessionIdRef.current) chatServer.forgetSession(appSessionIdRef.current)
    appSessionIdRef.current = crypto.randomUUID()
    writerIdRef.current = crypto.randomUUID()
    writeSequenceRef.current = 0
    revisionRef.current = 0
    createdAtRef.current = new Date().toISOString()
    savedFingerprintRef.current = ''
    pendingFingerprintRef.current = ''
    acknowledgedSequenceRef.current = 0
    deletedRef.current = false
    claudeSessionIdRef.current = null
    agentSessionRef.current = null
    timestampsRef.current.clear()
    const greeting = greetingMessages(o.greeting)
    messagesRef.current = greeting
    setMessages(greeting)
    setCurrentSessionId(appSessionIdRef.current)
    // Clear the input for the fresh chat (per-session draft is empty by default)
    inputApiRef.current?.setValue('')
    // Allow auto-title generation for the new session
    titleGenerationDoneRef.current = false
    customTitleRef.current = null
    minutesIdRef.current = null
    setTopic(null)
    setRestoredStartTopic(null)
    setOtherLinkIds(NO_LINKS)
    setReplyStyle(NEW_CONSULTATION_REPLY_STYLE)
    return true
  }

  // Flush before window reload/close and before an editor is detached on tab close.
  useLayoutEffect(() => {
    const flush = (event?: BeforeUnloadEvent) => {
      // The sync branch finishes before its returned Promise settles.
      void saveRef.current(undefined, true)
      if (event && syncSaveFailedRef.current) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    unmountedRef.current = false
    window.addEventListener('beforeunload', flush)
    return () => {
      unmountedRef.current = true
      window.removeEventListener('beforeunload', flush)
      flush()
      stop()
      // Clean up Claude CLI session on the server when tab is closed
      if (appSessionIdRef.current) chatServer.forgetSession(appSessionIdRef.current)
    }
  }, [chatServer, stop, saveRef, appSessionIdRef])

  return { isRestoringSession, historyReadyRef, deletedRef, unmountedRef, messagesRef, titleGenerationDoneRef, customTitleRef, minutesIdRef, topicRecordId, restoredStartTopic, setTopic, otherLinkIds, replyStyle, setReplyStyle, startNewChat }
}
