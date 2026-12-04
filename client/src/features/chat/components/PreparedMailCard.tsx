import { CircleNotch } from '@phosphor-icons/react'
import type { MailDraftCard as MailDraftCardRef } from '../../../../shared/outbound-mail'
import { useOutboundMail } from '../hooks/useOutboundMail'
import { MailDraftCard } from './MailDraftCard'

/**
 * A mail draft the AI made for a task (its 「AI が用意したもの」), read from the server now: the
 * latest version, checked and sent with the same card as in the consultation (the person sends).
 * The caller keys it by the draft's id. `replyBox`: drawn as a 連絡's reply box (`MailDraftCard`).
 */
export function PreparedMailCard({ companyId, messageId, onDone, replyBox }: { companyId: string; messageId: string; onDone?: () => void; replyBox?: boolean }) {
  const result = useOutboundMail(companyId, messageId)
  if (result === null) return <p className="flex items-center gap-1.5 text-caption font-normal text-gray-400"><CircleNotch size={12} className="animate-spin" />下書きを読み込んでいます...</p>
  if (!result.success) return <p role="alert" className="text-caption font-normal text-gray-500">{result.error}</p>
  return <MailDraftCard card={{ id: `task-${messageId}`, companyId, conversationId: null, draft: result.draft, byAi: true, at: result.draft.updatedAt }} onDone={onDone} replyBox={replyBox} />
}

/**
 * A consultation's mail draft card drawn outside it (とまり's 「頼んだこと」, stage 2c): the draft as the server holds it now
 * — never the copy the consultation's history kept (sent, thrown away or changed since) —, with the card's own id and
 * consultation, so the press and what it records are the consultation's as before.
 */
export function MirroredMailDraftCard({ card }: { card: MailDraftCardRef }) {
  const result = useOutboundMail(card.companyId, card.draft.id)
  if (result === null) return <p className="flex items-center gap-1.5 text-caption font-normal text-text-muted"><CircleNotch size={12} className="animate-spin" />下書きを読み込んでいます...</p>
  if (!result.success) return <p role="alert" className="text-caption font-normal text-text-muted">{result.error}</p>
  return <MailDraftCard key={`${result.draft.id}:${result.draft.version}`} card={{ ...card, draft: result.draft }} />
}
