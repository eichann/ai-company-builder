// The new 受け箱's one switch (notifications.md "The new 受け箱"): per company, on this PC only — nothing goes to the server
// or the company folder. On is the default (owner 2026-12-04: 「最初から使う」); a member who chose 使わない keeps it ('off'
// is saved, so it outlives the default), and off is today's screens exactly.
// Kept in localStorage like the frame choice (src/app/frameChoice.ts); nothing saved, another word or unreadable = on.

export const NEW_INBOX_KEY_PREFIX = 'newInbox:'
/** The member's explicit 使わない; anything else (nothing chosen yet, 'on', an older value) is on. */
const OFF = 'off'

type ReadStore = Pick<Storage, 'getItem'>
type WriteStore = Pick<Storage, 'setItem'>

/** Whether the new 受け箱 is on for this company on this PC: on unless the member chose 使わない here; no company → off. */
export function readNewInbox(store: ReadStore | undefined, companyId: string | undefined): boolean {
  if (!companyId) return false
  try {
    return store?.getItem(NEW_INBOX_KEY_PREFIX + companyId) !== OFF
  } catch {
    return true
  }
}

/** Saves the choice, both ways (an 'off' must outlive the default); false when storage refused (the screen still switches for this session). */
export function writeNewInbox(store: WriteStore | undefined, companyId: string, on: boolean): boolean {
  try {
    if (!store) return false
    store.setItem(NEW_INBOX_KEY_PREFIX + companyId, on ? 'on' : OFF)
    return true
  } catch {
    return false
  }
}
