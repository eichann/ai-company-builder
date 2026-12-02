// The new 受け箱's one switch (notifications.md "The new 受け箱"): per company, on this PC only — the owner turns it on for
// his own company first, nothing goes to the server or the company folder, and off (the default) is today's screens exactly.
// Kept in localStorage like the frame choice (src/app/frameChoice.ts); unreadable or anything but 'on' = off.

export const NEW_INBOX_KEY_PREFIX = 'newInbox:'

type ReadStore = Pick<Storage, 'getItem'>
type WriteStore = Pick<Storage, 'setItem' | 'removeItem'>

/** Whether the member turned the new 受け箱 on for this company on this PC; storage missing or unreadable → off. */
export function readNewInbox(store: ReadStore | undefined, companyId: string | undefined): boolean {
  if (!companyId) return false
  try {
    return store?.getItem(NEW_INBOX_KEY_PREFIX + companyId) === 'on'
  } catch {
    return false
  }
}

/** Saves the choice (off removes the key); false when storage refused (the screen still switches for this session). */
export function writeNewInbox(store: WriteStore | undefined, companyId: string, on: boolean): boolean {
  try {
    if (!store) return false
    if (on) store.setItem(NEW_INBOX_KEY_PREFIX + companyId, 'on')
    else store.removeItem(NEW_INBOX_KEY_PREFIX + companyId)
    return true
  } catch {
    return false
  }
}
