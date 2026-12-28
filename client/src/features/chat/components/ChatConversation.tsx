import type { PluginPersonStep, PluginRunStep } from '../../../../shared/ai-turn-steps/plugin'
import { screenEventArrived, screenNow } from '../../../shared/lib/screenContext'
import { readScreenEvent } from '../../../../shared/screen-events'
import type { JobRunStep } from '../../../../shared/ai-turn-steps/job'
import type { AiTurnStep } from '../../../../shared/ai-turn-steps/registry'
import { HandoffControl, type HandoffControlHandle } from './HandoffControl'
import { AgentInteractionCard } from './AgentInteractionCard'
import type { AuthMode, CodexStatus } from '../../../../shared/agent'
import { agentCan } from '../../../../shared/agents/registry'
import { latestMemberText, type ConversationMessage } from '../../../../shared/agents/second-opinion'
import { promptSuggestionSetting } from '../../../shared/lib/promptSuggestionSetting'
import { lazy, Suspense, useContext, useEffect, useCallback, useMemo, useRef, useState, memo, type ReactNode } from 'react'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import type { DroppedRecordRef } from '../../../../shared/record-drop'
import { topicOnDrop, withPendingRecord } from '../recordDrop'
import { TopicSwitchAsk } from './TopicSwitchAsk'
import { REVIEW_CONFIRM_MESSAGE } from '../../../../shared/review-request'
import { MINUTES_NEEDS_CLAUDE_TEXT } from '../../../../shared/minutes-app'
import { pendingReviewOf } from '../reviewRequest'
import { openBrowserPcCardOf } from '../browserPcOpen'
import { ReviewActionsContext, type ReviewActions } from '../review-context'
import { ChatFollowContext } from '../chatFollow'
import { ReplyPagesContext, type ReplyPages } from '../replyPages'
import { useTranslation } from 'react-i18next'
import type { UIMessage } from 'ai'
import { CircleNotch } from '@phosphor-icons/react'
import { useAppStore } from '../../../stores/appStore'
import { perfMark } from '../../../shared/lib/perfDiagnostics'
import { type SlashCommandItem } from './SlashCommandDropdown'
import { markChatInputActivity } from '../../../shared/lib/chatInputActivity'
import type { ChatServerClient } from '../chatServerClient'
import { useChatDraft } from '../hooks/useChatDraft'
import { completeHandoffTurn, persistAgentSession, stampNewMessages, useConversation } from '../hooks/useConversation'
import { useChatHistory, type KeptConversationStore } from '../hooks/useChatHistory'
import { useTitleGeneration } from '../hooks/useTitleGeneration'
import { readImages, useAttachToLatestUserMessage, useMessageAttachments } from '../hooks/useMessageAttachments'
import { useChatRequestContext, useChatTransport } from '../hooks/useChatTransport'
import { useAgentInteractions, useToolApprovals } from '../hooks/useAgentInteractions'
import { returnToInput, useQueuedSendFlush, useSteering } from '../hooks/useSteering'
import { usePromptSuggestion } from '../hooks/usePromptSuggestion'
import { useChatAutoScroll } from '../hooks/useChatAutoScroll'
import { useConsultationStatus } from '../hooks/useConsultationStatus'
import type { WaitingCard } from '../consultationStatus'
import { useDiscardBlankOnLeave } from '../hooks/useDiscardBlankOnLeave'
import { useAgentModelSelection } from '../hooks/useAgentModelSelection'
import { useRateLimitsRefresh, useStreamingChat } from '../hooks/useStreamingChat'
import { ChatHeader } from './ChatHeader'
import { ModelMenu } from './ModelMenu'
import { NEW_CONSULTATION_REPLY_STYLE, type ReplyStyle } from '../../../../shared/reply-style'
import { RateLimitMeter } from './RateLimitMeter'
import { hasRateLimits } from '../../../../shared/rate-limits'
import { MessageList, type AssistantLook } from './ChatMessageList'
import { Button, Callout } from '../../../shared/ui/primitives'
import { appLineOf } from '../../../../shared/own-words'
import { ToolApprovalBanner } from './ToolApprovalBanner'
import { ChatInput } from './ChatComposer'
import { useQueuedSendChips } from '../hooks/useQueuedSendChips'
import { LongConsultationHint } from './LongConsultationHint'
import { carryOnText, isLongConsultation } from '../consultationLength'
import { queueHeld, type SendWhileWorking } from '../queuedSends'
import { useEventListener } from '../../../shared/hooks/useEventListener'
import { runCommand } from '../../../shared/commands/commands'
import { AppInstructionChip } from './AppInstructionChip'
import { TopicChip } from './TopicChip'
import { CardAnsweredContext } from '../cardAnswered'
import { useKeptAppLines } from '../hooks/useKeptAppLines'
import { AppLineExtraContext } from '../app-line-extra'
import { markOwnWords, openBrowserSite, patchChatSession, fileIsHere, saveReplyPage } from '../api'
import { appInstructionOf, type AppInstruction } from '../../../../shared/app-instruction'
import { isAutomaticStartMessage, memberWords } from '../chatSessionMessages'
import { CardWaitContext, type CardWait } from '../cardWait'
import { inlineFixTurnAnswer, turnEndOf, type InlineFixReply, type TurnEndReply } from '../../../../shared/inline-fix'
import { chatErrorText } from '../chatErrorText'
import { isClaudeLoginRejectedText } from '../../../../shared/claude-sign-in'
import { ClaudeSignInContext } from '../claudeSignInContext'
import { ClaudeLoginRejectedCard } from './ClaudeLoginRejectedCard'
import { replyAsksTheMember } from '../aiTurns'
import { useRelayDelivery } from '../hooks/useRelayDelivery'
import { withoutSteerParts } from '../queuedSends'
import { isAutomaticConsultation } from '../automaticConsultationsStore'
import { useAuthStore } from '../../../stores/authStore'
import { relayMarkOfId, type RelayOffer } from '../../../../shared/relay'
import { withQuote } from '../composerQuote'
import { WorkStoryComposerButton } from '../../work-story/offer'
import { WorkStoryOfferContext } from '../../work-story/offer-context'
import { WORK_STORY_START_MESSAGE } from '../../../../shared/work-story-offer'

// Shown only now and then (sends while the AI works, ⌘F): loaded when first needed, not at start (the startup bundle's
// budget, testing.md). The long-consultation line stays: arriving late it would move a restored conversation's view.
const QueuedSendChips = lazy(() => import('./QueuedSendChips').then(m => ({ default: m.QueuedSendChips })))
const ConversationSearchBar = lazy(() => import('./ConversationSearchBar').then(m => ({ default: m.ConversationSearchBar })))

// One chat tab: a conversation with the agent. A composition of hooks
// (hooks/, one concern each, in the order useChat needs them) and
// presentational parts (ChatHeader, MessageList, ChatInput, banners).
// Over 300 lines on purpose: the hook order is one sequence (chat-ui-and-history.md), read in one place.

/** Shown while a card that waits for the member is out of view (it was not brought to them: they read or write). */
const WAITING_CARD_AWAY = '確かめるカードがあります'
const IMAGE_READ_FAILED = '添付した画像を読み込めなかったため、送信しませんでした。入力した文は残してあります。画像を添付し直してから、もう一度送信してください。'
// The same when a new conversation started here in the moment between the press and the send (the own-words mark is asked).
const SEND_SWITCHED_CONVERSATION = '送信の準備中に新しい相談を始めたため、前の相談へのメッセージは送りませんでした。入力した文は入力欄に戻してあります。'
const SEND_OUTLIVED_CONVERSATION = '画像の準備中に新しい相談を始めたため、前の相談へのメッセージは送りませんでした。入力した文と画像は入力欄に戻してあります。'

