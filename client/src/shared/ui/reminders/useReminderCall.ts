import { useState } from 'react'
import { REMINDER_WORDS as W } from '../../../../shared/reminder-views'

/** A text of it stands open in `box`, or its correction is on its way: what is drawn is not yet what would be entrusted. */
export const editingIn = (box: HTMLElement | null): boolean => box?.querySelector('textarea') != null

/** A call of the rows: busy while it goes, and why it did not go through. */
export function useReminderCall() {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const call = async (go: () => Promise<string | null>): Promise<string | null> => {
    setBusy(true)
    try { return await go() } catch { return W.failed } finally { setBusy(false) }
  }
  return { busy, failure, setFailure, call, press: (go: () => Promise<string | null>) => { setFailure(null); void call(go).then(setFailure) } }
}
