import { useState } from 'react'
import { awaitDayLabel, awaitReplyDefault, localDay, MAIL_WORDS } from '../../shared/outbound-mail'
import { filesAllRead, withFileRead } from '../features/chat/components/filesRead'
import { MailDraftCard } from '../features/chat/components/MailDraftCard'
import { MailSendButton } from '../features/chat/components/MailSendButton'
import { STATE_BOX } from '../shared/ui/stateStyles'
import type { useLinkAndSend } from './useLinkAndSend'

/**
 * Under a meeting's question (its 〇〇 and who will see part of the meeting stand there): the thanks as it will go, and
 * the one button that links the meeting and sends it (`useLinkAndSend`). A press counts only once whom the mail goes to
 * and the button have been in sight a moment (`MailSendButton`). ［つなぐだけ］ in the question leaves the mail for its
 * own card, where it can be put right or thrown away. A file that goes with it is read here first: the button waits.
 */
export function LinkAndSend({ companyId, both }: { companyId: string; both: ReturnType<typeof useLinkAndSend> }) {
  const { shown, busy, note, setNote, press } = both
  const [filesRead, setFilesRead] = useState<ReadonlySet<string>>(new Set())
  const said = note && <p role="status" className={`rounded-control border px-2 py-1.5 text-small ${STATE_BOX[note.tone]}`}>{note.text}</p>
  if (!shown) return said ? <div className="mt-3">{said}</div> : null
  const { draft, target } = shown
  const wait = awaitReplyDefault(draft.awaitReply ?? null, localDay())
  return (
    <section aria-label="用意したお礼" className="mt-3 space-y-2">
      <h3 className="text-small font-medium text-text">用意したお礼</h3>
      <MailDraftCard key={`${draft.id}:${draft.version}:${draft.hash}`} card={{ id: `link-${draft.id}`, companyId, conversationId: null, draft, byAi: true, at: draft.updatedAt }} justRead inSet
        onFileRead={(sha256, ready) => setFilesRead(was => withFileRead(was, sha256, ready))} />
      <p className="text-caption text-text-muted">直したいときは［つなぐだけ］を押すと、下に出るメールで直せます。{MAIL_WORDS.replyBoxNoUndoMail}</p>
      {wait.on && <p className="text-small text-text-muted">{MAIL_WORDS.awaitReply(awaitDayLabel(wait.day))}</p>}
      {said}
      <p className="break-words text-small text-text-muted">つなぐ先：<span className="text-body font-strong text-text">{target.title}</span></p>
      <div className="flex flex-wrap items-center gap-2">
        <MailSendButton key={`${target.id}:${draft.id}:${draft.hash}`} draft={draft} disabled={busy || !filesAllRead(draft.attachments, filesRead)} onSend={press}
          onEarly={() => setNote({ tone: 'warn', text: MAIL_WORDS.pressedEarly })}>{busy ? 'つないで、送っています…' : 'つないで、お礼を送る'}</MailSendButton>
      </div>
    </section>
  )
}
