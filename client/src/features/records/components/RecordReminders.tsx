import { useEffect, useState } from 'react'
import type { ReminderCardAct, ReminderOnRecord } from '../../../../shared/reminder-views'
import { useInterval } from '../../../shared/hooks/useInterval'
import { ReminderPanel } from '../../../shared/ui/reminders/ReminderPanel'
import { actOnRecordReminder, getRecordReminders, type RecordReminderCalls } from '../api'

/** Whose turn it is moves without anything on this screen: read again this often while it is up. */
const AGAIN_MS = 60_000

/** 「任せた催促」 of a record, for the member who entrusted them alone; nothing where there are none. */
export function RecordReminders({ companyId, recordId, calls }: { companyId: string; recordId: string; calls?: RecordReminderCalls }) {
  const [list, setList] = useState<ReminderOnRecord[]>([])
  const [rev, setRev] = useState(0)
  useEffect(() => {
    let current = true
    getRecordReminders(companyId, recordId, calls).then(r => { if (current) setList(r) }).catch(() => {})
    return () => { current = false }
  }, [companyId, recordId, calls, rev])
  useInterval(() => setRev(n => n + 1), AGAIN_MS)
  const act = async (a: ReminderCardAct) => {
    const why = await actOnRecordReminder(companyId, recordId, a, calls)
    if (why === null) setRev(n => n + 1)
    return why
  }
  const ports = {
    stop: (id: string) => act({ do: 'stop', id }), entrust: (hash: string) => act({ do: 'entrust', hash }),
    revise: (hash: string, change: Extract<ReminderCardAct, { do: 'revise' }>['change']) => act({ do: 'revise', hash, change }),
  }
  return <>{list.map(r => <ReminderPanel key={r.id} reminder={r} ports={ports} />)}</>
}
