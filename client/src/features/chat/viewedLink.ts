// 「あとからつなぐ」 (UX stage 5 S7, decisions 4・13 of 2026-11-28; chat-ui-and-history.md "Linking a consultation
// later"): a stored consultation's row offers to link it to what is viewed now as well, or to take that link off.
// The main topic is never changed here: adding never makes it, and the main link is not taken off here (the chip's × and
// the card's 「外す」 do that). Pure: ChatSidebar draws the menu from it.
import type { ChatSessionSummary } from '../../../shared/chat-history'
import { CONSULTATION_LINKS_FULL, MAX_CONSULTATION_LINKS } from '../../../shared/consultation-links'
import { linkedRecordIds } from './conversationRows'

export const LINK_VIEWED_LABEL = 'いま見ているものにもつなぐ'
export const UNLINK_VIEWED_LABEL = 'いま見ているものとのつながりを外す'
/** Why 「いま見ているものにもつなぐ」 cannot be pressed (one plain line each). */
export const LINK_VIEWED_REASONS = {
  nothingViewed: 'やることや案件を開くと、この相談をそれにつなげます',
  isMain: 'いま見ているものが、この相談の主な話題です',
  linked: 'いま見ているものには、もうつながっています',
  full: CONSULTATION_LINKS_FULL,
} as const
export const LINK_VIEWED_HINT = '主な話題は替わりません。会話もそのままです'
export const UNLINK_VIEWED_HINT = '相談は残ります。主な話題は替わりません'
/** The topic changed meanwhile (another screen): nothing was taken off. */
export const UNLINK_TOPIC_CHANGED = 'この相談の主な話題が変わったため、外していません。もう一度お確かめください。'

export interface ViewedLinkMenu {
  /** 「いま見ているものにもつなぐ」: `reason` set → shown disabled with it. */
  add: { reason: string | null }
  /** 「いま見ているものとのつながりを外す」: only while the viewed record is linked, not as the main topic. */
  remove: boolean
}

/** What a stored consultation's row offers about the record viewed now (null: nothing is viewed). */
export function viewedLinkMenu(session: Pick<ChatSessionSummary, 'topicRecordId' | 'links'>, viewedId: string | null): ViewedLinkMenu {
  if (!viewedId) return { add: { reason: LINK_VIEWED_REASONS.nothingViewed }, remove: false }
  if (session.topicRecordId === viewedId) return { add: { reason: LINK_VIEWED_REASONS.isMain }, remove: false }
  const ids = linkedRecordIds(session)
  if (ids.includes(viewedId)) return { add: { reason: LINK_VIEWED_REASONS.linked }, remove: true }
  // The store refuses the 21st as well (the authority); said before pressing when the list already shows 20.
  if (ids.length >= MAX_CONSULTATION_LINKS) return { add: { reason: LINK_VIEWED_REASONS.full }, remove: false }
  return { add: { reason: null }, remove: false }
}
