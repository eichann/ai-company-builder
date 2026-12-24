// Over 300 lines: MessageList, MessageItem and UserMessageBubble change together (the windowed list and its items).
import { Fragment, useState, useEffect, useLayoutEffect, useRef, memo, useContext, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { UIMessage } from 'ai'
import { Sparkle, CaretUp, File, PencilSimple, ArrowCounterClockwise, ListChecks } from '@phosphor-icons/react'
import { useAppStore } from '../../../stores/appStore'
import { AssistantMessageParts } from './MessageParts'
import { earlierAnchor, windowStartShowing } from '../messageWindow'
import { appInstructionOf } from '../../../../shared/app-instruction'
import { appLineOf } from '../../../../shared/own-words'
import { AUTOMATIC_START_SHOWN } from '../../../../shared/automatic-start'
import { isAutomaticStartMessage } from '../chatSessionMessages'
import { droppedRecordsOf } from '../../../../shared/record-drop'
import { relayMarkOf } from '../../../../shared/relay'
import { RelayedMessage } from './RelayedMessage'
import { AppLineExtraContext } from '../app-line-extra'
import { droppedRecordLine } from '../recordDrop'
import { PRIMARY_ACTION } from '../../../shared/ui/buttonStyles'
import { THING_NAMES } from '../../../../shared/thing-words'

// The conversation's messages: only the latest are rendered (messageWindow.ts;
// 「以前のメッセージを表示」 keeps the reading position), each one memoised, and
// older ones skip layout while off screen (content-visibility).

function ThinkingIndicator() {
  return (
    <div className="flex items-center gap-1.5 py-1">
      <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse-soft" style={{ animationDelay: '0ms' }} />
      <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse-soft" style={{ animationDelay: '300ms' }} />
      <span className="w-1.5 h-1.5 rounded-full bg-primary animate-pulse-soft" style={{ animationDelay: '600ms' }} />
    </div>
  )
}

// Tool rows, subagent groups, thinking and text parts: see MessageParts.tsx.

// ============================================================================
// User Message Bubble (with edit support)
// ============================================================================

function UserMessageBubble({
  message,
  images,
  referenceFiles,
  canEdit,
  onEditSubmit,
  onEditingChange,
}: {
  message: UIMessage
  images?: string[]
  referenceFiles?: string[]
  canEdit: boolean
  onEditSubmit?: (messageId: string, newText: string) => void
  /** An edit opened or closed: the conversation counts it as unsent words (nothing closes the tab under it). */
  onEditingChange?: (messageId: string, editing: boolean) => void
}) {
  const { t } = useTranslation()
  const [isEditing, setIsEditing] = useState(false)
  const [editText, setEditText] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [showAllFiles, setShowAllFiles] = useState(false)
  const VISIBLE_FILE_COUNT = 3

  const originalText = message.parts
    .filter((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text')
    .map(p => p.text)
    .join('')

  const startEdit = () => {
    setEditText(originalText)
    setIsEditing(true)
  }

  useEffect(() => {
    onEditingChange?.(message.id, isEditing)
    if (isEditing && textareaRef.current) {
      textareaRef.current.focus()
      textareaRef.current.setSelectionRange(editText.length, editText.length)
    }
  }, [isEditing])

  const submitEdit = () => {
    const trimmed = editText.trim()
    if (trimmed && trimmed !== originalText && onEditSubmit) {
      onEditSubmit(message.id, trimmed)
    }
    setIsEditing(false)
  }

  const handleEditKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setIsEditing(false)
    }
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      submitEdit()
    }
  }

  if (isEditing) {
    return (
      <div className="animate-fade-in">
        <textarea
          ref={textareaRef}
          value={editText}
          onChange={(e) => setEditText(e.target.value)}
          onKeyDown={handleEditKeyDown}
          className="w-full rounded-2xl rounded-br-md px-4 py-3 text-[14px] leading-relaxed bg-selected-bg text-text border border-selected-border resize-y outline-none focus:border-focus-border min-h-[60px] max-h-[200px]"
          rows={3}
        />
        <div className="flex justify-end gap-2 mt-1.5">
          <button
            onClick={() => setIsEditing(false)}
            className="px-3 py-1 text-xs rounded-md text-gray-500 dark:text-zinc-400 hover:bg-gray-100 dark:hover:bg-zinc-800 transition-colors"
          >
            {t('chat.cancelEdit')}
          </button>
          <button
            onClick={submitEdit}
            disabled={!editText.trim() || editText.trim() === originalText}
            className={`px-3 py-1 text-xs rounded-md disabled:cursor-not-allowed transition-colors ${PRIMARY_ACTION}`}
          >
            {t('chat.resend')}
          </button>
        </div>
      </div>
    )
  }

  const droppedRecords = droppedRecordsOf(message)
  return (
    <div className="group relative">
      {/* Records dropped on the input that went to the AI with this message (record-drop.ts). */}
      {droppedRecords.length > 0 && (
        <div className="mb-1.5 flex flex-col items-end gap-1" data-dropped-records>
          {droppedRecords.map(r => (
            <span key={r.id} className="inline-flex max-w-full items-center gap-1 px-2 py-0.5 rounded-md text-caption font-normal bg-selected-bg text-selected-text border border-selected-border">
              <ListChecks size={10} className="flex-shrink-0" aria-hidden />
              <span className="truncate">{droppedRecordLine(r, true)}</span>
            </span>
          ))}
        </div>
      )}
      {/* Reference files indicator */}
      {referenceFiles && referenceFiles.length > 0 && (
        <div className="mb-1.5 flex justify-end">
          <div className="flex flex-wrap justify-end gap-1 max-w-[85%]">
            {(showAllFiles ? referenceFiles : referenceFiles.slice(0, VISIBLE_FILE_COUNT)).map((filePath, i) => (
              <span
                key={i}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-caption font-normal bg-selected-bg text-selected-text border border-selected-border"
                title={filePath}
              >
                <File size={10} className="flex-shrink-0" />
                <span className="truncate max-w-[150px]">{filePath.split('/').pop()}</span>
              </span>
            ))}
            {referenceFiles.length > VISIBLE_FILE_COUNT && !showAllFiles && (
              <button
                onClick={() => setShowAllFiles(true)}
                className="inline-flex items-center px-2 py-0.5 rounded-md text-caption font-normal bg-selected-bg text-selected-text hover:bg-selected-bg-hover transition-colors"
              >
                +{referenceFiles.length - VISIBLE_FILE_COUNT}
              </button>
            )}
            {showAllFiles && referenceFiles.length > VISIBLE_FILE_COUNT && (
              <button
                onClick={() => setShowAllFiles(false)}
                className="inline-flex items-center px-2 py-0.5 rounded-md text-caption font-normal bg-selected-bg text-selected-text hover:bg-selected-bg-hover transition-colors"
              >
                <CaretUp size={10} />
              </button>
            )}
          </div>
        </div>
      )}
      {/* The member's own words: a quiet bubble on the right; the AI's reply is plain text (MessageParts). */}
      <div data-user-bubble className="relative rounded-card px-4 py-2.5 text-[14px] leading-relaxed bg-surface-sunken text-text">
        {images && images.length > 0 && (
          <div className="flex gap-1.5 mb-2 flex-wrap">
            {images.map((url, i) => (
              <img
                key={i}
                src={url}
                alt=""
                className="w-20 h-20 object-cover rounded-control border border-[color:var(--color-border)]"
              />
            ))}
          </div>
        )}
        <div className="relative whitespace-pre-wrap break-words">
          {originalText}
        </div>
      </div>
      {canEdit && (
        <button
          onClick={startEdit}
          className="absolute -left-8 top-1/2 -translate-y-1/2 p-1 rounded-md opacity-0 group-hover:opacity-100 text-gray-400 hover:text-gray-600 dark:hover:text-zinc-300 hover:bg-gray-100 dark:hover:bg-zinc-800 transition-all"
          title={t('chat.edit')}
        >
          <PencilSimple size={14} />
        </button>
      )}
    </div>
  )
}

