import type { UIMessage } from 'ai'
import { referenceFromTool, type ConsultationReference } from '../../../shared/consultation-reference'
import type { ChatSession } from '../../../shared/chat-history'
import type { GenerateTitleRequest } from '../../../shared/chat-server-api'
import { REVIEW_PART_TYPE, readReviewRecord, type ReviewRecord } from '../../../shared/review-request'
import { PLUGIN_OPERATION_PART_TYPE, readPluginOperationCard, type PluginOperationCard } from '../../../shared/plugin-operations'
import { APPROVAL_PART_TYPE, readApprovalCardRef, type ApprovalCardRef } from '../../../shared/approvals'
import { JOB_PROPOSAL_PART_TYPE, readJobProposalCardRef, type JobProposalCardRef } from '../../../shared/job-proposals'
import { SHARE_PROPOSAL_PART_TYPE, readShareProposalCard, type ShareProposalCardRef } from '../../../shared/share-proposals'
import { SETTLE_PROPOSAL_PART_TYPE, readSettleProposalCard, type SettleProposalCardRef } from '../../../shared/settle-proposals'
import { RELAY_CARD_PART_TYPE, readRelayCardRef, type RelayCardRef } from '../../../shared/relay-card'
import { AI_ASKED_PART_TYPE, readAiAskedCard, type AiAskedCard } from '../../../shared/ai-asked'
import { BROWSER_PLAN_PART_TYPE, readBrowserPlanCardRef, type BrowserPlanCardRef } from '../../../shared/browser-plans'
import { BROWSER_INSPECTION_PART_TYPE, readBrowserInspectionRef, type BrowserInspectionRef } from '../../../shared/browser-inspection'
import { MINUTES_BUNDLE_CHOICE_PART_TYPE, readMinutesBundleChoiceCard, type MinutesBundleChoiceCard } from '../../../shared/minutes-app'
import { MAIL_DRAFT_PART_TYPE, readMailDraftCard, type MailDraftCard } from '../../../shared/outbound-mail'
import { DRIVE_OVERWRITE_PART_TYPE, readDriveOverwriteCard, type DriveOverwriteCard } from '../../../shared/drive-overwrite'
import { FILE_LINKED_PART_TYPE, readFileLinkedPart, type FileLinkedPart } from '../../../shared/consultation-task'
import { restoreTextWithChoices, storedChoiceFromPart, storedSteerFromPart, type StoredChoicePrompt, type StoredSteer } from './choiceHistory'
import { RESTORED_TOOL_PART_TYPE, TOOL_MARKER_RE, restoredToolLine, storedToolLine, type StoredToolLine } from '../../../shared/tool-display'
import { toolRowOf } from './toolRows'
import { appInstructionOf, appSentOf, readAppInstruction } from '../../../shared/app-instruction'
import { appLineOf } from '../../../shared/own-words'
import { droppedRecordsOf, readDroppedRecords } from '../../../shared/record-drop'
import { relayMarkOf } from '../../../shared/relay'
import { SECOND_OPINION_PART_TYPE, readSecondOpinionRecord, type SecondOpinionRecord } from '../../../shared/agents/second-opinion'

// Conversion between the chat's live messages (AI SDK UIMessage) and the
// stored history (shared/chat-history.ts ChatSession). Pure; the history
// store and its fingerprints depend on the exact output, so keep it stable.

export type SessionMessage = ChatSession['messages'][0]

/** Autosave cadence (was 1 s; every tick re-serialised whole conversations in every tab). */
export const AUTOSAVE_INTERVAL_MS = 4000

