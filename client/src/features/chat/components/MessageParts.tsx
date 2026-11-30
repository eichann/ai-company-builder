import { memo, useContext, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { UIMessage } from 'ai'
import { Brain, CaretUp, CircleNotch, Info, LinkSimple } from '@phosphor-icons/react'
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
import { ReviewActionsContext } from '../review-context'
import { PLUGIN_OPERATION_PART_TYPE, readPluginOperationCard } from '../../../../shared/plugin-operations'
import { MAIL_DRAFT_PART_TYPE, readMailDraftCard } from '../../../../shared/outbound-mail'
import { FILE_LINKED_PART_TYPE, fileLinkedLine, readFileLinkedPart } from '../../../../shared/consultation-task'
import { RECORD_TOOLS_MISSING_PART_TYPE, readRecordToolsMissingPart, recordToolsMissingLine } from '../../../../shared/record-tools-missing'
import { MailDraftCard } from './MailDraftCard'
import { DRIVE_OVERWRITE_PART_TYPE, readDriveOverwriteCard } from '../../../../shared/drive-overwrite'
import { DriveOverwriteCard } from './DriveOverwriteCard'
import { PluginOperationCard } from './PluginOperationCard'
import { APPROVAL_PART_TYPE, readApprovalCardRef } from '../../../../shared/approvals'
import { JOB_PROPOSAL_PART_TYPE, readJobProposalCardRef } from '../../../../shared/job-proposals'
import { ApprovalCard } from './ApprovalCard'
import { runCommand, useCommandAvailable } from '../../../shared/commands/commands'
import { JobProposalCard } from './JobProposalCard'
import { ShareProposalCard } from './ShareProposalCard'
import { SHARE_PROPOSAL_PART_TYPE, readShareProposalCard } from '../../../../shared/share-proposals'
import { SETTLE_PROPOSAL_PART_TYPE, readSettleProposalCard } from '../../../../shared/settle-proposals'
import { SettleProposalCard } from './SettleProposalCard'
import { RELAY_CARD_PART_TYPE, readRelayCardRef } from '../../../../shared/relay-card'
import { RelayCard } from './RelayCard'
import { AI_ASKED_PART_TYPE, readAiAskedCard } from '../../../../shared/ai-asked'
import { AiAskedCardView } from './AiAskedCard'
import { BROWSER_PLAN_PART_TYPE, readBrowserPlanCardRef } from '../../../../shared/browser-plans'
import { BrowserPlanCard } from '../../browser-plans/components/BrowserPlanCard'
import { BROWSER_INSPECTION_PART_TYPE, readBrowserInspectionRef } from '../../../../shared/browser-inspection'
import { BrowserInspectionCard } from '../../browser-plans/components/BrowserInspectionCard'
import { MINUTES_BUNDLE_CHOICE_PART_TYPE, readMinutesBundleChoiceCard } from '../../../../shared/minutes-app'
import { MinutesBundleChoiceCard } from './MinutesBundleChoiceCard'
import { SteerInstructionView } from './SteerInstruction'
import { SecondOpinionQuote } from './SecondOpinionQuote'
import { SECOND_OPINION_PART_TYPE, readSecondOpinionRecord, type SecondOpinionRecord } from '../../../../shared/agents/second-opinion'
import { BrokerKeyNeededCard } from './BrokerKeyNeededCard'
import { brokerKeyNeedsOf } from '../brokerKeyNeeds'
import { planParts } from '../toolRows'
import { ToolRunGroup } from './ToolRows'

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

export function AssistantMessageParts({ parts, isStreaming, markdown }: { parts: UIMessage['parts']; isStreaming: boolean; markdown: boolean }) {
  const plan = useMemo(() => planParts(parts), [parts])
  // A 「ブラウザ操作」 stopped card's answer buttons send the member's own message through the conversation's send.
  const { say } = useContext(ReviewActionsContext)
  // ［大きく開く（タブ）］ on an approval card: only where something opens a record's tab (not a consultation's own window).
  const canOpenRecord = useCommandAvailable('record.open')
  // The same for a 「定期の仕事の案」 card: a tab of its own (a candidate is not a record).
  const canOpenJobProposal = useCommandAvailable('jobProposal.open')
  const lastIndex = parts.length - 1
  // Searched once the reply has ended (not per streamed chunk): a "no key" answer → a 「自分の鍵」 card.
  const keyNeeds = useMemo(() => (isStreaming ? [] : brokerKeyNeedsOf(parts)), [parts, isStreaming])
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
        if (part.type === PLUGIN_OPERATION_PART_TYPE) {
          const card = readPluginOperationCard((part as { data?: unknown }).data)
          return card ? <PluginOperationCard key={item.key} card={card} /> : null
        }
        if (part.type === APPROVAL_PART_TYPE) {
          const ref = readApprovalCardRef((part as { data?: unknown }).data)
          return ref ? <ApprovalCard key={item.key} card={ref} onOpenLarge={canOpenRecord ? () => void runCommand('record.open', { recordId: ref.approvalId }) : undefined} /> : null
        }
        if (part.type === JOB_PROPOSAL_PART_TYPE) {
          const ref = readJobProposalCardRef((part as { data?: unknown }).data)
          return ref ? <JobProposalCard key={item.key} card={ref}
            onOpenLarge={canOpenJobProposal ? () => void runCommand('jobProposal.open', { companyId: ref.companyId, candidateId: ref.candidateId }) : undefined} /> : null
        }
        if (part.type === AI_ASKED_PART_TYPE) {
          const card = readAiAskedCard((part as { data?: unknown }).data)
          return card ? <AiAskedCardView key={item.key} card={card} /> : null
        }
        if (part.type === BROWSER_PLAN_PART_TYPE) {
          const ref = readBrowserPlanCardRef((part as { data?: unknown }).data)
          return ref ? <BrowserPlanCard key={item.key} companyId={ref.companyId} planId={ref.planId} /> : null
        }
        if (part.type === BROWSER_INSPECTION_PART_TYPE) {
          const ref = readBrowserInspectionRef((part as { data?: unknown }).data)
          return ref ? <BrowserInspectionCard key={item.key} companyId={ref.companyId} planId={ref.planId} say={say} /> : null
        }
        if (part.type === MINUTES_BUNDLE_CHOICE_PART_TYPE) {
          const card = readMinutesBundleChoiceCard((part as { data?: unknown }).data)
          return card ? <MinutesBundleChoiceCard key={item.key} card={card} /> : null
        }
        if (part.type === SHARE_PROPOSAL_PART_TYPE) {
          const card = readShareProposalCard((part as { data?: unknown }).data)
          return card ? <ShareProposalCard key={item.key} card={card} /> : null
        }
        if (part.type === RELAY_CARD_PART_TYPE) {
          const card = readRelayCardRef((part as { data?: unknown }).data)
          return card ? <RelayCard key={item.key} card={card} /> : null
        }
        if (part.type === SETTLE_PROPOSAL_PART_TYPE) {
          const card = readSettleProposalCard((part as { data?: unknown }).data)
          return card ? <SettleProposalCard key={item.key} card={card} /> : null
        }
        if (part.type === MAIL_DRAFT_PART_TYPE) {
          const card = readMailDraftCard((part as { data?: unknown }).data)
          return card ? <MailDraftCard key={item.key} card={card} /> : null
        }
        if (part.type === DRIVE_OVERWRITE_PART_TYPE) {
          const card = readDriveOverwriteCard((part as { data?: unknown }).data)
          return card ? <DriveOverwriteCard key={item.key} card={card} /> : null
        }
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
      {secondOpinions.map((record: SecondOpinionRecord) => <SecondOpinionQuote key={`second-opinion:${record.id}`} record={record} />)}
      {keyNeeds.map(service => <BrokerKeyNeededCard key={`key-needed:${service}`} service={service} />)}
    </>
  )
}
