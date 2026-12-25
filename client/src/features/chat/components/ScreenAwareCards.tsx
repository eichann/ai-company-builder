import { useContext } from 'react'
import type { ApprovalCardRef } from '../../../../shared/approvals'
import type { JobProposalCardRef } from '../../../../shared/job-proposals'
import type { BrowserPlanCardRef } from '../../../../shared/browser-plans'
import type { BrowserInspectionRef } from '../../../../shared/browser-inspection'
import { runCommand, useCommandAvailable } from '../../../shared/commands/commands'
import { ApprovalCard } from './ApprovalCard'
import { JobProposalCard } from './JobProposalCard'
import { BrowserPlanCard } from '../../browser-plans/components/BrowserPlanCard'
import { BrowserInspectionCard } from '../../browser-plans/components/BrowserInspectionCard'
import type { BrowserPcCardRef } from '../../../../shared/browser-pc-card'
import { BrowserPcCard } from '../../settings/components/BrowserPcCard'
import { CardWaitContext } from '../cardWait'
import { ReviewActionsContext } from '../review-context'

// The app's cards that need more than the card to be drawn (appCardViews.tsx): what they read of the screen around them.

/** ［大きく開く（タブ）］ on an approval card: only where something opens a record's tab (not a consultation's own window). */
export function ApprovalCardView({ card }: { card: ApprovalCardRef }) {
  const canOpenRecord = useCommandAvailable('record.open')
  return <ApprovalCard card={card} onOpenLarge={canOpenRecord ? () => void runCommand('record.open', { recordId: card.approvalId }) : undefined} />
}

/** The same for a 「自動の仕事の案」 card: a tab of its own (a candidate is not a record). */
export function JobProposalCardView({ card }: { card: JobProposalCardRef }) {
  const canOpen = useCommandAvailable('jobProposal.open')
  return <JobProposalCard card={card} onOpenLarge={canOpen ? () => void runCommand('jobProposal.open', { companyId: card.companyId, candidateId: card.candidateId }) : undefined} />
}

export function BrowserPlanCardView({ card }: { card: BrowserPlanCardRef }) {
  return <BrowserPlanCard companyId={card.companyId} planId={card.planId} />
}

/** A 「ブラウザ操作」 stopped card's answer buttons send the member's own message through the conversation's send. */
export function BrowserInspectionCardView({ card }: { card: BrowserInspectionRef }) {
  const { say } = useContext(ReviewActionsContext)
  const wait = useContext(CardWaitContext)
  return <BrowserInspectionCard companyId={card.companyId} planId={card.planId} say={say} wait={wait ? { until: wait.until(card.planId), written: wait.written, onWaits: wait.onWaits } : undefined} />
}

/** 「ブラウザ操作を使う準備」: once this PC is usable, the asked work goes on through the conversation's ordinary send. */
export function BrowserPcCardView({ card }: { card: BrowserPcCardRef }) {
  const { say, openBrowserPcCard } = useContext(ReviewActionsContext)
  return <BrowserPcCard card={card} say={say} wentOn={!!say && openBrowserPcCard !== card.id} />
}
