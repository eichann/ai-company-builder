import { useContext, useLayoutEffect, type ComponentType, type ReactNode } from 'react'
import type { AppCard, AppCardKind } from '../../../shared/app-card'
import { appCardKindOf } from '../../../shared/app-card-kinds'
import { PLUGIN_OPERATION_CARD } from '../../../shared/plugin-operations'
import { APPROVAL_CARD } from '../../../shared/approvals'
import { SHARE_PROPOSAL_CARD, type ShareProposalCardRef } from '../../../shared/share-proposals'
import { SETTLE_PROPOSAL_CARD, type SettleProposalCardRef } from '../../../shared/settle-proposals'
import { RELAY_CARD } from '../../../shared/relay-card'
import { JOB_PROPOSAL_CARD } from '../../../shared/job-proposals'
import { AI_ASKED_CARD } from '../../../shared/ai-asked'
import { BROWSER_PLAN_CARD } from '../../../shared/browser-plans'
import { BROWSER_INSPECTION_CARD } from '../../../shared/browser-inspection'
import { MINUTES_BUNDLE_CHOICE_CARD, type MinutesBundleChoiceCard as MinutesBundleChoiceCardRef } from '../../../shared/minutes-app'
import { MAIL_DRAFT_CARD } from '../../../shared/outbound-mail'
import { DRIVE_OVERWRITE_CARD, type DriveOverwriteCard as DriveOverwriteCardRef } from '../../../shared/drive-overwrite'
import { ASK_PROPOSAL_CARD, type AskProposalCardRef } from '../../../shared/ask-proposals'
import { NUDGE_TEXT_CARD, type NudgeTextCardRef } from '../../../shared/nudge-texts'
import { NUDGE_PROPOSAL_CARD, type NudgeProposalCardRef } from '../../../shared/nudge-proposals'
import { HAND_PROPOSAL_CARD, type HandProposalCardRef } from '../../../shared/hand-proposals'
import { PARAGRAPH_PROPOSAL_CARD, type ParagraphProposalCardRef } from '../../../shared/paragraph-proposals'
import { WORK_PROPOSAL_CARD, type WorkProposalCardRef } from '../../../shared/work-proposals'
import { COMPANY_SKILL_CARD, type CompanySkillCardRef } from '../../../shared/browser-show/company-skill-card'
import { SHOW_EXAMPLE_CARD, type ShowExampleCardRef } from '../../../shared/browser-show/example-card'
import { CARRIED_RECORDED_CARD, type CarriedRecordedCard } from '../../../shared/carried-recorded-card'
import { BROWSER_PC_CARD } from '../../../shared/browser-pc-card'
import { BROWSER_ACCESS_CARD, type BrowserAccessCardRef } from '../../../shared/browser-access'
import { CHASE_CARD, type ChaseCardRef } from '../../../shared/chase-card'
import { REMINDER_CARD, type ReminderCardRef } from '../../../shared/reminder-card'
import { CALENDAR_ENTRY_CARD, type CalendarEntryCardRef } from '../../../shared/calendar-entry'
import type { BrowserInspectionRef } from '../../../shared/browser-inspection'
import type { BrowserPcCardRef } from '../../../shared/browser-pc-card'
import type { BrowserPlanCardRef } from '../../../shared/browser-plans'
import { lazyPart } from '../../shared/ui/lazyPart'
import { ChatFollowContext } from './chatFollow'
import { PluginOperationCard } from './components/PluginOperationCard'
import { RelayCard } from './components/RelayCard'
import { AiAskedCardView } from './components/AiAskedCard'
import { MailDraftCard } from './components/MailDraftCard'
import { MirroredMailDraftCard } from './components/PreparedMailCard'
import { ApprovalCardView, JobProposalCardView } from './components/ScreenAwareCards'

// How the chat panel draws each of the app's cards (client/shared/app-card-kinds.ts): one entry per kind, so the panel
// (`MessageParts.tsx`) never names one. A card that waits for the person's answer (`awaitsAnswer`) tells
// `CardAnsweredContext` itself when it is pressed or put down.

