import type { DroppedRecordRef } from './record-drop'
import type { AgentSession } from './agent'
import type { ChoicePromptRecord } from './choice-prompt'
import type { SteerRecord } from './steer'
import type { ReviewRecord } from './review-request'
import type { PluginOperationCard } from './plugin-operations'
import type { ApprovalCardRef } from './approvals'
import type { JobProposalCardRef } from './job-proposals'
import type { ShareProposalCardRef } from './share-proposals'
import type { SettleProposalCardRef } from './settle-proposals'
import type { RelayCardRef } from './relay-card'
import type { AiAskedCard } from './ai-asked'
import type { BrowserPlanCardRef } from './browser-plans'
import type { BrowserInspectionRef } from './browser-inspection'
import type { MinutesBundleChoiceCard } from './minutes-app'
import type { DriveOverwriteCard } from './drive-overwrite'
import type { MailDraftCard } from './outbound-mail'
import type { StoredToolLine } from './tool-display'
import type { AppInstruction } from './app-instruction'
import type { SecondOpinionRecord } from './agents/second-opinion'
import type { FileLinkedPart } from './consultation-task'
import type { RelayMark } from './relay'
export interface ChatSession {
  id: string
  companyId: string
  title: string
  messages: Array<{
    id: string
    role: 'user' | 'assistant'
    content: string
    timestamp: string
    thinking?: string
    images?: string[]
    referenceFiles?: string[]
    consultationReferences?: Array<{ id: string; title: string }>
    /** Choice prompts in this reply, how the member answered, and where (`at`: offset in `content`; `seq`: part index, orders records at the same `at`). */
    choicePrompts?: Array<ChoicePromptRecord & { at?: number; seq?: number }>
    /** Extra instructions the member sent while this reply was being written (`at`, `seq` as above). */
    steerInstructions?: Array<SteerRecord & { at?: number; seq?: number }>
    /** 「確認をお願いします」 requests in this reply (review-request.ts); shown after its text. */
    reviewRequests?: ReviewRecord[]
    /** Outside systems' writes (HubSpot) in this reply, with 「変更前の値を書き戻す」 (plugin-operations.ts); shown after its text. */
    pluginOperations?: PluginOperationCard[]
    /** Approval requests made or shown in this reply (approvals.ts): a reference; the card reads the request from the server. */
    approvals?: ApprovalCardRef[]
    /** Job proposal candidates the AI made in this reply (job-proposals.ts): a reference; the card reads the candidate from the server. */
    jobProposals?: JobProposalCardRef[]
    /** 「部署に出す案」 cards (share-proposals.ts): references the member's press reads again. */
    shareProposals?: ShareProposalCardRef[]
    /** 「まとめて片づける案」 cards (settle-proposals.ts): record ids only; the card reads titles again and the press acts. */
    settleProposals?: SettleProposalCardRef[]
    /** 「伝える」 cards (relay-card.ts): the relay by id, its target by id and the words; main says how it stands. */
    relayCards?: RelayCardRef[]
    /** What the AI completed or ended at the member's request in this reply, with ［取り消す］ per item (ai-asked.ts). */
    aiAsked?: AiAskedCard[]
    /** 「ブラウザ操作」 plans made in this reply (browser-plans.ts): a reference; the card reads the plan from the server. */
    browserPlans?: BrowserPlanCardRef[]
    /** 「ブラウザ操作」 inspections made in this reply (browser-inspection.ts): a reference; main holds the card in memory only. */
    browserInspections?: BrowserInspectionRef[]
    /** 「どの案件の議事録ですか？」 cards in this reply (minutes-app.ts). */
    minutesDealChoices?: MinutesBundleChoiceCard[]
    /** The app's cards in the order the tools produced them (part ids), when a reply has two or more. */
    cardOrder?: string[]
    /** Mail drafts the AI made in this reply, drawn by the app with 「確かめて送る」 (outbound-mail.ts); shown after its text. */
    mailDrafts?: MailDraftCard[]
    /** 「〇〇さんの直しが入っています」 cards in this reply: 「上書きする」 / 「やめる」 for a Google document (drive-overwrite.ts). */
    driveOverwrites?: DriveOverwriteCard[]
    /** Files the AI made in this reply that the app linked to the consultation's task (consultation-task.ts): one line each. */
    linkedFiles?: FileLinkedPart[]
    /** 「もう一方の AI に聞く」: the other AI's answers in this reply, shown as folded quotes after its text (agents/second-opinion.ts). */
    secondOpinions?: SecondOpinionRecord[]
    /** Plain-Japanese labels of the app's tools this reply called, by tool name (tool-display.ts; the calls stay `[Tool: name]` markers in `content`). */
    toolLines?: Record<string, StoredToolLine>
    /** The app composed this message for the AI (app-instruction.ts): sent, never shown or previewed as the member's words. */
    appInstruction?: AppInstruction
    /** The app sent this message in the member's place (app-instruction.ts `appSentOf`): never the member's own request. */
    appSent?: true
    /** A line the app put in (とまり's 「終わりました」, own-words.ts `appLineOf`): drawn as the app's, never the member's words. */
    appLine?: true
    /** Records the member dropped on the input that went to the AI with this message (record-drop.ts): a line in its bubble. */
    droppedRecords?: DroppedRecordRef[]
    /**
     * 「とまりが伝えました」 (relay.ts): words another consultation passed here as this message — the app's, never the
     * member's own request. Its copy for older apps is the message's id (`relayMessageId`), which wins: `relayMarkOf`.
     */
    relay?: RelayMark
  }>
  createdAt: string
  updatedAt: string
  claudeSessionId?: string
  agentSession?: AgentSession | null
  draftInput?: string
  titleAutoGenerated?: boolean
  pinned?: boolean
  pinnedAt?: string
  writerId?: string
  writeSequence?: number
  revision?: number
  /** The minutes record this consultation was started from (「<件名> のあと」, minutes-app.ts). */
  minutesId?: string
  /**
   * Its main topic (主な話題): the record 「相談する」 started it about (task-consult.ts), or the task the
   * AI made in it (consultation-task.ts). Metadata: changed through `patch`, kept by a save.
   */
  topicRecordId?: string
  /** The member took the topic off (「このやることから外す」): no topic is set by itself again. */
  topicDetached?: boolean
  /**
   * The starting topic of a new consultation begun while a record was open, waiting for the member's first message
   * (`chat-ui-and-history.md` "A new consultation started while a record is open"). Not a topic and not a link: never in a
   * summary, never counted, gone once a message is sent (then it is `topicRecordId`) or a topic is set. Saved by the
   * renderer with the draft, so a restart before the first send still links on that send.
   */
  startTopicRecordId?: string
  /** 「返事の形：リッチ」 chosen for this consultation (reply-style.ts); absent = ふつう. Saved by the renderer like the draft. */
  replyStyle?: 'rich'
  /**
   * What it is linked to (つながり, consultation-links.ts), the main topic included as the one `main`
   * link (`topicRecordId` is its copy for older apps). Metadata: changed only through `patch`, kept by a
   * save, put right at load when an older app changed `topicRecordId`. At most 20; entries of a kind this
   * version does not know are kept as stored.
   */
  links?: StoredConsultationLink[]
}