export interface ChatPanelChatProps {
  /** The tab this conversation is shown in (its status in the 「AIへの相談」 list). */
  tabId: string
  /**
   * The tab its pane shows (several panes may each show one): what scrolling,
   * the save on leaving, 「新着」 and chat commands go by. Which pane takes
   * the voice key is the chat pane the member used last (`paneId`, the
   * command registry), not this flag.
   */
  isShown: boolean
  /** The app's cards that wait for the member's press now (this conversation's own make it their turn). */
  waitingCards?: readonly WaitingCard[]
  /** The chat pane this tab is in (the layout leaf id; `chat` for the main one and a consultation's own window). */
  paneId?: string
  departmentPath?: string
  activeDepartment?: { name: string; folder: string }
  chatServer: ChatServerClient
  authMode: AuthMode
  codexStatus: CodexStatus
  slashCommands?: SlashCommandItem[]
  onShowSettings: () => void
  onTitleChange?: (title: string) => void
  onNewTab?: () => void
  onToggleSidebar: () => void
  sidebarOpen: boolean
  initialSessionId?: string | null
  /** A new conversation's topic from the start (ChatPanel's 「AIに相談する」 while a record is open). */
  initialTopicRecordId?: string
  onSessionIdChange?: (sessionId: string | null) => void
  /** Closes this tab: the member left it for another conversation with nothing typed (useDiscardBlankOnLeave). */
  onLeftBlank?: () => void
  /** A chat command waiting for this tab (only the shown tab of the named pane gets one); consumed once acted on. */
  inputRequest?: ChatInputRequest | null
  onInputRequestConsumed?: () => void
  /** 「別ウィンドウで開く」 for this conversation (the main window's chat). */
  onOpenInWindow?: (sessionId: string) => void
  /** Shown alone in a window of its own: no new-chat or list buttons (that window shows this one conversation). */
  standalone?: boolean
  /** The member's 今日のフォルダ now (company path), sent with each request; absent = none. */
  todayFolder?: () => string | null
  /** The member's own (所属) department folders now: with the shown one, the departments whose Skills the AI lists. */
  ownDepartments?: () => readonly string[]
  /** A conversation kept elsewhere and pinned (`KeptConversation`); absent = an ordinary consultation. */
  kept?: KeptConversation
  /** The company has 「仕事の説明」 on: the small offer buttons may show. Absent = off. */
  workStories?: boolean
  /** The composer may offer its always-there 「仕事を説明する」 (never in a consultation とまり handed on). */
  workStoryComposer?: boolean
}

/**
 * A conversation another feature keeps and pins at the top of the list (とまり's, composed by the app): it lives in its
 * own store, is never replaced, closed or deleted from its tab, has its own answerer, and never resumes by itself — a
 * turn that stopped waits for the member's ［続ける］.
 */
export interface KeptConversation {
  store: KeptConversationStore
  assistant: AssistantLook
  /** Under the header (the conversation's own strip). */
  strip?: ReactNode
  /** Over the messages (a panel the strip opens). */
  overlay?: ReactNode
  /** Thin lines after messages (by id; '' = before the first). */
  linesAfter?: ReadonlyMap<string, string>
  emptyHint?: string
  placeholder?: string
  /** ［続ける］: asked first (false = nothing is sent), then the member's last words go again. */
  beforeContinue: () => Promise<boolean>
  /** The member answered one of this conversation's cards (pressed or declined: `CardAnsweredContext`). */
  onCardAnswered?: (cardId: string) => void
  /** Its store may gain lines the app wrote (とまり's 「終わりました」): told when it changed (`useKeptAppLines`). */
  onStoredChange?: (listener: () => void) => () => void
  /** The AI's words between its tool calls fold into 「作業メモ」; only a finished reply's answer shows (`reply-answer.ts`). */
  foldNotes?: boolean
  /** Drawn under an app line of this conversation, by the line's id (`AppLineExtraContext`); null = nothing. */
  appLineExtra?: (messageId: string) => ReactNode
}

/** What chat.newConsultation / chat.insertText asked the pane to do (ChatPanel holds it until a tab can). */
export type ChatInputRequest =
  /** `instruction`: `message` is the app's instruction to the AI, sent but shown only as a chip (app-instruction.ts). */
  | { kind: 'newConsultation'; message?: string; title?: string; minutesId?: string; topicRecordId?: string; pluginStep?: PluginPersonStep; instruction?: AppInstruction
    /** The Skill chosen to run (its company-relative place): sent with the first request only (plugins.md "The chosen Skill"). */
    skill?: { path: string }
    /** The app's first message went out (its id) in this tab's new conversation (「この作業をする」 closes it by itself once done). */
    onSent?: (sent: { tabId: string; conversationId: string; messageId: string }) => void }
  | { kind: 'insertText'; text: string }
  /** chat.openAbout: the composer takes the focus (nothing is sent). */
  | { kind: 'focusInput' }
  /** chat.openAbout with a quote (a plugin screen's consult.open): put above the person's words, nothing sent. */
  | { kind: 'insertQuote'; quote: { source: string; text: string } }
  /** chat.openConsultation with a message: that message is brought into view (a card 「頼んだこと」 opened). */
  | { kind: 'revealMessage'; messageId: string }
  /** 「AI に直してもらう」: `message` sent into this tab's consultation (kept, `appSent`); `answer` gets the reply when that turn ends. */
  | { kind: 'inlineFix'; message: string; answer: (reply: InlineFixReply) => void }
  /**
   * The member's words, pressed to send outside the chat (とまり's box and strip, for its pinned conversation): sent as
   * from this tab's composer — the person's own (the mark is asked at once, while main still holds the press) — without
   * touching the composer; `answer` gets the reply's parts when that turn ends (the box takes its answer from them,
   * `reply-answer.ts`), or busy while anything here runs or waits.
   */
  | { kind: 'pressedSend'; text: string; wanted: () => boolean; answer: (reply: TurnEndReply) => void }
  /**
   * The app's words sent into this conversation as its next turn in the member's place (`appSent`: never their own words,
   * no mark), with the id the app chose for the message (とまり's ［まとめを聞く］: the id makes that turn read only);
   * `answer` as for `pressedSend`, or busy while anything here runs or waits.
   */
  | { kind: 'appSend'; text: string; messageId: string; answer: (reply: TurnEndReply) => void }
  /**
   * 「AI の番」 run automatically (ai-turns.md), for a fresh tab behind the shown one: claim the
   * record with this tab's conversation id; only when that wins, send the first message.
   */
  | { kind: 'aiTurn'; step: AiTurnStep | PluginRunStep | JobRunStep; title: string; minutesId?: string; claim: (conversationId: string) => Promise<{ message: string } | null>; onSent?: (messageId: string) => void }
  /** 「伝える」: words for this tab's consultation, which its pane opened for them (shared/relay.ts); sent as its next turn. */
  | { kind: 'relay'; offer: RelayOffer }
  /**
   * A consultation main asked to start behind the shown one (main's hidden-starts.ts; とまり's hand-offs), for a fresh
   * tab: claim with this tab's conversation id; only an answer is sent, as the app's words (never the member's).
   */
  | { kind: 'hiddenStart'; title: string; claim: (conversationId: string) => Promise<{ message: string; topicRecordId?: string } | null> }