// ============================================================================
// Message Component (Parts-based rendering)
// ============================================================================

interface MessageItemProps {
  message: UIMessage
  isStreaming: boolean
  timestamp?: Date
  images?: string[]
  referenceFiles?: string[]
  isLastAssistant?: boolean
  canRegenerate?: boolean
  onRegenerate?: () => void
  canEdit?: boolean
  onEditSubmit?: (messageId: string, newText: string) => void
  onEditingChange?: (messageId: string, editing: boolean) => void
  /** Skip layout and paint while scrolled out of view (older messages only). */
  deferOffscreen?: boolean
  /** Who answers, in place of 「アシスタント」 and the sparkle (a kept conversation's own name and face). */
  assistant?: AssistantLook
  /** Brought into view just now (a card 「頼んだこと」 opened): ringed for a moment. */
  marked?: boolean
  /** The AI's in-between words fold into 「作業メモ」 (`MessageList`'s `foldNotes`); `stopped`: this reply's turn stopped. */
  foldNotes?: boolean
  stopped?: boolean
  /** The reply has ended and its work folds into one line (「作業の見え方：まとめだけ」, `AssistantMessageParts` `foldWork`). */
  foldWork?: boolean
}

/** A conversation's own answerer: its name and face over each reply. */
export interface AssistantLook { name: string; icon: ReactNode }