export function uiMessageToSessionMessage(msg: UIMessage, timestamp: Date): SessionMessage {
  let content = ''
  let thinking: string | undefined
  const consultationReferences: ConsultationReference[] = []
  const choicePrompts: StoredChoicePrompt[] = []
  const steerInstructions: StoredSteer[] = []
  const reviewRequests: ReviewRecord[] = []
  const pluginOperations: PluginOperationCard[] = []
  const approvals: ApprovalCardRef[] = []
  const jobProposals: JobProposalCardRef[] = []
  const shareProposals: ShareProposalCardRef[] = []
  const settleProposals: SettleProposalCardRef[] = []
  const relayCards: RelayCardRef[] = []
  const aiAsked: AiAskedCard[] = []
  const browserPlans: BrowserPlanCardRef[] = []
  const browserInspections: BrowserInspectionRef[] = []
  const minutesDealChoices: MinutesBundleChoiceCard[] = []
  // The app's cards, in the order the tools produced them (restored in that order).
  const cardOrder: string[] = []
  const mailDrafts: MailDraftCard[] = []
  const driveOverwrites: DriveOverwriteCard[] = []
  const linkedFiles: FileLinkedPart[] = []
  const secondOpinions: SecondOpinionRecord[] = []
  const toolLines: Record<string, StoredToolLine> = {}
  const appInstruction = appInstructionOf(msg)
  const droppedRecords = droppedRecordsOf(msg)
  // 「とまりが伝えました」: the mark the message's id carries (relay.ts), stored as its field too.
  const relay = relayMarkOf(msg)
  for (const part of msg.parts) {
    if (part.type === APPROVAL_PART_TYPE) {
      const ref = readApprovalCardRef((part as { data?: unknown }).data)
      if (ref && !approvals.some(a => a.id === ref.id)) { approvals.push(ref); cardOrder.push(`approval-${ref.id}`) }
      continue
    }
    if (part.type === SHARE_PROPOSAL_PART_TYPE) {
      const ref = readShareProposalCard((part as { data?: unknown }).data)
      if (ref && !shareProposals.some(j => j.id === ref.id)) { shareProposals.push(ref); cardOrder.push(`share-proposal-${ref.id}`) }
      continue
    }
    if (part.type === SETTLE_PROPOSAL_PART_TYPE) {
      const ref = readSettleProposalCard((part as { data?: unknown }).data)
      if (ref && !settleProposals.some(j => j.id === ref.id)) { settleProposals.push(ref); cardOrder.push(`settle-proposal-${ref.id}`) }
      continue
    }
    if (part.type === RELAY_CARD_PART_TYPE) {
      const ref = readRelayCardRef((part as { data?: unknown }).data)
      if (ref && !relayCards.some(j => j.id === ref.id)) { relayCards.push(ref); cardOrder.push(`relay-card-${ref.id}`) }
      continue
    }
    if (part.type === JOB_PROPOSAL_PART_TYPE) {
      const ref = readJobProposalCardRef((part as { data?: unknown }).data)
      if (ref && !jobProposals.some(j => j.id === ref.id)) { jobProposals.push(ref); cardOrder.push(`job-proposal-${ref.id}`) }
      continue
    }
    // One card per turn, sent again with every item: the latest copy wins.
    if (part.type === AI_ASKED_PART_TYPE) {
      const card = readAiAskedCard((part as { data?: unknown }).data)
      if (!card) continue
      const at = aiAsked.findIndex(c => c.id === card.id)
      if (at >= 0) aiAsked[at] = card
      else { aiAsked.push(card); cardOrder.push(`ai-asked-${card.id}`) }
      continue
    }
    if (part.type === BROWSER_PLAN_PART_TYPE) {
      const ref = readBrowserPlanCardRef((part as { data?: unknown }).data)
      if (ref && !browserPlans.some(b => b.id === ref.id)) { browserPlans.push(ref); cardOrder.push(`browser-plan-${ref.id}`) }
      continue
    }
    if (part.type === BROWSER_INSPECTION_PART_TYPE) {
      const ref = readBrowserInspectionRef((part as { data?: unknown }).data)
      if (ref && !browserInspections.some(b => b.id === ref.id)) { browserInspections.push(ref); cardOrder.push(`browser-inspection-${ref.id}`) }
      continue
    }
    if (part.type === PLUGIN_OPERATION_PART_TYPE) {
      const card = readPluginOperationCard((part as { data?: unknown }).data)
      if (card && !pluginOperations.some(c => c.id === card.id)) { pluginOperations.push(card); cardOrder.push(`plugin-op-${card.id}`) }
      continue
    }
    if (part.type === MINUTES_BUNDLE_CHOICE_PART_TYPE) {
      const card = readMinutesBundleChoiceCard((part as { data?: unknown }).data)
      if (card && !minutesDealChoices.some(c => c.id === card.id)) { minutesDealChoices.push(card); cardOrder.push(`minutes-deal-${card.id}`) }
      continue
    }
    if (part.type === MAIL_DRAFT_PART_TYPE) {
      const card = readMailDraftCard((part as { data?: unknown }).data)
      if (card && !mailDrafts.some(c => c.id === card.id)) { mailDrafts.push(card); cardOrder.push(`mail-draft-${card.id}`) }
      continue
    }
    if (part.type === DRIVE_OVERWRITE_PART_TYPE) {
      const card = readDriveOverwriteCard((part as { data?: unknown }).data)
      if (card && !driveOverwrites.some(c => c.id === card.id)) { driveOverwrites.push(card); cardOrder.push(`drive-overwrite-${card.id}`) }
      continue
    }
    if (part.type === FILE_LINKED_PART_TYPE) {
      const linked = readFileLinkedPart((part as { data?: unknown }).data)
      if (linked && !linkedFiles.some(l => l.path === linked.path)) linkedFiles.push(linked)
      continue
    }
    if (part.type === SECOND_OPINION_PART_TYPE) {
      const record = readSecondOpinionRecord((part as { data?: unknown }).data)
      if (record && !secondOpinions.some(r => r.id === record.id)) secondOpinions.push(record)
      continue
    }
    if (part.type === REVIEW_PART_TYPE) {
      const review = readReviewRecord((part as { data?: unknown }).data)
      if (review && !reviewRequests.some(r => r.id === review.id)) reviewRequests.push(review)
      continue
    }
    // seq: the record's place among this reply's questions and instructions.
    const seq = choicePrompts.length + steerInstructions.length
    const choice = storedChoiceFromPart(part as { type: string; data?: unknown }, content.length, choicePrompts, seq)
    if (choice) { choicePrompts.push(choice); continue }
    const steer = storedSteerFromPart(part as { type: string; data?: unknown }, content.length, steerInstructions, seq)
    if (steer) { steerInstructions.push(steer); continue }
    const p = part as { type: string; toolName?: string; output?: unknown; data?: ConsultationReference }
    const ref = p.type === 'data-consultation-reference' ? p.data : referenceFromTool(p.toolName || p.type.replace(/^tool-/, ''), p.output)
    if (ref && !consultationReferences.some(r => r.id === ref.id)) consultationReferences.push(ref)
    if (part.type === 'text') content += part.text
    if (part.type === 'reasoning') thinking = (thinking || '') + part.text
    // Tool calls are kept as `[Tool: name]` markers (the hand-off compares this text), plus the labels of the app's tools.
    const row = toolRowOf(part)
    if (row) {
      content += `\n[Tool: ${row.toolName}]`
      const stored = storedToolLine(row.toolName, row.line)
      if (stored) toolLines[row.toolName] = stored
    }
  }
  return {
    id: msg.id,
    role: msg.role as 'user' | 'assistant',
    content,
    timestamp: timestamp.toISOString(),
    thinking,
    ...(consultationReferences.length ? { consultationReferences } : {}),
    ...(choicePrompts.length ? { choicePrompts } : {}),
    ...(steerInstructions.length ? { steerInstructions } : {}),
    ...(reviewRequests.length ? { reviewRequests } : {}),
    ...(pluginOperations.length ? { pluginOperations } : {}),
    ...(approvals.length ? { approvals } : {}),
    ...(jobProposals.length ? { jobProposals } : {}),
    ...(shareProposals.length ? { shareProposals } : {}),
    ...(settleProposals.length ? { settleProposals } : {}),
    ...(relayCards.length ? { relayCards } : {}),
    ...(aiAsked.length ? { aiAsked } : {}),
    ...(browserPlans.length ? { browserPlans } : {}),
    ...(browserInspections.length ? { browserInspections } : {}),
    ...(minutesDealChoices.length ? { minutesDealChoices } : {}),
    ...(cardOrder.length > 1 ? { cardOrder } : {}),
    ...(mailDrafts.length ? { mailDrafts } : {}),
    ...(driveOverwrites.length ? { driveOverwrites } : {}),
    ...(linkedFiles.length ? { linkedFiles } : {}),
    ...(secondOpinions.length ? { secondOpinions } : {}),
    ...(Object.keys(toolLines).length ? { toolLines } : {}),
    ...(appInstruction ? { appInstruction } : {}),
    ...(appSentOf(msg) ? { appSent: true as const } : {}),
    ...(appLineOf(msg) ? { appLine: true as const } : {}),
    ...(droppedRecords.length ? { droppedRecords } : {}),
    ...(relay ? { relay } : {}),
  }
}

