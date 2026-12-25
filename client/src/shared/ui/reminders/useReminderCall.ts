import { useState } from 'react'
import { REMINDER_WORDS as W, toBePicked, type ReminderOffer } from '../../../../shared/reminder-views'

/**
 * Why what stands in `box` cannot be entrusted yet, or null: a text or a time stands open (or its correction is on its way), so
 * what is drawn is not what would be entrusted; or the member has not said yet who gets it in one of the steps.
 */
export const reminderHold = (box: HTMLElement | null, offer: ReminderOffer): string | null =>
  (box?.querySelector('textarea, [data-editing]') ? W.stillEditing : toBePicked(offer.steps) ? W.pickMissing : null)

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
