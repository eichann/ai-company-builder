import type { MailAttachmentView } from '../../../../../shared/types/outbound-mail'

/** Whether a send need not wait for the mail's files: each one's pages are shown, or cannot be. */
export function filesAllRead(files: readonly MailAttachmentView[] | undefined, read: ReadonlySet<string>): boolean {
  return (files ?? []).every(f => f.bytesDeleted || read.has(f.sha256))
}

/** The files (sha256) a card's send no longer waits for, with one of them read now, or being read again. */
export function withFileRead(files: ReadonlySet<string>, sha256: string, ready: boolean): ReadonlySet<string> {
  const next = new Set(files)
  if (ready) next.add(sha256)
  else next.delete(sha256)
  return next
}
