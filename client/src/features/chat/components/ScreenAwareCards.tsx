import type { ApprovalCardRef } from '../../../../shared/approvals'
import type { JobProposalCardRef } from '../../../../shared/job-proposals'
import { runCommand, useCommandAvailable } from '../../../shared/commands/commands'
import { ApprovalCard } from './ApprovalCard'
import { JobProposalCard } from './JobProposalCard'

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
