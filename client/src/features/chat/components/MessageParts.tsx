import { memo, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { UIMessage } from 'ai'
import { Brain, CaretRight, CaretUp, CircleNotch, Info, LinkSimple, NotePencil } from '@phosphor-icons/react'
import type { ConsultationReference } from '../../../../shared/consultation-reference'
import { ConsultationReferenceLink } from './ConsultationReference'
import { MarkdownMessage } from './MarkdownMessage'
import { ChatRichReplyView } from './ChatRichReplyView'
import { hasRichBlock } from '../richReply'
import { ChoicePromptRecordView } from './ChoicePrompt'
import { CHOICE_PART_TYPE, readChoiceRecord } from '../../../../shared/choice-prompt'
import { STEER_PART_TYPE, readSteerRecord } from '../../../../shared/steer'
import { REVIEW_PART_TYPE, readReviewRecord } from '../../../../shared/review-request'
import { ReviewRequestCard } from './ReviewRequestCard'
import { FILE_LINKED_PART_TYPE, fileLinkedLine, readFileLinkedPart } from '../../../../shared/consultation-task'
import { RECORD_TOOLS_MISSING_PART_TYPE, readRecordToolsMissingPart, recordToolsMissingLine } from '../../../../shared/record-tools-missing'
import { SteerInstructionView } from './SteerInstruction'
import { appCardElement } from '../appCardViews'
import { SecondOpinionQuote } from './SecondOpinionQuote'
import { SECOND_OPINION_PART_TYPE, readSecondOpinionRecord, type SecondOpinionRecord } from '../../../../shared/agents/second-opinion'
import { BrokerKeyNeededCard } from './BrokerKeyNeededCard'
import { GoogleGrantNeededCard } from './GoogleGrantNeededCard'
import { brokerKeyNeedsOf, googleGrantNeedsOf } from '../relayNeeds'
import { planParts } from '../toolRows'
import { ToolRunGroup } from './ToolRows'
import { REPLY_NOT_ANSWERED_LINE, splitReply, type ReplySplit } from '../../../../shared/reply-answer'

// Rendering of an assistant message's parts. Everything here is memoised with
// value-based equality: @ai-sdk/react structuredClones the streaming message
// on every chunk, so part objects are new references on every tick and a
// shallow React.memo would never hit. See toolRows.ts for the render plan.

function StreamingCursor() {
  return (
    <span className="inline-block w-0.5 h-4 bg-primary ml-0.5 animate-pulse-soft align-middle" />
  )
}

const ThinkingBlock = memo(function ThinkingBlock({ content, isStreaming = false }: { content: string; isStreaming?: boolean }) {
  const { t } = useTranslation()
  const [isExpanded, setIsExpanded] = useState(true)

  return (
    <div className="mb-3 animate-fade-in">
      <button
        onClick={() => setIsExpanded(!isExpanded)}
        className="flex items-center gap-2 text-xs text-ink-muted hover:text-ink transition-colors group"
      >
        <div className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-purple-500/10 border border-purple-500/20">
          {isStreaming ? (
            <CircleNotch size={12} className="animate-spin text-purple-400" />
          ) : (
            <Brain size={12} weight="fill" className="text-purple-400" />
          )}
          <span className="text-purple-300 font-medium">
            {isStreaming ? t('chat.thinkingInProgress') : t('chat.thought')}
          </span>
          <CaretUp
            size={12}
            className={`text-purple-400 transition-transform duration-200 ${isExpanded ? '' : 'rotate-180'}`}
          />
        </div>
      </button>

      {isExpanded && (
        <div className="mt-2 pl-3 border-l-2 border-purple-500/30 animate-slide-up">
          <div className="text-xs text-ink-muted leading-relaxed whitespace-pre-wrap">
            {content}
            {isStreaming && <StreamingCursor />}
          </div>
        </div>
      )}
    </div>
  )
})

const TextPartView = memo(function TextPartView({ text, markdown, showCursor }: { text: string; markdown: boolean; showCursor: boolean }) {
  return (
    // Like the Claude and ChatGPT apps: the AI's reply is plain text on the page, no bubble (owner FB 2026-11-27).
    <div data-assistant-text className="break-words text-[14px] leading-relaxed text-text">
      {markdown ? (
        // A reply with ```acb-html / ```acb-slide is drawn whole in its closed frame, whatever 「返事の形」, with its three buttons.
        hasRichBlock(text) ? <ChatRichReplyView text={text} writing={showCursor} /> : <MarkdownMessage content={text} />
      ) : (
        <div className="whitespace-pre-wrap">{text}</div>
      )}
      {showCursor && <StreamingCursor />}
    </div>
  )
})

/**
 * 「作業メモ」: the AI's words between its tool calls (`reply-answer.ts`), folded behind one button where the first of them
 * stood; opened, each shows muted in its place. While the reply is written every word is a note.
 */
function WorkNotesToggle({ count, open, working, onToggle }: { count: number; open: boolean; working: boolean; onToggle: () => void }) {
  return (
    <button type="button" data-work-notes={open ? 'open' : 'closed'} aria-expanded={open} onClick={onToggle}
      className="my-1 flex items-center gap-1.5 rounded-control px-2 py-1 text-small text-text-muted hover:bg-surface-sunken">
      {working ? <CircleNotch size={12} aria-hidden className="animate-spin" /> : <NotePencil size={12} aria-hidden />}
      <span>{working ? `作業中です（作業メモ ${count}）` : `作業メモ（${count}）`}</span>
      <CaretRight size={10} aria-hidden className={`transition-transform ${open ? 'rotate-90' : ''}`} />
    </button>
  )
}

const WorkNoteView = memo(function WorkNoteView({ text }: { text: string }) {
  return <div data-work-note className="ml-2 break-words border-l-2 border-[color:var(--color-border)] pl-3 text-small text-text-muted whitespace-pre-wrap">{text}</div>
})

/** Where notes fold: how the reply ended decides what its answer is (`splitReply`). */
export interface FoldNotes { stopped: boolean }

export function AssistantMessageParts({ parts, isStreaming, markdown, foldNotes }: { parts: UIMessage['parts']; isStreaming: boolean; markdown: boolean; foldNotes?: FoldNotes }) {
  const plan = useMemo(() => planParts(parts), [parts])
  const lastIndex = parts.length - 1
  const folding = !!foldNotes
  const stopped = !!foldNotes?.stopped
  const split = useMemo<ReplySplit | null>(() => (folding ? splitReply(parts, isStreaming ? 'streaming' : stopped ? 'stopped' : 'ended') : null), [parts, isStreaming, stopped, folding])
  const notes = useMemo(() => new Set(split?.notes ?? []), [split])
  const [notesOpen, setNotesOpen] = useState(false)
  // Searched once the reply has ended (not per streamed chunk): a "no key" answer → a 「自分の鍵」 card.
  const keyNeeds = useMemo(() => (isStreaming ? [] : brokerKeyNeedsOf(parts)), [parts, isStreaming])
  const grantNeeds = useMemo(() => (isStreaming ? [] : googleGrantNeedsOf(parts)), [parts, isStreaming])
  // 「Codex の答えを全部見る」: after the reply's text, where the AI has summed the answer up.
  const secondOpinions = useMemo(() => parts.flatMap(part => {
    if (part.type !== SECOND_OPINION_PART_TYPE) return []
    const record = readSecondOpinionRecord((part as { data?: unknown }).data)
    return record ? [record] : []
  }).filter((record, i, all) => all.findIndex(r => r.id === record.id) === i), [parts])

  return (
    <>
      {plan.map(item => {
        if (item.kind === 'run') return <ToolRunGroup key={item.key} item={item} />
        const { part, index } = item
        const isLastPart = index === lastIndex
        if (part.type === 'reasoning') {
          return <ThinkingBlock key={item.key} content={part.text} isStreaming={isStreaming && isLastPart} />
        }
        if (part.type === 'text' && split && notes.has(index)) {
          const note = notesOpen ? <WorkNoteView text={part.text} /> : null
          if (index !== split.notes[0]) return note && <div key={item.key}>{note}</div>
          return (
            <div key={item.key}>
              <WorkNotesToggle count={split.notes.length} open={notesOpen} working={split.kind === 'working'} onToggle={() => setNotesOpen(o => !o)} />
              {note}
            </div>
          )
        }
        if (part.type === 'text') {
          return <TextPartView key={item.key} text={part.text} markdown={markdown} showCursor={isStreaming && isLastPart} />
        }
        if (part.type === 'data-consultation-reference') {
          return <ConsultationReferenceLink key={item.key} reference={part.data as ConsultationReference} />
        }
        if (part.type === CHOICE_PART_TYPE) {
          const record = readChoiceRecord((part as { data?: unknown }).data)
          return record ? <ChoicePromptRecordView key={item.key} record={record} /> : null
        }
        if (part.type === REVIEW_PART_TYPE) {
          const record = readReviewRecord((part as { data?: unknown }).data)
          return record ? <ReviewRequestCard key={item.key} record={record} /> : null
        }
        // The app's cards (approval, 「まとめて片づける案」, 「伝える」, mail draft, …): appCardViews.tsx draws each kind.
        const card = appCardElement(part as { type: string; data?: unknown }, item.key)
        if (card !== undefined) return card
        if (part.type === FILE_LINKED_PART_TYPE) {
          const linked = readFileLinkedPart((part as { data?: unknown }).data)
          return linked ? <p key={item.key} data-file-linked className="my-1 flex items-center gap-1 text-small text-gray-500 dark:text-zinc-400"><LinkSimple size={11} aria-hidden />{fileLinkedLine(linked)}</p> : null
        }
        // The turn's company-record tools could not be prepared: one line, live only (records.md "When the record tools are missing").
        if (part.type === RECORD_TOOLS_MISSING_PART_TYPE) {
          const missing = readRecordToolsMissingPart((part as { data?: unknown }).data)
          return missing ? <p key={item.key} role="status" data-record-tools-missing className="my-1 flex items-start gap-1 text-small text-text-muted"><Info size={12} aria-hidden className="mt-0.5 shrink-0" />{recordToolsMissingLine(missing)}</p> : null
        }
        if (part.type === STEER_PART_TYPE) {
          const record = readSteerRecord((part as { data?: unknown }).data)
          return record ? <SteerInstructionView key={item.key} record={record} /> : null
        }
        if (part.type === 'step-start') {
          return <div key={item.key} className="my-2 border-t border-gray-200 dark:border-zinc-700/50" />
        }
        return null
      })}
      {split?.kind === 'noAnswer' && split.reason === 'notJapanese' && (
        <p role="status" data-reply-not-answered className="my-1 flex items-start gap-1 text-small text-text-muted"><Info size={12} aria-hidden className="mt-0.5 shrink-0" />{REPLY_NOT_ANSWERED_LINE}</p>
      )}
      {split?.kind === 'stopped' && split.notes.length > 0 && (
        <p role="status" data-reply-stopped className="my-1 flex items-start gap-1 text-small text-text-muted"><Info size={12} aria-hidden className="mt-0.5 shrink-0" />途中で止まりました。書きかけの文は「作業メモ」にしまってあります。</p>
      )}
      {secondOpinions.map((record: SecondOpinionRecord) => <SecondOpinionQuote key={`second-opinion:${record.id}`} record={record} />)}
      {keyNeeds.map(service => <BrokerKeyNeededCard key={`key-needed:${service}`} service={service} />)}
      {grantNeeds.map(service => <GoogleGrantNeededCard key={`google-grant:${service}`} service={service} />)}
    </>
  )
}
