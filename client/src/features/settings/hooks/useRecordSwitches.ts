import { useCallback, useSyncExternalStore } from 'react'
import { recordShown, type RecordSwitch, type RecordSwitchValue } from '../../../../shared/record-switches'
import { recordSwitchesStore, type RecordSwitchesView } from '../recordSwitchesStore'

const NONE: RecordSwitchesView = { switches: null, status: 'loading', error: null, busy: null }

/**
 * 「使う記録」 of the company on screen (one read per window and company, shared by the settings and the screen).
 * `shows(which)` is the server's `show`, and true for anything not answered (an older server, not read yet, a failure).
 */
export function useRecordSwitches(companyId: string | undefined) {
  const store = recordSwitchesStore()
  const view = useSyncExternalStore(store.subscribe, () => (companyId ? store.view(companyId) : NONE))
  const shows = useCallback((which: RecordSwitch) => recordShown(view.switches, which), [view.switches])
  const change = useCallback((which: RecordSwitch, value: RecordSwitchValue) => companyId ? store.change(companyId, which, value) : Promise.resolve(), [companyId, store])
  return { ...view, shows, change }
}
