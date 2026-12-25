import { useState } from 'react'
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
  return <MailDraftCard card={{ id: `task-${messageId}`, companyId, conversationId: null, draft: result.draft, byAi: true, at: result.draft.updatedAt }} justRead onDone={onDone} replyBox={replyBox} />
}

/**
 * On a message's own page (from its やること, a search, anywhere): the card that sends it, while it waits for its author —
 * a draft, or a send nobody knows arrived. The way to an unsent one once its consultation is closed, whatever it is sent
 * by. Whether it waits is read once: one sent here keeps saying so. One that waits for nobody here is the page's alone.
 */
export function RecordMailCard({ companyId, messageId }: { companyId: string; messageId: string }) {
  const result = useOutboundMail(companyId, messageId)
  if (result === null) return null
  if (!result.success) return result.offline ? <p role="alert" className="px-5 pt-5 text-caption font-normal text-text-muted">{result.error}</p> : null
  const { draft } = result
  if (draft.byMe === false || (draft.state !== 'draft' && draft.state !== 'unknown')) return null
  return <div className="px-5 pt-5"><MailDraftCard card={{ id: `record-${draft.id}`, companyId, conversationId: null, draft, byAi: draft.wordsBy !== 'human', at: draft.updatedAt }} justRead /></div>
}

/**
 * A consultation's mail draft card drawn outside it (とまり's 「頼んだこと」, stage 2c): the draft as the server holds it now
 * — never the copy the consultation's history kept (sent, thrown away or changed since) —, with the card's own id and
 * consultation, so the press and what it records are the consultation's as before. The list is of what is not over yet: a
 * draft sent or thrown away is not drawn (thrown away here: it leaves at once; sent here: 「送りました」 is seen first).
 */
export function MirroredMailDraftCard({ card }: { card: MailDraftCardRef }) {
  const result = useOutboundMail(card.companyId, card.draft.id)
  const [discarded, setDiscarded] = useState(false)
  if (discarded || (result?.success && (result.draft.state === 'sent' || result.draft.state === 'discarded'))) return null
  if (result === null) return <p className="flex items-center gap-1.5 text-caption font-normal text-text-muted"><CircleNotch size={12} className="animate-spin" />下書きを読み込んでいます...</p>
  if (!result.success) return <p role="alert" className="text-caption font-normal text-text-muted">{result.error}</p>
  return <MailDraftCard key={`${result.draft.id}:${result.draft.version}`} card={{ ...card, draft: result.draft }} justRead
    onDone={how => { if (how === 'discarded') setDiscarded(true) }} />
}