// Converted messages, per UIMessage object: while a reply streams only its own
// object changes (@ai-sdk/react replaces just the last message), so an
// autosave converts one message instead of the whole conversation.
const sessionMessageCache = new WeakMap<UIMessage, { at: number; images?: string[]; referenceFiles?: string[]; value: SessionMessage }>()

export function sessionMessageFor(msg: UIMessage, timestamp: Date, images?: string[], referenceFiles?: string[]): SessionMessage {
  const cached = sessionMessageCache.get(msg)
  if (cached && cached.at === timestamp.getTime() && cached.images === images && cached.referenceFiles === referenceFiles) return cached.value
  const value = {
    ...uiMessageToSessionMessage(msg, timestamp),
    ...(images ? { images } : {}),
    ...(referenceFiles ? { referenceFiles } : {}),
  }
  sessionMessageCache.set(msg, { at: timestamp.getTime(), images, referenceFiles, value })
  return value
}

/** Same objects in the same order (Object.is): nothing a save is built from changed. */
export function sameSaveInputs(a: unknown[] | null, b: unknown[]): boolean {
  return !!a && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
}

export function sessionMessageToUIMessage(msg: SessionMessage): UIMessage {
  const parts: UIMessage['parts'] = []
  if (msg.thinking) {
    parts.push({ type: 'reasoning' as const, text: msg.thinking })
  }
  // Answered (or closed) choice prompts come back collapsed, with the member's answer, where they were asked.
  const toolCalls = { n: 0 }
  for (const part of restoreTextWithChoices(msg.content, msg.choicePrompts, msg.steerInstructions)) {
    if (part.type === 'text') parts.push(...restoreToolMarkers(part.text, msg.toolLines, toolCalls))
    else parts.push(part)
  }
  for (const ref of msg.consultationReferences || []) parts.push({ type: 'data-consultation-reference', data: ref })
  const cards: UIMessage['parts'] = []
  for (const stored of msg.pluginOperations || []) {
    const card = readPluginOperationCard(stored)
    if (card) cards.push({ type: PLUGIN_OPERATION_PART_TYPE, id: `plugin-op-${card.id}`, data: card })
  }
  for (const stored of msg.approvals || []) {
    const ref = readApprovalCardRef(stored)
    if (ref) cards.push({ type: APPROVAL_PART_TYPE, id: `approval-${ref.id}`, data: ref })
  }
  for (const stored of msg.shareProposals || []) {
    const ref = readShareProposalCard(stored)
    if (ref) cards.push({ type: SHARE_PROPOSAL_PART_TYPE, id: `share-proposal-${ref.id}`, data: ref })
  }
  for (const stored of msg.settleProposals || []) {
    const ref = readSettleProposalCard(stored)
    if (ref) cards.push({ type: SETTLE_PROPOSAL_PART_TYPE, id: `settle-proposal-${ref.id}`, data: ref })
  }
  for (const stored of msg.relayCards || []) {
    const ref = readRelayCardRef(stored)
    if (ref) cards.push({ type: RELAY_CARD_PART_TYPE, id: `relay-card-${ref.id}`, data: ref })
  }
  for (const stored of msg.jobProposals || []) {
    const ref = readJobProposalCardRef(stored)
    if (ref) cards.push({ type: JOB_PROPOSAL_PART_TYPE, id: `job-proposal-${ref.id}`, data: ref })
  }
  for (const stored of msg.aiAsked || []) {
    const card = readAiAskedCard(stored)
    if (card) cards.push({ type: AI_ASKED_PART_TYPE, id: `ai-asked-${card.id}`, data: card })
  }
  for (const stored of msg.browserPlans || []) {
    const ref = readBrowserPlanCardRef(stored)
    if (ref) cards.push({ type: BROWSER_PLAN_PART_TYPE, id: `browser-plan-${ref.id}`, data: ref })
  }
  for (const stored of msg.browserInspections || []) {
    const ref = readBrowserInspectionRef(stored)
    if (ref) cards.push({ type: BROWSER_INSPECTION_PART_TYPE, id: `browser-inspection-${ref.id}`, data: ref })
  }
  for (const stored of msg.minutesDealChoices || []) {
    const card = readMinutesBundleChoiceCard(stored)
    if (card) cards.push({ type: MINUTES_BUNDLE_CHOICE_PART_TYPE, id: `minutes-deal-${card.id}`, data: card })
  }
  for (const stored of msg.mailDrafts || []) {
    const card = readMailDraftCard(stored)
    if (card) cards.push({ type: MAIL_DRAFT_PART_TYPE, id: `mail-draft-${card.id}`, data: card })
  }
  for (const stored of msg.driveOverwrites || []) {
    const card = readDriveOverwriteCard(stored)
    if (card) cards.push({ type: DRIVE_OVERWRITE_PART_TYPE, id: `drive-overwrite-${card.id}`, data: card })
  }
  parts.push(...inCardOrder(cards, msg.cardOrder))
  for (const stored of msg.linkedFiles || []) {
    const linked = readFileLinkedPart(stored)
    if (linked) parts.push({ type: FILE_LINKED_PART_TYPE, id: `file-linked-${linked.path}`, data: linked })
  }
  for (const stored of msg.secondOpinions || []) {
    const record = readSecondOpinionRecord(stored)
    if (record) parts.push({ type: SECOND_OPINION_PART_TYPE, id: `second-opinion-${record.id}`, data: record })
  }
  for (const review of msg.reviewRequests || []) {
    const record = readReviewRecord(review)
    if (record) parts.push({ type: REVIEW_PART_TYPE, id: `review-${record.id}`, data: record })
  }
  const appInstruction = readAppInstruction(msg.appInstruction)
  const droppedRecords = readDroppedRecords(msg.droppedRecords)
  // A relayed message stays the app's (`appSent`) even when an older app's re-save kept only its id.
  const relay = relayMarkOf(msg)
  const appSent = msg.appSent === true || relay !== null
  return {
    id: msg.id,
    role: msg.role as 'user' | 'assistant',
    ...(appInstruction || appSent || msg.appLine === true || droppedRecords.length
      ? { metadata: { ...(appInstruction ? { appInstruction } : {}), ...(appSent ? { appSent: true } : {}), ...(msg.appLine === true ? { appLine: true } : {}), ...(droppedRecords.length ? { droppedRecords } : {}), ...(relay ? { relay } : {}) } } : {}),
    parts,
  }
}

