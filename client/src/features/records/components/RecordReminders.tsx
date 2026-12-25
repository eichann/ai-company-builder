import { useState } from 'react'
import type { ReminderCardAct, ReminderOnRecord } from '../../../../shared/reminder-views'
import { useInterval } from '../../../shared/hooks/useInterval'
import { ReminderPanel } from '../../../shared/ui/reminders/ReminderPanel'
import { actOnRecordReminder, getRecordReminders, type RecordReminderCalls } from '../api'

/** Whose turn it is moves without anything on this screen: read again this often while it is up. */
const AGAIN_MS = 60_000

/** 「任せた催促」 of a record, for the member who entrusted them alone; nothing where there are none. Key it by the record. */
export function RecordReminders({ companyId, recordId, calls }: { companyId: string; recordId: string; calls?: RecordReminderCalls }) {
  const [list, setList] = useState<ReminderOnRecord[]>([])
  const [begun, setBegun] = useState(false)
  const load = () => { setBegun(true); void getRecordReminders(companyId, recordId, calls).then(setList).catch(() => {}) }
  // At once the first time, then each minute.
  useInterval(load, begun ? AGAIN_MS : 0)
  const act = async (a: ReminderCardAct) => {
    const why = await actOnRecordReminder(companyId, recordId, a, calls)
    if (why === null) load()
    return why
  }
  const ports = {
    stop: (id: string) => act({ do: 'stop', id }), entrust: (hash: string) => act({ do: 'entrust', hash }),
    revise: (hash: string, change: Extract<ReminderCardAct, { do: 'revise' }>['change']) => act({ do: 'revise', hash, change }),
  }
  return <>{list.map(r => <ReminderPanel key={r.id} reminder={r} ports={ports} />)}</>
}
