// The app's cards as one shape (client/shared/app-card.ts, app-card-kinds.ts). What these protect:
// - the released part types, id prefixes and stored fields never change, and two kinds never share a part type, a stored field or an id prefix (a shared one would store one kind's cards as
//   another's, or draw them with the wrong card);
// - a reply's cards of different kinds come back after a save in the order the tools produced them, and an invalid one
//   is neither kept nor drawn;
// - only the kinds that wait for the person's answer count as 「まだ押していないカード」 (today 「まとめて片づける案」: a
//   「伝える」 card, which may need no press at all, never keeps a 「頼んだこと」 open).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { UIMessage } from 'ai'
import { APP_CARD_KINDS, storedCardsAwaitingAnswer } from '../shared/app-card-kinds'
import { appCardPart } from '../shared/app-card'
import { SETTLE_PROPOSAL_CARD, type SettleProposalCardRef } from '../shared/settle-proposals'
import { RELAY_CARD, type RelayCardRef } from '../shared/relay-card'
import { APPROVAL_CARD, type ApprovalCardRef } from '../shared/approvals'
import { WORK_STORY_OFFER_CARD, type WorkStoryOfferCardRef } from '../shared/work-story-offer'
import { sessionMessageToUIMessage, uiMessageToSessionMessage } from '../src/features/chat/chatSessionMessages'

const AT = '2026-11-30T00:00:00.000Z'
const SETTLE: SettleProposalCardRef = { id: 's1', companyId: 'co', conversationId: 'c1', items: [{ recordId: 'task-0000aa', action: 'complete', label: '完了にする', version: 3 }], at: AT }
const RELAY: RelayCardRef = { id: 'r1', companyId: 'co', sourceSessionId: 'c1', targetSessionId: 'c2', from: 'tomari', words: '伝えて', proposal: true, at: AT }
const APPROVAL: ApprovalCardRef = { id: 'a1', companyId: 'co', conversationId: 'c1', approvalId: 'approval-0000aa', origin: 'made', at: AT }
const WORK_STORY_OFFER: WorkStoryOfferCardRef = { id: 'wso1', companyId: 'co', conversationId: 'c1', at: AT }

test('no two kinds of card share a part type, a stored field or an id prefix', () => {
  for (const key of ['partType', 'field', 'idPrefix'] as const) {
    const values = APP_CARD_KINDS.map(k => k[key])
    assert.equal(new Set(values).size, values.length, key)
  }
})

test('the released names of each kind never change (stored history and released apps read them)', () => {
  // part type, part id prefix, stored message field — as released; a rename would drop those cards from saved conversations.
  assert.deepEqual(APP_CARD_KINDS.map(k => [k.partType, k.idPrefix, k.field]), [
    ['data-plugin-operation', 'plugin-op', 'pluginOperations'],
    ['data-approval', 'approval', 'approvals'],
    ['data-share-proposal', 'share-proposal', 'shareProposals'],
    ['data-settle-proposal', 'settle-proposal', 'settleProposals'],
    ['data-relay-card', 'relay-card', 'relayCards'],
    ['data-job-proposal', 'job-proposal', 'jobProposals'],
    ['data-ai-asked', 'ai-asked', 'aiAsked'],
    ['data-browser-plan', 'browser-plan', 'browserPlans'],
    ['data-browser-inspection', 'browser-inspection', 'browserInspections'],
    ['data-minutes-deal-choice', 'minutes-deal', 'minutesDealChoices'],
    ['data-mail-draft', 'mail-draft', 'mailDrafts'],
    ['data-drive-overwrite', 'drive-overwrite', 'driveOverwrites'],
    ['data-ask-proposal', 'ask-proposal', 'askProposals'],
    ['data-nudge-text', 'nudge-text', 'nudgeTexts'],
    ['data-nudge-proposal', 'nudge-proposal', 'nudgeProposals'],
    ['data-hand-proposal', 'hand-proposal', 'handProposals'],
    ['data-work-proposal', 'work-proposal', 'workProposals'],
    ['data-paragraph-proposal', 'paragraph-proposal', 'paragraphProposals'],
    ['data-browser-company-skill', 'browser-company-skill', 'browserCompanySkills'],
    ['data-browser-show-example', 'browser-show-example', 'browserShowExamples'],
    ['data-carried-recorded', 'carried-recorded', 'carriedRecorded'],
    ['data-browser-pc', 'browser-pc', 'browserPcs'],
    ['data-browser-access', 'browser-access', 'browserAccessAsks'],
    ['data-reminder', 'reminder', 'reminderCards'],
    ['data-calendar-entry', 'calendar-entry', 'calendarEntries'],
    ['data-work-story-offer', 'work-story-offer', 'workStoryOffers'],
  ])
})

test('a reply\'s cards of several kinds come back after a save in the order the tools made them; an invalid card is dropped', () => {
  const reply: UIMessage = {
    id: 'm1', role: 'assistant', parts: [
      { type: 'text', text: 'まとめました' },
      appCardPart(RELAY_CARD, RELAY), appCardPart(WORK_STORY_OFFER_CARD, WORK_STORY_OFFER), appCardPart(APPROVAL_CARD, APPROVAL), appCardPart(SETTLE_PROPOSAL_CARD, SETTLE),
      { type: SETTLE_PROPOSAL_CARD.partType, id: 'settle-proposal-bad', data: { ...SETTLE, id: 'bad', items: [] } },
    ] as UIMessage['parts'],
  }
  const stored = uiMessageToSessionMessage(reply, new Date(AT))
  assert.deepEqual(stored.relayCards, [RELAY])
  assert.deepEqual(stored.settleProposals, [SETTLE], 'the card with no item is not kept')
  assert.deepEqual(stored.workStoryOffers, [WORK_STORY_OFFER])
  const restored = sessionMessageToUIMessage(JSON.parse(JSON.stringify(stored)))
  assert.deepEqual(restored.parts.filter(p => p.type !== 'text').map(p => (p as { id?: string }).id), ['relay-card-r1', 'work-story-offer-wso1', 'approval-a1', 'settle-proposal-s1'])
})

test('only cards that wait for the person\'s answer count as not pressed: the settle card does, the 「伝える」 card does not', () => {
  assert.deepEqual(storedCardsAwaitingAnswer({ settleProposals: [SETTLE], relayCards: [RELAY], approvals: [APPROVAL] }).map(c => c.id), ['s1'])
  assert.deepEqual(storedCardsAwaitingAnswer({ settleProposals: [{ ...SETTLE, items: [] }] }), [], 'a card that cannot be drawn cannot be pressed: not counted')
})
