import { useState } from 'react'
import { REMINDER_WORDS, type OnRecord, type RecordReminderAct, type ReminderCardAct } from '../../../../shared/reminder-views'
import { useInterval } from '../../hooks/useInterval'
import { ReminderPanel } from './ReminderPanel'
import { WatchPanel } from './WatchPanel'

/** The member's own on a record, and a press on them (null: done, else why not). */
export interface RecordReminderCalls {
  read: (companyId: string, recordId: string) => Promise<OnRecord[]>
  act: (companyId: string, recordId: string, act: RecordReminderAct) => Promise<string | null>
}

/** Whose turn it is moves without anything on this screen: read again this often while it is up. */
const AGAIN_MS = 60_000

/** 「任せた催促」 and 見守り of a record, for the member who asked for them alone. `alone`: shown away from the record, so it says what they are about, and that there are none; else nothing where there are none. Key it by the record. */
export function RecordReminders({ companyId, recordId, calls, alone = false }: { companyId: string; recordId: string; calls: RecordReminderCalls; alone?: boolean }) {
  const [list, setList] = useState<OnRecord[] | null>(null)
  const [begun, setBegun] = useState(false)
  const load = () => { setBegun(true); void calls.read(companyId, recordId).then(setList).catch(() => {}) }
  // At once the first time, then each minute.
  useInterval(load, begun ? AGAIN_MS : 0)
  const act = async (a: RecordReminderAct) => {
    const why = await calls.act(companyId, recordId, a)
    if (why === null) load()
    return why
  }
  const ports = {
    stop: (id: string) => act({ do: 'stop', id }), entrust: (hash: string) => act({ do: 'entrust', hash }),
    revise: (hash: string, change: Extract<ReminderCardAct, { do: 'revise' }>['change']) => act({ do: 'revise', hash, change }),
  }
  if (alone && list?.length === 0) return <p className="text-small text-text-muted">{REMINDER_WORDS.noneHere}</p>
  return <>{list?.map(r => ('watch' in r ? <WatchPanel key={r.id} watch={r} named={alone} stop={id => act({ do: 'unwatch', id })} />
    : <ReminderPanel key={r.id} reminder={r} named={alone} ports={ports} />))}</>
}
