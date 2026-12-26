import { useContext } from 'react'
import type { BrowserInspectionRef } from '../../../../shared/browser-inspection'
import type { BrowserAccessCardRef } from '../../../../shared/browser-access'
import type { BrowserPcCardRef } from '../../../../shared/browser-pc-card'
import type { BrowserPlanCardRef } from '../../../../shared/browser-plans'
import { BrowserAccessAskCard } from '../../browser-access/BrowserAccessAskCard'
import { BrowserInspectionCard } from '../../browser-plans/components/BrowserInspectionCard'
import { BrowserPlanCard } from '../../browser-plans/components/BrowserPlanCard'
import { BrowserPcCard } from '../../settings/components/BrowserPcCard'
import { CardWaitContext } from '../cardWait'
import { ReviewActionsContext } from '../review-context'

// The browser operation's cards as a consultation draws them, loaded with the first one (appCardViews.tsx).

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

/** 「サイトを使えるようにするお願い」: once decided, the asked work goes on through the conversation's ordinary send. */
export function BrowserAccessCardView({ card }: { card: BrowserAccessCardRef }) {
  const { say } = useContext(ReviewActionsContext)
  return <BrowserAccessAskCard card={card} say={say} />
}
