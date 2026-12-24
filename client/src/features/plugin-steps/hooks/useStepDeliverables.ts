import { useCallback, useState } from 'react'
import type { StepDeliverablesView } from '../../../../shared/step-deliverables'
import { useIpcEvent } from '../../../shared/hooks/useIpcEvent'
import { madeFileAsHere, onRecordsMayHaveChanged, readStepDeliverables } from '../api'

/** After this long without an answer it is said as not read: nothing waits on it for ever. */
const READ_WAIT_MS = 5_000

export interface StepDeliverablesRead {
  /** `unread`: the server could not be asked (or has not answered yet) — never taken for 「ない」. */
  state: 'reading' | 'read' | 'unread'
  view: StepDeliverablesView | null
  reread: () => void
}
type Held = { key: string; state: StepDeliverablesRead['state']; view: StepDeliverablesView | null }

/**
 * What a business plugin's step made for a record (plugin-steps.md "What the step made"), read when
 * the card is shown and again whenever records change (the AI may hand it over while the card is open).
 */
export function useStepDeliverables(companyId: string, rootPath: string, recordId: string): StepDeliverablesRead {
  const [held, setHeld] = useState<Held>({ key: '', state: 'reading', view: null })
  const key = `${companyId}\n${recordId}`
  // Once when shown (a new key re-subscribes), then on every records signal of this company.
  const subscribe = useCallback((listener: (payload: string) => void) => {
    listener(key)
    return onRecordsMayHaveChanged(companyId, () => listener(key))
  }, [companyId, key])
  const read = (k: string) => {
    const [c, r] = k.split('\n')
    // Not read this time: what was read before stays, and only a card that has nothing says so.
    const unread = () => setHeld(was => (was.key === k && was.state === 'read' ? was : { key: k, state: 'unread', view: null }))
    const late = setTimeout(unread, READ_WAIT_MS)
    void readStepDeliverables(c, r)
      .then(async view => (view && view !== 'unread' ? { ...view, files: await Promise.all(view.files.map(f => madeFileAsHere(rootPath, f))) } : view))
      .then(view => { if (view === 'unread') unread(); else setHeld({ key: k, state: 'read', view: view ?? null }) }, unread)
      .finally(() => clearTimeout(late))
  }
  useIpcEvent(subscribe, read)
  const mine = held.key === key ? held : null
  return { state: mine?.state ?? 'reading', view: mine?.view ?? null, reread: () => { setHeld({ key, state: 'reading', view: null }); read(key) } }
}