/**
 * `Mirrored`: how a `mirrorable` kind is drawn outside its consultation (とまり's 「頼んだこと」) when the card it keeps is not
 * the state to show (a mail draft: read from the server now); absent: the same `View` (it reads its state itself).
 */
interface AppCardView { kind: AppCardKind; View: ComponentType<{ card: AppCard }>; Mirrored?: ComponentType<{ card: AppCard }> }

/**
 * A card not needed at start (「頼む案」, 「ひとこと」, 「知らせる案」, 「渡す案」, sharing and overwriting a Drive file, 「まとめて片づける案」 the minutes' bundle choice and the browser operation's cards: drawn only by the turns that make them) loads with its first card, keeping
 * the renderer's start-up JavaScript within its budget (scripts/check-bundle-size.mjs). The first one takes its height only
 * after its message was drawn, so it tells the conversation then (`ChatFollowContext`): its button is not left below the view.
 */
function lazyCard<Card extends AppCard>(load: () => Promise<ComponentType<{ card: Card }>>): ComponentType<{ card: Card }> {
  return lazyPart(() => load().then(C => function LoadedCard({ card }: { card: Card }) {
    const follow = useContext(ChatFollowContext)
    useLayoutEffect(() => { follow() }, [follow])
    return <C card={card} />
  }))
}
const ShareProposalCard = lazyCard<ShareProposalCardRef>(() => import('./components/ShareProposalCard').then(m => m.ShareProposalCard))
const DriveOverwriteCard = lazyCard<DriveOverwriteCardRef>(() => import('./components/DriveOverwriteCard').then(m => m.DriveOverwriteCard))
const AskProposalCard = lazyCard<AskProposalCardRef>(() => import('./components/AskProposalCard').then(m => m.AskProposalCard))
const NudgeTextCard = lazyCard<NudgeTextCardRef>(() => import('./components/NudgeTextCard').then(m => m.NudgeTextCard))
const NudgeProposalCard = lazyCard<NudgeProposalCardRef>(() => import('./components/NudgeProposalCard').then(m => m.NudgeProposalCard))
const HandProposalCard = lazyCard<HandProposalCardRef>(() => import('./components/HandProposalCard').then(m => m.HandProposalCard))
const ParagraphProposalCard = lazyCard<ParagraphProposalCardRef>(() => import('./components/ParagraphProposalCard').then(m => m.ParagraphProposalCard))
const WorkProposalCard = lazyCard<WorkProposalCardRef>(() => import('./components/WorkProposalCard').then(m => m.WorkProposalCard))
const SettleProposalCard = lazyCard<SettleProposalCardRef>(() => import('./components/SettleProposalCard').then(m => m.SettleProposalCard))
const ShowExampleCard = lazyCard<ShowExampleCardRef>(() => import('../browser-show/ShowExampleCard').then(m => m.ShowExampleCard))
const CompanySkillCard = lazyCard<CompanySkillCardRef>(() => import('../browser-show/CompanySkillCard').then(m => m.CompanySkillCard))
const MinutesBundleChoiceCard = lazyCard<MinutesBundleChoiceCardRef>(() => import('./components/MinutesBundleChoiceCard').then(m => m.MinutesBundleChoiceCard))
const CarriedRecordedCardView = lazyCard<CarriedRecordedCard>(() => import('./components/CarriedRecordedCard').then(m => m.CarriedRecordedCardView))
const BrowserPlanCardView = lazyCard<BrowserPlanCardRef>(() => import('./components/BrowserCardViews').then(m => m.BrowserPlanCardView))
const BrowserInspectionCardView = lazyCard<BrowserInspectionRef>(() => import('./components/BrowserCardViews').then(m => m.BrowserInspectionCardView))
const BrowserPcCardView = lazyCard<BrowserPcCardRef>(() => import('./components/BrowserCardViews').then(m => m.BrowserPcCardView))
const BrowserAccessCardView = lazyCard<BrowserAccessCardRef>(() => import('./components/BrowserCardViews').then(m => m.BrowserAccessCardView))
const ReminderCard = lazyCard<ReminderCardRef>(() => import('./components/ReminderCard').then(m => m.ReminderCard))
const ChaseCard = lazyCard<ChaseCardRef>(() => import('./components/ChaseCard').then(m => m.ChaseCard))
const CalendarEntryCard = lazyCard<CalendarEntryCardRef>(() => import('./components/CalendarEntryCard').then(m => m.CalendarEntryCard))