/** A stored text with its `\n[Tool: name]` markers turned back into tool rows (saved again as the same markers). */
export function restoreToolMarkers(text: string, toolLines: SessionMessage['toolLines'], counter = { n: 0 }): UIMessage['parts'] {
  const parts: UIMessage['parts'] = []
  let from = 0
  for (const match of text.matchAll(TOOL_MARKER_RE)) {
    const at = match.index ?? 0
    if (at > from) parts.push({ type: 'text', text: text.slice(from, at) })
    const toolName = match[1]
    parts.push({ type: RESTORED_TOOL_PART_TYPE, id: `tool-call-${counter.n++}`, data: { toolName, line: restoredToolLine(toolName, toolLines?.[toolName]) } } as UIMessage['parts'][number])
    from = at + match[0].length
  }
  if (from === 0) return [{ type: 'text', text }]
  if (from < text.length) parts.push({ type: 'text', text: text.slice(from) })
  return parts
}

/** Cards in their stored order (`cardOrder`); a card it does not name keeps its place after the named ones. */
export function inCardOrder(cards: UIMessage['parts'], order: string[] | undefined): UIMessage['parts'] {
  if (!Array.isArray(order) || order.length === 0) return cards
  const rank = (part: UIMessage['parts'][number]) => {
    const i = order.indexOf((part as { id?: string }).id ?? '')
    return i === -1 ? order.length : i
  }
  return cards.map((part, i) => ({ part, i })).sort((a, b) => rank(a.part) - rank(b.part) || a.i - b.i).map(x => x.part)
}

/** The plain text of a message (its text parts). */
export function messageText(msg: UIMessage): string {
  let text = ''
  for (const part of msg.parts) {
    if (part.type === 'text') text += part.text
  }
  return text
}

/** A new conversation's first message: the assistant's greeting (id '1'). */
export function greetingMessages(text: string): UIMessage[] {
  return [{ id: '1', role: 'assistant' as const, parts: [{ type: 'text' as const, text }] }]
}

/**
 * The transcript sent for title generation: the greeting left out, the next
 * six messages, empty ones dropped.
 */
export function titleTranscript(messages: UIMessage[]): GenerateTitleRequest['messages'] {
  return messages.slice(1, 7).filter(m => !appInstructionOf(m)).map(m => ({
    role: m.role as 'user' | 'assistant',
    content: messageText(m),
  })).filter(m => m.content.trim().length > 0)
}