/** A line the app put into the conversation (own-words.ts `appLineOf`): not the member's words, and the AI does not run on it. */
function AppLine({ message }: { message: UIMessage }) {
  const text = message.parts.filter((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text').map(p => p.text).join('')
  // The kept conversation's own addition (とまり's: what the line is about, read now), under the app's words.
  const extra = useContext(AppLineExtraContext)?.(message.id) ?? null
  return (
    <div data-app-line className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-control border border-dashed border-[color:var(--color-border)] px-3 py-1.5 text-small">
      <span className="text-caption font-normal text-text-subtle">アプリより</span>
      <span className="min-w-0 flex-1 text-text-muted">{text}</span>
      {extra && <div data-app-line-extra className="w-full">{extra}</div>}
    </div>
  )
}

const MessageItem = memo(function MessageItem({ message, isStreaming, timestamp, images, referenceFiles, isLastAssistant, canRegenerate, onRegenerate, canEdit, onEditSubmit, onEditingChange, deferOffscreen, assistant, marked, foldNotes, stopped, foldWork }: MessageItemProps) {
  const { t } = useTranslation()
  const isUser = message.role === 'user'
  const relayMark = isUser ? relayMarkOf(message) : null
  const markdownRender = useAppStore((s) => s.chatMarkdownRender)
  // The app's instruction to the AI is not the member's words: the chat's chip names it instead (app-instruction.ts).
  if (isUser && appInstructionOf(message)) return null
  if (appLineOf(message)) return <AppLine message={message} />
  // The app's automatic start is its instructions to the AI (tool names, versions): one quiet line in its place (FB #55).
  if (isAutomaticStartMessage(message)) return <p data-automatic-start className="text-center text-caption font-normal text-text-subtle">{AUTOMATIC_START_SHOWN}</p>

  return (
    // content-visibility: older messages scrolled out of view skip layout and
    // paint (their last rendered height is remembered). The latest ones never
    // do: opening a conversation scrolls to the bottom, and estimated heights
    // there would leave it short of the end.
    <div data-message-marked={marked ? '' : undefined} className={`animate-slide-up ${deferOffscreen ? '[content-visibility:auto] [contain-intrinsic-size:auto_160px]' : ''} ${isUser ? 'flex justify-end' : ''} ${marked ? 'rounded-card ring-2 ring-focus-ring' : ''}`}>
      {/* Assistant replies use the full row (the list's px-4 gutter on both
          sides); only the member's own bubbles stay narrower, aligned right. */}
      <div className={isUser ? 'max-w-[85%] ml-auto' : 'min-w-0'}>
        {/* Role indicator for assistant */}
        {!isUser && <AssistantName assistant={assistant} label={t('chat.assistant')} />}

        {/* Parts rendering for assistant */}
        {!isUser && <AssistantMessageParts parts={message.parts} isStreaming={isStreaming} markdown={markdownRender} foldWork={!!foldWork} {...(foldNotes ? { foldNotes: { stopped: !!stopped } } : {})} />}

        {/* Words another consultation passed here (「とまりが伝えました」, shared/relay.ts): never drawn as the member's own. */}
        {isUser && relayMark && <RelayedMessage message={message} mark={relayMark} />}

        {/* User message */}
        {isUser && !relayMark && (
          <UserMessageBubble
            message={message}
            images={images}
            referenceFiles={referenceFiles}
            canEdit={!!canEdit}
            onEditSubmit={onEditSubmit}
            onEditingChange={onEditingChange}
          />
        )}

        {/* Timestamp + action buttons */}
        {timestamp && (
          <div className={`mt-1.5 flex items-center gap-1 text-caption font-normal text-text-subtle ${isUser ? 'justify-end' : ''}`}>
            <span>{timestamp.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}</span>
            {!isUser && isLastAssistant && canRegenerate && (
              <button
                onClick={onRegenerate}
                className="p-0.5 rounded-small hover:bg-gray-100 dark:hover:bg-zinc-800 text-gray-400 hover:text-gray-600 dark:hover:text-zinc-300 transition-colors"
                title={t('chat.regenerate')}
              >
                <ArrowCounterClockwise size={12} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
})


// ============================================================================
// Message List Component
// ============================================================================

interface MessageListProps {
  messages: UIMessage[]
  status: string
  messagesEndRef: React.RefObject<HTMLDivElement>
  containerRef: React.RefObject<HTMLDivElement>
  timestamps: Map<string, Date>
  messageImages: Map<string, string[]>
  messageReferenceFiles: Map<string, string[]>
  onRegenerate?: () => void
  onEditSubmit?: (messageId: string, newText: string) => void
  onEditingChange?: (messageId: string, editing: boolean) => void
  /** A kept conversation's own answerer (its name and face over the replies). */
  assistant?: AssistantLook
  /** A thin line after a message (by its id; '' = before the first): 「ここで覚え直しました」. */
  linesAfter?: ReadonlyMap<string, string>
  /** What an empty conversation says instead of `EMPTY_CONVERSATION_HINT`. */
  emptyHint?: string
  /** Under that hint (`EmptyConversationSlot`, drawn by the conversation). */
  emptyExtra?: ReactNode
  /** A message to bring into view and mark for a moment (a card 「頼んだこと」 opened); a new `seq` asks again. */
  reveal?: { messageId: string; seq: number } | null
  /**
   * The AI's words between its tool calls fold into 「作業メモ」 and only a finished reply's answer shows
   * (`reply-answer.ts`; とまり's conversation, `KeptConversation.foldNotes`). `stoppedReplyIds`: the replies whose turn stopped.
   */
  foldNotes?: { stoppedReplyIds: ReadonlySet<string> }
}

/** Who answers: the sparkle and 「アシスタント」, or the conversation's own answerer. */
function AssistantName({ assistant, label }: { assistant?: AssistantLook; label: string }) {
  return (
    <div className="flex items-center gap-2 mb-2">
      {assistant ? assistant.icon : <div className="w-5 h-5 rounded-small bg-primary flex items-center justify-center">
        <Sparkle size={11} weight="fill" className="text-on-primary" />
      </div>}
      <span className="text-caption font-normal text-text-muted">{assistant ? assistant.name : label}</span>
    </div>
  )
}

/** A thin dividing line with words (「ここで覚え直しました」). */
function DividerLine({ text }: { text: string }) {
  return (
    <div data-divider className="flex items-center gap-2 text-caption font-normal text-text-subtle">
      <span className="h-px flex-1 bg-[var(--color-border)]" />{text}<span className="h-px flex-1 bg-[var(--color-border)]" />
    </div>
  )
}

/**
 * What an empty conversation says (owner decision 2026-11-28, 20番-8): where to write, and that it stays as a
 * consultation in the list. Under the greeting, only until the member's first message.
 */
export const EMPTY_CONVERSATION_HINT = `聞きたいことを下に書いてください。話した内容は「${THING_NAMES.consultation}」として残り、一覧からいつでも続きを開けます。`

/** How long a message brought into view stays marked. */
const REVEAL_MARK_MS = 2_500

/** The latest messages are always laid out (see MessageItem's content-visibility). */
const ALWAYS_RENDERED_MESSAGES = 20

export const MessageList = memo(function MessageList({
  messages,
  status,
  messagesEndRef,
  containerRef,
  timestamps,
  messageImages,
  messageReferenceFiles,
  onRegenerate,
  onEditSubmit,
  onEditingChange,
  assistant,
  linesAfter,
  emptyHint = EMPTY_CONVERSATION_HINT,
  emptyExtra,
  reveal = null,
  foldNotes,
}: MessageListProps) {
  const { t } = useTranslation()

  // Find the last assistant message index (for regenerate button)
  const lastAssistantIndex = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'assistant') return i
    }
    return -1
  })()

  const canRegenerate = (status === 'ready' || status === 'error') && messages.length > 1
  // 「作業の見え方」: a reply's work folds once the reply has ended; the last one while its turn runs or failed stays whole.
  const workView = useAppStore(s => s.chatWorkView)
  const canEdit = status === 'ready'

  // Only the latest messages are rendered (messageWindow.ts).
  const [anchorId, setAnchorId] = useState<string | null>(null)
  const start = windowStartShowing(messages, anchorId, reveal?.messageId ?? null)
  // Anchor the window on its first message's id (adjusted while rendering), so streaming appends.
  const startId = messages[start]?.id ?? null
  if (startId !== anchorId) setAnchorId(startId)
  // Keep what the member is reading in place when earlier messages are added above it.
  const scrollRestoreRef = useRef<{ height: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const restore = scrollRestoreRef.current
    const container = containerRef.current
    if (!restore || !container) return
    scrollRestoreRef.current = null
    container.scrollTop = restore.top + (container.scrollHeight - restore.height)
  }, [start, containerRef])
  // A message asked to be shown: scrolled to (the window already reaches it) and marked until it fades.
  const [marked, setMarked] = useState<string | null>(null)
  useLayoutEffect(() => {
    if (!reveal) return
    const target = containerRef.current?.querySelector(`[data-revealed-message="${CSS.escape(reveal.messageId)}"]`)
    if (!target) return
    target.scrollIntoView({ block: 'start' })
    setMarked(reveal.messageId)
    const fade = window.setTimeout(() => setMarked(null), REVEAL_MARK_MS)
    return () => window.clearTimeout(fade)
  }, [reveal, containerRef])
  const showEarlier = () => {
    const container = containerRef.current
    if (container) scrollRestoreRef.current = { height: container.scrollHeight, top: container.scrollTop }
    setAnchorId(earlierAnchor(messages, start))
  }

  // `relative`: the list is the containing block of anything absolutely positioned in it (a
  // card's `sr-only` text). Without it such an element was laid out against the page at the
  // list's unscrolled offset and the whole window painted shifted (tests/ui/chat-panel.spec.ts).
  return (
    <div ref={containerRef} className="relative flex-1 overflow-auto px-4 py-6 space-y-6">
      {start > 0 && (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={showEarlier}
            className="rounded-control border border-gray-300 dark:border-zinc-700 bg-white dark:bg-zinc-800 px-3 py-1.5 text-xs font-medium text-gray-600 dark:text-zinc-300 hover:bg-gray-100 dark:hover:bg-zinc-700 focus-visible:outline-focus-ring"
          >
            {t('chat.showEarlierMessages', { n: start })}
          </button>
        </div>
      )}
      {start === 0 && linesAfter?.get('') && <DividerLine text={linesAfter.get('')!} />}
      {messages.slice(start).map((message, offset) => {
        const index = start + offset
        const after = linesAfter?.get(message.id)
        return (
        <Fragment key={message.id}>
        {reveal?.messageId === message.id && <span data-revealed-message={message.id} aria-hidden className="block h-0" />}
        <MessageItem
          message={message}
          isStreaming={
            status === 'streaming' &&
            index === messages.length - 1 &&
            message.role === 'assistant'
          }
          timestamp={timestamps.get(message.id)}
          images={messageImages.get(message.id)}
          referenceFiles={messageReferenceFiles.get(message.id)}
          isLastAssistant={index === lastAssistantIndex}
          canRegenerate={canRegenerate}
          onRegenerate={onRegenerate}
          canEdit={canEdit}
          onEditSubmit={onEditSubmit}
          onEditingChange={onEditingChange}
          deferOffscreen={index < messages.length - ALWAYS_RENDERED_MESSAGES}
          assistant={assistant}
          marked={marked === message.id}
          foldNotes={!!foldNotes}
          stopped={!!foldNotes?.stoppedReplyIds.has(message.id)}
          foldWork={workView === 'summary' && message.role === 'assistant' && !(index === messages.length - 1 && status !== 'ready')}
        />
        {after && <DividerLine text={after} />}
        </Fragment>
        )
      })}

      {status === 'ready' && !messages.some(m => m.role === 'user') && (
        <>
          <p data-chat-empty-hint className="text-small text-text-muted">{emptyHint}</p>
          {emptyExtra}
        </>
      )}

      {/* Thinking indicator when submitted but no response yet */}
      {/* Named as the reply that follows it (staging 2026-11-29: it read 「ASSISTANT」 until the first words). */}
      {status === 'submitted' && (
        <div className="animate-fade-in" data-thinking-indicator>
          <AssistantName assistant={assistant} label={t('chat.assistant')} />
          <div className="inline-flex items-center gap-2 px-4 py-3 rounded-2xl rounded-tl-md bg-surface-elevated/80 border border-white/[0.04]">
            <ThinkingIndicator />
            <span className="text-sm text-ink-muted">{t('chat.thinking')}</span>
          </div>
        </div>
      )}

      <div ref={messagesEndRef} />
    </div>
  )
})
