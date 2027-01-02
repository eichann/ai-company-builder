// 「任せた催促」 on a record: the member's own, and their presses on it. The main window's main frame only, as every screen of a
// record; no AI tool reaches these. A request's own card has its row through the card's IPC (features/browser/write-lines.ts).
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import { readRecordReminderAct, type OnRecord } from '../../../shared/reminder-views'
import { REMINDER_DESK_WORDS as W, type ReminderDesk } from './desk'
import type { WatchDesk } from './watch'

const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(v)

export function registerRemindersIpc<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, { desk, watches, fromMainWindow }: { desk: ReminderDesk; watches: Pick<WatchDesk, 'onRecord' | 'stop'>; fromMainWindow: (event: E) => boolean }): void {
  ipc.handle('reminders:onRecord', async (event, companyId, recordId): Promise<OnRecord[]> => {
    if (!fromMainWindow(event) || !id(companyId) || !id(recordId)) return []
    const [reminders, watched] = await Promise.all([desk.onRecord(companyId, recordId), watches.onRecord(companyId, recordId)])
    return [...reminders, ...watched]
  })
  ipc.handle('reminders:act', async (event, companyId, recordId, act) => {
    const a = readRecordReminderAct(act)
    if (!fromMainWindow(event) || !id(companyId) || !id(recordId) || !a) return W.failed
    if (a.do === 'unwatch') return watches.stop(companyId, a.id)
    if (a.do === 'stop') return desk.stop(companyId, a.id)
    if (a.do === 'entrust') return desk.entrustAgain(companyId, recordId, a.hash)
    return a.do === 'revise' ? desk.reviseAgain(companyId, recordId, a.hash, a.change) : W.failed
  })
}
