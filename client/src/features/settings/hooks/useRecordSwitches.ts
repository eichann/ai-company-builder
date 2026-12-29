import { useCallback, useSyncExternalStore } from 'react'
import { recordShown, type RecordSwitch, type RecordSwitchValue } from '../../../../shared/record-switches'
import { useAuthStore } from '../../../stores/authStore'
import { recordSwitchesStore, type RecordSwitchesView } from '../recordSwitchesStore'

const NONE: RecordSwitchesView = { switches: null, status: 'loading', error: null, busy: null }

/**
 * 「画面に出す物」 of the signed-in account in the company on screen (one read per window, account and company, shared by
 * the settings and the screen). `shows(which)` is the server's `show`, and true for anything not answered (an older
 * server, not read yet, a failure). Each mount — the settings opened, the company shown again — starts the first read, or
 * reads a failed one again; drawing only looks.
 */
export function useRecordSwitches(companyId: string | undefined) {
  const accountId = useAuthStore(s => s.user?.id)
  const store = recordSwitchesStore()
  const subscribe = useCallback((listener: () => void) => {
    const stop = store.subscribe(listener)
    if (accountId && companyId) store.retry(accountId, companyId)
    return stop
  }, [store, accountId, companyId])
  const view = useSyncExternalStore(subscribe, () => (accountId && companyId ? store.view(accountId, companyId) : NONE))
  const shows = useCallback((which: RecordSwitch) => recordShown(view.switches, which), [view.switches])
  const change = useCallback((which: RecordSwitch, value: RecordSwitchValue) =>
    accountId && companyId ? store.change(accountId, companyId, which, value) : Promise.resolve(), [accountId, companyId, store])
  return { ...view, shows, change }
}