/** A link to a record (やること, 案件, 会議の記録, …): when it was made, and whether it is the main topic. */
export interface ConsultationLink {
  kind: 'record'
  id: string
  /** When it was linked (ISO). */
  at: string
  /** The main topic (主な話題): the same id as `topicRecordId`. */
  main?: true
}

/** A link of a kind a newer app made: kept as stored, never shown. */
export interface ForeignConsultationLink {
  kind: string
  [field: string]: unknown
}

export type StoredConsultationLink = ConsultationLink | ForeignConsultationLink

/** A link as the lists show it and as a patch names it. */
export interface ConsultationLinkRef {
  kind: 'record'
  id: string
  main?: true
}

export type ChatMetadataPatch = Partial<Pick<ChatSession,
  'title' | 'titleAutoGenerated' | 'pinned' | 'claudeSessionId' | 'agentSession'>> & {
  /** A record id sets the topic (main only: the AI made a task); null takes it off and marks `topicDetached`. */
  topicRecordId?: string | null
  /** Links one more record (never as the main topic). Linked already → stamped again (`at`, see removeLink); 20 already → refused. */
  addLink?: { kind: 'record'; id: string }
  /**
   * Takes one link off; the main topic's → the topic is off as with `topicRecordId: null` (no other becomes it).
   * With `at` (a drop's 取り消す): only while that link is still the one made then — linked again since (another
   * window), or not linked, → nothing changes and the stored conversation comes back as it is.
   */
  removeLink?: { kind: 'record'; id: string; at?: string }
  /**
   * Compare-and-change (UX stage 5 S7): the patch applies only while the main topic is still this record (null: while
   * it has none); otherwise nothing changes and the stored conversation comes back as it is (a card's 「外す」 never takes
   * off a topic that another screen changed meanwhile, and a row's 「つながりを外す」 never takes off a link that became the topic).
   */
  ifTopicRecordId?: string | null
}

export type ChatSaveResult =
  | { status: 'saved'; session: ChatSession }
  | { status: 'conflict'; session: ChatSession }
  | { status: 'deleted' }

/** What the renderer gets back from a save: the revision, not the whole stored conversation. */
export type ChatSaveReceipt =
  | { status: 'saved' | 'conflict'; revision: number }
  | { status: 'deleted' }

/** A session without its message bodies: what the session lists need (`chatHistory:getSummaries`). */
export interface ChatSessionSummary {
  id: string
  companyId: string
  title: string
  createdAt: string
  updatedAt: string
  /** Number of stored messages. */
  messageCount: number
  /** The member has sent at least one message (absent: treat as sent). */
  sent?: boolean
  /** One line from the last non-empty message, tool markers removed (≤120 characters). */
  preview: string
  draftInput?: string
  titleAutoGenerated?: boolean
  pinned?: boolean
  pinnedAt?: string
  revision?: number
  /** Its main topic (主な話題), when started from a record's 「相談する」. */
  topicRecordId?: string
  /** What it is linked to (known kinds only), the main topic marked `main`. */
  links?: ConsultationLinkRef[]
}

export interface ChatHistoryChange {
  companyId: string
  /** The session that changed; absent when the whole company's history may have changed. */
  sessionId?: string
  /** `save` = messages / draft (the writing tab already has them), `patch` = title, pin or AI session, `delete`. */
  kind?: 'save' | 'patch' | 'delete'
  deletedSessionId?: string
}