function view<Card extends AppCard>(kind: AppCardKind<Card>, View: ComponentType<{ card: Card }>, Mirrored?: ComponentType<{ card: Card }>): AppCardView {
  return {
    kind: kind as unknown as AppCardKind, View: View as unknown as ComponentType<{ card: AppCard }>,
    ...(Mirrored ? { Mirrored: Mirrored as unknown as ComponentType<{ card: AppCard }> } : {}),
  }
}

export const APP_CARD_VIEWS: readonly AppCardView[] = [
  view(PLUGIN_OPERATION_CARD, PluginOperationCard),
  view(APPROVAL_CARD, ApprovalCardView),
  view(SHARE_PROPOSAL_CARD, ShareProposalCard),
  view(SETTLE_PROPOSAL_CARD, SettleProposalCard),
  view(RELAY_CARD, RelayCard),
  view(JOB_PROPOSAL_CARD, JobProposalCardView),
  view(AI_ASKED_CARD, AiAskedCardView),
  view(BROWSER_PLAN_CARD, BrowserPlanCardView),
  view(BROWSER_INSPECTION_CARD, BrowserInspectionCardView),
  view(MINUTES_BUNDLE_CHOICE_CARD, MinutesBundleChoiceCard),
  view(MAIL_DRAFT_CARD, MailDraftCard, MirroredMailDraftCard),
  view(DRIVE_OVERWRITE_CARD, DriveOverwriteCard),
  view(ASK_PROPOSAL_CARD, AskProposalCard),
  view(NUDGE_TEXT_CARD, NudgeTextCard),
  view(NUDGE_PROPOSAL_CARD, NudgeProposalCard),
  view(HAND_PROPOSAL_CARD, HandProposalCard),
  view(WORK_PROPOSAL_CARD, WorkProposalCard),
  view(PARAGRAPH_PROPOSAL_CARD, ParagraphProposalCard),
  view(COMPANY_SKILL_CARD, CompanySkillCard),
  view(SHOW_EXAMPLE_CARD, ShowExampleCard),
  view(CARRIED_RECORDED_CARD, CarriedRecordedCardView),
  view(BROWSER_PC_CARD, BrowserPcCardView),
  view(BROWSER_ACCESS_CARD, BrowserAccessCardView),
  view(REMINDER_CARD, ReminderCard),
  view(CHASE_CARD, ChaseCard),
  view(CALENDAR_ENTRY_CARD, CalendarEntryCard),
]

const byPartType: ReadonlyMap<string, AppCardView> = new Map(APP_CARD_VIEWS.map(v => [v.kind.partType, v]))

/**
 * One of the app's cards drawn from a reply's part: undefined when the part is not a card (the panel draws it
 * otherwise), null when it is one that does not read as valid (drawn as nothing).
 */
export function appCardElement(part: { type: string; data?: unknown }, key: string): ReactNode | undefined {
  if (!appCardKindOf(part.type)) return undefined
  const entry = byPartType.get(part.type)
  const card = entry?.kind.read(part.data)
  if (!entry || !card) return null
  const { View } = entry
  return <View key={key} card={card} />
}

/**
 * One of the app's cards drawn outside the consultation it came in (とまり's 「頼んだこと」, stage 2c): only a `mirrorable`
 * kind (anything else: nothing), by its `Mirrored` drawing when it has one (its state read now), else as in the chat.
 */
export function appCardMirroredElement(part: { type: string; data?: unknown }, key: string): ReactNode | undefined {
  const kind = appCardKindOf(part.type)
  if (!kind) return undefined
  const entry = byPartType.get(part.type)
  const card = entry?.kind.read(part.data)
  if (!entry || !card || !kind.mirrorable) return null
  const View = entry.Mirrored ?? entry.View
  return <View key={key} card={card} />
}
