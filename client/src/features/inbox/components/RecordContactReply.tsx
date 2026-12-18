import { useState, type ReactNode } from 'react'
import { readContact, type ContactReads } from '../api'
import { contactLook } from '../contactModel'
import { createContactStore, shownView } from '../contactStore'
import { useContacts } from '../hooks/useContacts'

/** The reply box drawn by AppShell (features/chat `ContactReply`), as `ContactCard`'s `renderReply`. */
export type RenderContactReply = (interactionId: string, box: { draftId: string | null; preparing: boolean; title: string }, onSent: () => void) => ReactNode

/**
 * The record card's 元のスレッド of a 来た連絡 or a 返事のお願い with 「連絡」1枚's reply box under it (inbox.md "The message and
 * the reply on the card"): the contact is read as the card reads it and the box is shown exactly when the card would show
 * it (`contactLook(…, draftsInline)`'s `replyBox`: the member's own 返事のお願い still to answer). `renderThread` gets the
 * draft the box shows, so the thread does not list it a second time. Gone or failed: the thread alone. Not read yet:
 * nothing, so a draft is never editable in the thread's list and then moved into the box, edits lost (Codex review).
 * `stamp`: read again when it changes (the record card read a newer record).
 */
export function RecordContactReply({ companyId, recordId, stamp, renderThread, renderReply, reads }: {
  companyId: string
  recordId: string
  stamp: string
  renderThread: (shownInBox: string | null) => ReactNode
  renderReply: RenderContactReply
  reads?: ContactReads
}) {
  const [store] = useState(() => createContactStore((c, id) => readContact(c, id, reads)))
  const entry = useContacts(store, companyId, [`${recordId}@${stamp}`]).get(recordId)
  if (!entry) return null
  const view = shownView(entry)
  const box = view ? contactLook(view, undefined, true).replyBox : null
  return <>
    {renderThread(box?.draftId ?? null)}
    {view && box && (
      <section aria-label="返事" data-record-reply-box className="mt-2 flex flex-col gap-1">
        <h4 className="text-small font-strong text-text-muted">返事</h4>
        {renderReply(view.interaction.id, { ...box, title: view.interaction.title }, () => store.refresh(companyId, recordId))}
      </section>
    )}
  </>
}