// Memoised: every tab stays mounted, and the parent re-renders on any tab's
// title change or tab switch. Its props are stable (see CompanyChatPanel).
export const ChatPanelChat = memo(function ChatPanelChat({ tabId, isShown, departmentPath, activeDepartment, chatServer, authMode, codexStatus, slashCommands, onShowSettings, onTitleChange: reportTitle, onNewTab, onToggleSidebar, sidebarOpen, initialSessionId, initialTopicRecordId, onSessionIdChange, onLeftBlank, inputRequest, onInputRequestConsumed, onOpenInWindow: openInWindowProp, standalone, paneId = 'chat', todayFolder, ownDepartments, kept, waitingCards, workStories = false, workStoryComposer = false }: ChatPanelChatProps) {
  // A kept conversation never moves to a window of its own (it is pinned in this one).
  const onOpenInWindow = kept ? undefined : openInWindowProp
  const { t } = useTranslation()
  const currentCompany = useAppStore((state) => state.currentCompany)
  const models = useAgentModelSelection(authMode, codexStatus)
  // The consultation's name for the header; the tab (the list, a window's title) is told as before.
  const [title, setTitle] = useState('')
  // A message asked to be brought into view (a card 「頼んだこと」 opened from the inbox); each ask has its own seq.
  const [reveal, setReveal] = useState<{ messageId: string; seq: number } | null>(null)
  const reportTitleRef = useLatestRef(reportTitle)
  const onTitleChange = useCallback((next: string) => { setTitle(next); reportTitleRef.current?.(next) }, [reportTitleRef])
  const handoffRef = useRef<HandoffControlHandle>(null)

  // Which conversation this tab shows (refs read by the transport, onFinish
  // and the interaction lookup below — so this comes first).
  const conversation = useConversation(initialSessionId)
  const { appSessionIdRef, claudeSessionIdRef, agentSessionRef, handoffRequestRef, historyError, setHistoryError, currentSessionId, setCurrentSessionId, timestampsRef, saveRef } = conversation
  // Imperative handle to read/write the chat input value for per-session draft persistence
  const { draftRef: draftInputRef, onDraftChange: handleDraftChange, inputApiRef: chatInputApiRef } = useChatDraft()

  // The agent's questions for this conversation (looked up during render).
  const { currentInteraction, respondToInteraction } = useAgentInteractions(appSessionIdRef)

  // What each request carries (refs: the transport reads them per request).
  const { authModeRef, workingDirRef, activeDepartmentRef, modelIdRef: aiModelRef, effortRef: aiEffortRef, companyIdRef, companyRootRef, todayFolderRef, ownDepartmentsRef } = useChatRequestContext({
    authMode,
    workingDirectory: departmentPath || currentCompany?.rootPath,
    activeDepartment,
    companyId: currentCompany?.id,
    companyRootPath: currentCompany?.rootPath,
    modelId: models.selectedModel,
    effort: models.selectedEffort,
    todayFolder,
    ownDepartments,
  })

  const attachments = useMessageAttachments()
  const { pendingImagesRef, pendingFilePathsRef, messageImages, messageReferenceFiles, stageImages, stageFilePaths } = attachments

  // The automatic 「AI の番」 send (aiTurn request below): its one request runs only that step's tools.
  const aiTurnStepRef = useRef<AiTurnStep | PluginRunStep | JobRunStep | null>(null)
  // A business plugin's person step this consultation was started from: its first request binds it (plugin-steps.md).
  const pluginStepRef = useRef<PluginPersonStep | null>(null)
  const chosenSkillRef = useRef<{ path: string } | null>(null)
  // Records dropped on the input (recordDrop.ts): shown in the composer until sent; the request takes their ids once.
  const [pendingRecords, setPendingRecords] = useState<DroppedRecordRef[]>([])
  const pendingRecordsRef = useLatestRef(pendingRecords)
  // Sends between the composer emptying and the request leaving (images being read), and the
  // messages being edited in place: both hold the member's words outside the input.
  const preparingSendsRef = useRef(0)
  const editingMessagesRef = useRef(new Set<string>())
  const handleEditingChange = useCallback((messageId: string, editing: boolean) => {
    if (editing) editingMessagesRef.current.add(messageId)
    else editingMessagesRef.current.delete(messageId)
  }, [])
  const pendingRecordIdsRef = useRef<string[]>([])
  // The plugin frame this turn's say came from: the AI's marks go back to it only (screenContext.ts).
  const screenTargetRef = useRef<symbol | null>(null)
  // 「本人の頼み」's marks for the next request's message (shared/own-words.ts), consumed by it.
  const pendingOwnWordsMarksRef = useRef<string[]>([])
  // 「返事の形」 (reply-style.ts): read by each request, restored and stored with the conversation (useChatHistory).
  const replyStyleRef = useRef<ReplyStyle>(NEW_CONSULTATION_REPLY_STYLE)
  const transport = useChatTransport(chatServer, {
    authMode: authModeRef,
    agentSession: agentSessionRef,
    workingDirectory: workingDirRef,
    companyId: companyIdRef,
    companyRootPath: companyRootRef,
    activeDepartment: activeDepartmentRef,
    todayFolder: todayFolderRef,
    ownDepartments: ownDepartmentsRef,
    modelId: aiModelRef,
    effort: aiEffortRef,
    replyStyle: replyStyleRef,
    promptSuggestions: () => promptSuggestionSetting.getSnapshot(),
    appSessionId: appSessionIdRef,
    claudeSessionId: claudeSessionIdRef,
    pendingImages: pendingImagesRef,
    pendingFilePaths: pendingFilePathsRef,
    pendingRecordIds: pendingRecordIdsRef,
    pendingOwnWordsMarks: pendingOwnWordsMarksRef,
    handoffRequest: handoffRequestRef,
    aiTurnStep: aiTurnStepRef,
    pluginStep: pluginStepRef,
    chosenSkill: chosenSkillRef,
    screenNow: () => screenNow(companyIdRef.current),
    screenTarget: screenTargetRef,
  })

  // Next-prompt suggestion and messages sent while the AI works. Declared
  // before useChat: its onFinish records how the turn ended.
  const suggestions = usePromptSuggestion({ chatServer, authModeRef, appSessionIdRef, inputApiRef: chatInputApiRef, currentSessionId })
  const { onTurnFinished: suggestionTurnFinished, resetSuggestion } = suggestions
  const steering = useSteering({ chatServer, authModeRef, appSessionIdRef, inputApiRef: chatInputApiRef })
  const { queuedSends, lastTurnAbortedRef, sendWhileRunning } = steering
  const queuedChips = useQueuedSendChips(steering, agentCan(authMode, 'steering'))

  // A 「AI に直してもらう」 request waiting for its turn to end (its message id once created).
  const inlineFixRef = useRef<{ messageId: string | null; answer: (reply: InlineFixReply) => void } | null>(null)
  // 「伝える」: how a relayed turn went (set below, once the send function exists); the request's error comes first.
  const relayTurnFinishedRef = useRef<((event: { messages: readonly UIMessage[]; message: UIMessage; isError: boolean; error: unknown }) => void) | null>(null)
  const requestErrorRef = useRef<unknown>(null)
  const relayNextRef = useRef<(() => void) | null>(null)
  // A pressed send from outside the chat waiting for its turn to end (the same answer as above).
  const pressedSendRef = useRef<{ messageId: string | null; answer: (reply: TurnEndReply) => void } | null>(null)
  // The replies whose turn stopped (the member's stop, an error, a cut connection), for as long as this conversation is
  // open — a later turn never makes an earlier one 'ended': their words are never raised to an answer where notes fold
  // (`KeptConversation.foldNotes`). Known only live: a stored reply reads as ended.
  const [stoppedReplyIds, setStoppedReplyIds] = useState<ReadonlySet<string>>(() => new Set())
  const signInState = useContext(ClaudeSignInContext)
  const signInRef = useLatestRef(signInState)
  const { messages, sendMessage, status, stop, setMessages, error, regenerate } = useStreamingChat(transport, ({ messages: finishedMessages, message, isAbort, isDisconnect, isError, finishReason }) => {
    lastTurnAbortedRef.current = isAbort || isDisconnect || isError
    if (message?.role === 'assistant') {
      const stopped = lastTurnAbortedRef.current
      setStoppedReplyIds(ids => (stopped === ids.has(message.id) ? ids
        : new Set(stopped ? [...ids, message.id] : [...ids].filter(id => id !== message.id))))
    }
    relayTurnFinishedRef.current?.({ messages: finishedMessages, message, isError, error: requestErrorRef.current })
    requestErrorRef.current = null
    const fix = inlineFixRef.current
    const fixAnswer = fix?.messageId ? inlineFixTurnAnswer(fix.messageId, { messageIds: finishedMessages.map(m => m.id), reply: message, isAbort, isError, isDisconnect }) : null
    if (fix && fixAnswer) { inlineFixRef.current = null; fix.answer(fixAnswer) }
    const pressed = pressedSendRef.current
    const pressedAnswer = pressed?.messageId ? turnEndOf(pressed.messageId, { messageIds: finishedMessages.map(m => m.id), reply: message, isAbort, isError, isDisconnect }) : null
    if (pressed && pressedAnswer) { pressedSendRef.current = null; pressed.answer(pressedAnswer) }
    suggestionTurnFinished(lastTurnAbortedRef.current)
    completeHandoffTurn(conversation, companyIdRef, { finishedMessages, message, isAbort, isDisconnect, isError, finishReason })
    // Fetch and store Claude CLI session ID for resume persistence
    persistAgentSession(conversation, chatServer, currentCompany?.id)
  }, err => {
    requestErrorRef.current = err
    // Anthropic refused the Claude login: the chat's status is asked again, so the card names the account signed in
    // now and 「AI の番」 waits instead of failing again.
    if (isClaudeLoginRejectedText(err instanceof Error ? err.message : undefined)) signInRef.current?.recheck()
  }, data => {
    // A mark from this turn's AI: back to the frame the turn's say came from only (screenContext.ts drops the rest).
    const event = readScreenEvent(data)
    if (event) screenEventArrived(screenTargetRef.current, companyIdRef.current, event)
  })
  const { pendingApproval, respondToApproval } = useToolApprovals(appSessionIdRef, status)

  useRateLimitsRefresh(chatServer, authMode, authModeRef)

  // Model/provider changes start a fresh native session with visible history.
  const modelLocked = status === 'submitted' || status === 'streaming'

  useAttachToLatestUserMessage(messages, attachments)

  // Timestamp tracking (sync during render for immediate availability)
  stampNewMessages(timestampsRef.current, messages)

  // The conversation in the history store: restore, autosave, flush, new chat.
  const { isRestoringSession, historyReadyRef, deletedRef, unmountedRef, messagesRef, titleGenerationDoneRef, customTitleRef, minutesIdRef, topicRecordId: topicShown, restoredStartTopic, setTopic, otherLinkIds, replyStyle, setReplyStyle, startNewChat } = useChatHistory({
    conversation,
    store: kept?.store,
    initialSessionId,
    initialTopicRecordId,
    companyId: currentCompany?.id,
    greeting: t('chat.greeting', { company: currentCompany?.name || '' }),
    newChatTitle: t('chat.newChat'),
    isShown,
    messages,
    setMessages,
    status,
    stop,
    chatServer,
    draftRef: draftInputRef,
    inputApiRef: chatInputApiRef,
    messageImages,
    messageReferenceFiles,
    setMessageImages: attachments.setMessageImages,
    setMessageReferenceFiles: attachments.setMessageReferenceFiles,
    onTitleChange,
    onSessionIdChange,
    replyStyleRef,
  })

  useTitleGeneration({
    status,
    messages,
    companyId: currentCompany?.id,
    chatServer,
    appSessionIdRef,
    authModeRef,
    modelIdRef: aiModelRef,
    titleGenerationDoneRef,
    customTitleRef,
    onTitleChange,
  })

  // Images and files attached in the input and not sent yet (the composer owns them).
  const unsentAttachmentsRef = useRef(0)
  const handleAttachmentsChange = useCallback((count: number) => { unsentAttachmentsRef.current = count }, [])

  const { messagesEndRef, messagesContainerRef, onCompositionStateChange: handleInputCompositionStateChange, followIfFollowing, onCardWaits, waitingAway, showWaiting } = useChatAutoScroll({ isShown, isRestoringSession, messages, status, isTyping: () => draftInputRef.current.trim() !== '' })
  const cardWait = useMemo<CardWait>(() => ({
    until: cardId => waitingCards?.find(card => card.cardId === cardId)?.until ?? null,
    written: () => memberWords(messagesRef.current),
    onWaits: onCardWaits,
  }), [waitingCards, messagesRef, onCardWaits])

  const handleInputActivity = useCallback(() => {
    markChatInputActivity()
  }, [])

  // Send handler. While the AI works the message goes into the running turn
  // (steering) or waits for the turn to end; it no longer stops the AI.
  // `editedMessageId`: an edited message is resent — the conversation is cut
  // just before it and the new text sent in its place, through the same steps
  // (synchronous save first, attachments staged) as any other message.
  // `appSent`: the app sends it in the member's place (a new consultation's or an AI turn's first message: app-instruction.ts).
  // `besideComposer`: sent beside what the member is typing (「AI に直してもらう」): their draft is neither cleared nor replaced.
  // `ownWords`: 'press' = the person pressed to send these words now (main marks them as theirs for one turn, if it saw the
  // press); marks = issued earlier at each press of messages that waited; absent = never the person's own request.
  // `relay`: words another consultation passed here (shared/relay.ts), sent as the app's message with the relay's id and
  // mark — only as this consultation's next turn, never into a running one (then nothing happens; the relay waits).
  const sendTurn = useCallback(async (text: string, files?: File[], filePaths?: string[], editedMessageId?: string, instruction?: AppInstruction, onCreated?: (messageId: string) => void, appSent?: boolean, besideComposer?: boolean, ownWords?: 'press' | readonly string[], relay?: RelayOffer, appMessageId?: string, how: SendWhileWorking = 'now'): Promise<boolean> => {
    if (!text.trim() && (!files || files.length === 0)) return false
    const editing = editedMessageId !== undefined
    // An edit replaces part of the conversation: only while nothing runs.
    if (editing && (status === 'streaming' || status === 'submitted')) return false
    let base = messagesRef.current
    if (editing) {
      const index = base.findIndex(m => m.id === editedMessageId)
      if (index === -1) return false
      base = base.slice(0, index)
    }
    perfMark('chat.send.start')

    // Ensure session ID exists before first message (don't wait for auto-save debounce)
    if (!currentSessionId && !appSessionIdRef.current) {
      const newId = crypto.randomUUID()
      setCurrentSessionId(newId)
      appSessionIdRef.current = newId
    }

    resetSuggestion()
    // 「本人の頼み」 (shared/own-words.ts): asked at once, while main still holds the press that sent this; awaited below,
    // where a conversation that changed meanwhile gets nothing of this send.
    const markCompany = companyIdRef.current
    const markConversation = appSessionIdRef.current
    const marksAsked: Promise<string[]> = ownWords === 'press'
      ? (!appSent && !instruction && text.trim() && markCompany && markConversation
        ? markOwnWords(markCompany, markConversation, text).then(mark => mark ? [mark] : []) : Promise.resolve([]))
      : Promise.resolve([...(ownWords ?? [])])
    // A relay goes only into this very conversation, as its next turn, while nothing of the person's is on its way
    // (useRelayDelivery checks first; this is the last word, read right before the send).
    if (relay && (appSessionIdRef.current !== relay.sessionId || companyIdRef.current !== relay.companyId || preparingSendsRef.current > 0)) return false
    // While a waiting chip is held (told to the work, or open in 直す), a new message waits with them: no turn overtakes them.
    if (status === 'streaming' || status === 'submitted' || queueHeld(queuedSends)) {
      if (relay) return false
      void marksAsked.then(([mark]) => {
        if (unmountedRef.current) return
        if (appSessionIdRef.current !== markConversation) {
          returnToInput(chatInputApiRef.current, [{ text, files, filePaths }])
          setHistoryError(SEND_SWITCHED_CONVERSATION)
          return
        }
        sendWhileRunning({ text, files, filePaths, ...(mark ? { ownWordsMark: mark } : {}) }, how)
      })
      return true
    }
    lastTurnAbortedRef.current = false
    // From here until the request is on its way the composer is already empty: the tab is busy.
    preparingSendsRef.current += 1
    // The conversation this message belongs to (a new one may start in this tab while images are read).
    const conversationId = appSessionIdRef.current
    try {
      const ownWordsMarks = await marksAsked
      if (unmountedRef.current) return false
      if (appSessionIdRef.current !== conversationId) {
        returnToInput(chatInputApiRef.current, [{ text, files, filePaths }])
        setHistoryError(SEND_SWITCHED_CONVERSATION)
        return false
      }
      // Images (base64) and file paths for the request body and the bubble
      if (files && files.length > 0) {
        let images
        try {
          images = await readImages(files)
        } catch {
          // Nothing was sent: the typed text goes back into the composer.
          if (!editing) chatInputApiRef.current?.setValue(text)
          setHistoryError(IMAGE_READ_FAILED)
          return false
        }
        // The tab was closed meanwhile: nothing more is done for it (its save on closing already ran).
        if (unmountedRef.current) return false
        // A new conversation started here meanwhile (chat.newConsultation): it does not get this
        // message; nothing is staged for its requests, and the words and images go back into the input.
        if (appSessionIdRef.current !== conversationId) {
          returnToInput(chatInputApiRef.current, [{ text, files, filePaths }])
          setHistoryError(SEND_OUTLIVED_CONVERSATION)
          return false
        }
        stageImages(images)
      }
      if (filePaths && filePaths.length > 0) stageFilePaths(filePaths)
      // Dropped records go with this message once (main reads them now); its bubble says so.
      // Not with the app's message or a relay: the records wait for the person's own next message.
      const dropped = editing || instruction || relay ? [] : pendingRecordsRef.current
      if (dropped.length > 0) {
        pendingRecordIdsRef.current = dropped.map(r => r.id)
        setPendingRecords([])
      }

      const metadata = { ...(instruction ? { appInstruction: instruction } : {}), ...(appSent || relay ? { appSent: true } : {}), ...(dropped.length > 0 ? { droppedRecords: dropped } : {}), ...(relay ? { relay: relay.mark } : {}) }
      const message: UIMessage = {
        id: relay ? relay.messageId : appSent && appMessageId ? appMessageId : crypto.randomUUID(), role: 'user',
        ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
        parts: [{ type: 'text', text: text || '画像を確認してください' }],
      }
      timestampsRef.current.set(message.id, new Date())
      // An edit leaves the composer (and its saved draft) alone; a failed save
      // then keeps the conversation as it was and nothing is sent.
      if (!await saveRef.current([...base, message], true, !editing && !besideComposer)) {
        if (!editing && !besideComposer) chatInputApiRef.current?.setValue(text)
        if (dropped.length > 0) { pendingRecordIdsRef.current = []; setPendingRecords(dropped) }
        return false
      }
      onCreated?.(message.id)
      if (editing) setMessages(base)
      pendingOwnWordsMarksRef.current = ownWordsMarks
      try { await sendMessage(message) }
      catch (e) { setHistoryError(e instanceof Error ? e.message : '送信できませんでした。相談は保存されています。'); return false }
      return true
    } finally {
      preparingSendsRef.current -= 1
      // A relay waiting for this send to be over may go now (「伝える」).
      relayNextRef.current?.()
    }
  }, [status, sendMessage, setMessages, currentSessionId, stageImages, stageFilePaths, appSessionIdRef, chatInputApiRef, messagesRef, saveRef, setCurrentSessionId, setHistoryError, timestampsRef, resetSuggestion, sendWhileRunning, queuedSends, lastTurnAbortedRef, pendingRecordsRef, unmountedRef, companyIdRef])
  // The composer's send: the person's press of their own words. While the AI works only ⌘Enter (`now`) tells the running
  // work; the button and ⇧⌘Enter wait for it to end (item 4).
  const handleSend = useCallback((text: string, files?: File[], filePaths?: string[], now?: boolean) => sendTurn(text, files, filePaths, undefined, undefined, undefined, undefined, undefined, 'press', undefined, undefined, now ? 'now' : 'after'), [sendTurn])
  // Messages that waited for the turn: their own marks, nobody pressed now.
  const sendQueued = useCallback((text: string, files?: File[], filePaths?: string[], marks?: string[]) => sendTurn(text, files, filePaths, undefined, undefined, undefined, undefined, undefined, marks ?? []), [sendTurn])

  // A record dropped on the input (owner 2026-11-03 #5): the consultation becomes one about it — asked
  // first when it is about something else — and the record waits to go to the AI with the next message.
  const [topicSwitch, setTopicSwitch] = useState<DroppedRecordRef | null>(null)
  const topicShownRef = useLatestRef(topicShown)
  const applyTopic = useCallback((recordId: string) => {
    setTopic(recordId)
    setTopicSwitch(null)
    const sessionId = appSessionIdRef.current
    // A conversation not saved yet takes the topic with its first save (useChatHistory).
    if (currentCompany?.id && sessionId) void patchChatSession(currentCompany.id, sessionId, { topicRecordId: recordId }).catch(() => {})
  }, [setTopic, appSessionIdRef, currentCompany?.id])
  const handleDropRecord = useCallback((record: DroppedRecordRef) => {
    setPendingRecords(list => withPendingRecord(list, { id: record.id, title: record.title, word: record.word }))
    const decision = topicOnDrop(topicShownRef.current, record.id)
    if (decision === 'set') applyTopic(record.id)
    else if (decision === 'ask') setTopicSwitch(record)
    chatInputApiRef.current?.focus()
  }, [applyTopic, topicShownRef, chatInputApiRef])
  const removePendingRecord = useCallback((id: string) => setPendingRecords(list => list.filter(r => r.id !== id)), [])

  // The turn ended: waiting sends go out together (or back into the input).
  // 「伝える」 (shared/relay.ts): words another consultation passed here go as this consultation's next turn.
  const userId = useAuthStore(s => s.user?.id)
  const relayView = useLatestRef({ status, pendingApproval, currentInteraction, queuedSends: queuedSends.length, userId })
  const relay = useRelayDelivery({
    read: () => {
      const view = relayView.current
      const companyId = companyIdRef.current ?? null
      const conversationId = appSessionIdRef.current ?? null
      return {
        ready: historyReadyRef.current && !deletedRef.current && !unmountedRef.current,
        companyId, conversationId,
        running: view.status === 'submitted' || view.status === 'streaming',
        asksPerson: !!view.pendingApproval || !!view.currentInteraction,
        personWaiting: preparingSendsRef.current > 0 || view.queuedSends > 0 || editingMessagesRef.current.size > 0,
        messages: messagesRef.current,
        automatic: !!companyId && !!conversationId && !!view.userId && isAutomaticConsultation(companyId, view.userId, conversationId),
      }
    },
    send: offer => sendTurn(offer.text, undefined, undefined, undefined, undefined, undefined, true, true, undefined, offer).then(() => undefined),
    drop: async messageId => {
      const kept = messagesRef.current.filter(m => m.id !== messageId)
      setMessages(kept)
      return saveRef.current(kept, true)
    },
    dropSteerPart: partId => setMessages(current => withoutSteerParts(current, new Set([partId]))),
  })
  relayTurnFinishedRef.current = relay.turnFinished
  relayNextRef.current = relay.tryNext
  useQueuedSendFlush(steering, status, sendQueued, setMessages, chatInputApiRef, relay.tryNext)

  const running = status === 'submitted' || status === 'streaming'
  // ⌘F: 「この相談の中を探す」 in the shown tab (its older messages too: the list draws back to a hit).
  const [searchOpen, setSearchOpen] = useState(false)
  useEventListener<KeyboardEvent>(window, 'keydown', event => {
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'f') return
    event.preventDefault()
    setSearchOpen(true)
  }, { enabled: isShown && !kept })
  const revealHit = useCallback((messageId: string) => setReveal(r => ({ messageId, seq: (r?.seq ?? 0) + 1 })), [])
  // 「この相談は長くなっています」: judged between turns only (not per streamed chunk); 今はこのまま hides it for this tab.
  const [longHintDismissed, setLongHintDismissed] = useState(false)
  const settledMessages = running ? null : messages
  const longConsultation = useMemo(() => !!settledMessages && isLongConsultation(settledMessages), [settledMessages])
  // Something of the member's is on its way or waits on them: a turn runs, a send is still reading
  // its images (the composer is already empty), messages wait for the turn, or an approval or a
  // question is open. One rule for closing an automatic run's tab and for discarding a blank tab.
  const tabBusy = () => running || preparingSendsRef.current > 0 || queuedSends.length > 0 || !!pendingApproval || !!currentInteraction
  const offeredSuggestion = !running && !currentInteraction && !pendingApproval ? suggestions.promptSuggestion : null

  // What the tab holds, read live when an automatic run or its record ends (closing it must lose nothing).
  const readHold = () => ({
    ready: historyReadyRef.current && !deletedRef.current,
    conversationId: appSessionIdRef.current,
    draft: draftInputRef.current,
    unsent: unsentAttachmentsRef.current + pendingRecordsRef.current.length + (topicSwitch ? 1 : 0) + editingMessagesRef.current.size,
    // Not the hand-off receipt: every turn leaves one (its memo update goes on after a close).
    busy: tabBusy(),
    userMessageIds: messagesRef.current.filter(message => message.role === 'user').map(message => message.id),
    onlyAutomatic: messagesRef.current.every(message => message.role !== 'user' || isAutomaticStartMessage(message)),
    shown: isShown,
    lastReplyAsks: replyAsksTheMember(messagesRef.current),
  })
  // A kept conversation shows the lines the app wrote into its store while it is open (never into a streamed reply).
  useKeptAppLines({
    onStoredChange: kept?.onStoredChange,
    read: kept && currentCompany?.id ? () => kept.store.get(currentCompany.id, appSessionIdRef.current ?? '') : undefined,
    conversationId: kept ? currentSessionId : null,
    running: status === 'submitted' || status === 'streaming',
    ready: !isRestoringSession && historyReadyRef.current,
    setMessages,
    onAdded: lines => { for (const m of lines) if (!timestampsRef.current.has(m.id)) timestampsRef.current.set(m.id, new Date(m.timestamp)) },
  })
  useConsultationStatus({ tabId, conversationId: currentSessionId, isShown, status, approval: pendingApproval, interaction: currentInteraction, messages, waitingCards, rootPath: currentCompany?.rootPath, readHold })

  // Left for another conversation with nothing typed: the tab closes and the empty conversation goes.
  useDiscardBlankOnLeave({
    isShown,
    // A kept conversation is never discarded for being blank.
    companyId: kept ? undefined : currentCompany?.id,
    sessionId: currentSessionId,
    readLeft: () => ({
      ready: historyReadyRef.current && !deletedRef.current,
      hasMessages: messagesRef.current.some(message => message.id !== '1' || message.role === 'user'),
      draft: draftInputRef.current,
      attachments: unsentAttachmentsRef.current,
      busy: tabBusy() || !!handoffRequestRef.current,
    }),
    close: () => onLeftBlank?.(),
  })

  // 「確認をお願いします」 (ReviewRequestCard): the request in the latest reply waits for the member.
  const pendingReviewId = running ? undefined : pendingReviewOf(messages[messages.length - 1])?.id
  // ［大きく見る］［ページとして残す］ of a rich reply: only with a today folder (none in a consultation's own window). The
  // page, the company folder and which consultation go to main, which builds the path (replyPage:save).
  const replyPages = useMemo<ReplyPages | null>(() => (todayFolder ? {
    scope: () => `${companyIdRef.current ?? ''}|${appSessionIdRef.current ?? ''}`,
    save: async html => {
      const root = companyRootRef.current
      const folder = todayFolderRef.current?.()
      const companyId = companyIdRef.current
      const sessionId = appSessionIdRef.current
      if (!root || !folder || !companyId || !sessionId) return { success: false, error: '今日のフォルダが見つからないため、ページを残せません。' }
      return saveReplyPage(root, folder, { companyId, sessionId }, html)
    },
    stillThere: filePath => fileIsHere(filePath).catch(() => false),
  } : null), [todayFolder, companyIdRef, companyRootRef, todayFolderRef, appSessionIdRef])
  const openBrowserPcCard = openBrowserPcCardOf(messages)
  const reviewActions = useMemo<ReviewActions>(() => ({
    pendingId: pendingReviewId,
    openBrowserPcCard,
    // The app's fixed words (「この内容で進めて」, a card's answer): the person pressed, but these are not their own words.
    confirm: () => { void sendTurn(REVIEW_CONFIRM_MESSAGE) },
    requestChanges: () => chatInputApiRef.current?.focus(),
    say: (text: string) => { void sendTurn(text) },
    ...(status === 'submitted' || status === 'streaming' ? {
      live: { stop: () => { void stop() }, openSite: (host: string) => openBrowserSite(companyIdRef.current ?? '', host) },
    } : {}),
  }), [pendingReviewId, openBrowserPcCard, sendTurn, chatInputApiRef, status, stop, companyIdRef])

  // chat.insertText: the text goes into the composer. chat.newConsultation (e.g. a skill's 実行):
  // a new conversation, then its message is sent; waits for the history.
  useEffect(() => {
    // 「伝える」: a relay its pane opened this tab for; it waits here like one main sent to the tab (useRelayDelivery).
    if (inputRequest?.kind === 'relay') {
      if (!historyReadyRef.current) return
      onInputRequestConsumed?.()
      relay.take(inputRequest.offer)
      return
    }
    if (!isRestoringSession) relay.tryNext()
    // 「AI に直してもらう」: sent into this consultation in the member's place; only while nothing else runs here.
    if (inputRequest?.kind === 'inlineFix') {
      if (!isShown || !historyReadyRef.current) return
      onInputRequestConsumed?.()
      const { message, answer } = inputRequest
      if (tabBusy() || inlineFixRef.current) { answer({ ok: false, reason: 'busy' }); return }
      const waiting = { messageId: null as string | null, answer }
      inlineFixRef.current = waiting
      // The turn's end answers it (above); a send that never went out (its save failed) is answered here.
      void sendTurn(message, undefined, undefined, undefined, undefined, id => { waiting.messageId = id }, true, true)
        .catch(() => {})
        .finally(() => { if (inlineFixRef.current === waiting) { inlineFixRef.current = null; answer({ ok: false, reason: 'failed' }) } })
      return
    }
    if (inputRequest?.kind === 'pressedSend') {
      if (!historyReadyRef.current) return
      onInputRequestConsumed?.()
      const { text, wanted, answer } = inputRequest
      // Given back to its box meanwhile (not taken in time): nothing is sent.
      if (!wanted()) return
      if (tabBusy() || pressedSendRef.current) { answer({ ok: false, reason: 'busy' }); return }
      const waiting = { messageId: null as string | null, answer }
      pressedSendRef.current = waiting
      void sendTurn(text, undefined, undefined, undefined, undefined, id => { waiting.messageId = id }, false, true, 'press')
        .catch(() => {})
        // The turn's end answers it (above); a send that never went out (its save failed) is answered here.
        .finally(() => { if (pressedSendRef.current === waiting) { pressedSendRef.current = null; answer({ ok: false, reason: 'failed' }) } })
      return
    }
    if (inputRequest?.kind === 'appSend') {
      if (!historyReadyRef.current) return
      onInputRequestConsumed?.()
      const { text, messageId, answer } = inputRequest
      // Sent once: a message of that id here already (pressed twice, or sent before) sends nothing again; never an id that
      // reads as another consultation's relay (relay.ts) — the app's own words are not a relay.
      if (relayMarkOfId(messageId) || tabBusy() || pressedSendRef.current || messagesRef.current.some(m => m.id === messageId)) { answer({ ok: false, reason: 'busy' }); return }
      const waiting = { messageId: null as string | null, answer }
      pressedSendRef.current = waiting
      void sendTurn(text, undefined, undefined, undefined, undefined, id => { waiting.messageId = id }, true, true, undefined, undefined, messageId)
        .catch(() => {})
        .finally(() => { if (pressedSendRef.current === waiting) { pressedSendRef.current = null; answer({ ok: false, reason: 'failed' }) } })
      return
    }
    if (inputRequest?.kind === 'focusInput') {
      if (!isShown || !historyReadyRef.current) return
      onInputRequestConsumed?.()
      chatInputApiRef.current?.focus()
      return
    }
    if (inputRequest?.kind === 'revealMessage') {
      if (!isShown || !historyReadyRef.current) return
      onInputRequestConsumed?.()
      const { messageId } = inputRequest
      setReveal(r => ({ messageId, seq: (r?.seq ?? 0) + 1 }))
      return
    }
    if (inputRequest?.kind === 'insertQuote') {
      // After the saved conversation is back (its draft restored), so the quote goes above that draft, not under a restore.
      if (!isShown || !historyReadyRef.current) return
      const api = chatInputApiRef.current
      if (api?.replaceText(withQuote(inputRequest.quote, api.getValue()))) onInputRequestConsumed?.()
      return
    }
    if (isShown && inputRequest?.kind === 'insertText') {
      if (inputRequest.text && chatInputApiRef.current?.replaceText(inputRequest.text)) onInputRequestConsumed?.()
      return
    }
    // Not shown on purpose: the tab is fresh, so its own conversation id is the one the claim names.
    if (inputRequest?.kind === 'aiTurn') {
      if (!historyReadyRef.current) return
      const { step, title, minutesId, claim, onSent } = inputRequest
      onInputRequestConsumed?.()
      const conversationId = appSessionIdRef.current
      if (!conversationId || !agentCan(authMode, 'recordActions')) { void claim(''); return }
      void claim(conversationId).then(claimed => {
        if (!claimed || appSessionIdRef.current !== conversationId) return
        const { message } = claimed
        customTitleRef.current = { title, auto: false }
        titleGenerationDoneRef.current = true
        onTitleChange?.(title)
        if (minutesId) minutesIdRef.current = minutesId
        aiTurnStepRef.current = step
        void sendTurn(message, undefined, undefined, undefined, undefined, onSent, true)
      })
      return
    }
    // Not shown either: the same fresh tab as 「AI の番」's, without its step (an ordinary consultation's tools).
    if (inputRequest?.kind === 'hiddenStart') {
      if (!historyReadyRef.current) return
      const { title, claim } = inputRequest
      onInputRequestConsumed?.()
      const conversationId = appSessionIdRef.current
      if (!conversationId) { void claim(''); return }
      void claim(conversationId).then(claimed => {
        if (!claimed || appSessionIdRef.current !== conversationId) return
        customTitleRef.current = { title, auto: false }
        titleGenerationDoneRef.current = true
        onTitleChange?.(title)
        // The 件 it was handed for (memo 62): its main topic, so 「この件を相談する」 finds it later.
        if (claimed.topicRecordId) setTopic(claimed.topicRecordId)
        void sendTurn(claimed.message, undefined, undefined, undefined, undefined, undefined, true)
      })
      return
    }
    if (!isShown || !historyReadyRef.current || inputRequest?.kind !== 'newConsultation') return
    const { message, title, minutesId, topicRecordId, pluginStep, instruction, onSent, skill } = inputRequest
    onInputRequestConsumed?.()
    // Reading minutes needs the minutes' actions (registry recordActions): Codex only reads.
    if (minutesId && !agentCan(authMode, 'recordActions')) { setHistoryError(MINUTES_NEEDS_CLAUDE_TEXT); return }
    startNewChat().then(started => {
      if (!started) return
      if (title) {
        customTitleRef.current = { title, auto: false }
        titleGenerationDoneRef.current = true
        onTitleChange?.(title)
      }
      if (minutesId) minutesIdRef.current = minutesId
      if (topicRecordId) setTopic(topicRecordId)
      setPendingRecords([])
      setTopicSwitch(null)
      if (pluginStep) pluginStepRef.current = pluginStep
      chosenSkillRef.current = skill ?? null
      const conversationId = appSessionIdRef.current
      if (message) void sendTurn(message, undefined, undefined, undefined, instruction, onSent && conversationId ? messageId => onSent({ tabId, conversationId, messageId }) : undefined, true)
    })
  }, [inputRequest, isRestoringSession, isShown, chatInputApiRef])

  // Edit message handler: resend from the edited message onward (sendTurn),
  // keeping the edited message's file references.
  // Reads through refs so the callback keeps its identity while streaming;
  // depending on `messages` re-rendered every MessageItem per chunk.
  const sendTurnRef = useRef(sendTurn)
  sendTurnRef.current = sendTurn
  const referenceFilesRef = useRef(messageReferenceFiles)
  referenceFilesRef.current = messageReferenceFiles
  // 「やり直す」 is a press of the person's too: their last words are asked a fresh mark (the first was used by its turn).
  const handleRegenerate = useCallback(async () => {
    const last = [...messagesRef.current].reverse().find(message => message.role === 'user')
    const text = last ? latestMemberText([last as ConversationMessage]) : ''
    const company = companyIdRef.current
    const conversation = appSessionIdRef.current
    const mark = text.trim() && company && conversation ? await markOwnWords(company, conversation, text) : null
    if (unmountedRef.current || appSessionIdRef.current !== conversation) return
    pendingOwnWordsMarksRef.current = mark ? [mark] : []
    await regenerate()
  }, [messagesRef, companyIdRef, appSessionIdRef, unmountedRef, regenerate])
  const handleEditMessage = useCallback((messageId: string, newText: string) => {
    void sendTurnRef.current(newText, undefined, referenceFilesRef.current.get(messageId), messageId, undefined, undefined, undefined, undefined, 'press')
  }, [])

  // What the consultation is about, when the app started it with an instruction (shown instead of that
  // message). It is the first message after the greeting: only the head is looked at, per streamed chunk.
  const instructionShown = useMemo(() => {
    for (const message of messages.slice(0, 3)) {
      const found = message.role === 'user' ? appInstructionOf(message) : null
      if (found) return found
    }
    return null
  }, [messages])

  // The topic this new consultation started with (the record open in the middle), until the member's first message:
  // a proposal by the input, not yet the consultation's heading (also when a restored draft brought it back). A dropped
  // record's topic stays under the header.
  const topicBeforeFirstMessage = !!topicShown && topicShown === (initialTopicRecordId ?? restoredStartTopic) && !messages.some(message => message.role === 'user')
  const removeTopic = useCallback(() => {
    const sessionId = appSessionIdRef.current
    setTopic(null)
    if (currentCompany?.id && sessionId) void patchChatSession(currentCompany.id, sessionId, { topicRecordId: null }).catch(() => {})
  }, [setTopic, appSessionIdRef, currentCompany?.id])

  // 「仕事を説明する」's fixed words go beside whatever the member is typing; their draft is never cleared or replaced.
  const sendBesideComposer = useCallback((text: string): Promise<boolean> => new Promise(resolve => {
    // In a quiet turn the answer is known once the synchronous save has taken the message (onCreated); while the AI works,
    // sendTurn's true means the words were taken into the waiting sends. A failed save answers false, so the press may try again.
    void sendTurn(text, undefined, undefined, undefined, undefined, () => resolve(true), false, true, 'press')
      .then(ok => resolve(ok))
      .catch(() => resolve(false))
  }), [sendTurn])
  const startWorkStory = useCallback(() => { void sendBesideComposer(WORK_STORY_START_MESSAGE) }, [sendBesideComposer])
  // The usage meter, the model switch and 仕事の説明's small entrance in the input's row. Memoised: ChatInput is,
  // and a streamed chunk re-renders this tab.
  const composerTools = useMemo(() => <>
    {workStories && workStoryComposer && <WorkStoryComposerButton disabled={isRestoringSession || models.agentUnavailable} onPress={startWorkStory} />}
    {hasRateLimits(authMode) && <RateLimitMeter provider={authMode} size="compact" />}
    <ModelMenu authMode={authMode} codexStatus={codexStatus} models={models} modelLocked={modelLocked} replyStyle={replyStyle} onReplyStyle={setReplyStyle} />
  </>, [workStories, workStoryComposer, isRestoringSession, models, startWorkStory, authMode, codexStatus, modelLocked, replyStyle, setReplyStyle])

  // A kept conversation never goes on by itself: a turn that failed, or one the app closed in the middle of (the member's
  // words are last, with no reply), shows 止まりました until the member presses ［続ける］.
  const lastMessage = messages[messages.length - 1]
  // The turn failed because Anthropic no longer accepts the Claude login: the sign-in card shows in the error's place
  // (outside the chat panel, where nobody can sign in, the error's words show as they are).
  const loginRejected = !!signInState && status === 'error' && isClaudeLoginRejectedText(error?.message)
  // An automatic 「AI の番」 run is sent again by its runner (its claim and narrowed tools), never by a plain resend here.
  const automaticStart = loginRejected && (messages.some(message => message.role === 'user' && isAutomaticStartMessage(message))
    || (!!companyIdRef.current && !!appSessionIdRef.current && !!userId && isAutomaticConsultation(companyIdRef.current, userId, appSessionIdRef.current)))
  const stoppedTurn = !!kept && !running && !isRestoringSession && historyReadyRef.current && queuedSends.length === 0
    && (status === 'error' || (status === 'ready' && lastMessage?.role === 'user' && !appLineOf(lastMessage)))
  const continueTurn = useCallback(() => {
    void kept?.beforeContinue().then(go => { if (go) void handleRegenerate() })
  }, [kept, handleRegenerate])

  const workStoryOfferActions = useMemo(() => ({ enabled: workStories && workStoryComposer, say: sendBesideComposer }), [workStories, workStoryComposer, sendBesideComposer])
  const messagesArea = isRestoringSession ? (
    <div className="flex-1 flex items-center justify-center">
      <CircleNotch size={24} className="text-ink-muted animate-spin" />
    </div>
  ) : (
    <WorkStoryOfferContext.Provider value={workStoryOfferActions}>
    <ReviewActionsContext.Provider value={reviewActions}>
      <CardWaitContext.Provider value={cardWait}>
      <ReplyPagesContext.Provider value={replyPages}>
      <ChatFollowContext.Provider value={followIfFollowing}>
      <AppLineExtraContext.Provider value={kept?.appLineExtra ?? null}>
      <MessageList
        messages={messages}
        status={status}
        messagesEndRef={messagesEndRef}
        containerRef={messagesContainerRef}
        timestamps={timestampsRef.current}
        messageImages={messageImages}
        messageReferenceFiles={messageReferenceFiles}
        onRegenerate={handleRegenerate}
        onEditSubmit={handleEditMessage}
        onEditingChange={handleEditingChange}
        assistant={kept?.assistant}
        linesAfter={kept?.linesAfter}
        {...(kept?.foldNotes ? { foldNotes: { stoppedReplyIds } } : {})}
        reveal={reveal}
        {...(kept?.emptyHint ? { emptyHint: kept.emptyHint } : {})}
      />
      </AppLineExtraContext.Provider>
      </ChatFollowContext.Provider>
      </ReplyPagesContext.Provider>
      </CardWaitContext.Provider>
    </ReviewActionsContext.Provider>
    </WorkStoryOfferContext.Provider>
  )

  // ============================================================================
  // Render
  // ============================================================================

  return (
    <div className="h-full flex flex-col bg-white dark:bg-zinc-900">
      {/* Header */}
      <ChatHeader
        title={title || t('chat.newChat')}
        status={status}
        onStop={stop}
        onNewChat={standalone ? undefined : onNewTab || (() => { void startNewChat().then(started => { if (started) setTitle('') }) })}
        onToggleSidebar={standalone ? undefined : onToggleSidebar}
        sidebarOpen={sidebarOpen}
        onShowSettings={onShowSettings}
        onOpenInWindow={onOpenInWindow ? () => { if (currentSessionId) onOpenInWindow(currentSessionId) } : undefined}
        openInWindowBlocked={running || !!pendingApproval || !!currentInteraction}
        onShowHandoff={!kept && currentCompany?.id && appSessionIdRef.current ? () => handoffRef.current?.open() : undefined}
      />
      {!kept && currentCompany?.id && appSessionIdRef.current && <HandoffControl ref={handoffRef} companyId={currentCompany.id} sessionId={appSessionIdRef.current} active={isShown} />}
      {searchOpen && !kept && <Suspense fallback={null}><ConversationSearchBar messages={messages} containerRef={messagesContainerRef} onReveal={revealHit} onClose={() => setSearchOpen(false)} /></Suspense>}
      {kept?.strip}


      {/* The topic chip says the same as a task's instruction chip, with × (consultation-task.ts). A new consultation's
          starting topic sits above the input instead until the first message (on by default). */}
      {topicShown && currentCompany?.id && !topicBeforeFirstMessage
        ? <TopicChip companyId={currentCompany.id} recordId={topicShown} otherLinkIds={otherLinkIds} fallbackTitle={instructionShown?.recordId === topicShown ? instructionShown.title : undefined} onRemove={removeTopic} />
        : null}
      {instructionShown && !(topicShown && instructionShown.kind === 'task' && instructionShown.recordId === topicShown) && <AppInstructionChip instruction={instructionShown} />}

      {historyError && (
        <div role="alert" className="px-4 py-2 text-sm text-danger-text bg-danger-bg">
          {historyError}
        </div>
      )}
      {/* Error Banner */}
      {status === 'error' && error && (loginRejected ? (
        <div className="flex-shrink-0 px-3 pt-2">
          <ClaudeLoginRejectedCard onRetry={automaticStart ? undefined : () => void handleRegenerate()} />
        </div>
      ) : (
        <div className="flex-shrink-0 px-4 py-2 bg-danger-bg border-b border-danger-border">
          <div className="text-sm text-danger-text">
            {chatErrorText(error.message, e => t('chat.errorOccurred', { error: e }))}
          </div>
        </div>
      ))}

      {/* A kept conversation's turn that stopped (an error, or the app closed mid-turn) waits for the member's press. */}
      {stoppedTurn && (
        <div className="flex-shrink-0 px-3 pt-2">
          <Callout tone="failed" title="止まりました" action={<Button size="sm" onClick={continueTurn}>続ける</Button>}>
            自分では続けません。［続ける］を押すと、覚えていることを渡し直してから続きを進めます。
          </Callout>
        </div>
      )}

      {/* Messages Area */}
      {kept ? <div className="relative flex min-h-0 flex-1 flex-col"><CardAnsweredContext.Provider value={kept.onCardAnswered ?? null}>{messagesArea}</CardAnsweredContext.Provider>{kept.overlay}</div> : messagesArea}
      {waitingAway && isShown && (
        <div className="relative">
          <Button size="sm" variant="primary" className="absolute bottom-2 left-1/2 -translate-x-1/2 whitespace-nowrap shadow-card" onClick={showWaiting}>{WAITING_CARD_AWAY}</Button>
        </div>
      )}

      {models.agentUnavailable && (
        <div role="alert" className="px-4 py-2 text-sm text-amber-700 dark:text-amber-300">
          {codexStatus.error || 'Codexの接続を確認してください。'}
          <button onClick={onShowSettings} className="ml-2 underline">設定を開く</button>
        </div>
      )}
      {/* Tool Approval Banner (above input) */}
      {currentInteraction && <AgentInteractionCard key={currentInteraction.id} request={currentInteraction} onRespond={response => respondToInteraction(currentInteraction.id, response)} />}
      {pendingApproval && (
        <ToolApprovalBanner
          request={pendingApproval}
          rootPath={currentCompany?.rootPath}
          onRespond={respondToApproval}
        />
      )}

      {/* Input Area */}
      <div className="flex-shrink-0">
        {/* Only where the agent keeps a hand-off memo, and carrying on only where the new one can read it (registry). */}
        {longConsultation && !longHintDismissed && !kept && agentCan(authMode, 'handoff') && (
          <LongConsultationHint
            onShowMemo={currentCompany?.id && appSessionIdRef.current ? () => handoffRef.current?.open() : undefined}
            onCarryOn={standalone || !onNewTab || !agentCan(authMode, 'references') || !appSessionIdRef.current ? undefined : () => {
              const from = appSessionIdRef.current
              if (!from) return
              const text = carryOnText(title || t('chat.newChat'), from)
              onNewTab()
              void runCommand('chat.insertText', { text, pane: paneId })
            }}
            onDismiss={() => setLongHintDismissed(true)}
          />
        )}
        {queuedChips.items.length > 0 && <Suspense fallback={null}><QueuedSendChips {...queuedChips} /></Suspense>}
        <div className="px-3 pt-1 pb-3">
          <ChatInput
            initialDraft={draftInputRef.current}
            onDraftChange={handleDraftChange}
            voiceActive={isShown}
            voicePane={paneId}
            voiceScope={appSessionIdRef.current ?? ''}
            onSend={handleSend}
            disabled={isRestoringSession || !historyReadyRef.current || deletedRef.current || models.agentUnavailable}
            placeholder={running ? t(agentCan(authMode, 'steering') ? 'chat.inputPlaceholderWorking' : 'chat.inputPlaceholderQueued') : kept?.placeholder ?? t('chat.inputPlaceholder')}
            hint={offeredSuggestion ? t('chat.suggestionHint') : undefined}
            tools={composerTools}
            onCompositionStateChange={handleInputCompositionStateChange}
            onInputActivity={handleInputActivity}
            slashCommands={slashCommands}
            apiRef={chatInputApiRef}
            suggestion={offeredSuggestion}
            onSuggestionCleared={suggestions.clearPromptSuggestion}
            onAttachmentsChange={handleAttachmentsChange}
            onDropRecord={currentCompany?.id && !kept ? handleDropRecord : undefined}
            pendingRecords={pendingRecords}
            onRemoveRecord={removePendingRecord}
            above={topicSwitch && topicShown && currentCompany?.id
              ? <TopicSwitchAsk companyId={currentCompany.id} fromRecordId={topicShown} to={topicSwitch} onSwitch={() => applyTopic(topicSwitch.id)} onKeep={() => setTopicSwitch(null)} />
              : topicBeforeFirstMessage && topicShown && currentCompany?.id
                ? <TopicChip place="composer" companyId={currentCompany.id} recordId={topicShown} onRemove={removeTopic} />
                : null}
          />
        </div>
      </div>
    </div>
  )
})
