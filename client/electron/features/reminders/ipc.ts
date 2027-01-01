// 「任せた催促」 on a record: the member's own, and their presses on it. The main window's main frame only, as every screen of a
// record; no AI tool reaches these. A request's own card has its row through the card's IPC (features/browser/write-lines.ts).
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import { readReminderCardAct } from '../../../shared/reminder-views'
import type { ChaseDesk } from './chase'
import { REMINDER_DESK_WORDS as W, type ReminderDesk } from './desk'

const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(v)

export function registerRemindersIpc<E extends IpcInvokeEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, { desk, chase, fromMainWindow }: { desk: ReminderDesk; chase: ChaseDesk; fromMainWindow: (event: E) => boolean }): void {
  ipc.handle('reminders:onRecord', async (event, companyId, recordId) => (fromMainWindow(event) && id(companyId) && id(recordId) ? desk.onRecord(companyId, recordId) : []))
  ipc.handle('reminders:chaseCard', async (event, companyId, cardId) => (fromMainWindow(event) && id(companyId) && id(cardId) ? chase.card(companyId, cardId) : null))
  ipc.handle('reminders:act', async (event, companyId, recordId, act) => {
    const a = readReminderCardAct(act)
    if (!fromMainWindow(event) || !id(companyId) || !id(recordId) || !a) return W.failed
    // An offer not entrusted yet: its card's presses, by the offer's own id.
    if (chase.has(recordId)) return a.do === 'entrust' ? chase.entrust(companyId, recordId, a.hash) : a.do === 'revise' ? chase.revise(companyId, recordId, a.hash, a.change) : a.do === 'permit' ? chase.permit(companyId, recordId, a.needs) : W.failed
    if (a.do === 'stop') return desk.stop(companyId, a.id)
    if (a.do === 'entrust') return desk.entrustAgain(companyId, recordId, a.hash)
    return a.do === 'revise' ? desk.reviseAgain(companyId, recordId, a.hash, a.change) : W.failed
  })
}
